"use strict";

const $ = (id) => document.getElementById(id);
const state = { config: null, packet: null, record: null, questionId: "Q1", lastQuestion: null,
  busy: false, archived: false, models: [], dirty: false, liveChat: false, liveRunning: false,
  chatReady: { A: false, B: false } };
const vscodeBridge = typeof acquireVsCodeApi === "function" ? acquireVsCodeApi() : null;
const pending = new Map();
let requestId = 0;

function notice(message, kind = "") {
  $("notice").textContent = message;
  $("notice").className = `notice ${kind}`;
}

async function api(path, payload) {
  if (!vscodeBridge) throw new Error("Open this dashboard with the Ontology Studio VS Code extension, not as a standalone HTML page.");
  const id = String(++requestId);
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    vscodeBridge.postMessage({ id, path, payload });
  });
}

async function action(operation) {
  if (state.busy) return;
  state.busy = true;
  controls();
  try { await operation(); }
  catch (error) { console.error(error); notice(error.message, "error"); }
  finally { state.busy = false; controls(); }
}

function controls() {
  const prepared = Boolean(state.packet);
  const editable = prepared && !state.archived;
  $("prepare").disabled = state.busy || !state.config;
  $("connect").disabled = state.busy || !state.config?.live_enabled;
  $("model").disabled = state.busy || !state.models.length;
  $("run").disabled = state.busy || !editable || !state.models.length || !$("consent").checked;
  $("save").disabled = state.busy || !editable;
  $("export").disabled = state.busy || !state.record;
  $("question").disabled = state.busy;
  $("persona").disabled = state.busy;
  $("mode").disabled = state.busy;
  $("ontology").disabled = state.busy || $("mode").value === "query";
  $("consent").disabled = state.busy;
  $("notes").disabled = state.busy || state.archived;
  $("model-label").disabled = state.busy || state.archived;
  $("judge-model").disabled = state.busy || !state.models.length;
  $("auto-judge").disabled = state.busy;
  $("judge").disabled = state.busy || !state.record?.answers?.A || !state.record?.answers?.B ||
    !state.models.length || !$("judge-model").value || !$("consent").checked;
  $("cancel").hidden = !state.liveRunning;
  $("cancel").disabled = !state.liveRunning;
  for (const arm of ["A", "B"]) {
    $(`answer-${arm}`).disabled = state.busy || !editable;
    $(`answer-${arm}`).readOnly = state.liveChat || state.packet?.mode === "query";
    const followup = editable && state.liveChat && state.models.length &&
      $("consent").checked && state.chatReady[arm];
    $(`followup-${arm}`).disabled = state.busy || !followup;
    document.querySelector(`[data-followup="${arm}"]`).disabled = state.busy || !followup;
    const manual = state.packet?.mode !== "query";
    document.querySelector(`[data-copy="${arm}"]`).disabled = state.busy || !prepared || !manual;
    document.querySelector(`[data-download="${arm}"]`).disabled = state.busy || !prepared || !manual;
    document.querySelector(`[data-import="${arm}"]`).disabled = state.busy || !editable || !manual;
    document.querySelector(`[data-import-button="${arm}"]`).disabled = state.busy || !editable || !manual;
  }
  $("question-select").disabled = state.busy;
  $("reset-question").disabled = state.busy;
}

function hasUnsavedAnswers() {
  return state.dirty && ["A", "B"].some((arm) => $(`answer-${arm}`).value.trim());
}

function renderPacket(packet) {
  const format = { ttl: "Turtle ontology", md: "Markdown rulebook", both: "Markdown + Turtle ontology" }[packet.ontology];
  $("heading-B").textContent = `Data + ${format}`;
  $("subtitle-B").textContent = packet.mode === "query" ? "SQL results + retrieved RDF evidence"
    : "Same data, with the selected business semantics";
  for (const arm of ["A", "B"]) {
    const context = packet.arms[arm];
    $(`context-${arm}`).textContent = context.files.map((file) =>
      `${file.name} | ${file.delivery || "inline"} | ${file.bytes.toLocaleString()} bytes | SHA-256 ${file.sha256}`).join("\n")
      + "\n\n" + context.copy_prompt;
    $(`size-${arm}`).textContent = `(${context.copy_prompt.length.toLocaleString()} characters)`;
  }
  window.evidenceFlow.configure(packet);
}

