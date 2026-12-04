"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");

const STORE_FILE = "comparisons.json";
const CSV_FILE = "comparisons.csv";
const LEGACY_FILE = /^[a-f0-9]{32}\.json$/;
const EXCEL_CELL_LIMIT = 32000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function replaceFile(destination, contents) {
  const temporary = `${destination}.${process.pid}.tmp`;
  await fs.writeFile(temporary, contents, "utf8");
  for (let attempt = 0; ; attempt += 1) {
    try {
      await fs.rename(temporary, destination);
      return;
    } catch (error) {
      // OneDrive sync and Excel can briefly or persistently lock files on Windows.
      if (attempt >= 3 || !["EPERM", "EBUSY", "EACCES"].includes(error.code)) {
        await fs.unlink(temporary).catch(() => {});
        throw error;
      }
      await sleep(150 * (attempt + 1));
    }
  }
}

function cell(value) {
  if (value === undefined || value === null) return "";
  if (typeof value === "number") return String(value);
  let text = typeof value === "boolean" ? (value ? "yes" : "no") : String(value);
  if (text.length > EXCEL_CELL_LIMIT) text = text.slice(0, EXCEL_CELL_LIMIT) + " [truncated; full text in comparisons.json]";
  // Stop Excel from evaluating answer text such as "- **Trend**" or "=..." as a formula.
  if (/^[=+\-@\t\r]/.test(text)) text = "'" + text;
  return `"${text.replace(/"/g, '""')}"`;
}

function armColumns(arm) {
  const score = (record) => record.evaluation?.scores?.[arm];
  return [
    [`${arm}_total_of_6`, (record) => {
      const s = score(record);
      return s ? s.verdict_correct + s.used_right_concept + s.action_correct : undefined;
    }],
    [`${arm}_verdict`, (record) => score(record)?.verdict_correct],
    [`${arm}_concept`, (record) => score(record)?.used_right_concept],
    [`${arm}_action`, (record) => score(record)?.action_correct],
    [`${arm}_confidence_1_5`, (record) => score(record)?.confidence_1_5],
    [`${arm}_fell_for_trap`, (record) => score(record)?.fell_for_trap],
    [`${arm}_internal_leakage`, (record) => {
      const s = score(record);
      return s ? (s.internal_leakage === null ? "n/a" : s.internal_leakage) : undefined;
    }],
  ];
}

const completed = (record, arm, stages) => (record.evidence_events || [])
  .filter((event) => event.arm === arm && stages.includes(event.stage) && event.status === "complete").length;

// Records judged before 0.3.2 stored the judge's free pick as the winner; derive it from scores for every record.
function scoreWinner(evaluation) {
  const a = evaluation?.scores?.A;
  const b = evaluation?.scores?.B;
  if (!a || !b) return evaluation?.winner;
  const total = (s) => s.verdict_correct + s.used_right_concept + s.action_correct;
  return total(a) === total(b) ? "tie" : total(a) > total(b) ? "A" : "B";
}

const COLUMNS = [
  ["run_id", (record) => record.id],
  ["saved_at", (record) => record.saved_at],
  ["question_id", (record) => record.context?.question_id],
  ["persona", (record) => record.context?.persona],
  ["question", (record) => record.context?.question],
  ["execution_mode", (record) => record.context?.mode === "query" ? "live SQL + ontology" : "full context"],
  ["ontology_in_B", (record) => record.context?.ontology],
  ["model", (record) => record.model],
  ["model_vendor", (record) => record.model_metadata?.vendor],
  ["source", (record) => record.source],
  ["judge_model", (record) => record.evaluation?.judge?.name],
  ["judge_vendor", (record) => record.evaluation?.judge?.vendor],
  ["judge_same_as_tested", (record) => record.evaluation?.same_model_as_tested],
  ["winner", (record) => scoreWinner(record.evaluation)],
  ["judge_pick", (record) => record.evaluation?.judge_preference || record.evaluation?.winner],
  ...armColumns("A"),
  ...armColumns("B"),
  ["sql_queries_A", (record) => completed(record, "A", ["query"])],
  ["sql_queries_B", (record) => completed(record, "B", ["query"])],
  ["ontology_lookups_B", (record) => completed(record, "B", ["ontology_search", "ontology_read"])],
  ["notes_edited_by_user", (record) => record.evaluation?.edited_by_user],
  ["judge_reason", (record) => record.evaluation?.reason],
  ["error_A", (record) => record.errors?.A],
  ["error_B", (record) => record.errors?.B],
  ["evaluator_notes", (record) => record.notes],
  ["answer_A", (record) => record.answers?.A],
  ["answer_B", (record) => record.answers?.B],
];

