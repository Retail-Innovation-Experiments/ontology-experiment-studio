"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const { ResultsStore, scoreWinner } = require("./results-store");
const dataFiles = ["dim_country.csv", "dim_product.csv", "dim_fx_rate.csv", "fact_lending_monthly.csv"];

function sha256(value) { return crypto.createHash("sha256").update(value).digest("hex"); }
function requiredText(value, label, max = 8000) {
  if (typeof value !== "string" || !value.trim() || value.length > max) {
    throw new Error(`${label} must be nonempty text of at most ${max} characters.`);
  }
  return value.trim();
}
function validId(id) {
  if (typeof id !== "string" || !/^[a-f0-9]{32}$/.test(id)) throw new Error("Invalid result ID.");
  return id;
}

class Experiment {
  constructor(root, storage, options = {}) {
    this.root = root;
    this.store = new ResultsStore(storage, options);
    this.packets = new Map();
    this.conversation = null;
  }

  async metadata() {
    return JSON.parse(await fs.readFile(path.join(this.root, "ui", "experiment.json"), "utf8"));
  }

  async prepare(input, database) {
    const metadata = await this.metadata();
    const question = requiredText(input.question, "Question");
    if (!Object.hasOwn(metadata.systems, input.persona)) throw new Error("Invalid persona.");
    if (!["md", "ttl", "both"].includes(input.ontology)) throw new Error("Invalid ontology format.");
    const mode = input.mode ?? "context";
    if (!["context", "query"].includes(mode)) throw new Error("Invalid execution mode.");
    if (mode === "query" && (!database?.schema || input.ontology !== "ttl")) {
      throw new Error("Query mode requires a database schema and Turtle ontology.");
    }
    if (![...metadata.questions.map((item) => item.id), "custom"].includes(input.question_id)) {
      throw new Error("Invalid question ID.");
    }
    const system = metadata.systems[input.persona] +
      "\nReporting scope: 2025-10 through 2026-09. 'Today' means the latest available reporting month. " +
      "For growth comparisons, compare first and last monthly new lending, summing products per country. " +
      "Use only the supplied evidence. Explain uncertainty; do not invent missing definitions or policy.";
    const files = await Promise.all(dataFiles.map(async (name) => {
      const content = await fs.readFile(path.join(this.root, "data", name), "utf8");
      return { name, content };
    }));
    const data = files.map(({ name, content }) => `### ${name}\n\`\`\`csv\n${content.trim()}\n\`\`\``).join("\n\n");
    const extensions = input.ontology === "both" ? ["md", "ttl"] : [input.ontology];
    const ontology = await Promise.all(extensions.map(async (extension) => {
      const name = `ontology.${extension}`;
      return { name, content: await fs.readFile(path.join(this.root, name), "utf8") };
    }));
    const packet = {
      id: crypto.randomBytes(16).toString("hex"), prepared_at: new Date().toISOString(),
      question_id: input.question_id, question, persona: input.persona, ontology: input.ontology, mode,
      database: mode === "query" ? database : undefined,
      workflow_kind: mode === "query" ? "Observed SQL execution and RDF lookups; not hidden model reasoning"
        : "Observed context assembly; not model reasoning or ontology retrieval",
      arms: {},
    };
    for (const arm of ["A", "B"]) {
      let prompt = `## Data\n${data}\n`;
      if (mode === "query") prompt = "## Physical SQLite schema (no raw rows supplied)\n" +
        database.schema.map((table) => table.ddl + "; -- " + table.rows + " rows").join("\n") +
        "\n\nJoins: fact_lending_monthly.country_code = dim_country.country_code; " +
        "fact_lending_monthly.product_code = dim_product.product_code; " +
        "dim_fx_rate uses (month, currency). " +
        "SQL evidence tools use a read-only in-memory snapshot of the four CSVs.\n";
      if (arm === "B" && mode === "context") prompt += "\n## Ontology\n" + ontology.map(({ name, content }) =>
        `### ${name}\n${content.trim()}`).join("\n\n") + "\n";
      if (arm === "B" && mode === "query") prompt += "\nAn RDF ontology repository is available " +
        "via ontology_search and ontology_read; its contents are not preloaded.\n";
      prompt += `\n## User\n${question}\n`;
      const supplied = arm === "A" ? files : [...files, ...ontology];
      packet.arms[arm] = {
        system, prompt, copy_prompt: `## Instructions\n${system}\n\n${prompt}`,
        prompt_sha256: sha256(system + "\n" + prompt),
        files: supplied.map(({ name, content }) => ({
          name, bytes: Buffer.byteLength(content), sha256: sha256(content),
          delivery: mode === "query" ? (name.startsWith("ontology.") ? "ontology-tool" : "sql-tool") : "inline",
        })),
      };
    }
    this.packets.set(packet.id, packet);
    if (this.packets.size > 50) this.packets.delete(this.packets.keys().next().value);
    this.conversation = null;
    return packet;
  }