function modeHelp() {
  const query = $("mode").value === "query";
  if (query) $("ontology").value = "ttl";
  $("mode-badge").textContent = query ? "LIVE SQL + RDF A/B" : "FULL-CONTEXT A/B";
  $("mode-help").textContent = query
    ? "Real query mode: model-generated read-only SQL over the CSV tables, plus RDF search/read tools for B. Turtle only, to keep retrieval conditions consistent. Python + rdflib required. More model calls/quota than full context."
    : "Full context sends all four CSVs to each arm. Turtle is the graph ontology; Markdown is its prose rulebook. Format choices are separate test conditions.";
}

function invalidate() {
  state.packet = null;
  state.record = null;
  state.archived = false;
  state.liveChat = false;
  state.chatReady = { A: false, B: false };
  window.evidenceFlow.reset();
  window.evidenceFlow.configure({ question: $("question").value, mode: $("mode").value });
  for (const arm of ["A", "B"]) {
    $(`context-${arm}`).textContent = "Inputs changed. Prepare a new context.";
    $(`size-${arm}`).textContent = "";
    if ($(`answer-${arm}`).value) $(`source-${arm}`).textContent = "PREVIOUS INPUTS";
  }
  notice("Inputs changed. Prepare again before copying or recording a comparison.");
  controls();
}

function showQuestionId(id) {
  const known = state.config?.questions.some((question) => question.id === id);
  $("question-select").value = known ? id : "custom";
  $("question-tag").textContent = known ? id : "CUSTOM";
  const reset = state.lastQuestion && id !== state.lastQuestion.id;
  $("reset-question").hidden = !reset;
  if (reset) $("reset-question").textContent = `Reset to ${state.lastQuestion.id}`;
}

// question === null starts a blank custom question.
function chooseQuestion(question) {
  if (hasUnsavedAnswers() && !confirm("Discard unsaved answers and choose another question?")) {
    showQuestionId(state.questionId);
    return;
  }
  state.questionId = question ? question.id : "custom";
  if (question) state.lastQuestion = question;
  $("question").value = question ? question.question : "";
  if (question) $("persona").value = question.persona;
  for (const arm of ["A", "B"]) {
    $(`answer-${arm}`).value = "";
    $(`source-${arm}`).textContent = "NOT RUN";
    $(`chat-${arm}`).replaceChildren();
    $(`followup-${arm}`).value = "";
  }
  $("notes").value = "";
  state.notesRecord = null;
  notesSource(null);
  state.dirty = false;
  invalidate();
  showQuestionId(state.questionId);
  if (!question) $("question").focus();
}

function chatMessage(arm, role, content, id) {
  const element = document.createElement("div");
  element.className = `chat-message ${role}`;
  if (id) element.id = id;
  const label = document.createElement("strong");
  label.textContent = role === "user" ? "YOU" : `MODEL / ARM ${arm}`;
  const body = document.createElement("span");
  body.textContent = content;
  element.append(label, body);
  $(`chat-${arm}`).append(element);
  return body;
}

function notesSource(record, edited = false) {
  const evaluation = record?.evaluation;
  $("notes-source").className = `notes-source ${evaluation ? "judge" : ""}`;
  $("notes-source").textContent = !evaluation ? (edited ? "MANUAL · UNSAVED" : "")
    : `LLM JUDGE · ${evaluation.judge.name} · WINNER ${evaluation.winner === "tie" ? "TIE" : "ARM " + evaluation.winner}` +
      (edited ? " · EDITED, UNSAVED" : evaluation.edited_by_user ? " · EDITED BY YOU" : "");
}

function renderRecord(record) {
  state.record = record;
  state.packet = record.context;
  state.questionId = record.context.question_id;
  $("question").value = record.context.question;
  $("persona").value = record.context.persona;
  $("ontology").value = record.context.ontology;
  $("mode").value = record.context.mode || "context";
  modeHelp();
  $("model-label").value = record.model;
  $("notes").value = record.notes;
  notesSource(record);
  for (const arm of ["A", "B"]) {
    state.chatReady[arm] = Boolean(record.answers[arm]);
    $(`answer-${arm}`).value = record.answers[arm] || record.partial_answers?.[arm] || "";
    $(`source-${arm}`).textContent = record.errors?.[arm] ? "FAILED / PARTIAL"
      : record.answers[arm] ? (record.source === "vscode-lm" ? "MODEL ANSWER" : "MANUAL") : "NOT CAPTURED";
    $(`source-${arm}`).title = record.model_metadata?.name || record.model;
    $(`chat-${arm}`).replaceChildren();
    for (const message of (record.transcripts?.[arm] || []).slice(1)) {
      chatMessage(arm, message.role, message.content);
    }
  }
  showQuestionId(state.questionId);
  renderPacket(record.context);
  window.evidenceFlow.load(record.evidence_events);
  state.dirty = false;
  controls();
}

