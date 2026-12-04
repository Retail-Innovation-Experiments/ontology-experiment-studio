"""Bounded local SQL and RDF evidence tools for the synthetic experiment."""

import csv
import hashlib
import json
import math
from pathlib import Path
import re
import sqlite3
import sys
import time

from rdflib import Graph, Literal, RDF, RDFS, URIRef

DATA_FILES = (
    "dim_country.csv", "dim_product.csv", "dim_fx_rate.csv",
    "fact_lending_monthly.csv",
)
TEXT_COLUMNS = {
    "month", "country_code", "country_name", "currency", "product_code",
    "product_name", "product_family", "secured",
}
INTEGER_COLUMNS = {"applications_submitted", "applications_completed", "approvals"}
NS = "https://example.org/ontology/grlo#"
SAFE_FUNCTIONS = {
    "abs", "avg", "coalesce", "count", "ifnull", "iif", "instr", "length",
    "like", "lower", "ltrim", "max", "min", "nullif", "replace", "round",
    "rtrim", "substr", "substring", "sum", "total", "trim", "typeof", "upper",
    "row_number", "rank", "dense_rank", "lag", "lead", "first_value", "last_value",
}


def fixture_hashes(root: Path) -> dict[str, str]:
    return {
        name: hashlib.sha256((root / "data" / name).read_bytes()).hexdigest()
        for name in DATA_FILES
    }


def database(root: Path) -> tuple[sqlite3.Connection, list[dict]]:
    connection = sqlite3.connect(":memory:")
    schema = []
    for name in DATA_FILES:
        with (root / "data" / name).open(newline="", encoding="utf-8") as source:
            reader = csv.DictReader(source)
            columns = reader.fieldnames
            if not columns or any(not re.fullmatch(r"[a-z_]+", col) for col in columns):
                raise ValueError(f"Invalid columns in {name}")
            types = [
                "TEXT" if col in TEXT_COLUMNS else
                "INTEGER" if col in INTEGER_COLUMNS else "REAL"
                for col in columns
            ]
            table = Path(name).stem
            ddl = f'CREATE TABLE "{table}" (' + ", ".join(
                f'"{col}" {kind}' for col, kind in zip(columns, types)
            ) + ")"
            connection.execute(ddl)
            rows = [
                [row[col] if kind == "TEXT" else int(row[col])
                 if kind == "INTEGER" else float(row[col])
                 for col, kind in zip(columns, types)]
                for row in reader
            ]
            connection.executemany(
                f'INSERT INTO "{table}" VALUES ({",".join("?" for _ in columns)})', rows
            )
            schema.append({"table": table, "ddl": ddl, "rows": len(rows)})
    connection.commit()
    connection.execute("PRAGMA query_only = ON")
    return connection, schema


def query(root: Path, sql: str) -> dict:
    if not isinstance(sql, str) or not sql.strip() or len(sql) > 16000:
        raise ValueError("SQL must be nonempty text of at most 16000 characters.")
    if not re.match(r"^\s*(SELECT|WITH)\b", sql, re.IGNORECASE):
        raise ValueError("Only one read-only SELECT/WITH statement is allowed.")
    connection, _ = database(root)
    tables = {Path(name).stem for name in DATA_FILES}

    def authorize(action, arg1, arg2, _database, _trigger):
        if action in (sqlite3.SQLITE_SELECT, sqlite3.SQLITE_RECURSIVE):
            return sqlite3.SQLITE_OK
        if action == sqlite3.SQLITE_READ and arg1 in tables:
            return sqlite3.SQLITE_OK
        if action == sqlite3.SQLITE_FUNCTION and (arg2 or "").lower() in SAFE_FUNCTIONS:
            return sqlite3.SQLITE_OK
        return sqlite3.SQLITE_DENY

    connection.set_authorizer(authorize)
    started = time.monotonic()
    ticks = 0

    def limit():
        nonlocal ticks
        ticks += 1
        return int(ticks > 2000 or time.monotonic() - started > 3)

    connection.set_progress_handler(limit, 1000)
    try:
        plan = [list(row) for row in connection.execute("EXPLAIN QUERY PLAN " + sql)]
        cursor = connection.execute(sql)
        columns = [column[0] for column in cursor.description]
        rows = [list(row) for row in cursor.fetchmany(2001)]
        if len(rows) > 2000:
            raise ValueError("Query exceeds 2000 rows. Aggregate/filter explicitly; nothing was silently truncated.")
        result = {
            "columns": columns, "rows": rows, "row_count": len(rows),
            "elapsed_ms": round((time.monotonic() - started) * 1000, 3),
            "query_plan": plan,
        }
        if len(json.dumps(result, allow_nan=False)) > 100000:
            raise ValueError("Query result exceeds 100000 characters. Narrow the query.")
        return result
    finally:
        connection.close()


