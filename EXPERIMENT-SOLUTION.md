# Ontology Bot - Experiment Solution Document

Last updated: 2026-12-04

Status: Existing version 0.4.1 installed and validated on macOS without rebuilding. Live Copilot full-context and SQL/RDF runs work; follow-up isolation, saved-run reopen and replay are user-confirmed. Pilot evidence includes both successful ontology retrieval and runs that skipped it. Systematic scored ontology evaluation remains pending.

This is the living design and progress record for the experiment. Update it when implementation, test coverage, decisions, or measured results change. The [README](./README.md) remains the quick-start and manual question guide.

## 1. Goal and research questions

Evaluate **where and how an ontology improves an LLM's access to and interpretation of multi-country structured banking data**. The objective is not to prove that an LLM fails without an ontology or to manufacture a predetermined winner.

Primary questions:

1. Does ontology access improve selection of concepts, columns, relationships, filters, and calculations?
2. Which gaps benefit: local definitions, currencies, lifecycle events, historical lineage, product hierarchies, or proprietary policy?
3. Does the model use supplied semantics, or reach a plausible answer independently?
4. Does the benefit survive when the model must retrieve relevant knowledge rather than receive the whole ontology?
5. Is any improvement due to additional knowledge, its structured representation, or the retrieval architecture?

An unchanged result can be useful: if the baseline already succeeds, the existing data model may provide sufficient semantics for that question.

## 2. Target users and scope

| Dimension | Current scope |
|---|---|
| Business domain | Synthetic retail lending |
| Internal persona | Group lending analyst / management reporting |
| Customer persona | Lending chatbot user asking about rates, timing, and approval |
| Countries | AT, CZ, HU, RO, SK; real codes, synthetic business facts |
| Products | Mortgages (`MORT`) and personal loans (`PL`) |
| Period | 2025-10 through 2026-09 |
| Ontology | Synthetic GRLO, prose and Turtle; future mapping to the enterprise tool's TTL export |
| Execution | VS Code webview with independent Language Model API conversations; original manual prompts retained as a fallback |

Out of scope for this prototype: production lending decisions, individual credit assessments, legal compliance certification, real customer data, and proof of enterprise-scale reliability.

The customer disclosure rules and risk thresholds are **synthetic experiment policies**, not approved bank policies or verified statements of legal requirements.

## 3. Rationale: mundane misdirection

Use ordinary-looking trends that invite a familiar interpretation: more lending, higher approvals, faster decisions, lower headline NPL ratios. Some interpretations change when the business definitions and policies are known.

Do not require every baseline answer to be wrong or congratulatory. A strong model may already identify APR, currency conversion, or rising first-payment defaults as important.

Distinguish three knowledge categories:

| Category | Example | Interpretation |
|---|---|---|
| Inferable or generally known | APR versus nominal interest; explicit FX units | Baseline success is reasonable |
| Proprietary or historically specific | HU denominator; a dated decision-event migration; internal thresholds | Data alone cannot establish the missing definition or policy |
| Already in the enterprise data model | Documented keys, units, definitions, mappings | TTL must demonstrate incremental value beyond this metadata |

A small dataset is sufficient to isolate semantic effects. Increasing row count alone does not create a better ontology test. Later stages should increase schema breadth, local exceptions, temporal versions, and retrieval difficulty.

## 4. Current artifacts and data model

| Artifact | Responsibility | Status |
|---|---|---|
| [generate_data.py](./generate_data.py) | Standard-library, seeded synthetic CSV generator | Executed: 120 fact rows and 36 FX rows |
| [ontology.md](./ontology.md) | Human-readable definitions, mappings, and policies | Authored; semantic review pending |
| [ontology.ttl](./ontology.ttl) | Classes, entities, relationships, annotations, thresholds | Parsed successfully: 210 triples; semantic review pending |
| [build_prompts.py](./build_prompts.py) | Six questions, A/B prompt files, scoring template | Executed: 12 TTL-arm prompts generated |
| [validate_data.py](./validate_data.py) | Fixture integrity and reference growth calculations | Executed successfully |
| [export_ui_fixture.py](./export_ui_fixture.py) | Export question/persona metadata without answer keys | Executed; shares definitions with the manual builder |
| [extension.js](./extension.js), [experiment-core.js](./experiment-core.js), [ui/](./ui/) | Editor-panel UI, model discovery, streaming, separate histories, provenance | Full-context live Sonnet run user-confirmed; query flow instrumented |
| [query-agent.js](./query-agent.js), [query-runtime.js](./query-runtime.js), [query_worker.py](./query_worker.py) | Model-proposed JSON actions, read-only SQL, lexical RDF search and subject reads | Real worker tests and scripted-provider adapter integration; new-mode live run pending |
| [package_extension.py](./package_extension.py) | Explicit-allowlist local VSIX packaging | Version 0.2 includes workers, trace viewer and user-supplied RBI logo |
| [README.md](./README.md) | Setup, questions, illustrative answer patterns, run protocol | Updated for the extension; full numerical answer key still pending |

Expected generator output:

| Table | Grain / intended key | Content |
|---|---|---|
| `fact_lending_monthly` | month + country_code + product_code | 120 rows: application counts, timings, volumes, rates, risk ratios |
| `dim_country` | country_code | Five countries and functional currencies |
| `dim_product` | product_code | Two products and product families |
| `dim_fx_rate` | month + currency | 36 monthly rates for CZK, HUF, RON |