async function showStorage() {
  const storage = await api("/api/storage");
  $("storage-path").textContent = `All comparisons are saved in ${storage.json}. ` +
    "comparisons.csv beside it is a one-row-per-run overview for Excel, rewritten on every save.";
  const parts = storage.json.split(/[\\/]/);
  $("storage-short").textContent = parts.slice(-3, -1).join("\\");
  $("storage-short").title = parts.slice(0, -1).join("\\");
}

async function refreshHistory() {
  const history = await api("/api/history");
  $("history").replaceChildren();
  if (!history.length) { $("history").textContent = "No saved comparisons yet."; return; }
  for (const item of history) {
    const row = document.createElement("div");
    row.className = "history-row";
    const info = document.createElement("div");
    const title = document.createElement("strong");
    title.textContent = item.question;
    const detail = document.createElement("small");
    detail.textContent = `${item.model} / ${item.source} / ${new Date(item.saved_at).toLocaleString()}` +
      (item.winner ? ` / judge: ${item.winner === "tie" ? "tie" : "arm " + item.winner}` : "");
    info.append(title, detail);
    const button = document.createElement("button");
    button.textContent = "Open";
    button.addEventListener("click", () => action(async () => {
      if (hasUnsavedAnswers() && !confirm("Discard unsaved answers and open this saved comparison?")) return;
      const record = await api(`/api/result/${item.id}`);
      state.archived = true;
      state.liveChat = false;
      renderRecord(record);
      notice("Saved comparison opened read-only. Export it, or prepare a new comparison.");
    }));
    row.append(info, button);
    $("history").append(row);
  }
}

$("prepare").addEventListener("click", () => action(async () => {
  if (hasUnsavedAnswers() && !confirm("Preparing new context clears unsaved answers. Continue?")) return;
  const packet = await api("/api/prepare", {
    question_id: state.questionId, question: $("question").value,
    persona: $("persona").value, ontology: $("ontology").value, mode: $("mode").value,
  });
  state.packet = packet;
  state.record = null;
  state.archived = false;
  state.dirty = false;
  state.liveChat = false;
  state.chatReady = { A: false, B: false };
  window.evidenceFlow.reset();
  for (const arm of ["A", "B"]) {
    $(`answer-${arm}`).value = "";
    $(`source-${arm}`).textContent = "READY";
    $(`chat-${arm}`).replaceChildren();
  }
  $("notes").value = "";
  state.notesRecord = null;
  notesSource(null);
  renderPacket(packet);
  notice("Comparison prepared. Tick provider approval in the left pane, then click Run A/B.", "success");
  const runControls = document.querySelector(".live-controls");
  runControls.scrollIntoView({ behavior: "smooth", block: "center" });
  runControls.classList.add("attention");
  setTimeout(() => runControls.classList.remove("attention"), 2400);
  $("consent").focus({ preventScroll: true });
}));

$("question").addEventListener("input", () => {
  state.questionId = "custom";
  showQuestionId("custom");
  invalidate();
});
$("question-select").addEventListener("change", () => {
  const value = $("question-select").value;
  chooseQuestion(state.config.questions.find((question) => question.id === value) || null);
});
$("reset-question").addEventListener("click", () => { if (state.lastQuestion) chooseQuestion(state.lastQuestion); });
for (const id of ["persona", "ontology"]) $(id).addEventListener("change", invalidate);
$("mode").addEventListener("change", () => { modeHelp(); invalidate(); });
$("consent").addEventListener("change", controls);
$("model").addEventListener("change", () => {
  $("model-label").value = $("model").value;
  state.liveChat = false;
  defaultJudge();
  controls();
});
$("presenter").addEventListener("click", () => {
  const presenting = document.body.classList.toggle("presenting");
  $("presenter").textContent = presenting ? "Exit presenter" : "Presenter view";
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    document.body.classList.remove("presenting");
    $("presenter").textContent = "Presenter view";
  }
});

