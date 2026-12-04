"use strict";

// Animated SVG data-flow stage. Every node state is derived from observed evidence events only.
window.evidenceStage = (() => {
  const NS = "http://www.w3.org/2000/svg";
  const TABLES = ["fact_lending_monthly", "dim_country", "dim_product", "dim_fx_rate"];
  const svg = document.getElementById("stage");
  let mode;
  let refs = {};
  let onSelect = () => {};
  let lastArgs = [[], undefined, false];
  for (const id of ["model", "ontology"]) {
    document.getElementById(id)?.addEventListener("change", () => update(...lastArgs));
  }

  const el = (tag, attrs = {}, parent) => {
    const item = document.createElementNS(NS, tag);
    for (const [key, value] of Object.entries(attrs)) item.setAttribute(key, value);
    if (parent) parent.append(item);
    return item;
  };
  const text = (parent, x, y, value, cls, anchor = "middle") =>
    Object.assign(el("text", { x, y, class: cls, "text-anchor": anchor }, parent), { textContent: value });
  const clip = (value, max) => (value.length > max ? value.slice(0, max - 1) + "…" : value);
  const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

  const NODES = {
    q: { x: 95, y: 300, w: 150, h: 160 },
    orch: { x: 290, y: 300, r: 62 },
    gateA: { x: 460, y: 120, w: 140, h: 58, arm: "A" },
    gateB: { x: 460, y: 470, w: 140, h: 58, arm: "B" },
    sqlA: { x: 650, y: 120, w: 150, h: 72, arm: "A" },
    sqlB: { x: 650, y: 470, w: 150, h: 72, arm: "B" },
    db: { x: 860, y: 300, w: 200, h: 150 },
    resA: { x: 1060, y: 120, w: 130, h: 72, arm: "A" },
    resB: { x: 1060, y: 470, w: 130, h: 72, arm: "B" },
    ansA: { x: 1205, y: 120, w: 120, h: 72, arm: "A" },
    ansB: { x: 1205, y: 470, w: 120, h: 72, arm: "B" },
    onto: { x: 460, y: 594, w: 150, h: 70, arm: "B" },
  };
  const side = (id, where) => {
    const n = NODES[id];
    if (n.r) return { left: [n.x - n.r, n.y], right: [n.x + n.r, n.y] }[where];
    return { left: [n.x - n.w / 2, n.y], right: [n.x + n.w / 2, n.y],
      top: [n.x, n.y - n.h / 2], bottom: [n.x, n.y + n.h / 2] }[where];
  };
  const curve = ([x1, y1], [x2, y2]) => `M${x1} ${y1} C${(x1 + x2) / 2} ${y1},${(x1 + x2) / 2} ${y2},${x2} ${y2}`;
  const corner = ([x1, y1], [x2, y2]) => `M${x1} ${y1} C${x2} ${y1},${x2} ${y1},${x2} ${y2}`;
  const rise = ([x1, y1], [x2, y2]) => `M${x1} ${y1} C${x1} ${y2},${x1} ${y2},${x2} ${y2}`;

  function edges(query) {
    const list = [
      ["q-orch", curve(side("q", "right"), side("orch", "left")), "q", ""],
      ["orch-gateA", curve(side("orch", "right"), side("gateA", "left")), "gateA", "a"],
      ["orch-gateB", curve(side("orch", "right"), side("gateB", "left")), "gateB", "b"],
      ["gateA-sqlA", curve(side("gateA", "right"), side("sqlA", "left")), "sqlA", "a"],
      ["gateB-sqlB", curve(side("gateB", "right"), side("sqlB", "left")), "sqlB", "b"],
      ["gateB-onto", curve(side("gateB", "bottom"), side("onto", "top")), "onto", "b"],
      ["onto-lineage", curve(side("onto", "right"), [560, 594]), "lineage", "b"],
      ["lineage-sqlB", curve([650, 552], side("sqlB", "bottom")), "lineage", "b"],
      ["resA-ansA", curve(side("resA", "right"), side("ansA", "left")), "ansA", "a"],
      ["resB-ansB", curve(side("resB", "right"), side("ansB", "left")), "ansB", "b"],
    ];
    if (query) {
      list.push(
        ["sqlA-db", corner(side("sqlA", "right"), [820, 225]), "sqlA", "a"],
        ["db-resA", rise([900, 225], side("resA", "left")), "resA", "a"],
        ["sqlB-db", corner(side("sqlB", "right"), [820, 375]), "sqlB", "b"],
        ["db-resB", rise([900, 375], side("resB", "left")), "resB", "b"]);
    } else {
      list.push(
        ["sqlA-resA", curve(side("sqlA", "right"), side("resA", "left")), "resA", "a"],
        ["sqlB-resB", curve(side("sqlB", "right"), side("resB", "left")), "resB", "b"]);
    }
    return list;
  }

  function box(id, title, sub) {
    const n = NODES[id];
    const group = el("g", { class: `node ${n.arm ? "arm-" + n.arm.toLowerCase() : ""}`, tabindex: "0", role: "button" }, refs.nodes);
    el("rect", { x: n.x - n.w / 2, y: n.y - n.h / 2, width: n.w, height: n.h, rx: 14, class: "node-body" }, group);
    const compact = n.h < 60;
    const t = text(group, n.x, n.y + (compact ? -2 : -6), title, "node-title");
    const s = text(group, n.x, n.y + (compact ? 15 : 12), sub, "node-sub");
    const extra = text(group, n.x, n.y + 27, "", "node-code");
    const ref = { group, title: t, sub: s, extra, event: null };
    const activate = () => ref.event && onSelect(ref.event);
    group.addEventListener("click", activate);
    group.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); activate(); } });
    refs[id] = ref;
  }

  function build(query) {
    svg.replaceChildren();
    refs = {};
    const defs = el("defs", {}, svg);
    const glow = el("filter", { id: "glow", x: "-50%", y: "-50%", width: "200%", height: "200%" }, defs);
    el("feGaussianBlur", { stdDeviation: "6", result: "blur" }, glow);
    const merge = el("feMerge", {}, glow);
    el("feMergeNode", { in: "blur" }, merge);
    el("feMergeNode", { in: "SourceGraphic" }, merge);
    const columns = [[95, "ASK"], [290, "ORCHESTRATE"], [460, "ROUTE"], [650, query ? "PLAN SQL" : "READ CONTEXT"],
      [860, "DATA MODEL"], [1060, query ? "RESULT → MODEL" : "LLM REASONS"], [1205, "ANSWER"]];
    for (const [x, label] of columns) text(svg, x, 34, label, "column-label");
    el("rect", { x: 750, y: 196, width: 220, height: 208, rx: 18, class: "zone" }, svg);
    text(svg, 860, 396, "READ-ONLY", "zone-label");
    el("rect", { x: 378, y: 540, width: 640, height: 104, rx: 18, class: "zone zone-b" }, svg);
    text(svg, 1006, 556, "SEMANTIC LAYER · ARM B ONLY", "zone-label", "end");

    refs.edges = el("g", {}, svg);
    refs.edgeList = edges(query).map(([id, d, target, arm]) => {
      const group = el("g", { class: `edge ${arm ? "edge-" + arm : ""}` }, refs.edges);
      el("path", { d, class: "edge-track" }, group);
      el("path", { d, class: "edge-line" }, group);
      el("path", { d, class: "edge-dots" }, group);
      return { id, target, arm, group };
    });
    refs.nodes = el("g", {}, svg);

    const q = NODES.q;
    const qg = el("g", { class: "node question" }, refs.nodes);
    el("rect", { x: q.x - q.w / 2, y: q.y - q.h / 2, width: q.w, height: q.h, rx: 16, class: "node-body" }, qg);
    text(qg, q.x - q.w / 2 + 14, q.y - q.h / 2 + 22, "QUESTION", "node-eyebrow", "start");
    refs.qText = el("text", { x: q.x - q.w / 2 + 14, y: q.y - q.h / 2 + 44, class: "question-text" }, qg);
    refs.q = { group: qg };

    const o = NODES.orch;
    const og = el("g", { class: "node orchestrator-node", tabindex: "0", role: "button" }, refs.nodes);
    el("circle", { cx: o.x, cy: o.y, r: o.r + 10, class: "halo" }, og);
    el("circle", { cx: o.x, cy: o.y, r: o.r, class: "node-body" }, og);
    text(og, o.x, o.y - 8, "LLM", "node-title big");
    text(og, o.x, o.y + 10, "orchestrator", "node-sub");
    const model = text(og, o.x, o.y + 92, "", "node-sub outside");
    const calls = text(og, o.x, o.y + 108, "", "node-code outside");
    refs.orch = { group: og, model, calls, event: null };
    og.addEventListener("click", () => refs.orch.event && onSelect(refs.orch.event));

    box("gateA", "A · Data alone", "");
    box("gateB", "B · Data + ontology", "");
    box("sqlA", query ? "Generate SQL" : "Inline CSV context", "");
    box("sqlB", query ? "Generate SQL" : "CSVs + ontology inline", "");
    box("resA", query ? "Rows → model" : "Model reads", "");
    box("resB", query ? "Rows → model" : "Model reads", "");
    box("ansA", "Answer A", "");
    box("ansB", "Answer B", "");
    box("onto", "Ontology repository", "");

    const d = NODES.db;
    const dg = el("g", { class: "node database" }, refs.nodes);
    el("rect", { x: d.x - d.w / 2 + 8, y: d.y - d.h / 2 + 20, width: d.w - 16, height: d.h - 28, rx: 14, class: "node-body" }, dg);
    const cyl = el("g", { class: "db-icon" }, dg);
    el("ellipse", { cx: d.x - 62, cy: d.y - 34, rx: 16, ry: 5 }, cyl);
    el("path", { d: `M${d.x - 78} ${d.y - 34} v18 a16 5 0 0 0 32 0 v-18` }, cyl);
    text(dg, d.x - 38, d.y - 30, "SQLite · 4 tables", "node-title", "start");
    refs.dbSub = text(dg, d.x - 38, d.y - 16, "", "node-sub", "start");
    refs.tables = TABLES.map((name, i) => {
      const y = d.y + 2 + i * 15;
      const chip = el("g", { class: "table-chip" }, dg);
      el("rect", { x: d.x - 82, y: y - 9, width: 164, height: 13, rx: 6 }, chip);
      text(chip, d.x - 74, y + 1, name, "chip-text", "start");
      const marks = text(chip, d.x + 76, y + 1, "", "chip-marks", "end");
      return { name, chip, marks };
    });
    refs.db = { group: dg };

    const lg = el("g", { class: "lineage" }, refs.nodes);
    el("rect", { x: 560, y: 562, width: 446, height: 72, rx: 12, class: "node-body" }, lg);
    text(lg, 574, 580, "SELECTED LINEAGE (TTL)", "node-eyebrow", "start");
    refs.lineage = { group: lg, inner: el("g", {}, lg), event: null };
    lg.addEventListener("click", () => refs.lineage.event && onSelect(refs.lineage.event));
  }

  function wrapQuestion(value) {
    const words = (value || "Choose a question").split(/\s+/);
    const lines = [];
    let line = "";
    for (const word of words) {
      if ((line + " " + word).trim().length > 19) { lines.push(line.trim()); line = word; } else line += " " + word;
    }
    lines.push(line.trim());
    refs.qText.replaceChildren();
    lines.slice(0, 7).forEach((part, i) => {
      const span = el("tspan", { x: NODES.q.x - NODES.q.w / 2 + 14, dy: i ? 15 : 0 }, refs.qText);
      span.textContent = i === 6 && lines.length > 7 ? part + "…" : part;
    });
  }

  function set(ref, state, sub, extra, event, selected) {
    ref.group.classList.remove("idle", "running", "complete", "failed", "skipped", "selected");
    ref.group.classList.add(state || "idle");
    if (event && event.id === selected) ref.group.classList.add("selected");
    if (sub !== undefined && ref.sub) ref.sub.textContent = sub;
    if (extra !== undefined && ref.extra) ref.extra.textContent = extra;
    ref.event = event || null;
  }

  function renderLineage(events, selected) {
    const inner = refs.lineage.inner;
    inner.replaceChildren();
    const subjects = new Map();
    const cited = new Set();
    let readEvent = null;
    for (const event of events.filter((e) => e.arm === "B")) {
      if (event.stage === "ontology_read") {
        readEvent = event;
        if (event.status === "complete") for (const s of event.detail.result.subjects) subjects.set(s.id, s);
      }
      if (["query", "answer"].includes(event.stage) && event.status === "complete") {
        for (const id of event.detail.ontology_ids || []) cited.add(id);
      }
    }
    if (mode !== "query") {
      const answer = [...events].reverse().find((e) => e.arm === "B" && e.stage === "answer" && e.status === "complete");
      const mentioned = answer?.detail?.mentioned_concepts || [];
      if (!mentioned.length) {
        text(inner, 783, 612, answer ? "Whole ontology inline · answer B mentions no TTL concept by name"
          : "Whole ontology file supplied inline · no selective retrieval observed", "node-sub");
        set(refs.lineage, "skipped", undefined, undefined, answer, selected);
        return;
      }
      drawGraph(inner, mentioned, new Set(), "mentioned");
      text(inner, 994, 580, `${plural(mentioned.length, "concept")} mentioned in answer B · text match, not retrieval`, "node-code", "end");
      set(refs.lineage, "complete", undefined, undefined, answer, selected);
      return;
    }
    if (!subjects.size) {
      const answered = events.some((e) => e.arm === "B" && e.stage === "answer" && e.status !== "running");
      text(inner, 783, 612, readEvent?.status === "running" ? "Reading RDF subjects…"
        : answered ? "B answered without reading the ontology in this run" : "No ontology subjects read yet", "node-sub");
      set(refs.lineage, readEvent?.status || "idle", undefined, undefined, readEvent, selected);
      return;
    }
    const list = [...subjects.values()];
    drawGraph(inner, list, cited, "cited");
    const more = subjects.size > 8 ? ` · +${subjects.size - 8} more` : "";
    text(inner, 994, 580, `${subjects.size} read · ${[...cited].filter((id) => subjects.has(id)).length} cited${more}`, "node-code", "end");
    set(refs.lineage, "complete", undefined, undefined, readEvent, selected);
  }

  // Draws up to eight TTL subjects with the direct relationships among them; `marked` subjects get `markClass`.
  function drawGraph(inner, subjects, marked, markClass) {
    const list = subjects.slice(0, 8);
    const isMarked = (id) => markClass === "mentioned" || marked.has(id);
    const step = list.length > 1 ? 380 / (list.length - 1) : 0;
    const pos = new Map(list.map((s, i) => [s.id, [list.length > 1 ? 600 + i * step : 783, 604]]));
    for (const s of list) {
      for (const link of s.relationships || []) {
        if (!pos.has(link.target) || link.target === s.id) continue;
        const [x1, y1] = pos.get(s.id);
        const [x2] = pos.get(link.target);
        const lift = Math.min(18, 6 + Math.abs(x2 - x1) / 30);
        const active = isMarked(s.id) && isMarked(link.target);
        el("path", { d: `M${x1} ${y1} Q${(x1 + x2) / 2} ${y1 - lift} ${x2} ${y1}`, class: `lineage-edge ${active ? markClass : ""}` }, inner)
          .append(Object.assign(el("title"), { textContent: link.predicate }));
      }
    }
    for (const s of list) {
      const [x, y] = pos.get(s.id);
      const on = isMarked(s.id);
      const g = el("g", { class: `lineage-node ${on ? markClass : ""}` }, inner);
      el("circle", { cx: x, cy: y, r: on ? 7 : 5.5 }, g);
      text(g, x, y + 20, clip(s.id.replace(/^[^:#]*[:#]/, ""), list.length > 1 ? Math.max(6, Math.floor(step / 6.2)) : 30), "lineage-label");
      const note = markClass === "mentioned" ? `\nMentioned as: ${(s.matched || []).join(", ")}` : on ? "\nExplicitly cited" : "";
      g.append(Object.assign(el("title"), { textContent: `${s.id}\n${s.label || ""}${note}` }));
    }
  }

  function update(events, selected, busy) {
    if (!refs.edgeList) return;
    lastArgs = [events, selected, busy];
    const query = mode === "query";
    const last = (arm, stage) => [...events].reverse().find((e) => e.arm === arm && e.stage === stage);
    const all = (arm, stage) => events.filter((e) => e.arm === arm && e.stage === stage);
    const latest = events.at(-1);
    const states = {};

    set(refs.q, events.length || refs.qText.textContent ? "complete" : "idle");
    const models = events.filter((e) => e.stage === "model");
    const modelRunning = models.length && models.at(-1).status === "running" && busy;
    states.orch = modelRunning ? "running" : models.some((e) => e.status === "complete") ? "complete" : "idle";
    set(refs.orch, states.orch, undefined, undefined, models.at(-1), selected);
    const select = document.getElementById("model");
    refs.orch.model.textContent = clip(select?.selectedOptions?.[0]?.textContent?.trim() || "No model selected", 30);
    const count = (arm) => models.filter((e) => e.arm === arm && e.status === "complete").length;
    refs.orch.calls.textContent = events.length ? `A ${plural(count("A"), "call")} · B ${plural(count("B"), "call")}` : "";

    for (const arm of ["A", "B"]) {
      const own = events.filter((e) => e.arm === arm);
      const answer = last(arm, "answer");
      const active = busy && latest?.arm === arm && !answer;
      states["gate" + arm] = !own.length ? "idle" : answer?.status === "failed" ? "failed" : active ? "running" : "complete";
      set(refs["gate" + arm], states["gate" + arm], arm === "A" ? "no ontology" : "ontology available",
        undefined, own[0], selected);

      if (query) {
        const queries = all(arm, "query");
        const q = queries.at(-1);
        const ok = queries.filter((e) => e.status === "complete");
        const attempted = queries.filter((e) => e.status === "running").length;
        states["sql" + arm] = q?.status || "idle";
        set(refs["sql" + arm], states["sql" + arm], attempted ? `${ok.length}/${attempted} queries ok` : "waiting",
          q ? clip(q.detail.sql.replace(/\s+/g, " "), 26) : "", q, selected);
        const r = ok.at(-1);
        states["res" + arm] = q?.status === "running" ? "running" : r ? "complete" : q?.status === "failed" ? "failed" : "idle";
        set(refs["res" + arm], states["res" + arm], r ? `${r.detail.result.row_count} rows` : "—",
          r ? `${r.detail.result.elapsed_ms} ms` : "", r || q, selected);
      } else {
        const ctx = last(arm, "context");
        const model = last(arm, "model");
        states["sql" + arm] = ctx?.status || "idle";
        set(refs["sql" + arm], states["sql" + arm], ctx ? `${ctx.detail.input_tokens ?? "?"} input tokens` : "4 CSVs, no SQL",
          "", ctx, selected);
        states["res" + arm] = model?.status === "running" && busy ? "running" : model?.status === "complete" ? "complete" : model?.status || "idle";
        set(refs["res" + arm], states["res" + arm], model?.detail?.elapsed_ms ? `${(model.detail.elapsed_ms / 1000).toFixed(1)} s` : "—",
          "", model, selected);
      }
      const modelAfter = busy && latest?.arm === arm && latest.stage === "model" && latest.status === "running" &&
        (query ? all(arm, "query").some((e) => e.status === "complete") : true);
      states["ans" + arm] = answer?.status || (modelAfter ? "running" : "idle");
      const cites = answer?.detail?.ontology_ids?.length;
      const mentions = answer?.detail?.mentioned_concepts?.length;
      const extra = answer?.status !== "complete" ? "" : query ? (arm === "B" ? `${cites || 0} ontology citations` : "")
        : mentions !== undefined ? `${plural(mentions, "TTL concept")} named` : "";
      set(refs["ans" + arm], states["ans" + arm],
        !answer ? "—" : answer.status === "failed" ? "failed" : answer.detail.abstain ? "abstained" : "delivered",
        extra, answer, selected);
    }

    if (query) {
      const searches = all("B", "ontology_search");
      const s = searches.at(-1);
      const matches = searches.filter((e) => e.status === "complete")
        .reduce((sum, e) => sum + (e.detail.result?.matches?.length || 0), 0);
      const attempted = searches.filter((e) => e.status === "running").length;
      states.onto = s?.status || "idle";
      const answeredB = all("B", "answer").some((e) => e.status !== "running");
      set(refs.onto, states.onto, attempted ? `${plural(attempted, "search")} · ${plural(matches, "hit")}`
        : answeredB ? "not searched in this run" : "not searched yet",
        s ? clip((s.detail.terms || []).join(", "), 24) : "", s, selected);
    } else {
      const ctxB = last("B", "context");
      const format = document.getElementById("ontology")?.selectedOptions?.[0]?.textContent?.trim() || "ontology";
      states.onto = ctxB?.status || "idle";
      set(refs.onto, states.onto, `${clip(format, 20)} inline`, "", ctxB, selected);
    }

    const queries = events.filter((e) => e.stage === "query");
    const dbRunning = queries.at(-1)?.status === "running" && busy;
    states.db = !query ? "skipped" : dbRunning ? "running" : queries.some((e) => e.status === "complete") ? "complete" : "idle";
    set(refs.db, states.db);
    refs.dbSub.textContent = !query ? "not queried in full-context mode" :
      (({ length: n }) => (n === 1 ? "1 executed query" : `${n} executed queries`))(queries.filter((e) => e.status === "complete"));
    for (const t of refs.tables) {
      const pattern = new RegExp(`\\b${t.name}\\b`, "i");
      const used = ["A", "B"].filter((arm) => queries.some((e) => e.arm === arm && pattern.test(e.detail.sql || "")));
      t.chip.setAttribute("class", `table-chip ${used.map((a) => "used-" + a.toLowerCase()).join(" ")}`);
      t.marks.textContent = used.join(" ");
    }

    renderLineage(events, selected);
    states.lineage = refs.lineage.group.classList.contains("complete") ? "complete"
      : refs.lineage.group.classList.contains("running") ? "running" : "idle";
    states.q = events.length ? "complete" : "idle";

    for (const edge of refs.edgeList) {
      let state = states[edge.target] || "idle";
      if (edge.id === "q-orch") state = events.length ? (busy ? "running" : "complete") : "idle";
      edge.group.setAttribute("class", `edge ${edge.arm ? "edge-" + edge.arm : ""} ${state}`);
    }
  }

  return {
    configure(packet, select) {
      onSelect = select || onSelect;
      const next = packet?.mode === "query" ? "query" : "context";
      if (next !== mode || !refs.edgeList) { mode = next; build(mode === "query"); }
      svg.setAttribute("aria-label", `Live ${mode === "query" ? "SQL and ontology" : "full-context"} evidence flow`);
      wrapQuestion(packet?.question);
    },
    update,
  };
})();