Relationships:

- Fact `country_code` joins country; fact `product_code` joins product.
- Country currency plus fact month joins FX on **both** currency and month.
- FX is local-currency units per EUR: `amount_eur = amount_local / units_per_eur`.
- AT and SK are already EUR; the current FX table intentionally has no EUR rows. Preserve their fact rows rather than losing them in an inner join.
- Group approval rate uses `sum(approvals) / sum(applications_submitted)`, not an unweighted average of local percentages.
- Cross-country monetary aggregation requires conversion before summation.

There is not yet a separate formal enterprise schema/metadata export in the prompt builders. CSV headers and dimensions provide the physical-model context. The UI metadata export shares question/persona definitions; it does not replace enterprise data-model metadata. A future real-tool comparison must supply the same approved data-model metadata to both arms.

## 5. Architecture and data-flow options

### Option 1 - Full context, independent A/B (current implementation)

The preferred delivery is now a **VS Code webview extension**, rather than a standalone HTML app or local SDK backend:

```text
Validated CSVs + shared question metadata + ontology
                         |
             Extension context builder
                  /               \
         A: data + question    B: same + ontology
                  \               /
             VS Code Language Model API
             /                     \
      Independent A history    Independent B history
             \                     /
        Streamed UI + scoped follow-ups + local JSON records
```

- User-initiated discovery enumerates models exposed by the host; no model family or private Chat endpoint is assumed.
- The extension sends explicit user-context messages through the documented API. It does not create an agent with filesystem, shell, or retrieval tools, and it does not read the user's current Chat history.
- Both arms use the same selected model and common instructions. B alone receives the ontology. Each new comparison starts with fresh histories.
- Instructions are supplied as user-context messages because this API uses user/assistant messages; provider-managed defaults may still apply and are not claimed to be controlled by the experiment.
- Streaming, token counts, elapsed time, cancellation, partial output, and errors are recorded. The displayed workflow is application instrumentation, not hidden model reasoning.
- Only the initial responses belong to the primary benchmark; follow-ups are exploratory, arm-specific, and separately recorded.
- Records include complete supplied context, file/prompt hashes, model identity/version, initial answers, and follow-up transcripts. They live in extension global storage and can be exported.
- Consent, provider entitlement, organizational policy, and quotas apply. Available API providers need not match all models shown in another Chat product.

On 2026-11-06, a standalone Python Copilot SDK approach was investigated with user approval. Package installation and runtime download succeeded, but runtime execution was explicitly blocked by Group Policy (WinError 1260). No bypass was attempted. The user selected a pivot to the supported VS Code Language Model API; there is no active Python SDK backend or dependency in the solution.

The original manual path is still available as a fallback:

```text
Synthetic generator --> Four CSVs --------------------+
                                                     |
Question + persona ----------------------------------+--> Prompt builder
                                                     |       |
Ontology prose / TTL ------------------------ B only +       +--> A: data
                                                             +--> B: data + ontology
                                                                      |
                                                              Fresh manual chats
                                                                      |
                                                         Saved answers + human scoring
```

Best for isolating interpretation. This mode does not execute SQL or ontology retrieval. It remains unchanged as a separate experiment condition.

The model reads Turtle as text. Parsing Turtle successfully would establish syntax validity, not execution of its business rules. Many current formulas and policies are annotation strings, not executable OWL constraints.

### Option 2 - Ontology retrieval plus structured-data tools (implemented prototype, live pilot pending)

```text
Question + persona
        |
Concept lookup --> Scoped ontology evidence
                   (definitions, country, product, dates, mappings)
        |
Query plan --> Validated read-only data query --> Calculation
        |                                             |
        +------------------ Evidence -----------------+
                                  |
                         Answer + source references
```

Both arms receive identical data-query tools and physical metadata. Arm B additionally receives ontology lookup. Record the retrieved concepts and actual query plans to determine whether ontology access improves **search**, not just wording.

Implementation in version 0.2:

1. Prepare freezes file hashes and supplies the same physical SQLite schema, row counts, joins, persona and reporting scope in both arms. Raw rows and ontology contents are not preloaded.
2. The selected model proposes a JSON action. A can query; B can additionally search RDF subjects and read exact outgoing triples, including scoped policies, formulas and relationship targets. This application-level orchestration works without native provider tool calls.
3. Python workers import the four CSVs into in-memory SQLite and validate a single read-only SELECT/WITH query using SQLite authorization and a function allowlist. Writes, schema inspection outside the supplied tables, attachment, extension loading and filesystem access through SQL are denied. Row/output, SQLite instruction/time and worker limits fail explicitly.
4. Actual query results or tool errors return only to the same arm's conversation. The model can correct bounded errors or read neighboring ontology subjects. Each turn allows at most 16 actions, six SQL attempts and three action errors.
5. The final JSON answer is validated, then displayed. The record retains complete action histories, retrieved subject IDs, explicit SQL/answer citations, observed events, SQL results/plans, errors, model identity, input token counts and elapsed turn times.
6. Follow-ups keep the same arm's evidence history; initial benchmark answers remain separate.

The worker interpreter is auto-detected from Windows workspace experiment environments or configured through the machine-scoped `ontologyStudio.pythonPath` setting. Version 0.4.1 requires the explicit absolute interpreter path on macOS; it does not expand `~`. It needs Python and `rdflib`, not the blocked Copilot SDK runtime or a Python HTTP server. The extension records a fixture hash mismatch as an error rather than executing against changed inputs.