for (const arm of ["A", "B"]) {
  $(`answer-${arm}`).addEventListener("input", () => {
    state.record = null; state.dirty = true;
    $(`source-${arm}`).textContent = "MANUAL";
    controls();
  });
  document.querySelector(`[data-copy="${arm}"]`).addEventListener("click", () => action(async () => {
    await api("/api/copy", { packet_id: state.packet.id, arm });
    notice(`Arm ${arm} copied. Paste into a fresh Copilot Chat; select the same model for both arms.`, "success");
  }));
  document.querySelector(`[data-download="${arm}"]`).addEventListener("click", () => action(async () => {
    const result = await api("/api/export", { packet_id: state.packet.id, arm });
    if (!result.cancelled) notice(`Prompt exported: ${result.saved}`, "success");
  }));
  document.querySelector(`[data-import="${arm}"]`).addEventListener("change", (event) => action(async () => {
    const file = event.target.files[0];
    if (!file) return;
    if (file.size > 200_000) throw new Error("Answer file must be at most 200000 bytes.");
    $(`answer-${arm}`).value = await file.text();
    $(`source-${arm}`).textContent = "MANUAL IMPORT";
    state.record = null; state.dirty = true;
    state.liveChat = false;
    event.target.value = "";
    notice(`Arm ${arm} answer imported. Enter the model label and save the comparison.`, "success");
  }));
  document.querySelector(`[data-import-button="${arm}"]`).addEventListener("click", () => {
    document.querySelector(`[data-import="${arm}"]`).click();
  });
  document.querySelector(`[data-followup="${arm}"]`).addEventListener("click", () => action(async () => {
    const question = $(`followup-${arm}`).value.trim();
    if (!question) throw new Error("Enter a follow-up question.");
    state.liveRunning = true;
    window.evidenceFlow.setBusy(true);
    controls();
    chatMessage(arm, "user", question);
    chatMessage(arm, "assistant", "", `stream-${arm}`);
    try {
      const record = await api("/api/followup", { packet_id: state.packet.id, arm, question,
        model: $("model").value, consent: $("consent").checked });
      renderRecord(record);
      $(`followup-${arm}`).value = "";
      notice(record.errors?.[arm] ? record.errors[arm] : `Arm ${arm} follow-up saved independently.`,
        record.errors?.[arm] ? "error" : "success");
      await refreshHistory();
    } finally { state.liveRunning = false; window.evidenceFlow.setBusy(false); controls(); }
  }));
}
$("notes").addEventListener("input", () => {
  if (state.record) state.notesRecord = state.record;
  notesSource(state.notesRecord, true);
  state.record = null; state.dirty = true; controls();
});
$("model-label").addEventListener("input", () => { state.record = null; state.dirty = true; controls(); });

$("save").addEventListener("click", () => action(async () => {
  const record = await api("/api/save", {
    packet_id: state.packet.id, model: $("model-label").value,
    answers: { A: $("answer-A").value, B: $("answer-B").value }, notes: $("notes").value,
  });
  renderRecord(record);
  notice("Comparison saved locally with raw answers, supplied contexts, and file hashes.", "success");
  await refreshHistory();
}));
$("export").addEventListener("click", () => action(async () => {
  const result = await api("/api/export", { record_id: state.record.id });
  if (!result.cancelled) notice(`Result exported: ${result.saved}`, "success");
}));
$("refresh-history").addEventListener("click", () => action(refreshHistory));
$("reveal-results").addEventListener("click", () => action(() => api("/api/reveal", {})));
$("reveal-results-side").addEventListener("click", () => action(() => api("/api/reveal", {})));
$("connect").addEventListener("click", () => action(async () => {
  notice("Discovering model providers exposed by this VS Code host. Consent may be requested...");
  const models = await api("/api/connect", {});
  if (!models.length) throw new Error("Copilot returned no available models.");
  renderModels(models);
  notice("Models discovered. Select an approved provider; its consent, entitlement, and quotas apply.", "success");
}));
$("run").addEventListener("click", () => action(async () => {
  if (hasUnsavedAnswers() && !confirm("Run live A/B instead of the unsaved manual answers?")) return;
  notice("Running separate VS Code model conversations. Your existing Chat thread is not used.");
  state.liveRunning = true;
  window.evidenceFlow.reset();
  window.evidenceFlow.setBusy(true);
  state.liveChat = false;
  for (const arm of ["A", "B"]) {
    $(`answer-${arm}`).value = "";
    $(`chat-${arm}`).replaceChildren();
    $(`source-${arm}`).textContent = "WAITING";
  }
  controls();
  try {
    const record = await api("/api/run", { packet_id: state.packet.id, model: $("model").value,
      consent: $("consent").checked });
    state.archived = false;
    state.liveChat = true;
    renderRecord(record);
    const errors = Object.entries(record.errors || {});
    notice(errors.length ? `Run saved with failures: ${errors.map(([arm, error]) => `${arm}: ${error}`).join("; ")}`
      : "Live comparison saved. Ask follow-ups independently in either arm.", errors.length ? "error" : "success");
    await refreshHistory();
    if (!errors.length && $("auto-judge").checked && $("judge-model").value) {
      try { await runJudge(); }
      catch (error) { notice(`Run saved, but the judge failed: ${error.message}`, "error"); }
    }
  } finally { state.liveRunning = false; window.evidenceFlow.setBusy(false); controls(); }
}));

