"""Validate the generated fixture and parse its ontology; no model calls."""

import csv
import json
import math
from pathlib import Path

from rdflib import Graph

HERE = Path(__file__).resolve().parent


def read_table(name: str) -> list[dict[str, str]]:
    with (HERE / "data" / name).open(encoding="utf-8", newline="") as source:
        return list(csv.DictReader(source))


def require(condition: bool, message: str) -> None:
    if not condition:
        raise ValueError(message)


def validate() -> dict[str, object]:
    countries = read_table("dim_country.csv")
    products = read_table("dim_product.csv")
    fx = read_table("dim_fx_rate.csv")
    facts = read_table("fact_lending_monthly.csv")
    require(len(countries) == 5 and len(products) == 2, "Unexpected dimension counts")
    require(len(facts) == 120 and len(fx) == 36, "Unexpected fact or FX counts")
    currencies = {row["country_code"]: row["currency"] for row in countries}
    product_ids = {row["product_code"] for row in products}
    rates = {(row["month"], row["currency"]): float(row["units_per_eur"]) for row in fx}
    require(len(currencies) == 5 and len(product_ids) == 2, "Duplicate dimension keys")
    require(len(rates) == len(fx), "Duplicate FX keys")
    require(all(math.isfinite(value) and value > 0 for value in rates.values()), "Invalid FX")
    keys = {(row["month"], row["country_code"], row["product_code"]) for row in facts}
    require(len(keys) == len(facts), "Duplicate fact keys")
    months = sorted({row["month"] for row in facts})
    require(months == [f"2025-{i:02d}" for i in range(10, 13)]
            + [f"2026-{i:02d}" for i in range(1, 10)], "Unexpected reporting months")
    volumes: dict[str, dict[str, float]] = {country: {} for country in currencies}
    for row in facts:
        country, month = row["country_code"], row["month"]
        require(country in currencies and row["product_code"] in product_ids, "Invalid fact FK")
        submitted, completed, approvals = (
            int(row[name]) for name in ("applications_submitted", "applications_completed", "approvals")
        )
        require(0 <= approvals <= completed <= submitted, f"Invalid application funnel: {row}")
        denominator = completed if country == "HU" else submitted
        require(abs(float(row["approval_rate_pct"]) - 100 * approvals / denominator) <= 0.051,
                f"Incorrect local approval rate: {country} {month}")
        for name in ("new_volume_local", "outstanding_local", "avg_time_to_decision_days",
                     "time_to_binding_offer_days", "apr_pct", "nominal_rate_pct",
                     "fpd_rate_pct", "npl_ratio_pct"):
            value = float(row[name])
            require(math.isfinite(value) and value >= 0, f"Invalid {name}: {country} {month}")
        currency = currencies[country]
        require(currency == "EUR" or (month, currency) in rates, "Missing FX join")
        rate = 1.0 if currency == "EUR" else rates[month, currency]
        volumes[country][month] = volumes[country].get(month, 0.0) + float(row["new_volume_local"]) / rate
    graph = Graph().parse(HERE / "ontology.ttl", format="turtle")
    growth = {country: round(100 * (values[months[-1]] / values[months[0]] - 1), 3)
              for country, values in volumes.items()}
    return {
        "fact_rows": len(facts), "fx_rows": len(fx), "months": months,
        "ontology_triples": len(graph), "eur_growth_pct": growth,
        "eur_growth_ranking": sorted(growth, key=lambda country: growth[country], reverse=True),
        "scope": "Fixture checks and Turtle syntax only; business semantics not certified",
    }


if __name__ == "__main__":
    print(json.dumps(validate(), indent=2))
