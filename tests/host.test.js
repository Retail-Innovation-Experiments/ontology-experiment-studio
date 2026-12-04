"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const vm = require("node:vm");
const { createRequire } = require("node:module");

async function run(root, storage, input) {
  const checks = [];
  const check = async (name, action) => { await action(); checks.push(name); console.log(`PASS ${name}`); };
  let provider;
  const sent = [];
  const events = [];
  class CancellationTokenSource {
    constructor() { this.token = { isCancellationRequested: false }; }
    cancel() { this.token.isCancellationRequested = true; }
    dispose() {}
  }
  const settings = { pythonPath: process.env.ONTOLOGY_TEST_PYTHON || "", resultsFolder: storage };
  const fakeVscode = {
    workspace: {
      workspaceFolders: [{ uri: { fsPath: path.resolve(root, "..", "..") } }],
      getConfiguration: () => ({ get: (key, fallback) => settings[key] ?? fallback }),
    },
    CancellationTokenSource, LanguageModelError: class extends Error {},
    LanguageModelChatMessage: {
      User: (content) => ({ role: "user", content }),
      Assistant: (content) => ({ role: "assistant", content }),
    },
    lm: { selectChatModels: async () => provider ? [provider] : [] },
    ViewColumn: { Beside: 2 },
    Uri: { joinPath: (base, ...parts) => ({ fsPath: path.join(base.fsPath, ...parts) }) },
    window: { createWebviewPanel: () => ({
      webview: { cspSource: "vscode-webview:", asWebviewUri: (uri) => ({ toString: () => uri.fsPath }),
        postMessage: (message) => { events.push(message); }, onDidReceiveMessage: () => {} },
      onDidDispose: () => {},
    }) },
  };
  const moduleStub = { exports: {} };
  const extensionRequire = createRequire(path.join(root, "extension.js"));
  const sandbox = { module: moduleStub, Buffer, console,
    require: (name) => name === "vscode" ? fakeVscode : extensionRequire(name) };
  new vm.Script(await fs.readFile(path.join(root, "extension.js"), "utf8"))
    .runInNewContext(sandbox);
  const { StudioPanel } = moduleStub.exports;
  const panel = new StudioPanel({ extensionPath: root, extensionUri: { fsPath: root },
    globalStorageUri: { fsPath: storage } }, { appendLine: () => {} });
  const model = {
    id: "fixture-model", name: "Mock model, not live inference", vendor: "test", family: "test",
    version: "1", maxInputTokens: 64000, countTokens: async () => 20,
    sendRequest: async (messages, options, token) => {
      sent.push({ messages, options, token });
      return { text: (async function* () { yield "Test "; yield "answer"; })() };
    },
  };
  provider = model;
  await check("Webview HTML uses nonce CSP and extension resources", async () => {
    await panel.initialize();
    assert(panel.panel.webview.html.includes("Content-Security-Policy"));
    assert(!panel.panel.webview.html.includes('src="/app.js"'));
    assert(panel.panel.webview.html.includes('nonce="'));
    new vm.Script(await fs.readFile(path.join(root, "ui", "app.js"), "utf8"));
  });
  await check("Bootstrap reports the extension version and titled questions for the dropdown", async () => {
    const boot = await panel.dispatch("/api/bootstrap", {});
    const manifest = JSON.parse(await fs.readFile(path.join(root, "package.json"), "utf8"));
    assert.equal(boot.version, manifest.version);
    assert(boot.questions.every((question) => question.id && question.title && question.persona));
    const html = await fs.readFile(path.join(root, "ui", "index.html"), "utf8");
    for (const id of ["question-select", "model", "persona", "ontology", "mode", "judge-model", "auto-judge",
      "consent", "prepare", "run", "judge", "app-version", "reset-question"]) {
      assert(html.includes(`id="${id}"`), `index.html keeps #${id}`);
    }
  });
  await check("Results folder: setting wins, else Ontology_expr/results in the workspace, else private storage", async () => {
    assert.equal(await panel.resultsFolder(), storage);
    settings.resultsFolder = "custom-results";
    assert.equal(await panel.resultsFolder(), path.resolve(root, "..", "..", "custom-results"));
    settings.resultsFolder = "";
    assert.equal(await panel.resultsFolder(), path.resolve(root, "..", "results"));
    const original = fakeVscode.workspace.workspaceFolders;
    fakeVscode.workspace.workspaceFolders = [{ uri: { fsPath: root } }];
    assert.equal(await panel.resultsFolder(), path.resolve(root, "..", "results"));
    fakeVscode.workspace.workspaceFolders = [];
    assert.equal(await panel.resultsFolder(), path.join(storage, "results"));
    fakeVscode.workspace.workspaceFolders = original;
    settings.resultsFolder = storage;
  });
  await check("Model discovery uses available provider IDs without a hardcoded family", async () => {
    const models = await panel.discover();
    assert.equal(models[0].id, `${model.vendor}/${model.id}`);
    assert.equal(models[0].model_id, model.id);
    assert(models[0].name.includes("(test)"));
    provider = null;
    await assert.rejects(panel.discover(), /no language models/);
    provider = model;
    await panel.discover();
  });
  await check("Providers sharing a model id route to the selected vendor", async () => {
    const twin = { ...model, vendor: "othercli", sendRequest: async () => { throw new Error("wrong provider"); } };
    const original = fakeVscode.lm.selectChatModels;
    fakeVscode.lm.selectChatModels = async () => [model, twin];
    const models = await panel.discover();
    assert.equal(new Set(models.map((item) => item.id)).size, 2);
    assert.equal(panel.models.get(`test/${model.id}`), model);
    assert.equal(panel.models.get(`othercli/${model.id}`), twin);
    fakeVscode.lm.selectChatModels = original;
    await panel.discover();
  });
  let packet;
  const params = () => ({ packet_id: packet.id, model: `${model.vendor}/${model.id}`, consent: true });
  await check("No request without provider consent", async () => {
    packet = await panel.experiment.prepare(input);
    await assert.rejects(panel.run({ ...params(), consent: false }), /Confirm/);
    assert.equal(sent.length, 0);
  });
  await check("A/B streams independently and persists raw answers with no tools", async () => {
    const record = await panel.run(params());
    assert.equal(record.answers.A, "Test answer");
    assert.equal(record.answers.B, "Test answer");
    assert.equal(record.source, "vscode-lm");
    assert.equal(sent.length, 2);
    assert.equal(sent[0].messages.length, 2);
    assert.equal(sent[1].messages.length, 2);
    assert(!sent[0].messages[1].content.includes("## Ontology"));
    assert(sent[1].messages[1].content.includes("## Ontology"));
    assert.equal(sent[0].options.tools.length, 0);
    assert(events.some((event) => event.kind === "stream" && event.arm === "A"));
    assert(events.some((event) => event.kind === "progress"));
    assert.equal(panel.operation, null);
  });
  await check("Panel follow-up routes only to its own arm", async () => {
    await panel.followup({ ...params(), arm: "A", question: "Explain A only" });
    const messages = sent.at(-1).messages;
    assert.equal(messages.at(-1).content, "Explain A only");
    assert.equal(panel.experiment.conversation.transcripts.B.length, 1);
    await assert.rejects(panel.followup({ ...params(), arm: "B", model: "wrong",
      question: "No fallback" }), /Discover/);
  });
  await check("Full-context answer events record metrics and TTL concepts named in the answer", async () => {
    const original = model.sendRequest;
    model.sendRequest = async () => ({ text: (async function* () { yield "About 11 days to a binding offer (rule C2)."; })() });
    const record = await panel.run(params());
    model.sendRequest = original;
    const answerB = record.evidence_events.find((event) => event.arm === "B" && event.stage === "answer");
    assert.equal(answerB.detail.answer_chars, record.answers.B.length);
    assert.equal(answerB.detail.input_tokens, 40);
    assert.equal(answerB.detail.ontology_supplied, "ttl");
    const ids = answerB.detail.mentioned_concepts.map((item) => item.id);
    assert(ids.includes("grlo:BindingOffer") && ids.includes("grlo:C2"));
    assert(answerB.detail.mentioned_concepts[0].ttl.includes("grlo:"));
    const answerA = record.evidence_events.find((event) => event.arm === "A" && event.stage === "answer");
    assert.equal(answerA.detail.ontology_supplied, "none");
  });
  await check("Blinded LLM judge scores both arms, unblinds, persists notes, and keeps the key out of A/B", async () => {
    const runRecord = await panel.run(params());
    const armPrompts = sent.slice(-2).map((request) => request.messages.map((m) => m.content).join("\n"));
    let reply = "";
    const judgeRequests = [];
    const judgeModel = { id: "judge-model", name: "Judge", vendor: "test", family: "judge", version: "1",
      maxInputTokens: 64000, countTokens: async () => 30,
      sendRequest: async (messages) => { judgeRequests.push(messages); return { text: (async function* () { yield reply; })() }; } };
    const original = fakeVscode.lm.selectChatModels;
    fakeVscode.lm.selectChatModels = async () => [model, judgeModel];
    await panel.discover();
    const score = (verdict) => ({ verdict_correct: verdict, used_right_concept: verdict, action_correct: verdict,
      confidence_1_5: 4, fell_for_trap: verdict === 0, internal_leakage: null, unsupported_claims: [], summary: `s${verdict}` });
    reply = "```json\n" + JSON.stringify({ X: score(2), Y: score(0), winner: "X", reason: "X used the key concept." }) + "\n```";
    const judged = await panel.judge({ record_id: runRecord.id, judge_model: "test/judge-model", consent: true });
    const { blind } = judged.evaluation;
    assert.equal(judged.evaluation.winner, blind.X);
    assert.equal(judged.evaluation.scores[blind.X].verdict_correct, 2);
    assert.equal(judged.evaluation.scores[blind.Y].fell_for_trap, true);
    assert.equal(judged.evaluation.answer_key, "Q1");
    assert.equal(judged.evaluation.same_model_as_tested, false);
    assert(judged.notes.startsWith("LLM judge: Judge (test)"));
    const prompt = judgeRequests[0].map((m) => m.content).join("\n");
    assert(prompt.includes("## Answer key") && prompt.includes("GRLO-RA-07") && prompt.includes("## Answer X"));
    assert(!prompt.includes("Arm A") && !prompt.includes("ontology arm"));
    for (const armPrompt of armPrompts) assert(!armPrompt.includes("data_only_failure") && !armPrompt.includes("Answer key"));
    const stored = await panel.experiment.load(runRecord.id);
    assert.equal(stored.notes, judged.notes);
    const edited = await panel.experiment.save({ packet_id: packet.id, model: runRecord.model,
      answers: runRecord.answers, notes: judged.notes + "\nHuman: agree." });
    assert.equal(edited.evaluation.edited_by_user, true);
    reply = "I think X is better.";
    await assert.rejects(panel.judge({ record_id: runRecord.id, judge_model: "test/judge-model", consent: true }),
      /could not be scored/);
    assert.match((await panel.experiment.load(runRecord.id)).evaluation_error.raw, /X is better/);
    await assert.rejects(panel.judge({ record_id: runRecord.id, judge_model: "test/judge-model", consent: false }), /Confirm/);
    assert.equal(panel.operation, null);
    fakeVscode.lm.selectChatModels = original;
    await panel.discover();
  });
  await check("Context overflow fails explicitly rather than trimming or sending", async () => {
    const before = sent.length;
    model.maxInputTokens = 1;
    const record = await panel.run(params());
    assert(record.errors.A.includes("no context was silently trimmed"));
    assert.equal(sent.length, before);
    model.maxInputTokens = 64000;
  });
  await check("Midstream provider failure preserves partial output and the other arm", async () => {
    model.sendRequest = async (messages) => ({
      text: (async function* () {
        yield "Partial test answer";
        if (messages[1].content.includes("## Ontology")) throw new Error("Mock quota failure");
      })(),
    });
    const record = await panel.run(params());
    assert.equal(record.answers.A, "Partial test answer");
    assert.equal(record.answers.B, undefined);
    assert.equal(record.partial_answers.B, "Partial test answer");
    assert.match(record.errors.B, /Mock quota failure$/);
    assert.equal(panel.operation, null);
    const saved = await panel.experiment.save({ packet_id: packet.id, model: model.id,
      answers: { A: record.answers.A, B: "" }, notes: "Reviewing the partial failure" });
    assert.equal(saved.source, "vscode-lm");
    assert.equal(saved.errors.B, record.errors.B);
  });
  await check("Cancellation saves partial output and does not start the other arm", async () => {
    let requests = 0;
    model.sendRequest = async () => {
      requests += 1;
      return { text: (async function* () {
        yield "Partial";
        panel.operation.cancel();
      })() };
    };
    const record = await panel.run(params());
    assert.equal(requests, 1);
    assert.equal(record.partial_answers.A, "Partial");
    assert(record.errors.A.includes("cancelled"));
    assert(record.errors.B.includes("Cancelled"));
    assert.equal(panel.operation, null);
  });
  await check("Stream with only non-text parts fails with a part-type diagnostic", async () => {
    class LanguageModelTextPart { constructor(value) { this.value = value; } }
    class ThinkingPart { constructor(value) { this.value = value; } }
    fakeVscode.LanguageModelTextPart = LanguageModelTextPart;
    model.sendRequest = async () => ({ stream: (async function* () { yield new ThinkingPart("hidden"); })(),
      text: (async function* () {})() });
    let record = await panel.run(params());
    assert(record.errors.A.includes("ThinkingPart×1"));
    assert(!record.answers?.A);
    model.sendRequest = async () => ({ stream: (async function* () {
      yield new ThinkingPart("hidden"); yield new LanguageModelTextPart("Visible answer");
    })() });
    record = await panel.run(params());
    assert.equal(record.answers.A, "Visible answer");
    delete fakeVscode.LanguageModelTextPart;
  });
  if (process.env.ONTOLOGY_TEST_PYTHON) {
    await check("Query adapter executes real Python SQL/RDF tools with isolated scripted provider actions", async () => {
      packet = await panel.dispatch("/api/prepare", { ...input, question_id: "Q5", persona: "customer",
        question: "How long does it take to get a mortgage approved in Czechia?", mode: "query" });
      const actions = [
        { action: "query", sql: "SELECT avg_time_to_decision_days, time_to_binding_offer_days FROM fact_lending_monthly WHERE country_code='CZ' AND product_code='MORT' AND month='2026-09'", ontology_ids: [] },
        { action: "answer", answer: "SIMULATED PROVIDER: A sees 2.1 decision days and 11.3 binding-offer days.", ontology_ids: [] },
        { action: "ontology_search", terms: ["Czech", "binding", "approval"] },
        { action: "ontology_read", ids: ["grlo:CZSK_DecisionLineageChange", "grlo:TimeToBindingOffer", "grlo:BindingOffer", "grlo:C2"] },
        { action: "query", sql: "SELECT time_to_binding_offer_days FROM fact_lending_monthly WHERE country_code='CZ' AND product_code='MORT' AND month='2026-09'", ontology_ids: ["grlo:TimeToBindingOffer", "grlo:CZSK_DecisionLineageChange"] },
        { action: "answer", answer: "SIMULATED PROVIDER: The binding offer takes 11.3 days; indicative timing is not binding approval.", ontology_ids: ["grlo:TimeToBindingOffer", "grlo:BindingOffer", "grlo:C2"] },
      ];
      const rawRequests = [];
      model.sendRequest = async (messages) => {
        rawRequests.push(messages);
        assert(actions.length);
        return { text: (async function* () { yield JSON.stringify(actions.shift()); })() };
      };
      const record = await panel.run(params());
      assert.equal(Object.keys(record.errors).length, 0, JSON.stringify(record.errors));
      assert.equal(actions.length, 0);
      assert.equal(record.evidence_events.filter((event) => event.stage === "query" &&
        event.status === "complete").length, 2);
      assert(record.evidence_events.some((event) => event.stage === "ontology_read" &&
        event.detail.result?.subjects.length === 4));
      assert(!JSON.stringify(rawRequests.slice(0, 2)).includes("CZSK_DecisionLineageChange"));
      assert(!JSON.stringify(rawRequests.slice(2)).includes("SIMULATED PROVIDER: A"));
      const loaded = await panel.experiment.load(record.id);
      assert.equal(loaded.agent_messages.B.length, record.agent_messages.B.length);
      if (process.env.ONTOLOGY_PREVIEW_FIXTURE) {
        await fs.writeFile(process.env.ONTOLOGY_PREVIEW_FIXTURE, JSON.stringify({
          record, metadata: await panel.experiment.metadata(),
        }));
      }
      actions.push(
        { action: "query", sql: "SELECT 11.3 AS binding_days", ontology_ids: ["grlo:TimeToBindingOffer"] },
        { action: "answer", answer: "SIMULATED B follow-up", ontology_ids: ["grlo:TimeToBindingOffer"] },
      );
      await panel.followup({ ...params(), arm: "B", question: "B-only query follow-up" });
      assert.equal(record.answers.B.includes("11.3 days"), true);
      assert(!JSON.stringify(record.agent_messages.A).includes("B-only query follow-up"));
      await assert.rejects(panel.dispatch("/api/copy", { packet_id: packet.id, arm: "B" }), /full-context only/);
      actions.push({ action: "answer", answer: "Explain prior query without unnecessary SQL",
        ontology_ids: ["grlo:TimeToBindingOffer"] });
      await panel.followup({ ...params(), arm: "B", question: "Explain the prior result" });
      assert.equal(actions.length, 0);
      const initial = record.answers.B;
      model.sendRequest = async () => ({ text: (async function* () {
        yield '{"action":"answer","answer":"Partial';
        throw new Error("Simulated protocol interruption");
      })() });
      await panel.followup({ ...params(), arm: "B", question: "Interrupted follow-up" });
      assert.equal(record.answers.B, initial);
      assert(record.partial_actions.at(-1).content.includes("Partial"));
      assert(record.errors.B.includes("protocol interruption"));
    });
    await check("Real worker cancellation and missing-interpreter errors are explicit", async () => {
      const { QueryRuntime } = require("../query-runtime");
      const missing = new QueryRuntime(root, path.join(storage, "missing-python.exe"));
      await assert.rejects(missing.call({ action: "describe" }), /could not start/);
      let cancel;
      const token = { isCancellationRequested: false,
        onCancellationRequested: (listener) => { cancel = listener; return { dispose() {} }; } };
      const pending = panel.runtime.call({ action: "query",
        sql: "WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n) SELECT SUM(x) FROM n" }, token);
      token.isCancellationRequested = true;
      cancel();
      await assert.rejects(pending, /cancelled/);
    });
  }
  return checks;
}

module.exports = { run };