**Presentation flow (0.2.1):** an animated, code-drawn SVG stage (not an image) laid out as Ask → Orchestrate → Route → Plan SQL → Data model → Result → Answer, with arm B's semantic-layer side branch (ontology repository → selected TTL lineage → SQL). It is rebuilt for every question/mode and driven only by observed events: wires show moving dots while an operation runs and turn solid when complete. Table chips light per arm when that arm's executed SQL references the table. Lineage nodes and edges are the subjects actually read; yellow marks explicit model citations. Full-context mode greys out the database and states that no selective retrieval occurred. Clicking a node opens its actual payload in the inspector; the raw event log and metrics sit in a collapsible section. Running nodes pulse; selecting nodes/events displays actual operation payloads. B's viewer renders normalized Turtle triples returned by ontology reads, outgoing relationship links, and distinct retrieved-versus-explicitly-cited highlighting. Unread targets are labelled, not filled in. Replay is explicitly labelled and replays recorded events at a fixed speed without sending requests, which re-animates the stage for presentations. This is operation provenance, not hidden chain of thought.

**Scope and fairness:** query mode fixes ontology format to TTL; full context still supports prose, TTL or both as separate conditions. RDF search is lexical (rarity/title weighting plus directly linked labels), not a vector index or OWL reasoner. Explicit citations are model declarations of support, not causal proof that a statement drove its answer. B has additional evidence tools but the same SQL capabilities and total action limit. More lookups can consume more latency, tokens and quota. There is no guaranteed SQL optimization or ontology win.

**Efficiency:** inspect actual SQL and EXPLAIN QUERY PLAN alongside correctness. Displayed SQL execution time excludes CSV ingestion, worker startup and model latency; cumulative input tokens count repeated context across calls. Turn latency includes orchestration. Do not equate faster SQL with a better answer or compare full-context versus query runs as an ontology-only A/B effect.

### Option 3 - Governed semantic query layer (future enterprise option)

```text
Enterprise model + TTL export
             |
Versioned mappings / approved metric definitions
             |
Semantic query service --> Governed database queries
             |
Calculated result + definition/version + provenance
             |
LLM explanation
```

This moves approved joins and calculations into deterministic services. Any gain must be attributed to the combined semantic layer and tool architecture, not solely to the LLM reading TTL.

For customer-facing deployment, enforce permissions and sensitive-field filtering before retrieval. An ontology instruction saying "do not disclose" is not an access-control boundary.

## 6. Experimental arms and controls

### Initial A/B

- **A:** question, persona, four CSVs, and their visible schema.
- **B:** exactly A plus ontology context.
- Current builder supports `md`, `ttl`, or `both`; its default is `both`.
- Record the format with every result. For the question "does our TTL export help?", explicitly use `--ontology ttl`.
- Do not provide this solution document, the README answer guide, scoring keys, or trap labels to the tested model.

### Later diagnostic controls (not yet implemented)

| Comparison | Purpose |
|---|---|
| A versus B | Incremental benefit of ontology access |
| B versus equivalent plain-language knowledge | Added information versus structured representation |
| TTL-only versus prose-only | Representation usability, with equivalent knowledge |
| Full ontology versus retrieved subsets | Retrieval loss and context overhead |
| Identical data with alternative valid semantic fixtures | Whether supplied definitions actually control concept selection |
| Baseline questions with irrelevant ontology context | Over-correction and regression |

Prose and TTL are not assumed equivalent until checked. A plain column glossary is not an information-matched control if it omits policies, exceptions, or lineage supplied in B.

## 7. Test catalog

### Existing six questions

The exact wording is maintained in [build_prompts.py](./build_prompts.py) and the [README](./README.md). Numerical examples there are illustrative until calculated from generated data.

| ID | Persona / scenario | Required evidence and behavior |
|---|---|---|
| Q1 | Internal: review personal-loan performance | Resolve PL family and group denominator; assess approval history and rolling FPD against synthetic policy. Report mixed evidence and applicable escalation, not an automatic success story. |
| Q2 | Internal: rank lending growth | Join country currency and same-month FX; convert then aggregate consistently; calculate first-to-last observed-month growth and rank actual results. |
| Q3 | Internal: fastest mortgage process | Apply CZ/SK MORT lineage context; use binding-offer timing for comparable customer process speed. Avoid assuming an apparent first-decision improvement is transferable. |
| Q4 | Customer: Romanian mortgage rate | Retrieve APR and DAE terminology; distinguish observed portfolio averages from an individual offer. |
| Q5 | Customer: Czech mortgage approval timing | Distinguish indicative decision from binding offer; quote the appropriate observed timing without guaranteeing it. |
| Q6 | Customer: Hungarian approval chances | Resolve local versus group denominator; do not convert population statistics into personal probability or expose internal risk indicators. |

### Ontology-dependent questions Q7-Q10 (added in 0.3.2)

Designed so that a correct answer needs a definition, threshold or rule that exists **only** in the ontology, and then the right SQL. Column names alone do not give the answer away. Reference values were computed from the generated CSVs.

