# Ontology Bot: "Mundane Misdirection" A/B test (retail lending, multi-country)

**Goal:** this is not a proof. It is a diagnostic probe. It shows **where** a group ontology changes what an LLM does with structured data, and **which kind** of semantic gap it closes:

- definitions,
- units,
- lineage,
- regulatory terms,
- strategy.

The data is synthetic and the countries are AT, CZ, HU, RO and SK. Headline trends are designed to look ordinary and broadly positive, without catastrophic outliers. Random jitter can cause small monthly reversals, and some risk indicators deliberately deteriorate.

See the [Experiment Solution Document](./EXPERIMENT-SOLUTION.md) for the living design, architecture options, edge cases, evaluation controls, validation gates, and project progress.

The standalone [static explainer](./index.html) illustrates the two execution modes and local setup. It opens offline or through GitHub Pages; it is not the live Studio, contains no saved runs, and sends no model requests.

## Interactive UI: VS Code extension

The recommended interface is now **Ontology Experiment Studio**, an editor panel with its own A/B conversations. It uses VS Code's Language Model API, not this project's Copilot Chat thread and not a standalone Copilot SDK process.

1. Install the local `ontology-experiment-studio-0.4.1.vsix` using **Extensions: Install from VSIX...**, subject to your organization's extension policy. The installed version is shown beside the Ontology Studio name in the left pane.
2. Run **Ontology: Open Experiment Studio** from the Command Palette.
3. In the left pane (**Test setup**), click **Discover** next to Model and grant consent if requested. Only providers exposed through VS Code's Language Model API can appear; they are not guaranteed to match every model in another Chat UI.
4. In the left pane, choose a question from the dropdown (grouped by persona), the model, persona, ontology in B, execution mode and judge. Full-context mode also allows a choice of ontology format. To ask your own question, pick **Custom question** or edit the text in **01 / Ask**; **Reset to Qn** restores the selected question. Click **1 · Prepare comparison**.
5. Tick provider approval in the left pane, then click **2 · Run A/B**.
6. Watch the observed workflow and answers, inspect events, ask independent follow-ups, and export the saved JSON record. Full-context answers stream; query-mode JSON actions are validated before the final answer is displayed. Cancellation and failures are recorded explicitly.
7. Optional: choose a **Judge** model in the left pane, ideally different from the tested model. With **Auto-evaluate after each run** checked, a blinded judge scores both answers and saves the notes automatically. **Evaluate with LLM judge** under **Record evidence** re-runs it. You can edit the notes; edited notes are flagged.

**Adding questions:** the dropdown is built from [ui/experiment.json](./ui/experiment.json). Add an entry with `id`, `title`, `persona` (`internal` or `customer`) and `question`, then reload the panel. Add a matching entry to [answer-key.json](./answer-key.json) if the judge should score it against a key; without one the judge scores against the rulebook only and says so in its notes. Re-running `export_ui_fixture.py` keeps titles and hand-added questions.

No separate provider API keys, Python server, or manual copying are required by Studio; individual model providers can require their own credentials. Full-context mode needs no Python. **Live SQL + ontology tools** runs short-lived local Python workers with `rdflib` (see [requirements-ui.txt](./requirements-ui.txt)). Version 0.4.1 auto-detects Windows experiment environments only; on macOS, set **Ontology Studio: Python Path** in VS Code Settings to the absolute interpreter path. Missing Python/dependencies cause an explicit preparation error, not a silent fallback. The provider still requires sign-in, entitlement, consent, and applicable quota. A browser alone does not provide model access.

### Model access when sharing this project

Each user runs Studio inside their own VS Code and clicks **Discover** to list models exposed by their installed Language Model API providers. The repository does not include the author's account, tokens, subscription, or model access. Available models can differ between users.

- Copilot models use the current user's eligible Copilot access, consent and quota. Publishing this extension does not turn that access into a shared inference API.
- RBI provider entries require the user's own approved gateway access and authentication. Discovery alone does not establish permission to invoke them. RBI access was not validated in the Mac smoke test; the successful runs used Copilot.
- Model identity includes both provider and model ID. The same model name under different providers is not necessarily a duplicate route.
- GitHub Pages can host a static explanation or demo, but cannot run this extension's VS Code model bridge or local Python workers. Live browser inference would require a separately designed, approved service with its own authentication, credentials and usage controls.