function toCsv(records) {
  const lines = [COLUMNS.map(([name]) => name).join(",")];
  for (const record of records) lines.push(COLUMNS.map(([, read]) => cell(read(record))).join(","));
  // The BOM lets Excel read UTF-8 symbols such as ± and ≈ correctly.
  return "\uFEFF" + lines.join("\r\n") + "\r\n";
}

class ResultsStore {
  constructor(directory, options = {}) {
    this.resolveDirectory = typeof directory === "function" ? directory : () => directory;
    this.legacy = options.legacy;
    this.onWarning = options.onWarning || (() => {});
    this.queue = Promise.resolve();
    this.ready = null;
  }

  async paths() {
    this.ready ??= (async () => {
      const folder = await this.resolveDirectory();
      await fs.mkdir(folder, { recursive: true });
      return folder;
    })().catch((error) => { this.ready = null; throw error; });
    const folder = await this.ready;
    return { folder, json: path.join(folder, STORE_FILE), csv: path.join(folder, CSV_FILE) };
  }

  exclusive(task) {
    const result = this.queue.then(task, task);
    this.queue = result.catch(() => {});
    return result;
  }

  async read() {
    const { json } = await this.paths();
    let store;
    try {
      store = JSON.parse(await fs.readFile(json, "utf8"));
    } catch (error) {
      if (error.code !== "ENOENT") {
        throw new Error(`Cannot read ${json} (${error.message}). It was not overwritten; fix or move it and retry.`);
      }
      store = { format: "ontology-studio-comparisons", version: 1, records: [], imported_from: [] };
    }
    if (!store || !Array.isArray(store.records)) {
      throw new Error(`${json} has no records list. It was not overwritten; fix or move it and retry.`);
    }
    if (!Array.isArray(store.imported_from)) store.imported_from = [];
    return store;
  }

  async importLegacy(store) {
    if (!this.legacy || store.imported_from.includes(this.legacy)) return false;
    let names = [];
    try {
      names = (await fs.readdir(this.legacy)).filter((name) => LEGACY_FILE.test(name));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    const known = new Set(store.records.map((record) => record.id));
    const imported = [];
    for (const name of names) {
      try {
        const record = JSON.parse(await fs.readFile(path.join(this.legacy, name), "utf8"));
        if (record?.id && !known.has(record.id)) { imported.push(record); known.add(record.id); }
      } catch (error) {
        this.onWarning(`Skipped unreadable earlier run ${name}: ${error.message}`);
      }
    }
    imported.sort((a, b) => String(a.saved_at).localeCompare(String(b.saved_at)));
    store.records.push(...imported);
    store.imported_from.push(this.legacy);
    return true;
  }

  async write(store) {
    const { json, csv } = await this.paths();
    store.updated_at = new Date().toISOString();
    store.count = store.records.length;
    await replaceFile(json, JSON.stringify(store, null, 2));
    try {
      await replaceFile(csv, toCsv(store.records));
    } catch (error) {
      this.onWarning(`Saved to ${STORE_FILE}, but ${CSV_FILE} could not be updated (${error.code || error.message}). ` +
        "It is probably open in Excel; close it and the next save rewrites the whole overview.");
    }
  }

  current() {
    return this.exclusive(async () => {
      const store = await this.read();
      if (await this.importLegacy(store)) await this.write(store);
      return store;
    });
  }

  save(record) {
    return this.exclusive(async () => {
      const store = await this.read();
      await this.importLegacy(store);
      const index = store.records.findIndex((item) => item.id === record.id);
      if (index >= 0) store.records[index] = record; else store.records.push(record);
      await this.write(store);
      return record;
    });
  }

  async load(id) {
    const record = (await this.current()).records.find((item) => item.id === id);
    if (!record) throw new Error("Saved comparison not found.");
    return record;
  }

  async all() {
    return (await this.current()).records;
  }
}

module.exports = { ResultsStore, toCsv, scoreWinner, STORE_FILE, CSV_FILE };
