"""Generate a synthetic multi-country retail-lending star schema.

Every trend is smooth and month-over-month "positive" by standard business
logic. The traps only become visible through the definitions in ontology.md /
ontology.ttl. All numbers are synthetic.

Usage:  python generate_data.py            -> writes ./data/*.csv
"""

import csv
import os
import random

SEED = 42
MONTHS = [f"{2025 + (9 + i) // 12}-{(9 + i) % 12 + 1:02d}" for i in range(12)]  # 2025-10 .. 2026-09
N = len(MONTHS)
OUT_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data")

rng = random.Random(SEED)

COUNTRIES = [
    # code, name, currency
    ("AT", "Austria", "EUR"),
    ("CZ", "Czechia", "CZK"),
    ("HU", "Hungary", "HUF"),
    ("RO", "Romania", "RON"),
    ("SK", "Slovakia", "EUR"),
]

PRODUCTS = [
    # code, name, family, secured
    ("MORT", "Residential mortgage", "Secured retail lending", "Y"),
    ("PL", "Personal loan", "Unsecured consumer lending", "N"),
]

# Units of local currency per 1 EUR, month-end. (start, monthly drift)
FX = {"EUR": (1.0, 0.0), "CZK": (25.10, 0.0004), "HUF": (392.0, 0.011), "RON": (4.975, 0.0025)}

# Monthly growth of new lending volume in LOCAL currency.
VOLUME_GROWTH = {"AT": 0.009, "CZ": 0.011, "HU": 0.019, "RO": 0.016, "SK": 0.008}

BASE_APPS = {
    "MORT": {"AT": 2400, "CZ": 3100, "HU": 2700, "RO": 2200, "SK": 1900},
    "PL": {"AT": 5200, "CZ": 8800, "HU": 7400, "RO": 9600, "SK": 4300},
}
AVG_TICKET_LOCAL = {
    "MORT": {"AT": 210_000, "CZ": 3_900_000, "HU": 32_000_000, "RO": 390_000, "SK": 150_000},
    "PL": {"AT": 14_000, "CZ": 260_000, "HU": 3_200_000, "RO": 38_000, "SK": 9_500},
}
# Nominal rate (start, end) and APR spread over nominal (start, end), in %.
NOMINAL = {
    "MORT": {"AT": (3.6, 3.3), "CZ": (4.9, 4.5), "HU": (6.9, 6.4), "RO": (6.4, 5.6), "SK": (3.9, 3.6)},
    "PL": {"AT": (7.2, 6.9), "CZ": (8.9, 8.4), "HU": (13.5, 12.6), "RO": (11.2, 10.4), "SK": (8.1, 7.7)},
}
APR_SPREAD = {
    "MORT": {"AT": (0.5, 0.5), "CZ": (0.7, 0.7), "HU": (1.1, 1.2), "RO": (1.6, 1.8), "SK": (0.6, 0.6)},
    "PL": {"AT": (1.6, 1.7), "CZ": (2.1, 2.2), "HU": (2.8, 3.0), "RO": (2.6, 2.9), "SK": (1.8, 1.9)},
}
COUNTRY_OFFSET = {"AT": -0.01, "CZ": 0.0, "HU": 0.005, "RO": 0.01, "SK": -0.005}

# Mortgage time-to-decision (start, end) before any definition change.
MORT_DECISION_DAYS = {"AT": (9.5, 8.8), "CZ": (9.4, 9.4), "HU": (10.2, 9.6), "RO": (11.0, 10.1), "SK": (9.8, 9.8)}
MORT_BINDING_DAYS_CZ_SK = {"CZ": (10.8, 11.4), "SK": (11.1, 11.6)}

# CZ/SK progressively migrate the "decision" timestamp to an indicative
# pre-approval between Dec-2025 (index 2) and Jun-2026 (index 8).
ROLLOUT_START, ROLLOUT_END = 2, 8
INDICATIVE_DECISION_DAYS = 2.1


def lerp(a, b, i):
    return a + (b - a) * i / (N - 1)


def jitter(x, rel=0.01):
    return x * (1 + rng.gauss(0, rel))


def rollout_share(i):
    return min(1.0, max(0.0, (i - ROLLOUT_START) / (ROLLOUT_END - ROLLOUT_START)))


def fx_rate(ccy, i):
    start, drift = FX[ccy]
    return start * (1 + drift) ** i