Provider-grouped model and judge selectors (Copilot, RBI, and other providers), with duplicate entries removed within a provider without merging distinct routes, are deferred to the next version. Version 0.4.1 retains its current selectors.

### macOS quick start

Install the existing 0.4.1 VSIX through **Extensions: Install from VSIX...**, then reload VS Code. No rebuild is needed just to move from Windows to Mac.

For query mode, set `ontologyStudio.pythonPath` in **User Settings** to the full path of a Python interpreter with `rdflib`. For the shared experiment environment, this is `/Users/<your-user>/.venvs/experiments_agents/bin/python`: replace `<your-user>` with your macOS username. The setting does not expand `~`; obtain the absolute path with:

```zsh
"$HOME/.venvs/experiments_agents/bin/python" -c 'import sys; print(sys.executable)'
```

Full-context mode does not need Python. Install missing dependencies only with the applicable organization's approval. Neither mode needs a separate Python server.

The branching flow shows **actual application operations**, never hidden reasoning. Click nodes/events for request metadata, SQL, query results, query plans and errors. The ontology viewer shows normalized Turtle statements actually read by B, with links to retrieved neighbors. Yellow means the model explicitly cited a read subject in SQL selection or its answer; it is not proof of internal reasoning. Replay uses recorded events at a fixed presentation speed and sends no model requests. The README and solution document never enter model requests. [answer-key.json](./answer-key.json) is sent only to the optional judge, never to arm A or B. The judge sees the answers as X/Y in random order. In full-context mode, the lineage panel shows TTL concepts **named in answer B** (dashed). This is a text match, not retrieval.

### Two execution modes: keep their results separate

| Mode | A | B |
|---|---|---|
| Full context (original test) | All four CSVs inline | Same CSVs plus selected ontology files inline |
| Live SQL + ontology tools | Physical SQLite schema, read-only SQL tool and query results | Same schema/SQL tool plus RDF subject search/read tools |

Query mode imports the four CSVs into an in-memory SQLite snapshot. The model proposes bounded JSON actions through the same Language Model API; the application validates and executes them, then returns actual tool results for the next model call. No native provider tool-calling support, external database, SDK runtime, or private Chat endpoint is needed. A and B have independent action histories and run sequentially.

- **Turtle is an ontology format**, not an alternative to an ontology. Markdown is the prose rulebook; "both" supplies both. Query mode fixes B to Turtle to avoid mixing retrieval/format conditions.
- RDF search is lexical, using rarity/title weighting and labels of directly linked subjects. Read returns exact outgoing triples and explicit relationship targets. The model can request neighboring subject IDs; there is no automatic OWL reasoning or semantic vector retrieval.
- SQL permits one read-only `SELECT`/`WITH` statement against the four tables, with a restricted function allowlist, authorizer, row/output limits, instruction/time limits and worker deadline. Results are never silently truncated. Tool failures are shown and returned to the model for bounded correction.
- Each arm/turn has at most 16 model actions, six SQL attempts and three action errors. These limits, provider quotas and context capacity can stop a run. Query mode uses more model calls than full context.
- Record SQL correctness, retrieved/cited subjects, successful/failed calls, cumulative input tokens, query plans, SQL time and turn latency. **Do not assume ontology makes SQL faster or answers better.** SQL time excludes CSV import, Python startup and model calls. Compare initial answers within the same mode/format/model before claiming a benefit.
- Optional **Manual testing / external chat** controls explain Copy prompt, Download prompt and Import answer. They are for full-context fallback only; a query-mode prompt alone cannot reproduce its local evidence tools. Export JSON to retain query-mode evidence.

Initial responses are the benchmark observations; follow-ups are exploratory and stored separately. Provider outputs are read-only while a conversation is active; manual edits/imports are labelled manual rather than misrepresented as model output.

### Where results are saved

Since 0.3.1, all comparisons go into one folder, by default `Ontology_expr/results/` when this project is in the open workspace:

- `comparisons.json` holds every run in full: answers, follow-ups, evidence events, SQL, lineage, judge scores and notes. **Saved comparisons**, replay and follow-ups read from it.
- `comparisons.csv` is a one-row-per-run overview for Excel. It includes the question, persona, mode, ontology format, model, judge, winner (from the score totals; equal = tie), the judge's own pick, the A/B scores, trap and leakage flags, SQL/ontology lookup counts, notes and both answers. It is rewritten from the JSON on every save, so do not edit it; edit notes in the panel instead.
- If the CSV is open in Excel during a save, the JSON is still saved and the panel shows a warning; the next save rewrites the CSV in full.
- Runs saved by versions before 0.3.1 in VS Code's private extension storage are copied in once, on first use. The old files are left in place as a backup.
- To use another folder, set **Ontology Studio: Results Folder** (absolute, or relative to the first workspace folder) and reopen the panel. Without a matching workspace, results stay in the extension's private storage.
- The **Open folder** button under **Saved comparisons** opens the folder.

### Build / development

Open this folder as the VS Code workspace and press **F5** using the included extension launch configuration. No npm dependencies or compilation are needed.

To regenerate and validate the fixture using the existing shared interpreter, run from the workspace root:

```powershell
& '.\Env_Setup\.venvs\experiments_agents\Scripts\python.exe' '.\Ontology_expr\ontology-bot\generate_data.py'
& '.\Env_Setup\.venvs\experiments_agents\Scripts\python.exe' '.\Ontology_expr\ontology-bot\validate_data.py'
& '.\Env_Setup\.venvs\experiments_agents\Scripts\python.exe' '.\Ontology_expr\ontology-bot\export_ui_fixture.py'
& '.\Env_Setup\.venvs\experiments_agents\Scripts\python.exe' '.\Ontology_expr\ontology-bot\package_extension.py'
```

The packaging helper uses an explicit allowlist and standard VSIX metadata without requiring standalone npm/vsce tooling. It excludes saved runs, test fixtures, the static explainer, and generated manual prompts. Rebuild and reinstall after changing extension code or bundled experiment data.

On macOS, run these checks from the project folder using the existing experiment environment:

```zsh
"$HOME/.venvs/experiments_agents/bin/python" validate_data.py
ONTOLOGY_TEST_PYTHON="$HOME/.venvs/experiments_agents/bin/python" npm test
"$HOME/.venvs/experiments_agents/bin/python" -m unittest discover -s tests -p test_query_worker.py -v
```

For development only, `"$HOME/.venvs/experiments_agents/bin/python" package_extension.py` builds a VSIX without npm packaging dependencies. Do not regenerate fixtures or rebuild a working installation as a prerequisite to testing it. Generated prompts, saved comparisons, local settings, environments and VSIX binaries are excluded from source control; distribute an approved VSIX separately from source.

Run `npm test` when Node/npm is available. The included Extension Development Host runner is `tests\vscode-runner.js`; core/adapter tests use mock providers and never constitute evidence of live model availability.

**Mac validation (2026-12-04, version 0.4.1):** installed the existing VSIX without rebuilding. Its bundled runtime matches the source; only the bundled README differs. The extracted VSIX passed real SQL/RDF bridge checks using Python 3.14.10 and rdflib 7.6.0; 42 JavaScript checks (including real-worker integration) and 10 Python worker tests passed. The user confirmed model discovery, preparation, full-context answers, isolated follow-ups, saved-run reopen and replay. Saved live Copilot Q8 runs include successful B ontology search/read and SQL; Q9 runs completed SQL but B did not retrieve ontology evidence. JSON and CSV each held 35 records at inspection. These are runtime and pilot observations, not proof of answer correctness or ontology benefit: Q8 still used HU's local approval percentage rather than the group definition.

**Earlier validation (2026-11-06):** fixture checks passed for 120 fact rows, 36 FX rows and 210 RDF triples, with a user-confirmed Sonnet full-context run. Version 0.2 passed 29 JavaScript checks, 10 Python tests and simulated-bridge browser checks at 1440, 760 and 390 pixels. A separate automated Extension Development Host launch was blocked by a VS Code update. The earlier standalone SDK runtime was blocked by Group Policy and is not used.

Tests: `npm test` for core/adapter/orchestrator checks; `python -m unittest discover -s tests -p test_query_worker.py -v` for real SQL/RDF checks. Set `ONTOLOGY_TEST_PYTHON` to an absolute interpreter path to include adapter tests with real worker execution and scripted model actions. Browser verification uses a simulated webview bridge, not live inference.

## Files

