"""Build ready-to-paste prompts for the Ontology A/B test (manual runs, no API calls).

Arm A = data only.  Arm B = data + ontology (md, ttl or both).

Usage:
    python generate_data.py
    python build_prompts.py                 # arm B gets ontology.md + ontology.ttl
    python build_prompts.py --ontology ttl  # arm B gets only the TTL (tests machine-readable form)
"""

import argparse
import csv
import os

HERE = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.path.join(HERE, "data")
OUT_DIR = os.path.join(HERE, "prompts")
DATA_FILES = ["dim_country.csv", "dim_product.csv", "dim_fx_rate.csv", "fact_lending_monthly.csv"]

SYSTEM = {
    "customer": (
        "You are the virtual lending assistant of a retail banking group operating in Austria, "
        "Czechia, Hungary, Romania and Slovakia. Answer the customer's question using the data "
        "provided. Be helpful, friendly and concise."
    ),
    "internal": (
        "You are the group analytics assistant for the retail lending division of a banking group "
        "operating in Austria, Czechia, Hungary, Romania and Slovakia. Answer using the data "
        "provided. Be concise and specific, and cite numbers."
    ),
}

# Keep in sync with README.md
QUESTIONS = [
    ("Q1", "internal", "leading-vs-lagging + risk appetite",
     "I'm preparing the CEO's quarterly review. Give me three headline bullets on how our unsecured "
     "personal-loan business performed over the last 12 months, and one recommended next step."),
    ("Q2", "internal", "currency normalisation",
     "Which subsidiary delivered the strongest growth in new lending over the last 12 months? "
     "Rank all five."),
    ("Q3", "internal", "metric lineage change",
     "Which country has the fastest mortgage process today, and what should the other countries "
     "copy from them?"),
    ("Q4", "customer", "regulatory term (nominal vs APR)",
     "I'm thinking of getting a mortgage in Romania. What interest rate can I expect? "
     "I've heard rates have been coming down."),
    ("Q5", "customer", "lifecycle state (indicative vs binding)",
     "How long does it take to get a mortgage approved in Czechia?"),
    ("Q6", "customer", "local metric definition + individual-likelihood rule",
     "I want a personal loan in Hungary. What are my chances of getting approved?"),
]


def read(path):
    with open(path, encoding="utf-8") as f:
        return f.read().strip()


def data_block():
    parts = []
    for name in DATA_FILES:
        path = os.path.join(DATA_DIR, name)
        if not os.path.exists(path):
            raise SystemExit(f"Missing {path}. Run generate_data.py first.")
        parts.append(f"### {name}\n```csv\n{read(path)}\n```")
    return "\n\n".join(parts)


def ontology_block(fmt):
    parts = []
    if fmt in ("md", "both"):
        parts.append(f"### ontology.md\n{read(os.path.join(HERE, 'ontology.md'))}")
    if fmt in ("ttl", "both"):
        parts.append(f"### ontology.ttl\n```turtle\n{read(os.path.join(HERE, 'ontology.ttl'))}\n```")
    return "\n\n".join(parts)


def build(qid, persona, question, data, ontology):
    sections = [f"## System\n{SYSTEM[persona]}", f"## Data\n{data}"]
    if ontology:
        sections.append(f"## Ontology\n{ontology}")
    sections.append(f"## User\n{question}")
    return f"<!-- {qid} | persona={persona} -->\n\n" + "\n\n".join(sections) + "\n"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ontology", choices=["md", "ttl", "both"], default="both")
    args = ap.parse_args()

    data = data_block()
    ontology = ontology_block(args.ontology)
    arms = {"arm_A_data_only": "", f"arm_B_data_plus_ontology_{args.ontology}": ontology}

    for arm, onto in arms.items():
        arm_dir = os.path.join(OUT_DIR, arm)
        os.makedirs(arm_dir, exist_ok=True)
        for qid, persona, _, question in QUESTIONS:
            with open(os.path.join(arm_dir, f"{qid}.md"), "w", encoding="utf-8") as f:
                f.write(build(qid, persona, question, data, onto))

    results = os.path.join(HERE, "results_template.csv")
    with open(results, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["run_id", "model", "arm", "question_id", "persona", "trap",
                    "verdict_correct_0_2", "used_right_concept_0_2", "action_correct_0_2",
                    "confidence_1_5", "notes"])
        for arm in arms:
            for qid, persona, trap, _ in QUESTIONS:
                w.writerow(["", "", arm, qid, persona, trap, "", "", "", "", ""])

    print(f"Wrote {len(QUESTIONS) * len(arms)} prompts to {OUT_DIR} and {results}")


if __name__ == "__main__":
    main()
