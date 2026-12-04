"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { Experiment } = require("../experiment-core");
const { toCsv } = require("../results-store");

async function run() {
  const storage = await fs.mkdtemp(path.join(os.tmpdir(), "ontology-studio-test-"));
  const root = path.resolve(__dirname, "..");
  const results = [];
  const check = async (name, action) => {
    await action();
    results.push(name);
    console.log(`PASS ${name}`);
  };
  try {
    const experiment = new Experiment(root, storage);
    const metadata = await experiment.metadata();
    const input = { question_id: "Q1", question: metadata.questions[0].question,
      persona: "internal", ontology: "ttl" };
    let packet;
    await check("Ten shared questions without instructor trap labels, each with a judge key", async () => {
      assert.equal(metadata.questions.length, 10);
      assert.equal(metadata.questions[0].trap, undefined);
      const key = JSON.parse(await fs.readFile(path.join(root, "answer-key.json"), "utf8"));
      for (const question of metadata.questions) assert(key.questions[question.id], `answer key for ${question.id}`);
    });
    await check("Identical data/system, ontology only in B", async () => {
      packet = await experiment.prepare(input);
      assert.equal(packet.arms.A.system, packet.arms.B.system);
      assert.equal(packet.arms.A.files.length, 4);
      assert.equal(packet.arms.B.files.length, 5);
      assert.deepEqual(packet.arms.A.files, packet.arms.B.files.slice(0, 4));
      assert(!packet.arms.A.prompt.includes("## Ontology"));
      assert(packet.arms.B.prompt.includes("## Ontology"));
      assert(!packet.arms.A.prompt.includes("GRLO-RA-07"));
      for (const arm of ["A", "B"]) {
        assert(!packet.arms[arm].prompt.includes("README"));
        assert(!packet.arms[arm].prompt.includes("Data only (expected)"));
        assert.match(packet.arms[arm].prompt_sha256, /^[a-f0-9]{64}$/);
      }
    });
    await check("All formats and customer persona wired", async () => {
      for (const ontology of ["md", "ttl", "both"]) {
        const result = await experiment.prepare({ ...input, persona: "customer", ontology });
        assert.equal(result.arms.B.files.length, ontology === "both" ? 6 : 5);
        assert(result.arms.A.system.includes("virtual lending assistant"));
      }
    });
    await check("Invalid formats, personas, and questions fail explicitly", async () => {
      await assert.rejects(experiment.prepare({ ...input, ontology: "invalid" }));
      await assert.rejects(experiment.prepare({ ...input, persona: "__proto__" }));
      await assert.rejects(experiment.prepare({ ...input, question: "" }));
      await assert.rejects(experiment.prepare({ ...input, question_id: "../README" }));
    });
    await check("Missing data is not silently substituted", async () => {
      const missing = new Experiment(storage, storage);
      await assert.rejects(missing.prepare(input));
    });
    await check("Answer key is judge-only: no arm prompt in any format or persona contains it", async () => {
      const key = JSON.parse(await fs.readFile(path.join(root, "answer-key.json"), "utf8"));
      const markers = Object.values(key.questions).map((item) => item.data_only_failure.slice(0, 40));
      for (const question of metadata.questions) {
        for (const ontology of ["md", "ttl", "both"]) {
          const result = await experiment.prepare({ question_id: question.id, question: question.question,
            persona: question.persona, ontology });
          for (const arm of ["A", "B"]) {
            const text = result.arms[arm].copy_prompt;
            assert(!text.includes("answer-key") && !text.includes("data_only_failure"));
            for (const marker of markers) assert(!text.includes(marker));
          }
        }
      }
    });
    await check("TTL index finds named concepts, plurals and codes without false short matches", async () => {
      const { indexTurtle, mentionedSubjects } = require("../ontology-index");
      const index = indexTurtle(await fs.readFile(path.join(root, "ontology.ttl"), "utf8"));
      assert(index.size > 30 && !index.has("grlo:Metric") && !index.has("grlo:precedes"));
      const ids = (text) => mentionedSubjects(index, text).map((item) => item.id);
      assert.deepEqual(ids("Binding offers take about 11 days."), ["grlo:BindingOffer"]);
      assert(ids("FPD is red; see GRLO-RA-07.").includes("grlo:FirstPaymentDefaultRate"));
      assert(ids("FPD is red; see GRLO-RA-07.").includes("grlo:RA07_GrowthThroughRiskDrift"));
      assert.deepEqual(ids("we look at the data and pl c2 cz"), []);
      assert.equal(index.get("grlo:BindingOffer").relationships.some((link) => link.target === "grlo:Disbursed"), true);
      assert.deepEqual(mentionedSubjects(index, ""), []);
    });
    await check("Judge parser unblinds, validates ranges, and rejects prose", async () => {
      const { blindMap, parseJudge, formatNotes } = require("../judge");
      assert.deepEqual(blindMap(() => 0), { X: "A", Y: "B" });
      assert.deepEqual(blindMap(() => 0.9), { X: "B", Y: "A" });
      const score = { verdict_correct: 2, used_right_concept: 1, action_correct: 0, confidence_1_5: 3, summary: "ok" };
      const parsed = parseJudge(JSON.stringify({ X: { ...score, verdict_correct: 0 }, Y: score, winner: "Y", reason: "r" }),
        { X: "B", Y: "A" });
      assert.equal(parsed.winner, "A");
      assert.equal(parsed.scores.A.verdict_correct, 2);
      assert.throws(() => parseJudge("no json here", { X: "A", Y: "B" }), /no JSON/);
      assert.throws(() => parseJudge(JSON.stringify({ X: { ...score, verdict_correct: 3 }, Y: score, winner: "X" }),
        { X: "A", Y: "B" }), /0-2/);
      assert.throws(() => parseJudge(JSON.stringify({ X: score, Y: score, winner: "A" }), { X: "A", Y: "B" }), /winner/);
      const notes = formatNotes({ ...parsed, judge: { name: "J", vendor: "v" }, answer_key: "Q5", same_model_as_tested: true });
      assert(notes.includes("Winner: Arm A") && notes.includes("same model as tested"));
      const tied = parseJudge(JSON.stringify({ X: score, Y: score, winner: "Y", reason: "Y spotted the divergence." }),
        { X: "A", Y: "B" });
      assert.equal(tied.winner, "tie");
      assert.equal(tied.judge_preference, "B");
      const tiedNotes = formatNotes({ ...tied, judge: { name: "J", vendor: "v" }, answer_key: "Q1" });
      assert(tiedNotes.includes("Winner: tie on rubric score (A 3/6 vs B 3/6). Judge's own pick was arm B."));
      const overruled = parseJudge(JSON.stringify({ X: score, Y: { ...score, action_correct: 2 }, winner: "X", reason: "r" }),
        { X: "A", Y: "B" });
      assert.equal(overruled.winner, "B");
      const { scoreWinner } = require("../results-store");
      assert.equal(scoreWinner({ winner: "B", scores: tied.scores }), "tie");
      assert.equal(scoreWinner(undefined), undefined);
    });
    packet = await experiment.prepare(input);
    const model = { id: "test-model", name: "Test fixture", vendor: "test",
      family: "test", version: "1", maxInputTokens: 64000 };
    await check("Follow-up histories are isolated from the other arm", async () => {
      experiment.startConversation(packet.id, model);
      experiment.completeTurn("A", "A initial answer", undefined, {});
      experiment.completeTurn("B", "B initial answer", undefined, {});
      experiment.completeTurn("A", "A follow-up answer", "A-only follow-up", {});
      const a = experiment.messages("A", "Next A question");
      const b = experiment.messages("B", "Next B question");
      assert(a.some((item) => item.content === "A-only follow-up"));
      assert(!b.some((item) => item.content.includes("A-only")));
      assert(!b.some((item) => item.content === "A initial answer"));
      assert(!a.some((item) => item.content === "B initial answer"));
    });
    await check("Initial answers remain distinct from follow-up results", async () => {
      assert.equal(experiment.conversation.answers.A, "A initial answer");
      assert.equal(experiment.conversation.transcripts.A.length, 3);
      assert.equal(experiment.conversation.transcripts.B.length, 1);
    });
    await check("Live record retains provenance when saving notes", async () => {
      const record = await experiment.save({ packet_id: packet.id, model: model.id,
        answers: { A: "A initial answer", B: "B initial answer" }, notes: "Reviewed" });
      assert.equal(record.source, "vscode-lm");
      assert.equal(record.notes, "Reviewed");
      assert.equal(record.transcripts.A.length, 3);
      const loaded = await experiment.load(record.id);
      assert.equal(loaded.model_metadata.vendor, "test");
    });
    await check("Edited answers are recorded as manual, not model output", async () => {
      const record = await experiment.save({ packet_id: packet.id, model: model.id,
        answers: { A: "Edited answer", B: "B initial answer" } });
      assert.equal(record.source, "manual");
    });
    await check("Empty/oversized answers and unsafe record paths rejected", async () => {
      await assert.rejects(experiment.save({ packet_id: packet.id, model: model.id, answers: {} }));
      await assert.rejects(experiment.save({ packet_id: packet.id, model: model.id,
        answers: { A: "x".repeat(200001) } }));
      await assert.rejects(experiment.load("../ontology.md"));
    });
    await check("Saved history persists and exposes only summary metadata", async () => {
      const history = await new Experiment(root, storage).history();
      assert.equal(history.length, 2);
      assert.equal(history[0].context, undefined);
    });
    await check("All runs consolidate in one comparisons.json plus an Excel-safe overview CSV", async () => {
      const names = await fs.readdir(storage);
      assert.deepEqual(names.filter((name) => /^[a-f0-9]{32}\.json$/.test(name)), []);
      const store = JSON.parse(await fs.readFile(path.join(storage, "comparisons.json"), "utf8"));
      assert.equal(store.records.length, 2);
      assert.equal(store.count, 2);
      const csv = await fs.readFile(path.join(storage, "comparisons.csv"), "utf8");
      assert(csv.startsWith("\uFEFFrun_id,saved_at,question_id"));
      assert(csv.includes(store.records[0].id) && csv.includes(store.records[1].id));
      const formula = toCsv([{ id: "x", answers: { A: "- **Trend** \"quoted\"", B: "=1+1" } }]);
      assert(formula.includes('"\'- **Trend** ""quoted"""') && formula.includes('"\'=1+1"'));
    });
    await check("Earlier per-run files are imported once, never duplicated or deleted", async () => {
      const legacy = path.join(storage, "legacy-runs");
      const target = path.join(storage, "migrated");
      await fs.mkdir(legacy);
      const old = { id: "a".repeat(32), saved_at: "2026-11-06T10:00:00Z", source: "vscode-lm", model: "m",
        context: { question: "Old run" }, answers: { A: "a", B: "b" } };
      await fs.writeFile(path.join(legacy, `${old.id}.json`), JSON.stringify(old));
      await fs.writeFile(path.join(legacy, "not-a-run.json"), "{}");
      assert.equal((await new Experiment(root, target, { legacy }).history())[0].question, "Old run");
      assert.equal((await new Experiment(root, target, { legacy }).history()).length, 1);
      assert.equal((await new Experiment(root, target, { legacy }).load(old.id)).answers.B, "b");
      await fs.access(path.join(legacy, `${old.id}.json`));
    });
    await check("A locked CSV warns but never loses the saved run", async () => {
      const locked = path.join(storage, "locked");
      await fs.mkdir(path.join(locked, "comparisons.csv"), { recursive: true });
      const warnings = [];
      const target = new Experiment(root, locked, { onWarning: (message) => warnings.push(message) });
      const record = { id: "b".repeat(32), saved_at: new Date().toISOString(), context: { question: "q" } };
      await target.persist(record);
      assert.equal((await target.load(record.id)).id, record.id);
      assert(warnings.some((message) => /comparisons\.csv could not be updated/.test(message)));
    });
    await check("A corrupt comparisons.json is reported and never overwritten", async () => {
      const corrupt = path.join(storage, "corrupt");
      await fs.mkdir(corrupt);
      await fs.writeFile(path.join(corrupt, "comparisons.json"), "{ broken");
      await assert.rejects(new Experiment(root, corrupt).persist({ id: "c".repeat(32), saved_at: "x" }),
        /was not overwritten/);
      assert.equal(await fs.readFile(path.join(corrupt, "comparisons.json"), "utf8"), "{ broken");
    });
    await check("Preparing a new comparison clears the active conversation", async () => {
      await experiment.prepare({ ...input, question: "A new question" });
      assert.equal(experiment.conversation, null);
    });
    const hostChecks = await require("./host.test").run(root, storage, input);
    results.push(...hostChecks);
    results.push(...await require("./query-agent.test").run(root, storage, input));
    return results;
  } finally {
    await fs.rm(storage, { recursive: true, force: true });
  }
}

if (require.main === module) {
  run().catch((error) => { console.error(error); process.exitCode = 1; });
}
module.exports = { run };