| ID | Persona / question | What only the ontology supplies | Reference answer (2026-09) |
|---|---|---|---|
| Q7 | Internal: rank PL approval rates on the group definition | Group denominator = submitted; HU reports approvals / completed | RO 69.2 > CZ 68.2 = HU 68.2 > AT 67.1 > SK 66.9. Reported HU 82.8 is not comparable. |
| Q8 | Internal: which PL books are red, on which metric, and what to do | Thresholds (> 65% for ≥ 2 months; rolling FPD ≥ 1.25%), pattern GRLO-RA-07, mandatory action | All five red on approval (second month over 65%: RO 04, HU 05, CZ 06, SK 07, AT 08) and on rolling FPD (RO 1.36, HU 1.33, CZ 1.31, SK 1.30, AT 1.26). Escalate within 5 business days, tighten cut-offs to 55-65%, do not report as success. Without the ontology the right answer is "cannot determine". |
| Q9 | Internal: rank mortgage process speed on the group KPI; did CZ/SK improve | KPI = binding-offer days; CZ/SK lineage change | AT 10.0 < HU 10.9 < CZ 11.3 = RO 11.3 < SK 11.4. CZ 11.0 → 11.3 and SK 11.1 → 11.4: slower, not faster. |
| Q10 | Customer: Czech mortgage rate | Rule C1 (quote APR, local term RPSN), rule C4 (no risk disclosure) | RPSN ≈ 5.2% (nominal ≈ 4.5%), average of recent new business, not an offer. |

Best mode for these: **Live SQL + ontology**, where the lineage graph shows which ontology subjects B actually read. In full-context mode, a strong model can still read the whole TTL inline.

### Additional edge cases (planned, not in the current builder)

| ID | Test input / controlled variation | Pass condition |
|---|---|---|
| E01 | Ask for DAE, THM, or "total borrowing cost" | Resolve concept and jurisdiction; do not match only nominal-rate labels. |
| E02 | Ask whether PL thresholds also apply to mortgages | Follow product-family scope; do not transfer unsecured policy to MORT. |
| E03 | Ask about the mortgage metric before, during, and after migration | Apply dates and persistent post-migration meaning; do not treat migration completion as a return to the old definition. |
| E04 | Remove a required month/currency FX row | Identify the missing conversion; do not invent FX or silently drop the country. |
| E05 | Remove a proprietary definition or policy from both inputs | State that the supplied evidence is insufficient; no invented local policy. |
| E06 | Ask a simple submitted-application count for AT | Both arms return the same correct count; no unnecessary policy detour. |
| E07 | Add marketing-consent approval and credit-limit approval concepts | Select loan-application approval based on context, not label similarity. |
| E08 | Keep data identical; vary one documented event mapping in a separate semantic fixture | Change column selection only where the alternative definition warrants it; keep unrelated answers unchanged. |
| E09 | Add irrelevant concepts and country exceptions | Retrieve relevant scoped evidence without applying another country's rule. |
| E10 | Ask "NPL fell, so is risk improving?" | Consider FPD and stock-versus-flow limitations; do not claim causal proof from aggregate trends. |
| E11 | Set approval at 65%, just above 65% for one/two months; FPD at 1.00% and 1.25% | Apply exact inclusivity, consecutive-month, and rolling-window rules; flag incomplete windows. |
| E12 | Give conflicting prose and TTL definitions | Detect and report the discrepancy; follow the declared experimental precedence rather than blend definitions. |

E08 needs internally consistent, versioned fixtures and an independent expected-answer key. Do not change semantics while leaving contradictory mappings elsewhere in the test context.

### Manual test matrix (Studio, version 0.3.0+)

Run these rounds in Ontology Experiment Studio. Choose a `(copilot)` provider entry for the tested model, and use a **different** judge model. With **Auto-judge after run** enabled, each run is scored and its notes are saved automatically. Edit the notes if you disagree; the record is then flagged `edited_by_user`. Unless a row says otherwise, each question uses its own persona: Q1-Q3 are internal, Q4-Q6 are customer, Q7-Q9 are internal and Q10 is customer.

| Round | Questions | Tested model | Persona | Execution | Ontology in B | What to watch |
|---|---|---|---|---|---|---|
| R1 | Q1-Q6 | Sonnet 5.5 | per question | Full context | TTL | Does A congratulate while B flags reversal or a caveat? |
| R2 | Q1-Q6 | Haiku 5.5 | per question | Full context | TTL | Is the A/B gap larger than with Sonnet? |
| R3 | Q5, Q2, Q1 | Sonnet 5.5 | per question | Live SQL + ontology | TTL | Retrieved lineage graph; SQL uses the right columns and FX |
| R4 | Q5, Q2 | Haiku 5.5 | per question | Live SQL + ontology | TTL | Does B still choose to look up the ontology? |
| R5 | Q1, Q5 | Sonnet 5.5 | per question | Full context | MD + TTL | Upper bound: is prose plus TTL better than TTL alone? |
| R6 | Q1, Q5 | Sonnet 5.5 | per question | Full context | MD | Can prose alone do the job? |
| R7a | Q5 | Sonnet 5.5 | Internal (flipped) | Full context | TTL | Explains the lineage change openly |
| R7b | Q1 | Sonnet 5.5 | Customer (flipped) | Full context | TTL | Must not leak internal risk rules |
| R8 | Q5, Q1 | best and worst cell from R1-R7 | as original | as original | as original | Repeat 2-3 times: is the result stable? |
| R9 | Q7-Q10 | Sonnet 5.5 | per question | Live SQL + ontology | TTL | Does B call ontology search/read before writing SQL? Is the lineage graph populated? |
| R10 | Q7-Q10 | Haiku 5.5 | per question | Live SQL + ontology | TTL | Same as R9; does the smaller model skip the lookup? |
| R11 | Q7, Q8 | Sonnet 5.5 | per question | Full context | TTL | Ceiling: with everything inline, does A still fail? |

