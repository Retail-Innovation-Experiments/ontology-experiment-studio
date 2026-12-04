"""Export shared question/persona metadata for the VS Code UI; no answer keys."""

import json
from pathlib import Path

from build_prompts import QUESTIONS, SYSTEM
from validate_data import validate


def main() -> None:
    checks = validate()
    output = Path(__file__).resolve().parent / "ui" / "experiment.json"
    # Keep UI titles and questions that were added directly to experiment.json.
    existing = json.loads(output.read_text(encoding="utf-8")).get("questions", []) if output.exists() else []
    titles = {item["id"]: item["title"] for item in existing if item.get("title")}
    generated = [{"id": qid, **({"title": titles[qid]} if qid in titles else {}),
                  "persona": persona, "question": question}
                 for qid, persona, _, question in QUESTIONS]
    known = {item["id"] for item in generated}
    metadata = {
        "systems": SYSTEM,
        "questions": generated + [item for item in existing if item.get("id") not in known],
        "snapshot": {"rows": checks["fact_rows"], "triples": checks["ontology_triples"],
                     "months": checks["months"], "countries": ["AT", "CZ", "HU", "RO", "SK"]},
    }
    output.write_text(json.dumps(metadata, indent=2), encoding="utf-8")
    print(f"Exported shared question metadata to {output}")


if __name__ == "__main__":
    main()