def ontology_catalog(root: Path) -> tuple[Graph, dict[str, dict]]:
    graph = Graph().parse(root / "ontology.ttl", format="turtle")
    catalog = {}
    for subject in sorted(set(graph.subjects()), key=str):
        if not isinstance(subject, URIRef) or not str(subject).startswith(NS):
            continue
        identifier = "grlo:" + str(subject)[len(NS):]
        triples = sorted(graph.triples((subject, None, None)), key=lambda t: (str(t[1]), str(t[2])))
        links = [
            {"predicate": predicate.n3(graph.namespace_manager),
             "target": "grlo:" + str(obj)[len(NS):]}
            for _, predicate, obj in triples
            if isinstance(obj, URIRef) and str(obj).startswith(NS)
        ]
        lines = [
            f"{identifier} {predicate.n3(graph.namespace_manager)} {obj.n3(graph.namespace_manager)} ."
            for _, predicate, obj in triples
        ]
        # A normalized Turtle view retains exact graph triples, not inferred relationships.
        catalog[identifier] = {
            "id": identifier,
            "label": str(graph.value(subject, RDFS.label) or identifier),
            "ttl": "\n".join(lines), "relationships": links,
            "types": [str(obj).removeprefix(NS) for obj in graph.objects(subject, RDF.type)],
        }
    return graph, catalog


def ontology_search(root: Path, terms: list[str]) -> dict:
    if not isinstance(terms, list) or not 1 <= len(terms) <= 12 or any(
        not isinstance(term, str) or not term.strip() or len(term) > 100 for term in terms
    ):
        raise ValueError("Supply 1–12 nonempty search terms, each at most 100 characters.")
    graph, catalog = ontology_catalog(root)
    tokens = set(re.findall(r"[a-z0-9_]+", " ".join(terms).lower()))
    if not tokens:
        raise ValueError("Search terms must contain letters or digits.")
    documents = {}
    for identifier, item in catalog.items():
        linked_labels = " ".join(
            str(label) for _, _, obj in graph.triples((URIRef(NS + identifier[5:]), None, None))
            if isinstance(obj, URIRef) for label in graph.objects(obj, RDFS.label)
        )
        documents[identifier] = (item["ttl"] + " " + linked_labels).lower()
    weights = {
        token: math.log(1 + len(documents) / (1 + sum(token in text for text in documents.values())))
        for token in tokens
    }
    matches = []
    for identifier, item in catalog.items():
        title = (identifier + " " + item["label"]).lower()
        score = sum(weight * (int(token in documents[identifier]) + 4 * int(token in title))
                    for token, weight in weights.items())
        if score:
            matches.append({**item, "score": score})
    matches.sort(key=lambda item: (-item["score"], item["id"]))
    return {"matches": [
        {"id": item["id"], "label": item["label"], "score": item["score"],
         "preview": item["ttl"][:280]}
        for item in matches[:12]
    ], "total_matches": len(matches), "returned": min(len(matches), 12),
        "method": "Lexical RDF search with rarity/title weighting and directly linked labels; no OWL inference."}


def ontology_read(root: Path, ids: list[str]) -> dict:
    if not isinstance(ids, list) or not 1 <= len(ids) <= 12 or any(
        not isinstance(identifier, str) for identifier in ids
    ):
        raise ValueError("Supply 1–12 ontology subject IDs.")
    _, catalog = ontology_catalog(root)
    unknown = [identifier for identifier in ids if identifier not in catalog]
    if unknown:
        raise ValueError(f"Unknown ontology subject IDs: {unknown}")
    return {"subjects": [catalog[identifier] for identifier in dict.fromkeys(ids)],
            "prefixes": {
                "grlo": NS, "rdf": str(RDF), "rdfs": str(RDFS),
                "owl": "http://www.w3.org/2002/07/owl#",
                "skos": "http://www.w3.org/2004/02/skos/core#",
                "xsd": "http://www.w3.org/2001/XMLSchema#",
            }}


def dispatch(root: Path, request: dict) -> dict:
    hashes = fixture_hashes(root)
    expected = request.get("expected_hashes")
    if expected is not None:
        for name, digest in expected.items():
            actual = hashes.get(name) if name in hashes else (
                hashlib.sha256((root / "ontology.ttl").read_bytes()).hexdigest()
                if name == "ontology.ttl" else None
            )
            if actual != digest:
                raise ValueError(f"Fixture changed after preparation: {name}. Prepare again.")
    action = request.get("action")
    if action == "describe":
        connection, schema = database(root)
        connection.close()
        return {"schema": schema, "hashes": hashes, "engine": sqlite3.sqlite_version}
    if action == "query":
        return query(root, request.get("sql"))
    if action == "ontology_search":
        return ontology_search(root, request.get("terms"))
    if action == "ontology_read":
        return ontology_read(root, request.get("ids"))
    raise ValueError("Unknown evidence tool.")


if __name__ == "__main__":
    try:
        result = dispatch(Path(sys.argv[1]).resolve(), json.load(sys.stdin))
        print(json.dumps({"result": result}, ensure_ascii=True, allow_nan=False))
    except Exception as error:
        print(json.dumps({"error": f"{type(error).__name__}: {error}"}, ensure_ascii=True))
        sys.exit(1)