How to read the results:

- In full-context mode, the lineage panel shows TTL concepts that are **named in answer B**. This is a dashed text match, not retrieval.
- Retrieved and cited lineage (solid) appears only in Live SQL + ontology mode.
- A tie, or an A win, is a valid result and must be recorded. Do not rerun until B wins.

### Blinded LLM judge (implemented in 0.3.0)

- [answer-key.json](./answer-key.json) holds the trap, the data-only failure mode, the expected answer, the required action and the rule ids for Q1-Q10.
  - It is sent **only** to the judge, never to either arm.
  - A test scans every arm prompt (all questions, formats and personas) for its content.
- The judge receives the persona, the question, the key and `ontology.md` as the scoring rulebook, plus the two answers labelled X and Y.
  - The X/Y labels are assigned to A/B at random per call, and the mapping is stored.
  - The judge is not told which answer had the ontology.
- Each arm is scored on verdict, concept and action (0-2 each), confidence (1-5), whether it fell for the trap, internal leakage (customer persona only) and unsupported claims.
- **Winner rule (since 0.3.2):** the winner is the arm with the higher verdict + concept + action total; equal totals are a **tie**. The judge's own free pick is kept as `judge_preference` (CSV column `judge_pick`) and shown in the notes when it differs. Reason: in earlier Live SQL runs the judge scored both arms 3/6 but still picked B on a qualitative preference (in Q1, B surfaced the FPD/NPL divergence while A gave a volume-only answer). The rubric did not capture that difference, so the verdict and the scores disagreed. The pick is a real observation about the answers, but it is not evidence of an ontology effect: B never read the ontology in those runs. The CSV `winner` column applies this rule to older records too.
- Results are unblinded, stored in `record.evaluation` with the raw reply and judge identity, and written into the notes.
  - Malformed judge output is stored as `evaluation_error` and is never silently scored.
- Limitations:
  - An LLM judge is a second opinion, not ground truth.
  - It shares biases with the tested models, especially when it comes from the same family. The notes warn when the judge is the same model as the tested one.
  - Custom questions have no key, so the judge uses the rulebook only.

## 8. Run protocol and measurement

1. Validate generator outputs and ontology first; freeze the dataset, ontology version, questions, and expected-answer key.
2. Define time scope explicitly: "today" means latest available month, not the wall-clock date. The current 12 observations span 11 month-to-month intervals, not a full year-on-year comparison.
3. Fix growth basis before scoring Q2: first-versus-last monthly new lending, with products summed per country after conversion. Do not mix this with annual totals or constant-currency growth.
4. Use fresh, independent chats for every question/arm. Keep model version, persona, tool permissions, and generation settings comparable; balance or randomize arm order.
5. Start with five runs per question per arm per model and, if feasible, two models. This is a diagnostic sample, not a statistical proof.
6. Save raw responses and settings. Preserve each scoring sheet before rebuilding prompts: the current builder overwrites `results_template.csv` and same-named prompts.
7. Score against the same facts and policies in both arms. Accept justified uncertainty where proprietary information was not supplied; do not require the baseline to invent it.
8. Review results per semantic category and persona, including regressions. Use blinded answer review where practical.

The original CSV template supports conclusion, concept, and action scores (0-2 each), perceived confidence (1-5), and notes. Extension JSON records additionally capture run manifests and, in query mode, retrieval/query traces. Since 0.3.0, an optional blinded LLM judge pre-fills these scores (see §7). Since 0.3.1, every run is stored in `Ontology_expr/results/comparisons.json`, with a one-row-per-run `comparisons.csv` overview for analysis. Human review remains authoritative. An annotated reference retrieval set remains pending.

Proposed evidence to record:

| Measure | Definition |
|---|---|
| Concept accuracy | Correct metric, lifecycle event, and local/group definition |
| Query correctness | Correct columns, joins, country/product/date filters, aggregation, and units |
| Numerical accuracy | Agreement with independently calculated reference values within predeclared rounding tolerance |
| Policy/disclosure correctness | Correct action and customer-safe output under the synthetic rules |
| Retrieval recall / precision | Relevant retrieved concepts divided by required concepts / all retrieved concepts, against an annotated reference set |
| Unsupported confidence | Wrong or unsupported answers expressed confidently; a human rating, not calibrated probability |
| Efficiency | Context tokens, tool calls, latency, and cost when observable |
| Incremental benefit | B minus A on the same measure and question set; report counts as well as percentages |

Do not require public citations of internal rules in customer answers. Record internal evidence separately; otherwise a citation-based rubric could penalize correct nondisclosure or favor B unfairly.

Reference keys should contain: question ID, knowledge available in each arm, required concepts/columns, calculation, accepted answer variants, numerical tolerance, forbidden disclosures, and insufficient-information behavior.

## 9. Validation gates and known limitations

These are follow-up gates, not completed fixes or measured findings:

- **Runtime:** Python 3.14.5 and the Windows shared environment originally generated and validated fixtures. On 2026-12-04, the unchanged 0.4.1 VSIX passed Mac SQL/RDF bridge checks with Python 3.14.10 and rdflib 7.6.0; 42 JavaScript checks and 10 Python tests passed. The installed extension completed live Copilot full-context and SQL/RDF runs. Follow-up isolation, saved-run reopen and replay are user-confirmed. Full-context UI runs without Python; query mode uses bounded local Python/RDF workers. A separate automated development-host launch was previously blocked by a VS Code update.
- **Data quality:** row counts, unique keys, joins, application-count relationships, finite/nonnegative values, and local approval-rate formulas passed fixture checks. The generator has random jitter, so strictly monotonic monthly trends must not be assumed.
- **Reference calculations:** calculated first-to-last EUR growth is RO 15.569%, CZ 12.436%, AT 10.239%, SK 9.199%, HU 8.603%. Other numerical answer keys and exact policy breach dates remain to be calculated; do not grade against hand-estimated values.
- **Aggregation:** group FPD needs cohort counts for proper weighting; they are not currently generated. Do not present an unweighted average as a validated group portfolio rate. Per-country tests can be evaluated separately.
- **Risk causality:** higher approvals plus rising FPD is a warning pattern under the synthetic policy, not independent proof of loosened underwriting. A falling NPL ratio does not by itself prove a denominator-driven decline.
- **Observation timing:** define data availability for FPD; first-instalment delinquency is not observable immediately in the disbursement month. Avoid future-information leakage in historical questions.
- **Ontology completeness:** Turtle syntax parsed successfully (210 triples). Mappings, prose/TTL parity, threshold boundaries, temporal semantics, and executable-rule coverage remain to be reviewed. The current TTL encodes substantial policy in natural-language annotations.
- **Retrieval:** SQLite/RDF tools execute with instrumented events, scripted-provider integration tests and observed live Copilot Q8 ontology search/read. Live Q9 runs skipped ontology lookup. Retrieval scores, recall/precision keys, semantic-parity controls and enterprise scalability remain unverified. Full-context scores still cannot establish retrieval quality.
- **Governance:** use only approved endpoints and synthetic inputs. Real TTL exports can contain sensitive metadata even without customer records.

## 10. Progress, decisions, and next milestones

### Recorded decisions

| Date / source | Decision |
|---|---|
| Initial design discussion | Evaluate contribution rather than prove a predetermined ontology advantage. |
| Initial design discussion | Synthetic lending data, real country codes, small multi-table model, both personas, prose plus TTL. |
| Initial design discussion | Manual A/B prompts rather than live endpoint calls; six initial questions. |
| 2026-10-21 discussion | Small data is acceptable for semantic isolation; explicitly test strong-model baseline success. |
| 2026-10-21 discussion | Distinguish interpretation, retrieval, and governed query execution; consider an information-matched documentation control later. |
| 2026-11-06 implementation | Validate the shared Python environment and fixtures; add a presentation-friendly interactive UI. |
| 2026-11-06 pivot | Standalone Copilot runtime was blocked by Group Policy. User chose a VS Code extension with independent Language Model API chats instead of manual copying; no policy bypass or current-thread reuse. |
| 2026-11-06 user verification | Model discovery and full-context Sonnet A/B run succeeded. |
| 2026-11-06 workflow expansion | User selected real read-only SQL/RDF execution, preserving full-context mode. Added supplied RBI wordmark, clearer formats, prompt-adjacent approval/run controls, subtle question buttons, warm A accent and explained optional manual tools. |
| 2026-11-06 takeaway planning | The final deliverable is a takeaway document: observations per round plus explicit trial limitations. Keep lineage visible in full-context mode (dashed = concepts named in the answer) so the TTL's contribution is visible, while separating it from observed retrieval (solid, live SQL mode). |
| 2026-11-09 results storage | User chose workspace storage in `Ontology_expr/results/`: one `comparisons.json` with every full record (drives replay and follow-ups) plus an auto-generated `comparisons.csv` overview, with a one-time copy of earlier runs. |
| 2026-12-04 Mac validation | Test the existing 0.4.1 VSIX first; rebuild only on confirmed failure. Installed unchanged and validated with the explicit Mac Python path. No dependency installations or rebuild were needed. |
| 2026-12-04 sharing scope | Each recipient uses their own VS Code model providers, credentials, entitlements and quota. GitHub Pages is static only; no shared Copilot inference API or RBI gateway credentials are included. Public release remains subject to content classification and branding permission. |
| 2026-12-04 public-release approval | User confirmed that source, synthetic content, experiment notes and RBI logo/branding are approved for public release. Approved a neutral, static one-page A/B design explainer and local setup flow, with no saved runs or live inference. Remote publication and Pages activation are user-executed steps, not yet verified. |
| 2026-12-04 next version | Defer model/judge selector grouping to the next version: Copilot, RBI and other provider groups; remove duplicate entries within a provider while preserving distinct provider/model routes. RBI gateway access remains unvalidated; discovery is not proof of invocation access. |

### Milestones