def write_csv(name, header, rows):
    with open(os.path.join(OUT_DIR, name), "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(header)
        w.writerows(rows)


def main():
    os.makedirs(OUT_DIR, exist_ok=True)

    write_csv("dim_country.csv", ["country_code", "country_name", "currency"], COUNTRIES)
    write_csv("dim_product.csv", ["product_code", "product_name", "product_family", "secured"], PRODUCTS)

    fx_rows = []
    for i, m in enumerate(MONTHS):
        for ccy in ("CZK", "HUF", "RON"):
            fx_rows.append([m, ccy, round(jitter(fx_rate(ccy, i), 0.002), 4)])
    write_csv("dim_fx_rate.csv", ["month", "currency", "units_per_eur"], fx_rows)

    header = [
        "month", "country_code", "product_code",
        "applications_submitted", "applications_completed", "approvals", "approval_rate_pct",
        "avg_time_to_decision_days", "time_to_binding_offer_days",
        "new_volume_local", "outstanding_local",
        "nominal_rate_pct", "apr_pct",
        "fpd_rate_pct", "npl_ratio_pct",
    ]
    rows = []
    for i, month in enumerate(MONTHS):
        for cc, _, _ in COUNTRIES:
            for pc, _, _, _ in PRODUCTS:
                submitted = round(jitter(BASE_APPS[pc][cc] * 1.006 ** i, 0.008))

                if cc == "HU":
                    abandon = lerp(0.12, 0.18, i) if pc == "PL" else lerp(0.10, 0.13, i)
                else:
                    abandon = 0.11
                completed = round(submitted * (1 - jitter(abandon, 0.02)))

                if pc == "PL":
                    group_rate = lerp(0.61, 0.68, i) + COUNTRY_OFFSET[cc]
                else:
                    group_rate = lerp(0.720, 0.745, i) + COUNTRY_OFFSET[cc] / 2
                approvals = round(submitted * jitter(group_rate, 0.004))
                # HU reports approval rate on completed applications; all others on submitted.
                denom = completed if cc == "HU" else submitted
                approval_rate = round(100 * approvals / denom, 1)

                if pc == "MORT":
                    decision = lerp(*MORT_DECISION_DAYS[cc], i)
                    if cc in MORT_BINDING_DAYS_CZ_SK:
                        s = rollout_share(i)
                        decision = (1 - s) * decision + s * INDICATIVE_DECISION_DAYS
                        binding = lerp(*MORT_BINDING_DAYS_CZ_SK[cc], i)
                    else:
                        binding = decision + 1.2
                else:
                    decision = lerp(1.6, 1.1, i)
                    binding = decision + 0.4
                decision = round(jitter(decision, 0.015), 1)
                binding = round(jitter(binding, 0.01), 1)

                base_volume = BASE_APPS[pc][cc] * 0.65 * 0.85 * AVG_TICKET_LOCAL[pc][cc]
                volume = round(jitter(base_volume * (1 + VOLUME_GROWTH[cc]) ** i, 0.004))
                book_multiple = 140 if pc == "MORT" else 26
                outstanding = round(base_volume * book_multiple * (1 + VOLUME_GROWTH[cc] * 0.7) ** i)

                nominal = lerp(*NOMINAL[pc][cc], i)
                apr = nominal + lerp(*APR_SPREAD[pc][cc], i)
                nominal = round(nominal + rng.gauss(0, 0.02), 2)
                apr = round(apr + rng.gauss(0, 0.02), 2)

                if pc == "PL":
                    fpd = lerp(0.78, 1.36, i) + COUNTRY_OFFSET[cc] * 4
                    npl = lerp(3.5, 2.95, i)
                else:
                    fpd = lerp(0.12, 0.14, i)
                    npl = lerp(1.6, 1.45, i)
                fpd = round(max(0.05, fpd + rng.gauss(0, 0.015)), 2)
                npl = round(npl + rng.gauss(0, 0.02), 2)

                rows.append([month, cc, pc, submitted, completed, approvals, approval_rate,
                             decision, binding, volume, outstanding, nominal, apr, fpd, npl])

    write_csv("fact_lending_monthly.csv", header, rows)
    print(f"Wrote {len(rows)} fact rows for {MONTHS[0]}..{MONTHS[-1]} to {OUT_DIR}")


if __name__ == "__main__":
    main()