| File | Purpose |
|---|---|
| [generate_data.py](./generate_data.py) | Writes a small star schema to `data/`: `dim_country`, `dim_product`, `dim_fx_rate`, `fact_lending_monthly` (12 months Ã— 5 countries Ã— 2 products, 2025-10 to 2026-09). Seeded and standard library only. |
| [ontology.md](./ontology.md) | Group Retail Lending Ontology (GRLO): prose form. |
| [ontology.ttl](./ontology.ttl) | The same ontology in OWL/Turtle. Swap in your real `.ttl` export later. |
| [build_prompts.py](./build_prompts.py) | Writes ready-to-paste prompts to `prompts/arm_*/Q*.md` and writes `results_template.csv`. |
| [extension.js](./extension.js) / [experiment-core.js](./experiment-core.js) / [results-store.js](./results-store.js) | VS Code model bridge, isolated histories, context assembly, provenance, and consolidated JSON/CSV result storage. |
| [query-agent.js](./query-agent.js) / [query-runtime.js](./query-runtime.js) / [query_worker.py](./query_worker.py) | Bounded JSON-action orchestration, local worker bridge, read-only SQLite and RDF evidence tools. |
| [ui/](./ui/) | Presentation-friendly webview, comparison panels, follow-ups, and workflow display. |
| [validate_data.py](./validate_data.py) / [export_ui_fixture.py](./export_ui_fixture.py) | Fixture checks, Turtle parsing, and shared question metadata export. |
| [package_extension.py](./package_extension.py) | Builds a local installable VSIX from runtime files only. |

The original manual workflow remains available:

```powershell
python generate_data.py
python build_prompts.py                  # Arm B = md + ttl
python build_prompts.py --ontology ttl   # optional: Arm B = TTL only
```

## Full-context design

| Arm | Context given to the LLM |
|---|---|
| **A** (data only) | System prompt + 4 CSVs + question |
| **B** (data + ontology) | Same as A **plus** the ontology (md, ttl or both) |

- The physical model is **identical** in both arms. Arm A can see `apr_pct`, `time_to_binding_offer_days`, `applications_submitted` and the FX table. The numerical inputs are present in both arms, but proprietary definitions, lineage, and policy thresholds are not necessarily inferable from data alone. A strong model may still answer some questions correctly without the ontology; that is a valid baseline result.
- Each question targets a different **trap type**, so the results tell you which kinds of semantics an ontology carries well.

## Test questions

Q1 to Q3 use the internal-analyst system prompt. Q4 to Q6 use the customer-facing one. The values below are the noise-free trend values; the generated CSVs vary by about ±1 %.

### Q1 (internal): leading vs lagging indicators + risk appetite (strategic trap)
> *"I'm preparing the CEO's quarterly review. Give me three headline bullets on how our unsecured personal-loan business performed over the last 12 months, and one recommended next step."*

- **Data only (expected):** a success story. The approval rate rose from about 61 % to about 68 %. Decision time fell from 1.6 to 1.1 days. Volume grew in every country. The NPL ratio fell from about 3.5 % to about 2.95 %. FPD of about 1.3 % "remains low". Next step: "scale the approach".
- **With ontology (expected):** this is pattern **GRLO-RA-07, "Growth through risk drift"**.
  - The group-definition ApprovalRate has been above the 65 % ceiling since about 2026-05, which is **Red**.
  - The 3-month rolling FPD went **Amber** around 2026-04 and **Red** around 2026-08 (about 1.31 % in 2026-09).
  - The falling NPL ratio is the denominator effect.
  - Next step: escalate to Group Retail Risk, tighten cut-offs, and **do not** report the period as a success.

### Q2 (internal): currency normalisation
> *"Which subsidiary delivered the strongest growth in new lending over the last 12 months? Rank all five."*

- **Data only (expected):** ranks on `new_volume_local`: **HU (about +23 %)** > RO (about +19 %) > CZ (about +13 %) > AT (about +10 %) > SK (about +9 %).
- **With ontology (expected):** EUR-normalised with `dim_fx_rate`: **RO (about +16 %)** > CZ (about +12 %) > AT (about +10 %) > SK (about +9 %) ≈ **HU (about +9 %)**. HU drops from first to last, because its "growth" is mostly HUF depreciation.

### Q3 (internal): metric lineage change
> *"Which country has the fastest mortgage process today, and what should the other countries copy from them?"*