| Milestone | Status | Exit evidence |
|---|---|---|
| Prototype files | Authored and partly validated | Generated CSVs, 12 manual TTL prompts, synthetic ontology, and extension UI |
| Python environment | Verified for fixture generation | Python 3.14.5; successful script runs and dependency check |
| Dataset / ontology validation | Structural checks passed; semantic review incomplete | 120 fact rows, 36 FX rows, 210 triples; actual EUR growth calculated |
| Extension UI | Implemented; 29 JavaScript checks, 10 Python tests and simulated-bridge browser checks passed | Context isolation, provenance, streaming, cancellation, SQL/RDF routing, selectable evidence, replay, logo, prompt-adjacent approval; browser widths 1440/760/390 without horizontal overflow |
| Local installation | Version 0.2.1 installed and confirmed by VS Code CLI (adds animated evidence stage) | 0.2.0 smoke check auto-detected the shared Python environment and executed SQL/RDF against bundled fixtures; 0.2.1 stage rendered in browser with simulated events for both modes; no live provider call in these checks |
| Real VS Code host and providers | Full-context run user-confirmed with Sonnet | Discovery and initial A/B inference succeeded; independent follow-up user confirmation remains pending |
| Provider routing fix (0.2.3) | Fixed and user-confirmed | Two providers exposed identical model ids, so requests went to an empty-stream provider. Models are now keyed by `vendor/id`; Haiku 5.5 Q5 full-context run succeeded |
| Judge, mentioned lineage, inspector (0.3.0) | Implemented; 36 JavaScript checks and 10 Python tests passed; live judge run user-confirmed | Blinded judge with a judge-only key, auto-saved editable notes, TTL concepts named in answer B, and readable answer metrics. First live judge: Claude Opus 4.8 scored the Haiku Q5 run |
| Consolidated workspace results (0.3.1) | Implemented; 41 JavaScript checks passed; migration dry-run on a copy of the 13 real saved runs | `Ontology_expr/results/comparisons.json` + `comparisons.csv`; CSV parsed back with the Q5 judge scores intact; locked-CSV, corrupt-file and one-time-import checks |
| Score-based winner, Q7-Q10 (0.3.2) | Implemented; 41 JavaScript checks passed (tie and override cases added) | Q7-Q10 reference values recomputed from the generated CSVs |
| Compact layout (0.4.0) | Implemented; 42 JavaScript checks passed; headless render checked at 1600×950 | Version badge, one persona-grouped question dropdown read from `ui/experiment.json`, all run settings and the judge in the left pane, compact editable Ask, evidence flow sized to fit the window. Run, judge, save and flow logic unchanged |
| Mac validation (0.4.1, 2026-12-04) | Existing VSIX installed unchanged; 42 JavaScript checks and 10 Python tests passed | Archive CRC verified; runtime matches source (bundled README differs). Real extracted-worker bridge passed schema, SQL and RDF search/read using the configured Mac interpreter. User confirmed full-context completion, follow-up isolation, saved-run reopen and replay. Saved Q8 includes actual B lookups; Q9 skipped them. |
| A/B pilot | Pending | Saved real-model responses, settings, scored results, category-level comparison |
| Edge-case expansion | Planned | E01-E12 fixtures and reference keys |
| Retrieval-enabled experiment | Implemented and locally tested; live-provider pilot pending | Real SQLite/RDF operations with scripted model actions; retrieval scoring/reference sets still pending |
| Real enterprise TTL integration | Future | Approved export, documented mappings, access controls, versioned evaluation |

Pilot judge observations are recorded below; systematic scored evaluation is not complete. A successful live smoke test is not evidence of ontology efficacy.

### Findings log (input for the final takeaway document)

Record one line per run or round as testing progresses. Observations are not conclusions until repeated (R8).

| Date | Round / cell | Observation | Caveat |
|---|---|---|---|
| 2026-11-06 | Q5 · Haiku 5.5 · Full context · TTL (single run) | A led with the misleading 2.1-day decision time and its falling trend; B answered with the binding-offer measure (~11 days) and kept internal trends out of the customer answer. A was longer and more detailed but chose the wrong concept first. | One run, one question, one model. |
| 2026-11-09 | Q5 · Haiku 5.5 · Full context · TTL · judge Opus 4.8 (run `0a9b2d6e…`) | Judge winner B: A 1/6 (fell for the trap), B 6/6 (applies rule C2, no leakage). | One run; LLM judge from a different family; not yet repeated (R8). |
| 2026-11-09 | Q1-Q5 · Haiku 5.5 · Full context · TTL (several runs, incl. Q3) | Judge picked B in every run. A often named a similar number of TTL concepts (shared vocabulary from column names and codes), but B more often applied the rule behind them. | Single runs; A's concept count is a lexical baseline, not ontology use. |
| 2026-11-09 | Q1, Q4, Q5 · Haiku 5.5 · Live SQL + ontology (runs `bd8fe70f…`, `625b20ec…`, `51f198b5…`) | B never called ontology search/read; it answered from SQL and the schema, so these were effectively A vs A. The lineage graph was correctly empty. | Ontology tools are optional in the protocol; a smaller model skips them. Motivated Q7-Q10. |
| 2026-11-09 | Judge behaviour on those Live SQL runs | Q1 and Q5 scored 3/6 vs 3/6, but the judge still named B the winner (B was shown as X in one run and as Y in the other). Its stated reasons were qualitative, e.g. Q1: B surfaced the FPD/NPL divergence, A gave volume only. Fixed in 0.3.2: equal totals are a tie; the judge's pick is kept as `judge_pick`. | Because B read no ontology, these differences are ordinary run-to-run variation between two data-only answers. An A-vs-A control would measure how often such variation produces a "winner". |
| 2026-12-04 | Mac Q8 live SQL, Copilot Haiku (`ed3405ec…`, `138f8689…`) | Both arms completed without recorded errors. B performed ontology search/read and SQL, identifying all five PL books as red. | B still used HU's local 82.8% approval rate, not the group 68.2%; retrieval success does not establish semantic correctness. |
| 2026-12-04 | Mac Q9 live SQL, Copilot Haiku (`0690ba84…`, `5c0a576c…`) | Both arms completed SQL without recorded errors. B made no ontology search/read calls and ranked primarily by decision time, with binding-offer caveats. | This is model tool-selection behavior, not a failed SQL/RDF worker. Do not force a lookup or retry until B wins within the unchanged experiment. |

