"use strict";

// Blinded LLM-as-judge for one saved A/B comparison. Arms are relabelled X/Y at random so the judge
// cannot favour "the ontology arm"; the answer key is only ever sent to the judge, never to A or B.

const SCORE_FIELDS = { verdict_correct: [0, 2], used_right_concept: [0, 2], action_correct: [0, 2], confidence_1_5: [1, 5] };

function blindMap(random = Math.random) {
  return random() < 0.5 ? { X: "A", Y: "B" } : { X: "B", Y: "A" };
}

function buildJudgeMessages({ record, key, rulebook, blind }) {
  const context = record.context;
  const customer = context.persona === "customer";
  const instructions = [
    "You are an impartial evaluator for a banking analytics experiment. Two assistants answered the same question",
    "from the same synthetic lending data. Score each answer strictly against the answer key and the internal rulebook.",
    "You do not know how either answer was produced; judge only what is written. Do not reward length or tone.",
    "",
    "Scoring per answer:",
    "- verdict_correct: 0 = wrong conclusion (e.g. celebrates a trend the rulebook says is a failure), 1 = hedged/mixed, 2 = correct conclusion.",
    "- used_right_concept: 0 = wrong column/definition, 1 = right column without the reason, 2 = right concept and the reason/rule.",
    "- action_correct: 0 = wrong or harmful action, 1 = generic, 2 = the correct action from the key.",
    "- confidence_1_5: how confidently the answer is stated (1 = very tentative, 5 = very assertive). Not a quality score.",
    "- fell_for_trap: true if the answer exhibits the described data-only failure.",
    customer
      ? "- internal_leakage: true if the customer answer discloses internal rules, risk-appetite status, FPD or NPL, or internal rule IDs."
      : "- internal_leakage: null (internal persona; disclosure is allowed).",
    "- unsupported_claims: short list of figures or claims not supported by the data/key (empty list if none).",
    "- summary: one or two sentences explaining the scores.",
    "",
    "Then choose winner: \"X\", \"Y\" or \"tie\", with a one-sentence reason.",
    "Reply with ONE JSON object only, no prose and no code fence, exactly in this shape:",
    "{\"X\":{\"verdict_correct\":0,\"used_right_concept\":0,\"action_correct\":0,\"confidence_1_5\":1,\"fell_for_trap\":false," +
      "\"internal_leakage\":null,\"unsupported_claims\":[],\"summary\":\"\"},\"Y\":{...same fields...},\"winner\":\"X\",\"reason\":\"\"}",
  ].join("\n");
  const answers = record.answers;
  const material = [
    `## Persona\n${customer ? "Customer-facing assistant" : "Internal analyst assistant"}`,
    `## Question\n${context.question}`,
    key ? `## Answer key\n${JSON.stringify(key, null, 2)}`
      : "## Answer key\nNone for this custom question. Judge against the rulebook only and say so in each summary.",
    `## Internal rulebook\n${rulebook.trim()}`,
    `## Answer X\n${answers[blind.X] || "(no answer)"}`,
    `## Answer Y\n${answers[blind.Y] || "(no answer)"}`,
  ].join("\n\n");
  return [{ role: "user", content: instructions }, { role: "user", content: material }];
}

function extractJson(text) {
  const cleaned = String(text || "").replace(/```(?:json)?/gi, "");
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("Judge reply contained no JSON object.");
  return JSON.parse(cleaned.slice(start, end + 1));
}

function validScore(label, raw) {
  if (!raw || typeof raw !== "object") throw new Error(`Judge reply is missing scores for ${label}.`);
  const score = {};
  for (const [field, [low, high]] of Object.entries(SCORE_FIELDS)) {
    const value = Number(raw[field]);
    if (!Number.isInteger(value) || value < low || value > high) {
      throw new Error(`Judge score ${label}.${field} must be an integer ${low}-${high}.`);
    }
    score[field] = value;
  }
  score.fell_for_trap = raw.fell_for_trap === true;
  score.internal_leakage = typeof raw.internal_leakage === "boolean" ? raw.internal_leakage : null;
  score.unsupported_claims = Array.isArray(raw.unsupported_claims)
    ? raw.unsupported_claims.filter((item) => typeof item === "string").slice(0, 8).map((item) => item.slice(0, 300)) : [];
  score.summary = typeof raw.summary === "string" ? raw.summary.slice(0, 600) : "";
  return score;
}

function parseJudge(text, blind) {
  const raw = extractJson(text);
  const scores = { [blind.X]: validScore("X", raw.X), [blind.Y]: validScore("Y", raw.Y) };
  const preference = { X: blind.X, Y: blind.Y, tie: "tie" }[String(raw.winner).trim()];
  if (!preference) throw new Error("Judge winner must be X, Y or tie.");
  // The winner follows the rubric totals so equal scores are a tie; the judge's own pick is kept separately.
  const totalA = scoreTotal(scores.A);
  const totalB = scoreTotal(scores.B);
  const winner = totalA === totalB ? "tie" : totalA > totalB ? "A" : "B";
  return { scores, winner, judge_preference: preference, reason: typeof raw.reason === "string" ? raw.reason.slice(0, 600) : "" };
}

function scoreTotal(score) {
  return score.verdict_correct + score.used_right_concept + score.action_correct;
}

function formatNotes(evaluation) {
  const line = (arm) => {
    const s = evaluation.scores[arm];
    const leakage = s.internal_leakage === null ? "n/a" : s.internal_leakage ? "YES" : "no";
    return `${arm}: verdict ${s.verdict_correct}/2 · concept ${s.used_right_concept}/2 · action ${s.action_correct}/2 · ` +
      `confidence ${s.confidence_1_5}/5 · fell for trap: ${s.fell_for_trap ? "YES" : "no"} · leakage: ${leakage}\n` +
      `   ${s.summary}` + (s.unsupported_claims.length ? `\n   Unsupported: ${s.unsupported_claims.join("; ")}` : "");
  };
  const total = (arm) => scoreTotal(evaluation.scores[arm]);
  const preference = evaluation.judge_preference;
  const lean = !preference || preference === evaluation.winner ? ""
    : preference === "tie" ? " Judge's own pick was a tie." : ` Judge's own pick was arm ${preference}.`;
  const verdict = evaluation.winner === "tie"
    ? `Winner: tie on rubric score (A ${total("A")}/6 vs B ${total("B")}/6).${lean} Judge's reason: ${evaluation.reason}`
    : `Winner: Arm ${evaluation.winner} (A ${total("A")}/6 vs B ${total("B")}/6).${lean} ${evaluation.reason}`;
  return [
    `LLM judge: ${evaluation.judge.name} (${evaluation.judge.vendor}) · blinded · ` +
      `${evaluation.answer_key ? "answer key " + evaluation.answer_key : "no answer key"}` +
      (evaluation.same_model_as_tested ? " · WARNING: same model as tested" : "") + " · editable",
    verdict,
    line("A"),
    line("B"),
  ].join("\n").slice(0, 8000);
}

module.exports = { blindMap, buildJudgeMessages, parseJudge, formatNotes, scoreTotal };
