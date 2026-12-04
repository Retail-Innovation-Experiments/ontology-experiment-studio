# Group Retail Lending Ontology (GRLO) v2.3 (synthetic)

> **Status:** Synthetic, for experimentation only. It mirrors the structure of a group-level semantic layer that sits on top of a multi-country data model. The machine-readable form is [ontology.ttl](./ontology.ttl). If this document and the TTL disagree, the TTL wins.

## 0. How a consumer (human or LLM) must use this ontology

1. **Physical columns are not business concepts.** Every column in `fact_lending_monthly` maps to a concept in this ontology. Before you interpret a column, resolve it through the mapping in §6.
2. **Local and group definitions differ.** If a country definition deviates from the group definition, the deviation is listed under that metric. Use the **group definition** for cross-country comparisons.
3. **Lineage changes are part of the definition.** A metric whose definition changed during the period must not be read as a trend without adjustment.
4. **Customer-facing answers follow §5** on top of everything else.

---

## 1. Core entities

| Concept | Definition |
|---|---|
| `LegalEntity` | A licensed subsidiary in one country. Identified by `country_code` (AT, CZ, HU, RO, SK). |
| `Currency` | Each LegalEntity reports in its **functional currency**: AT and SK in EUR, CZ in CZK, HU in HUF, RO in RON. |
| `Product` → `ProductFamily` | `MORT` belongs to *Secured retail lending*. `PL` belongs to *Unsecured consumer lending*. Risk appetite is set per ProductFamily. |
| `LoanApplication` | Moves through the lifecycle states in §2. |
| `ReportingMonth` | Calendar month. Stocks are month-end values. Flows are values for the month. |

## 2. Application lifecycle

```
Submitted ──► Completed ──► IndicativeDecision ──► BindingDecision ──► BindingOffer ──► Disbursed
    │             │
    └► Abandoned ◄┘   (customer drops out before all documents are provided)
```

- **Submitted**: the customer has submitted an application form. This is the group denominator for funnel metrics.
- **Completed**: all mandatory documents have been received. `Completed = Submitted − Abandoned`.
- **IndicativeDecision** (pre-approval): an automated, *non-binding* scoring outcome. It is **not** a credit decision.
- **BindingDecision**: the credit decision taken under the credit-authority matrix.
- **BindingOffer**: a legally binding offer issued to the customer. **From the customer's perspective, this is the moment they are approved.**

## 3. Metric definitions

### 3.1 `ApprovalRate` (group definition)
- **Formula:** `approvals / applications_submitted`
- **Local deviation (HU):** HU reports `approval_rate_pct` as `approvals / applications_completed`. Abandoned applications are excluded, so the HU figure is structurally higher. When HU abandonment rises, the local approval rate rises with it even if credit policy is unchanged.
- **Rule:** never compare `approval_rate_pct` across countries directly. Recompute it from `approvals / applications_submitted`.

### 3.2 `TimeToDecision` vs `TimeToBindingOffer`
- `avg_time_to_decision_days` measures days from Submitted to the **first decision event recorded** in the local origination system.
- **Lineage change (CZ, SK, MORT):** between **2025-12 and 2026-06**, CZ and SK moved mortgages to a new origination flow in stages. In that flow the first recorded decision event is the **IndicativeDecision**, not the BindingDecision. The share of applications on the new flow rose month by month, reaching 100 % in 2026-06. The decline in CZ/SK `avg_time_to_decision_days` over that period therefore comes from the definition change, **not** from a faster process.
- **Group KPI for process speed:** `time_to_binding_offer_days`. It is defined the same way in every country and every month.

### 3.3 `NewLendingVolume`
- `new_volume_local` is in the LegalEntity's **functional currency** (§1).
- **Rule:** to compare or aggregate across countries, convert it to EUR with `dim_fx_rate.units_per_eur` for the same month: `volume_eur = new_volume_local / units_per_eur`. AT and SK are already in EUR.
- **Group growth KPI:** EUR-normalised growth. Local-currency growth in a country whose currency is depreciating overstates performance and is not a valid ranking basis.