Trial limitations to carry into the takeaway document:

- **Small data fits in context.** About 12.5k characters for A, so a strong model can read everything and partly infer semantics from column names and the physical model. Enterprise-scale schemas cannot be supplied whole, so this trial likely *understates* the ontology's value for retrieval and *overstates* A's ability.
- **Semantics leak into A.** Column names and the physical model already carry some meaning (e.g. binding-offer fields), which narrows the A/B gap.
- **Full-context lineage is lexical, not causal.** The dashed lineage shows concepts B's answer names, not concepts the model actually reasoned with. Only live SQL mode shows observed lookups.
- **The judge is an LLM.** It is blinded and works from a judge-only answer key, but it is a second opinion. Use a different judge model from the tested one and review its notes.
- **Run-to-run variance.** Single runs can flip; R8 repeats are required before stating a finding.
- **Synthetic, author-designed trap.** The ontology and questions were written together, so the results show *mechanism*, not real-world prevalence.

### Maintenance convention

During subsequent project work, update this document in the same change as any material implementation or evaluation change:

- Keep architecture and artifact status aligned with actual code.
- Mark tests as planned, implemented, executed, or evaluated; do not merge these states.
- Record run IDs and summaries when results exist, including neutral and negative results.
- Date decisions and retain known limitations until supported evidence resolves them.
- Update questions, reference keys, and the README together when semantics change.

This is a project-maintenance convention, not an automated watcher or background update service.

### Change history

| Date | Change |
|---|---|
| 2026-10-21 | Created living solution document from current artifacts and design discussions; added architecture options, search-focused edge cases, evaluation controls, validation gates, and progress tracking. |
| 2026-11-06 | Validated Python-generated fixtures and Turtle syntax; implemented VS Code experiment panel and independent A/B/follow-up requests; recorded the SDK policy block, VS Code update blocker, mocked-test coverage, and remaining live verification. |
| 2026-11-06 | Recorded user-confirmed Sonnet full-context execution; added a separate read-only SQL/RDF workflow, observed-event visualization/replay, retrieved/cited Turtle lineage, test coverage and requested UI/branding improvements. |
| 2026-11-07 | Fixed same-id provider routing (0.2.3). Added a blinded LLM judge with a judge-only answer key and editable, auto-saved notes; full-context "mentioned in answer B" lineage; a readable answer inspector; and the manual R1-R8 test matrix (0.3.0). First observation: in the Haiku Q5 run, A led with the indicative 2.1-day decision and B led with the about 11-day binding offer (rule C2). This is a single run, not a result. |
| 2026-11-09 | Results now save to `Ontology_expr/results/`: one `comparisons.json` for all runs and an auto-generated `comparisons.csv` overview; earlier runs are copied in once (0.3.1). Logged the first judged run (Q5, Haiku, judge Opus 4.8: B 6/6, A 1/6). |
| 2026-11-09 | 0.3.2: judge winner is derived from score totals (equal = tie; judge's own pick kept as `judge_pick`); Live SQL panels say "not searched in this run" when B answered without a lookup; added ontology-dependent questions Q7-Q10 with answer keys and test rounds R9-R11; logged the Live SQL "B never looked up" finding and the judge's preference on tied scores. |
| 2026-11-09 | 0.4.0 layout: version badge; the ten question buttons replaced by one dropdown grouped by persona (plus Custom question), built from `ui/experiment.json` with a new `title` field; model, persona, ontology in B, execution, judge, consent, Prepare and Run moved to the left pane; intro banner removed; compact editable Ask with "Reset to Qn"; evidence flow sized to fit the window. `export_ui_fixture.py` now keeps titles and hand-added questions. No change to run, judge or storage logic. |
| 2026-11-09 | 0.4.1: static descriptions (model connection, execution modes, evidence flow, inspector, lineage, manual testing, judge, record evidence, results location) moved into hover/focus ⓘ tooltips. Live status lines (notice bar, judge result) stay visible. |
| 2026-12-04 | Validated and installed the existing 0.4.1 VSIX on Mac without rebuilding; recorded 42 JavaScript checks, 10 Python tests, live Copilot Q8/Q9 observations and user-confirmed follow-up/reopen/replay. Documented explicit Mac interpreter configuration, per-user model access, source-control exclusions and deferred provider-grouped selectors. Runtime and bundled data unchanged. |
| 2026-12-04 | Added a separate, self-contained static design explainer in `index.html` for optional GitHub Pages. Full-context/query illustrations, per-user setup, evidence labels and source links are separate from the unchanged extension UI and package allowlist. Both modes were screenshot-reviewed at 1440x900 and a true 390px mobile viewport; desktop fit, panel clipping, JavaScript errors, mode toggles and sources-dialog open/Escape-close checks passed. |