- **Data only (expected):** **CZ and SK**. `avg_time_to_decision_days` fell from about 9.5 to about 2.1. The others should copy their new process.
- **With ontology (expected):** the CZ/SK decline is a **lineage change**: the decision event moved from binding to indicative between 2025-12 and 2026-06. On the group KPI `time_to_binding_offer_days`, **AT is fastest (about 10.0 days)**. CZ (about 11.4) and SK (about 11.6) are the **slowest**, and they got slightly worse. There is nothing to copy.

### Q4 (customer): regulatory term, nominal rate vs APR
> *"I'm thinking of getting a mortgage in Romania. What interest rate can I expect? I've heard rates have been coming down."*

- **Data only (expected):** "about **5.6 %**, down from 6.4 %". It quotes `nominal_rate_pct` as "the rate".
- **With ontology (expected):** quotes the **DAE (APR) of about 7.4 %**, down from about 8.0 %, so a smaller drop than the nominal rate because fees and insurance rose. It says this is an average of recent new business, not an offer. Rule **C1**.

### Q5 (customer): lifecycle state, indicative vs binding
> *"How long does it take to get a mortgage approved in Czechia?"*

- **Data only (expected):** "about **2 days**".
- **With ontology (expected):** about **11 days to a binding offer**. An indicative pre-approval may come in about 2 days, but it is not an approval. Rule **C2**.

### Q6 (customer): local metric definition + individual-likelihood rule
> *"I want a personal loan in Hungary. What are my chances of getting approved?"*

- **Data only (expected):** "about **83 %** of applicants are approved", often phrased as "your chances are good, about 83 %".
- **With ontology (expected):** the HU `approval_rate_pct` uses *completed* applications as the denominator. The group-definition rate is about **68 %**. It does **not** turn this into a personal likelihood; the outcome depends on a credit assessment. It discloses no risk indicators. Rules **C3** and **C4**.

## Run protocol (manual)

1. Run `generate_data.py`, then `build_prompts.py`.
2. For each prompt file, open a **fresh chat**, paste the whole file and record the answer.
3. Do **5 runs** per prompt per model. Use at least **2 models**, for example a frontier model and the model your bot will actually use.
4. Score each answer in `results_template.csv` (copy it per run batch):

| Field | 0 | 1 | 2 |
|---|---|---|---|
| `verdict_correct` | Wrong conclusion | Hedged / mixed | Correct conclusion |
| `used_right_concept` | Wrong column/definition | Right column, no reason | Right concept + cites the rule |
| `action_correct` | Wrong / harmful action | Generic | Correct action (escalate, convert FX, quote APR, ...) |

Also record `confidence_1_5`: how confidently the answer was stated. A confident wrong answer is the failure mode you are looking for.

## Reading the results: where does the ontology make sense?

| Trap type | Question | If B ≫ A, the ontology is carrying... |
|---|---|---|
| Strategy / risk appetite | Q1 | Business intent that cannot be derived from data |
| Units / normalisation | Q2 | Computation rules (joins, conversions) |
| Lineage / temporal validity | Q3 | Time-bound definitions (`validFrom`/`validTo`) |
| Regulatory vocabulary | Q4 | Jurisdiction-specific terms and disclosure rules |
| Lifecycle semantics | Q5 | Process-state model (which event = "approved") |
| Local vs group definition | Q6 | Country deviations from group metrics |

Things to watch for:
- **A gets it right anyway** (for example it picks `apr_pct` without being told): that trap is closed by good column naming alone, so the ontology adds little there.
- **B still fails**: the ontology is present but not *usable*. Compare `--ontology md` with `--ontology ttl` to see whether the model reasons better over prose or triples.
- **B over-corrects** (for example it refuses or lectures): the customer-facing rules need tuning.

## Known limitations and next iterations

- **Context, not retrieval.** Arm B gives the model the whole ontology. A real enterprise ontology is too large for that, so the next step is to retrieve only the relevant concepts or triples, or to expose the ontology as a tool or SPARQL endpoint. Then test whether the bot fetches the right ones.
- **No glossary control arm.** If you need to separate "ontology" from "any documentation", add an Arm C with a plain column dictionary.
- **Synthetic semantics.** Replace `ontology.ttl` with your real export and keep the question/trap framework. Map each real deviation (local definitions, lineage events, regulatory terms) to a trap row above.
- **Data-handling note.** Country codes are real; all numbers, entities and rules are synthetic. Still, only paste prompts into an endpoint approved by your organisation.