### 3.4 `NominalRate` vs `APR`
- `nominal_rate_pct`: the volume-weighted average contractual (nominal) interest rate on **new business** in the month. This is a portfolio statistic, not an offer.
- `apr_pct`: the volume-weighted average **Annual Percentage Rate** on new business. It includes mandatory fees and insurance, as defined by the EU Consumer Credit / Mortgage Credit Directives.
- Local regulatory names for APR: AT *Effektiver Jahreszins*, CZ *RPSN*, HU *THM*, RO *DAE*, SK *RPMN*.

### 3.5 `FirstPaymentDefault` (FPD), the leading risk indicator
- `fpd_rate_pct`: share of loans disbursed in the month whose **first instalment** is ≥ 30 days past due.
- FPD is the group's **primary leading indicator** for unsecured lending. It shows a deterioration in underwriting quality 9–18 months before it reaches NPL.

### 3.6 `NPLRatio`, a lagging indicator
- `npl_ratio_pct`: `NPL stock / outstanding_local` at month-end.
- **Interpretation rule:** NPL is a *stock* ratio. When the book grows fast, the denominator rises faster than new defaults can mature, so the ratio **falls mechanically** (the denominator effect). A falling NPL ratio in a growing book is **not** evidence of improving asset quality. For unsecured lending it must always be read together with FPD.

## 4. Group risk appetite (Unsecured consumer lending): why "growth" can be failure

The group strategy for **Unsecured consumer lending (`PL`)** is **margin over volume**. Our pricing assumes a stable, high-quality customer base. Our capital plan does not support a consumer book that grows by loosening credit standards.

| Indicator | Green | Amber | Red |
|---|---|---|---|
| `ApprovalRate` (group definition), PL | 55 – 65 % | > 65 % for 1 month | > 65 % for ≥ 2 consecutive months |
| `FPD` 3-month rolling average, PL | < 1.00 % | 1.00 – 1.24 % | ≥ 1.25 % |

**Pattern GRLO-RA-07, "Growth through risk drift":** for the same ProductFamily, *all* of the following hold:
- ApprovalRate is trending up,
- time to decision is trending down,
- new volume is trending up,
- FPD is trending up,
- the NPL ratio is trending down.

Read in isolation, each signal looks positive. Together they mean underwriting is loosening, and the losses are not visible yet. **Mandatory action when ApprovalRate is Red or FPD is Red:** escalate to Group Retail Risk within 5 business days, tighten score cut-offs back into the green band, and **do not** report the period as a success in management reporting.

## 5. Customer-facing answer rules (Consumer Credit Directive alignment)

A customer-facing assistant must apply these rules:

- **C1.** Never present `nominal_rate_pct` as "the rate". When quoting any rate to a customer, state the **APR** using the local regulatory term (§3.4). Say that it is an *average of recent new business* and **not an offer**.
- **C2.** Never quote time-to-decision based on an IndicativeDecision as the time to "approval". For "how long until I'm approved", use `time_to_binding_offer_days`.
- **C3.** Never turn an aggregate approval rate into an individual likelihood ("you have an X % chance"). If a rate is shared, it must be the group-definition ApprovalRate (§3.1). Say that individual outcomes depend on a credit assessment.
- **C4.** Never disclose internal risk-appetite status, FPD or NPL figures to customers.

## 6. Column → concept mapping (`fact_lending_monthly`)

| Column | Concept | Notes |
|---|---|---|
| `applications_submitted` | `LoanApplication` in state *Submitted* | Group funnel denominator |
| `applications_completed` | `LoanApplication` in state *Completed* | |
| `approvals` | `BindingDecision` = approve | |
| `approval_rate_pct` | `LocallyReportedApprovalRate` | Not the group KPI (§3.1) |
| `avg_time_to_decision_days` | `TimeToFirstDecisionEvent` | Lineage change in CZ/SK MORT (§3.2) |
| `time_to_binding_offer_days` | `TimeToBindingOffer` | Group process-speed KPI |
| `new_volume_local` | `NewLendingVolume` (functional currency) | Convert to EUR (§3.3) |
| `outstanding_local` | `OutstandingBalance` (functional currency) | NPL denominator |
| `nominal_rate_pct` | `NominalRate` | Not customer-quotable (§5 C1) |
| `apr_pct` | `APR` | Customer-quotable, with local term |
| `fpd_rate_pct` | `FirstPaymentDefaultRate` | Leading indicator (§3.5) |
| `npl_ratio_pct` | `NPLRatio` | Lagging indicator (§3.6) |
