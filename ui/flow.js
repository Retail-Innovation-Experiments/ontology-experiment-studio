"use strict";

window.evidenceFlow = (() => {
  const element = (id) => document.getElementById(id);
  let packet;
  let events = [];
  let visible = [];
  let selected;
  let timer;
  let busy = false;
  const labels = { context: "Supplied context", schema: "CSV → SQLite schema", model: "LLM / orchestrator",
    ontology_search: "Search repository", ontology_read: "Read RDF lineage",
    query: "Generate + execute SQL", result: "Query result → model", answer: "Final answer",
    validation: "Action validation" };
  const node = (tag, text, className) => {
    const item = document.createElement(tag);
    if (text !== undefined) item.textContent = text;
    if (className) item.className = className;
    return item;
  };

  function describe(event) {
    const detail = event.detail || {};
    if (event.stage !== "answer" || detail.mode !== "context" || event.status !== "complete") {
      return JSON.stringify(event.detail, null, 2);
    }
    if (detail.answer_chars === undefined) return "Full-context answer recorded before answer metrics existed. Run again to see size, tokens, timing and named ontology concepts.";
    const concepts = detail.mentioned_concepts || [];
    return [
      `Model: ${detail.model}${detail.followup ? " (follow-up)" : ""}`,
      `Answer: ${detail.answer_chars.toLocaleString()} characters · ${(detail.input_tokens || 0).toLocaleString()} input tokens · ${(detail.elapsed_ms / 1000).toFixed(1)} s`,
      `Ontology supplied to this arm: ${detail.ontology_supplied}`,
      "",
      `TTL concepts named in this answer (${concepts.length}):`,
      ...(concepts.length ? concepts.map((item) => `  • ${item.id} — ${item.label} · matched “${item.matched.join("”, “")}”`) : ["  none"]),
      "",
      detail.mention_method || detail.mention_error || "",
    ].join("\n");
  }

  function showEvent(event) {
    selected = event.id;
    element("event-title").textContent = `Arm ${event.arm} / ${labels[event.stage] || event.stage} / ${event.status}`;
    element("event-detail").textContent = describe(event);
    document.querySelectorAll(".event-log button").forEach((button) =>
      button.classList.toggle("selected", button.dataset.id === String(selected)));
    renderOntology();
    window.evidenceStage.update(visible, selected, busy || Boolean(timer));
  }

  function renderOntology() {
    const subjects = new Map();
    const cited = new Set();
    const active = visible.find((event) => event.id === selected);
    const selectedIds = new Set([
      ...(active?.detail.ontology_ids || []), ...(active?.detail.ids || []),
    ]);
    for (const event of visible.filter((item) => item.arm === "B" && item.status === "complete")) {
      if (event.stage === "ontology_read") {
        for (const subject of event.detail.result.subjects) subjects.set(subject.id, subject);
      }
      if (["query", "answer"].includes(event.stage)) {
        for (const id of event.detail.ontology_ids || []) cited.add(id);
      }
    }
    const container = element("ontology-evidence");
    container.replaceChildren();
    let mentioned = false;
    if (!subjects.size && packet?.mode !== "query") {
      const answer = [...visible].reverse().find((event) => event.arm === "B" && event.stage === "answer" && event.status === "complete");
      for (const subject of answer?.detail?.mentioned_concepts || []) subjects.set(subject.id, subject);
      mentioned = subjects.size > 0;
    }
    if (!subjects.size) {
      const answered = visible.some((event) => event.arm === "B" && event.stage === "answer" && event.status !== "running");
      container.textContent = packet?.mode === "query"
        ? (answered ? "B answered without searching or reading the ontology in this run. It chose to use SQL and the schema only."
          : "No subjects read yet. Search candidates alone are not retrieved lineage.")
        : "Full-context mode supplies the selected file inline; there is no observed ontology lookup. After B answers, TTL concepts it names appear here.";
      return;
    }
    for (const subject of subjects.values()) {
      const card = node("article", undefined, "ontology-subject");
      card.id = `subject-${subject.id.replace(/[^a-z0-9_-]/gi, "-")}`;
      card.classList.toggle("cited", cited.has(subject.id));
      card.classList.toggle("mentioned", mentioned);
      card.classList.toggle("selected", selectedIds.has(subject.id));
      card.append(node("strong", subject.id), node("span", subject.label));
      card.append(node("div", mentioned ? `NAMED IN ANSWER B AS “${subject.matched.join("”, “")}” · TEXT MATCH, NOT RETRIEVAL`
        : cited.has(subject.id) ? "RETRIEVED + EXPLICITLY CITED" : "RETRIEVED / NOT YET CITED",
        "citation-label"), node("pre", subject.ttl));
      for (const link of subject.relationships) {
        const loaded = subjects.has(link.target);
        const relation = node("button", `${link.predicate} → ${link.target}${loaded ? "" : mentioned ? " (not named)" : " (not read)"}`, "relation");
        relation.disabled = !loaded;
        relation.addEventListener("click", () => {
          const target = document.getElementById(`subject-${link.target.replace(/[^a-z0-9_-]/gi, "-")}`);
          target?.scrollIntoView({ behavior: "smooth", block: "nearest" });
          document.querySelectorAll(".ontology-subject").forEach((item) => item.classList.remove("selected"));
          target?.classList.add("selected");
        });
        card.append(relation);
      }
      container.append(card);
    }
  }

  function render() {
    const queryMode = packet?.mode === "query";
    window.evidenceStage.update(visible, selected, busy || Boolean(timer));
    for (const arm of ["A", "B"]) {
      const own = visible.filter((event) => event.arm === arm);
      const queries = own.filter((event) => event.stage === "query" && event.status === "complete");
      const models = own.filter((event) => event.stage === "model" && event.status === "complete");
      const elapsed = queries.reduce((sum, event) => sum + event.detail.result.elapsed_ms, 0);
      const tokens = models.reduce((sum, event) => sum + (event.detail.input_tokens || 0), 0);
      element(`metrics-${arm}`).textContent = queryMode
        ? `${models.length} model calls · ${queries.length} successful SQL queries · ${elapsed.toFixed(2)} ms SQL · ${tokens} cumulative input tokens`
        : `${models.length} model calls · full context · no SQL or repository lookup`;
      const log = element(`events-${arm}`);
      log.replaceChildren();
      for (const event of own) {
        const button = node("button",
          `${event.id}. ${new Date(event.at).toLocaleTimeString()} / ${labels[event.stage] || event.stage} / ${event.status}`,
          event.status === "failed" ? "failed" : "");
        button.dataset.id = event.id;
        button.classList.toggle("selected", event.id === selected);
        button.addEventListener("click", () => showEvent(event));
        log.append(button);
      }
      if (busy || timer) log.scrollTop = log.scrollHeight;
    }
    element("replay").disabled = busy || Boolean(timer) || !events.length;
    element("stop-replay").hidden = !timer;
    renderOntology();
  }

  function stop() {
    clearInterval(timer);
    timer = null;
    visible = [...events];
    element("trace-status").textContent = busy ? "LIVE" : events.length ? "OBSERVED RUN" : "NOT RUN";
    render();
  }

  element("replay").addEventListener("click", () => {
    visible = [];
    selected = undefined;
    let index = 0;
    element("trace-status").textContent = "REPLAY / 0.6s PER EVENT";
    element("event-detail").textContent = "Replaying recorded operations; no model requests are sent.";
    timer = setInterval(() => {
      visible.push(events[index++]);
      render();
      showEvent(visible.at(-1));
      if (index >= events.length) stop();
    }, 600);
    render();
  });
  element("stop-replay").addEventListener("click", stop);

  return {
    configure(value) {
      packet = value;
      window.evidenceStage.configure(packet, showEvent);
      element("flow-explanation").textContent = packet?.mode === "query"
        ? "LIVE SQL MODE · Actual CSV-backed SQLite execution and RDF lookups. Arrows show application routing, not hidden reasoning. Actions may repeat. A and B run sequentially; query time alone is not answer quality or total latency."
        : "FULL-CONTEXT MODE · CSVs and B's ontology are supplied inline. No SQL or ontology retrieval occurs. Switch execution mode to demonstrate real evidence tools.";
      render();
    },
    reset() {
      clearInterval(timer);
      timer = null;
      events = [];
      visible = [];
      selected = undefined;
      element("event-title").textContent = "Operation inspector";
      element("event-detail").textContent = "No operation selected.";
      element("trace-status").textContent = "NOT RUN";
      render();
    },
    load(value) { events = [...(value || [])]; stop(); },
    add(event) {
      events.push(event);
      visible = [...events];
      element("trace-status").textContent = "LIVE";
      render();
      if (!(event.stage === "model" && event.status === "complete")) showEvent(event);
    },
    setBusy(value) { busy = value; if (value) stop(); else element("trace-status").textContent =
      events.length ? "OBSERVED RUN" : "NOT RUN"; render(); },
  };
})();