  packet(id) {
    const packet = this.packets.get(id);
    if (!packet) throw new Error("Context expired. Prepare a new comparison.");
    return packet;
  }

  startConversation(packetId, model) {
    const packet = this.packet(packetId);
    this.conversation = {
      id: crypto.randomBytes(16).toString("hex"), saved_at: new Date().toISOString(),
      source: "vscode-lm", model: model.id,
      model_metadata: { id: model.id, name: model.name, vendor: model.vendor, family: model.family,
        version: model.version, max_input_tokens: model.maxInputTokens },
      context: packet, answers: {}, errors: {}, notes: "", transcripts: { A: [], B: [] },
      turns: [], evidence_events: [], agent_messages: { A: [], B: [] },
      retrieved_subjects: { A: [], B: [] },
      request_options: { tools: [], history_isolated: true,
        orchestration: packet.mode === "query" ? "bounded-json-actions" : "full-context" },
    };
    return this.conversation;
  }

  messages(arm, followup) {
    const record = this.conversation;
    if (!record || !["A", "B"].includes(arm)) throw new Error("No active conversation for this arm.");
    const context = record.context.arms[arm];
    const result = [{ role: "user", content: context.system }, { role: "user", content: context.prompt }];
    result.push(...record.transcripts[arm]);
    if (followup !== undefined) result.push({ role: "user", content: requiredText(followup, "Follow-up") });
    return result;
  }

  completeTurn(arm, answer, followup, detail) {
    const record = this.conversation;
    if (!record) throw new Error("No active conversation.");
    if (followup !== undefined) record.transcripts[arm].push({ role: "user", content: followup.trim() });
    record.transcripts[arm].push({ role: "assistant", content: answer });
    if (followup === undefined) record.answers[arm] = answer;
    record.turns.push({ arm, question: followup === undefined ? record.context.question : followup,
      answer, completed_at: new Date().toISOString(), ...detail });
    delete record.errors[arm];
  }

  async persist(record) {
    validId(record.id);
    return this.store.save(record);
  }

  async save(input) {
    const packet = this.packet(input.packet_id);
    const model = requiredText(input.model, "Model label", 200);
    if (!input.answers || typeof input.answers !== "object") throw new Error("Answers required.");
    const answers = {};
    for (const arm of ["A", "B"]) {
      const value = input.answers[arm] ?? "";
      if (typeof value !== "string" || value.length > 200000) throw new Error("Invalid answer text.");
      answers[arm] = value.trim();
    }
    if (!answers.A && !answers.B) throw new Error("Capture an answer before saving.");
    const notes = input.notes ?? "";
    if (typeof notes !== "string" || notes.length > 8000) throw new Error("Invalid evaluator notes.");
    const active = this.conversation;
    if (active && active.context.id === packet.id && active.model === model &&
        (active.answers.A ?? "") === answers.A && (active.answers.B ?? "") === answers.B) {
      active.notes = notes;
      if (active.evaluation && notes !== active.evaluation.notes) active.evaluation.edited_by_user = true;
      active.saved_at = new Date().toISOString();
      return this.persist(active);
    }
    return this.persist({ id: crypto.randomBytes(16).toString("hex"),
      saved_at: new Date().toISOString(), source: "manual", model, context: packet, answers, notes });
  }

  async load(id) {
    return this.store.load(validId(id));
  }

  async history() {
    const records = [...await this.store.all()];
    return records.sort((a, b) => b.saved_at.localeCompare(a.saved_at)).slice(0, 100).map((item) => ({
      id: item.id, saved_at: item.saved_at, source: item.source,
      model: item.model, question: item.context.question, winner: scoreWinner(item.evaluation),
    }));
  }
}

module.exports = { Experiment, requiredText };