async function runJudge() {
  const option = $("judge-model").selectedOptions[0];
  const same = judgeIsTestedModel();
  $("judge-status").className = "fineprint";
  $("judge-status").textContent = `Judging blinded answers with ${option.textContent}…` +
    (same ? " Warning: same model as tested; the record will say so." : "");
  state.liveRunning = true;
  controls();
  try {
    const record = await api("/api/judge", { record_id: state.record.id, judge_model: $("judge-model").value,
      consent: $("consent").checked });
    renderRecord(record);
    const evaluation = record.evaluation;
    $("judge-status").className = "fineprint success";
    $("judge-status").textContent = `Judge ${evaluation.judge.name}: winner ${evaluation.winner === "tie" ? "tie" : "arm " + evaluation.winner}. ` +
      "Scores were saved with the record; edit the notes and click Save comparison to record your corrections.";
    notice("LLM judge notes saved. Review and edit them if needed.", "success");
    await refreshHistory();
  } catch (error) {
    $("judge-status").className = "fineprint error";
    $("judge-status").textContent = `Judge failed: ${error.message}`;
    throw error;
  } finally { state.liveRunning = false; controls(); }
}

function judgeIsTestedModel() {
  const tested = state.models.find((model) => model.id === $("model").value);
  const judge = state.models.find((model) => model.id === $("judge-model").value);
  return Boolean(tested && judge && tested.model_id === judge.model_id);
}

function defaultJudge() {
  if (state.judgeChosen) return;
  const tested = state.models.find((model) => model.id === $("model").value);
  const others = state.models.filter((model) => !tested || model.model_id !== tested.model_id);
  const pick = others.find((model) => model.vendor === tested?.vendor) || others[0] || tested;
  if (pick) $("judge-model").value = pick.id;
}

$("judge").addEventListener("click", () => action(runJudge));
$("judge-model").addEventListener("change", () => {
  state.judgeChosen = true;
  $("judge-status").className = "fineprint";
  $("judge-status").textContent = judgeIsTestedModel()
    ? "Warning: the judge is the same model as the tested model. Self-evaluation bias is likely; the record will flag it."
    : "Judge differs from the tested model. Answers are blinded as X/Y; only the judge sees the answer key.";
  controls();
});

$("cancel").addEventListener("click", async () => {
  try { await api("/api/cancel", {}); notice("Cancellation requested; partial output will be recorded."); }
  catch (error) { notice(error.message, "error"); }
});

function renderModels(models) {
  state.models = models;
  $("model").replaceChildren();
  $("judge-model").replaceChildren();
  for (const model of models) {
    const option = document.createElement("option");
    option.value = model.id; option.textContent = model.name;
    $("model").append(option);
    $("judge-model").append(option.cloneNode(true));
  }
  $("model-label").value = $("model").value;
  state.liveChat = false;
  state.judgeChosen = false;
  defaultJudge();
  controls();
}

