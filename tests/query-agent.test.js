"use strict";

const assert = require("node:assert/strict");
const { Experiment } = require("../experiment-core");
const { runQueryAgent } = require("../query-agent");
const { parseAction, citations, QueryRuntime } = require("../query-runtime");

async function run(root, storage, input) {
  const checks = [];
  const check = async (name, action) => { await action(); checks.push(name); console.log(`PASS ${name}`); };
  const experiment = new Experiment(root, storage);
  const schema = { schema: [{ table: "example", ddl: 'CREATE TABLE "example" ("month" TEXT)', rows: 1 }] };
  const params = { ...input, mode: "query" };
  let packet;
  await check("Query contexts carry schema, not raw data or preloaded ontology", async () => {
    packet = await experiment.prepare(params, schema);
    assert(!packet.arms.A.prompt.includes("2025-10,AT"));
    assert(!packet.arms.B.prompt.includes("GRLO-RA-07"));
    assert(!packet.arms.B.prompt.includes("TimeToBindingOffer"));
    assert(packet.arms.B.prompt.includes("ontology_search"));
    assert(!packet.arms.A.prompt.includes("ontology_search"));
    assert.equal(packet.arms.A.files[0].delivery, "sql-tool");
    assert.equal(packet.arms.B.files.at(-1).delivery, "ontology-tool");
    await assert.rejects(experiment.prepare({ ...params, ontology: "both" }, schema));
    await assert.rejects(experiment.prepare({ ...params, mode: "other" }, schema));
  });
  const record = experiment.startConversation(packet.id, { id: "mock" });
  const events = [];
  const token = { isCancellationRequested: false };
  const respond = (actions, seen = []) => async (messages) => {
    seen.push(messages);
    assert(actions.length, "Unexpected extra model request");
    return { text: JSON.stringify(actions.shift()), tokens: 10 };
  };
  const emit = (stage, status, detail) => events.push({ stage, status, detail });
  const toolCalls = [];
  const tool = async (action) => {
    toolCalls.push(action);
    if (action.action === "ontology_search") return { matches: [{ id: "grlo:TimeToBindingOffer" }] };
    if (action.action === "ontology_read") return { subjects: [{ id: "grlo:TimeToBindingOffer",
      ttl: 'grlo:TimeToBindingOffer grlo:physicalColumn "time_to_binding_offer_days" .',
      relationships: [] }] };
    return { rows: [[11.3]], columns: ["days"], row_count: 1, elapsed_ms: 0.1, query_plan: [] };
  };
  await check("B performs observed lookup, read, SQL and final answer with citations", async () => {
    const result = await runQueryAgent({ arm: "B", record, emit, tool, token,
      request: respond([
        { action: "ontology_search", terms: ["binding"] },
        { action: "ontology_read", ids: ["grlo:TimeToBindingOffer"] },
        { action: "query", sql: "SELECT time_to_binding_offer_days FROM fact_lending_monthly",
          ontology_ids: ["grlo:TimeToBindingOffer"] },
        { action: "answer", answer: "11.3 days", ontology_ids: ["grlo:TimeToBindingOffer"] },
      ]) });
    assert.equal(result.answer, "11.3 days");
    assert.equal(result.detail.input_tokens, 40);
    assert(events.some((event) => event.stage === "ontology_read" && event.status === "complete"));
    assert(events.some((event) => event.stage === "query" && event.detail.result?.rows[0][0] === 11.3));
    experiment.completeTurn("B", result.answer, undefined, result.detail);
  });
  await check("A cannot use ontology tools or cite unread subjects", async () => {
    const before = toolCalls.length;
    await assert.rejects(runQueryAgent({ arm: "A", record, emit, tool, token,
      request: respond([
        { action: "ontology_read", ids: ["grlo:TimeToBindingOffer"] },
        { action: "query", sql: "SELECT 1", ontology_ids: ["grlo:TimeToBindingOffer"] },
        { action: "answer", answer: "Unsupported answer", ontology_ids: [], abstain: false },
      ]) }), /3 action errors/);
    assert.equal(toolCalls.length, before);
    assert.deepEqual(record.retrieved_subjects.A, []);
  });
  await check("B follow-up preserves its evidence and does not receive A history", async () => {
    const seen = [];
    const result = await runQueryAgent({ arm: "B", record, followup: "B-only follow-up",
      emit, tool, token, request: respond([
        { action: "query", sql: "SELECT 11.3", ontology_ids: ["grlo:TimeToBindingOffer"] },
        { action: "answer", answer: "Follow-up", ontology_ids: ["grlo:TimeToBindingOffer"] },
      ], seen) });
    assert.equal(result.answer, "Follow-up");
    assert(seen[0].some((item) => item.content === "B-only follow-up"));
    assert(!JSON.stringify(seen).includes("Unsupported answer"));
    assert(!JSON.stringify(record.agent_messages.A).includes("B-only follow-up"));
    assert.equal(record.answers.B, "11.3 days");
  });
  await check("Tool failures are visible and recoverable, never empty successful evidence", async () => {
    const fresh = experiment.startConversation(packet.id, { id: "mock" });
    let failed = false;
    const result = await runQueryAgent({ arm: "A", record: fresh, emit, token,
      tool: async (action) => { if (!failed) { failed = true; throw new Error("SQL denied"); } return tool(action); },
      request: respond([
        { action: "query", sql: "SELECT bad", ontology_ids: [] },
        { action: "query", sql: "SELECT 11.3", ontology_ids: [] },
        { action: "answer", answer: "Recovered", ontology_ids: [] },
      ]) });
    assert.equal(result.answer, "Recovered");
    assert(events.some((event) => event.status === "failed" && event.detail.error === "SQL denied"));
    assert(JSON.stringify(fresh.agent_messages.A).includes("HOST ACTION ERROR"));
  });
  await check("Abstention, malformed responses, unread citations and cancellation are explicit", async () => {
    const fresh = experiment.startConversation(packet.id, { id: "mock" });
    const result = await runQueryAgent({ arm: "A", record: fresh, emit, tool, token,
      request: respond([{ action: "answer", answer: "No applicable evidence", ontology_ids: [], abstain: true }]) });
    assert.equal(result.detail.abstain, true);
    assert.throws(() => parseAction("not JSON"), /one JSON/);
    assert.equal(parseAction('```json\n{"action":"query"}\n```').action, "query");
    assert.throws(() => citations(["grlo:NotRead"], new Set()), /actually read/);
    await assert.rejects(runQueryAgent({ arm: "A", record: fresh, emit, tool,
      token: { isCancellationRequested: true }, request: respond([]) }), /cancelled/);
    const runtime = new QueryRuntime(root, "unused");
    await assert.rejects(runtime.call({ action: "describe" }, { isCancellationRequested: true }), /cancelled/);
  });
  await check("SQL and model action budgets are enforced without extra tool execution", async () => {
    let queries = 0;
    const fresh = experiment.startConversation(packet.id, { id: "mock" });
    const actions = Array.from({ length: 7 }, () => ({ action: "query", sql: "SELECT 1", ontology_ids: [] }));
    actions.push({ action: "answer", answer: "Within the six executed queries", ontology_ids: [] });
    await runQueryAgent({ arm: "A", record: fresh, emit, token, request: respond(actions),
      tool: async (action) => { queries++; return tool(action); } });
    assert.equal(queries, 6);
    let searches = 0;
    await assert.rejects(runQueryAgent({ arm: "B", record: fresh, emit, token,
      request: respond(Array.from({ length: 16 }, () => ({ action: "ontology_search", terms: ["metric"] }))),
      tool: async (action) => { searches++; return tool(action); } }), /16-action limit/);
    assert.equal(searches, 16);
  });
  return checks;
}

module.exports = { run };
