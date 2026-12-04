"use strict";

const vscode = require("vscode");
const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const { Experiment, requiredText } = require("./experiment-core");
const { QueryRuntime } = require("./query-runtime");
const { runQueryAgent } = require("./query-agent");
const { indexTurtle, mentionedSubjects } = require("./ontology-index");
const { blindMap, buildJudgeMessages, parseJudge, formatNotes } = require("./judge");

class StudioPanel {
  constructor(context, output) {
    this.context = context;
    this.output = output;
    this.experiment = new Experiment(context.extensionPath, () => this.resultsFolder(), {
      legacy: path.join(context.globalStorageUri.fsPath, "runs"),
      onWarning: (message) => {
        this.output.appendLine(`${new Date().toISOString()} ${message}`);
        this.post({ kind: "notice", message, level: "error" });
      },
    });
    this.models = new Map();
    this.operation = null;
    this.disposed = false;
    this.panel = vscode.window.createWebviewPanel("ontologyStudio", "Ontology Studio",
      vscode.ViewColumn.Beside, { enableScripts: true, retainContextWhenHidden: true,
        localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, "ui")] });
    this.panel.onDidDispose(() => { this.disposed = true; this.operation?.cancel(); });
    this.panel.webview.onDidReceiveMessage((message) => this.receive(message));
  }

  async initialize() {
    const webview = this.panel.webview;
    const nonce = crypto.randomBytes(16).toString("hex");
    let html = await fs.readFile(path.join(this.context.extensionPath, "ui", "index.html"), "utf8");
    const resource = (name) => webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, "ui", name)).toString();
    html = html.replace('href="/style.css"', `href="${resource("style.css")}"`)
      .replace('src="/rbi-logo.png"', `src="${resource("rbi-logo.png")}"`)
      .replace('src="/stage.js" defer', `nonce="${nonce}" src="${resource("stage.js")}" defer`)
      .replace('src="/flow.js" defer', `nonce="${nonce}" src="${resource("flow.js")}" defer`)
      .replace('src="/app.js" defer', `nonce="${nonce}" src="${resource("app.js")}" defer`)
      .replace("<head>", `<head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; ` +
        `style-src ${webview.cspSource}; script-src 'nonce-${nonce}'; ` +
        `img-src ${webview.cspSource} data:;">`)
      .replace('href="/"', 'href="#"');
    webview.html = html;
  }

  post(message) {
    if (!this.disposed) this.panel.webview.postMessage(message);
  }

  async resultsFolder() {
    const folders = (vscode.workspace.workspaceFolders || []).map((folder) => folder.uri.fsPath);
    const configured = String(vscode.workspace.getConfiguration("ontologyStudio").get("resultsFolder", "") || "").trim();
    if (configured) {
      if (path.isAbsolute(configured)) return configured;
      if (!folders.length) throw new Error("ontologyStudio.resultsFolder is relative, but no workspace folder is open.");
      return path.resolve(folders[0], configured);
    }
    const exists = (file) => fs.access(file).then(() => true, () => false);
    for (const folder of folders) {
      const candidates = [
        [path.join(folder, "Ontology_expr", "ontology-bot", "ontology.ttl"), path.join(folder, "Ontology_expr", "results")],
        [path.join(folder, "ontology-bot", "ontology.ttl"), path.join(folder, "results")],
        [path.join(folder, "ontology.ttl"), path.join(path.dirname(folder), "results")],
      ];
      for (const [marker, results] of candidates) if (await exists(marker)) return results;
    }
    return path.join(this.context.globalStorageUri.fsPath, "results");
  }

  async receive(message) {
    if (!message || typeof message.id !== "string" || typeof message.path !== "string") return;
    try {
      const result = await this.dispatch(message.path, message.payload || {});
      this.post({ kind: "response", id: message.id, result });
    } catch (error) {
      const code = error instanceof vscode.LanguageModelError ? error.code : "";
      const description = error instanceof Error ? error.message : String(error);
      this.output.appendLine(`${new Date().toISOString()} ${message.path}: ${code} ${description}`);
      this.post({ kind: "response", id: message.id, error: `${code ? code + ": " : ""}${description}` });
    }
  }

  async discover() {
    if (!vscode.lm?.selectChatModels) throw new Error("This VS Code host has no Language Model API.");
    const models = await vscode.lm.selectChatModels({});
    // Different providers can expose the same model id, so key by vendor + id to route to the selected one.
    const key = (model) => `${model.vendor}/${model.id}`;
    this.models = new Map(models.map((model) => [key(model), model]));
    if (!models.length) {
      throw new Error("VS Code exposes no language models to this extension. Check your installed " +
        "Copilot/model-provider extension, sign-in, consent, and organization policy. " +
        "This panel cannot access a Chat dropdown that has no Language Model API provider.");
    }
    return models.map((model) => ({
      id: key(model), model_id: model.id, name: `${model.name} (${model.vendor})`, vendor: model.vendor,
      family: model.family, version: model.version,
    }));
  }

  async dispatch(route, input) {
    if (route === "/api/cancel") {
      this.operation?.cancel();
      return { cancelled: Boolean(this.operation) };
    }
    if (this.operation && !["/api/history", "/api/storage", "/api/reveal"].includes(route)) {
      throw new Error("A model request is in progress. Wait or cancel it first.");
    }
    if (route === "/api/bootstrap") {
      const metadata = await this.experiment.metadata();
      const manifest = JSON.parse(await fs.readFile(path.join(this.context.extensionPath, "package.json"), "utf8"));
      return { questions: metadata.questions, data: metadata.snapshot, live_enabled: true, version: manifest.version,
        connection_note: "VS Code Language Model API. Discover the providers available in this host. " +
          "No standalone SDK, separate provider keys, or connection to your existing Chat thread." };
    }
    if (route === "/api/connect") return this.discover();
    if (route === "/api/prepare") {
      let database;
      if (input.mode === "query") {
        this.runtime = await QueryRuntime.locate(this.context.extensionPath,
          (vscode.workspace.workspaceFolders || []).map((folder) => folder.uri.fsPath),
          vscode.workspace.getConfiguration("ontologyStudio").get("pythonPath", ""));
        database = await this.runtime.call({ action: "describe" });
      }
      return this.experiment.prepare(input, database);
    }
    if (route === "/api/save") return this.experiment.save(input);
    if (route === "/api/history") return this.experiment.history();
    if (route === "/api/storage") return this.experiment.store.paths();
    if (route === "/api/reveal") {
      const { json } = await this.experiment.store.paths();
      await vscode.commands.executeCommand("revealFileInOS", vscode.Uri.file(json));
      return { revealed: json };
    }
    if (route.startsWith("/api/result/")) return this.experiment.load(route.slice("/api/result/".length));
    if (route === "/api/copy") {
      if (!["A", "B"].includes(input.arm)) throw new Error("Invalid arm.");
      if (this.experiment.packet(input.packet_id).mode === "query") {
        throw new Error("Query mode requires the local evidence tools; manual prompt export is full-context only.");
      }
      await vscode.env.clipboard.writeText(this.experiment.packet(input.packet_id).arms[input.arm].copy_prompt);
      return { copied: true };
    }
    if (route === "/api/export") {
      let contents;
      let filename;
      if (input.record_id) {
        const record = await this.experiment.load(input.record_id);
        contents = JSON.stringify(record, null, 2);
        filename = `ontology-run-${record.id}.json`;
      } else {
        if (!["A", "B"].includes(input.arm)) throw new Error("Invalid arm.");
        const packet = this.experiment.packet(input.packet_id);
        if (packet.mode === "query") throw new Error("Manual prompt export is full-context only. Export the run JSON instead.");
        contents = packet.arms[input.arm].copy_prompt;
        filename = `${packet.question_id}-arm-${input.arm}.md`;
      }
      const destination = await vscode.window.showSaveDialog({
        defaultUri: vscode.Uri.file(path.join((await this.experiment.store.paths()).folder, filename)),
        filters: input.record_id ? { JSON: ["json"] } : { Markdown: ["md"] },
      });
      if (!destination) return { cancelled: true };
      await vscode.workspace.fs.writeFile(destination, Buffer.from(contents));
      return { saved: destination.fsPath };
    }
    if (route === "/api/run") return this.run(input);
    if (route === "/api/followup") return this.followup(input);
    if (route === "/api/judge") return this.judge(input);
    throw new Error("Unknown studio operation.");
  }

  selectedModel(input) {
    if (input.consent !== true) throw new Error("Confirm that synthetic inputs may be sent to this provider.");
    const model = this.models.get(input.model);
    if (!model) throw new Error("Discover models and select one exposed by this VS Code host.");
    return model;
  }

  // Reads the full part stream so providers that emit only non-text parts (e.g. thinking) are diagnosable.
  async readResponse(model, response, tokens, onText) {
    const others = {};
    let text = "";
    const isText = (part) => (vscode.LanguageModelTextPart && part instanceof vscode.LanguageModelTextPart);
    if (response.stream) {
      for await (const part of response.stream) {
        if (this.operation.token.isCancellationRequested) throw new Error("Request cancelled.");
        if (isText(part)) {
          text += part.value;
          onText(part.value, text);
        } else {
          const name = part?.constructor?.name || typeof part;
          others[name] = (others[name] || 0) + 1;
        }
      }
    } else {
      for await (const chunk of response.text) {
        if (this.operation.token.isCancellationRequested) throw new Error("Request cancelled.");
        text += chunk;
        onText(chunk, text);
      }
    }
    if (this.operation.token.isCancellationRequested) throw new Error("Request cancelled.");
    const summary = Object.entries(others).map(([name, count]) => `${name}×${count}`).join(", ") || "none";
    this.output.appendLine(`Response from ${model.vendor}/${model.id}: ${text.length} text chars; ` +
      `non-text parts: ${summary}; counted input tokens: ${tokens}; input limit: ${model.maxInputTokens}.`);
    if (!text.trim()) {
      throw new Error(`The provider returned no text answer (model ${model.id}; non-text parts: ${summary}; ` +
        `counted input tokens: ${tokens}). Try another model or check the "Ontology Studio" output log.`);
    }
    return text;
  }

  async sendArm(model, arm, followup) {
    if (this.experiment.conversation.context.mode === "query") {
      return this.sendQueryArm(model, arm, followup);
    }
    const raw = this.experiment.messages(arm, followup);
    const messages = raw.map((item) => item.role === "assistant"
      ? vscode.LanguageModelChatMessage.Assistant(item.content)
      : vscode.LanguageModelChatMessage.User(item.content));
    let answer = "";
    try {
      let tokens = 0;
      for (const message of messages) {
        tokens += await model.countTokens(message, this.operation.token);
      }
      if (tokens + 512 > model.maxInputTokens) {
        throw new Error(`Context needs approximately ${tokens} tokens plus a 512-token buffer; ` +
          `model input limit is ${model.maxInputTokens}. Choose another model; no context was silently trimmed.`);
      }
      this.post({ kind: "progress", arm, input_tokens: tokens, followup: followup !== undefined });
      this.evidence(arm, "context", "complete", { input_tokens: tokens,
        files: this.experiment.conversation.context.arms[arm].files });
      this.evidence(arm, "model", "running", { purpose: "Answer from supplied full context" });
      const started = Date.now();
      const response = await model.sendRequest(messages, {
        justification: "Synthetic multi-country ontology A/B experiment initiated by the user.",
        tools: [],
      }, this.operation.token);
      await this.readResponse(model, response, tokens, (chunk, total) => {
        answer = total;
        this.post({ kind: "stream", arm, content: chunk, followup: followup !== undefined });
      });
      this.evidence(arm, "model", "complete", { input_tokens: tokens, elapsed_ms: Date.now() - started });
      const elapsed = Date.now() - started;
      this.experiment.completeTurn(arm, answer, followup, {
        input_tokens: tokens, elapsed_ms: elapsed,
      });
      this.evidence(arm, "answer", "complete", {
        mode: "context", model: `${model.vendor}/${model.id}`, followup: followup !== undefined,
        answer_chars: answer.length, input_tokens: tokens, elapsed_ms: elapsed,
        ontology_supplied: arm === "B" ? this.experiment.conversation.context.ontology : "none",
        ...(await this.mentions(answer)),
      });
    } catch (error) {
      const description = error instanceof Error ? error.message : String(error);
      this.output.appendLine(`Arm ${arm}: ${description}`);
      const record = this.experiment.conversation;
      record.errors[arm] = description;
      record.partial_answers = record.partial_answers || {};
      if (answer) record.partial_answers[arm] = answer;
      record.turns.push({ arm, question: followup ?? record.context.question,
        status: "failed", error: description, partial_answer: answer, completed_at: new Date().toISOString() });
      this.post({ kind: "arm-error", arm, error: description });
      this.evidence(arm, "answer", "failed", { error: description });
    }
  }

  // Mentioned TTL concepts are a text match on the final answer, recorded so replays show the same lineage.
  async mentions(answer) {
    const method = "Text match of TTL names, labels, aliases and mapped columns in the answer; " +
      "a declared mention, not retrieval or proof of reasoning.";
    try {
      this.ontologyIndex = this.ontologyIndex ||
        indexTurtle(await fs.readFile(path.join(this.context.extensionPath, "ontology.ttl"), "utf8"));
      return { mentioned_concepts: mentionedSubjects(this.ontologyIndex, answer), mention_method: method };
    } catch (error) {
      return { mentioned_concepts: [], mention_error: error instanceof Error ? error.message : String(error) };
    }
  }

  async judge(input) {
    const judge = this.selectedModel({ consent: input.consent, model: input.judge_model });
    const active = this.experiment.conversation;
    const record = active?.id === input.record_id ? active : await this.experiment.load(input.record_id);
    if (!record.answers?.A || !record.answers?.B) {
      throw new Error("The LLM judge needs completed answers from both arms.");
    }
    const keys = JSON.parse(await fs.readFile(path.join(this.context.extensionPath, "answer-key.json"), "utf8"));
    const key = keys.questions[record.context.question_id] || null;
    const rulebook = await fs.readFile(path.join(this.context.extensionPath, "ontology.md"), "utf8");
    const blind = blindMap(() => crypto.randomInt(2) / 2);
    const messages = buildJudgeMessages({ record, key, rulebook, blind }).map((item) =>
      vscode.LanguageModelChatMessage.User(item.content));
    this.operation = new vscode.CancellationTokenSource();
    try {
      let tokens = 0;
      for (const message of messages) tokens += await judge.countTokens(message, this.operation.token);
      if (tokens + 512 > judge.maxInputTokens) {
        throw new Error(`Judge context needs ${tokens} tokens plus a 512-token buffer; model input limit is ` +
          `${judge.maxInputTokens}. Choose another judge model.`);
      }
      const response = await judge.sendRequest(messages, {
        justification: "User-initiated blinded evaluation of a synthetic ontology A/B comparison.",
        tools: [],
      }, this.operation.token);
      const text = await this.readResponse(judge, response, tokens, () => {});
      let parsed;
      try { parsed = parseJudge(text, blind); }
      catch (error) {
        record.evaluation_error = { error: error.message, raw: text.slice(0, 20000),
          judge: `${judge.vendor}/${judge.id}`, at: new Date().toISOString() };
        await this.experiment.persist(record);
        throw new Error(`The judge reply could not be scored (${error.message}). Raw reply saved in the record; try again or pick another judge.`);
      }
      const tested = record.model_metadata;
      const evaluation = {
        ...parsed, blind, answer_key: key ? record.context.question_id : null,
        judge: { id: judge.id, name: judge.name, vendor: judge.vendor, family: judge.family },
        same_model_as_tested: tested ? tested.id === judge.id && tested.vendor === judge.vendor : record.model === judge.id,
        input_tokens: tokens, at: new Date().toISOString(), raw: text.slice(0, 20000), edited_by_user: false,
      };
      evaluation.notes = formatNotes(evaluation);
      record.evaluation = evaluation;
      delete record.evaluation_error;
      record.notes = evaluation.notes;
      record.saved_at = new Date().toISOString();
      this.output.appendLine(`Judge ${judge.vendor}/${judge.id}: winner ${evaluation.winner} for record ${record.id}.`);
      return await this.experiment.persist(record);
    } finally {
      this.operation.dispose();
      this.operation = null;
    }
  }

  evidence(arm, stage, status, detail) {
    const record = this.experiment.conversation;
    const event = { id: record.evidence_events.length + 1, arm, stage, status,
      at: new Date().toISOString(), detail };
    record.evidence_events.push(event);
    this.post({ kind: "evidence", event });
  }

  async sendQueryArm(model, arm, followup) {
    const record = this.experiment.conversation;
    try {
      if (!this.runtime) throw new Error("Query runtime unavailable. Prepare this comparison again.");
      const expected = Object.fromEntries(record.context.arms[arm].files.map((file) => [file.name, file.sha256]));
      this.evidence(arm, "schema", "complete", { schema: record.context.database.schema,
        engine: record.context.database.engine });
      const result = await runQueryAgent({
        arm, record, followup, token: this.operation.token,
        emit: (stage, status, detail) => this.evidence(arm, stage, status, detail),
        tool: (action) => this.runtime.call({ ...action, expected_hashes: expected }, this.operation.token),
        request: async (raw) => {
          const messages = raw.map((item) => item.role === "assistant"
            ? vscode.LanguageModelChatMessage.Assistant(item.content)
            : vscode.LanguageModelChatMessage.User(item.content));
          let tokens = 0;
          for (const message of messages) tokens += await model.countTokens(message, this.operation.token);
          if (tokens + 512 > model.maxInputTokens) {
            throw new Error(`Context needs ${tokens} tokens plus a 512-token buffer; model input limit is ` +
              `${model.maxInputTokens}. No context was silently trimmed.`);
          }
          let text = "";
          try {
            const response = await model.sendRequest(messages, {
              justification: "User-initiated synthetic read-only SQL and ontology comparison.",
              tools: [],
            }, this.operation.token);
            await this.readResponse(model, response, tokens, (chunk, total) => {
              text = total;
              if (text.length > 200000) throw new Error("Model action exceeded 200000 characters.");
            });
          } catch (error) {
            record.partial_actions = record.partial_actions || [];
            record.partial_actions.push({ arm, content: text, error: error.message,
              input_tokens: tokens, at: new Date().toISOString() });
            throw error;
          }
          return { text, tokens };
        },
      });
      this.experiment.completeTurn(arm, result.answer, followup, result.detail);
      this.post({ kind: "stream", arm, content: result.answer, followup: followup !== undefined });
    } catch (error) {
      const description = error instanceof Error ? error.message : String(error);
      this.output.appendLine(`Query arm ${arm}: ${description}`);
      record.errors[arm] = description;
      record.turns.push({ arm, question: followup ?? record.context.question, status: "failed",
        error: description, completed_at: new Date().toISOString() });
      this.evidence(arm, "answer", "failed", { error: description });
      this.post({ kind: "arm-error", arm, error: description });
    }
  }

  async run(input) {
    const model = this.selectedModel(input);
    const record = this.experiment.startConversation(input.packet_id, model);
    this.operation = new vscode.CancellationTokenSource();
    try {
      for (const arm of ["A", "B"]) {
        if (this.operation.token.isCancellationRequested) {
          record.errors[arm] = "Cancelled before this arm started.";
          continue;
        }
        await this.sendArm(model, arm);
      }
      record.saved_at = new Date().toISOString();
      return await this.experiment.persist(record);
    } finally {
      this.operation.dispose();
      this.operation = null;
    }
  }

  async followup(input) {
    const model = this.selectedModel(input);
    const record = this.experiment.conversation;
    const question = requiredText(input.question, "Follow-up");
    if (!record || record.context.id !== input.packet_id || record.model !== model.id || record.model_metadata?.vendor !== model.vendor ||
        !["A", "B"].includes(input.arm) || !record.answers[input.arm]) {
      throw new Error("Follow-ups require a completed initial answer in this active comparison and the same model.");
    }
    this.operation = new vscode.CancellationTokenSource();
    try {
      await this.sendArm(model, input.arm, question);
      record.saved_at = new Date().toISOString();
      return await this.experiment.persist(record);
    } finally {
      this.operation.dispose();
      this.operation = null;
    }
  }
}

function activate(context) {
  const output = vscode.window.createOutputChannel("Ontology Studio");
  context.subscriptions.push(output);
  let studio;
  const open = async () => {
    if (!vscode.workspace.isTrusted) throw new Error("Open this experiment in a trusted workspace.");
    if (!studio || studio.disposed) {
      studio = new StudioPanel(context, output);
      await studio.initialize();
    } else studio.panel.reveal(vscode.ViewColumn.Beside);
    return studio;
  };
  const report = async (operation) => {
    try { await operation(); }
    catch (error) {
      output.appendLine(String(error));
      vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
    }
  };
  context.subscriptions.push(
    vscode.commands.registerCommand("ontologyStudio.open", () => report(open)),
    vscode.commands.registerCommand("ontologyStudio.models", () => report(async () => {
      const panel = await open();
      const models = await panel.discover();
      panel.post({ kind: "models", models });
    })),
    { dispose: () => studio?.panel.dispose() },
  );
}

module.exports = { activate, StudioPanel };