window.addEventListener("message", (event) => {
  const message = event.data;
  if (!message) return;
  if (message.kind === "response") {
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    if (message.error) request.reject(new Error(message.error)); else request.resolve(message.result);
  } else if (message.kind === "models") {
    renderModels(message.models);
  } else if (message.kind === "stream") {
    $(`source-${message.arm}`).textContent = "STREAMING";
    if (message.followup) {
      const body = document.querySelector(`#stream-${message.arm} span`);
      if (body) body.textContent += message.content;
    } else $(`answer-${message.arm}`).value += message.content;
  } else if (message.kind === "progress") {
    $(`source-${message.arm}`).title = `${message.input_tokens.toLocaleString()} input tokens`;
  } else if (message.kind === "evidence") {
    window.evidenceFlow.add(message.event);
    if (message.event.status === "running") {
      const status = { model: "MODEL WORKING", query: "RUNNING SQL",
        ontology_search: "SEARCHING ONTOLOGY", ontology_read: "READING ONTOLOGY" };
      $(`source-${message.event.arm}`).textContent = status[message.event.stage] || "WORKING";
    }
  } else if (message.kind === "arm-error") {
    $(`source-${message.arm}`).textContent = "FAILED";
    notice(`Arm ${message.arm}: ${message.error}`, "error");
  } else if (message.kind === "notice") {
    notice(message.message, message.level || "");
  }
});

window.addEventListener("beforeunload", (event) => {
  if (hasUnsavedAnswers()) { event.preventDefault(); event.returnValue = ""; }
});

// Single fixed-position tooltip for every .info icon, so text is never clipped by scrolling panels.
const tooltip = document.createElement("div");
tooltip.id = "tooltip";
tooltip.setAttribute("role", "tooltip");
tooltip.hidden = true;
document.body.append(tooltip);
function showTip(icon) {
  const text = icon.querySelector(".tip")?.textContent.trim();
  if (!text) return;
  tooltip.textContent = text;
  tooltip.hidden = false;
  icon.setAttribute("aria-describedby", "tooltip");
  const box = icon.getBoundingClientRect();
  const left = Math.min(Math.max(8, box.left + box.width / 2 - tooltip.offsetWidth / 2),
    window.innerWidth - tooltip.offsetWidth - 8);
  const below = box.bottom + 8;
  const top = below + tooltip.offsetHeight > window.innerHeight - 8 ? box.top - tooltip.offsetHeight - 8 : below;
  tooltip.style.left = `${left}px`;
  tooltip.style.top = `${Math.max(8, top)}px`;
}
function hideTip(icon) {
  tooltip.hidden = true;
  icon?.removeAttribute("aria-describedby");
}
document.addEventListener("mouseover", (event) => { const icon = event.target.closest?.(".info"); if (icon) showTip(icon); });
document.addEventListener("mouseout", (event) => {
  const icon = event.target.closest?.(".info");
  if (icon && !icon.contains(event.relatedTarget)) hideTip(icon);
});
document.addEventListener("focusin", (event) => { if (event.target.classList?.contains("info")) showTip(event.target); });
document.addEventListener("focusout", (event) => { if (event.target.classList?.contains("info")) hideTip(event.target); });
document.addEventListener("keydown", (event) => { if (event.key === "Escape") hideTip(); });
document.addEventListener("scroll", () => hideTip(), true);
// Clicking an icon inside <summary> must not toggle the <details>.
document.addEventListener("click", (event) => { if (event.target.closest?.(".info")) event.preventDefault(); });

action(async () => {
  state.config = await api("/api/bootstrap");
  $("connection-note").textContent = state.config.connection_note;
  const data = state.config.data;
  $("snapshot").textContent = `${data.rows} fact rows / ${data.triples} triples / 5 countries / 12 months`;
  $("app-version").textContent = state.config.version ? `v${state.config.version}` : "dev";
  $("question-count").textContent = state.config.questions.length;
  const groups = [["internal", "Internal analyst"], ["customer", "Customer"]];
  for (const [persona, label] of groups) {
    const group = document.createElement("optgroup");
    group.label = label;
    for (const question of state.config.questions.filter((item) => item.persona === persona)) {
      const option = document.createElement("option");
      option.value = question.id;
      option.textContent = `${question.id} · ${question.title || question.question.slice(0, 40)}`;
      option.title = question.question;
      group.append(option);
    }
    if (group.children.length) $("question-select").append(group);
  }
  const other = document.createElement("optgroup");
  other.label = "Other";
  const custom = document.createElement("option");
  custom.value = "custom";
  custom.textContent = "✎ Custom question…";
  other.append(custom);
  $("question-select").append(other);
  chooseQuestion(state.config.questions[0]);
  await showStorage();
  await refreshHistory();
  notice("Workspace ready. Discover models, prepare a comparison, confirm provider approval, and run A/B.");
});
