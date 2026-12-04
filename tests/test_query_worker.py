import json
from pathlib import Path
import sqlite3
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from query_worker import dispatch, ontology_read, ontology_search, query

ROOT = Path(__file__).resolve().parents[1]


class EvidenceWorkerTests(unittest.TestCase):
    def test_schema_has_counts_and_types_without_rows(self):
        result = dispatch(ROOT, {"action": "describe"})
        self.assertEqual(len(result["schema"]), 4)
        fact = result["schema"][-1]
        self.assertEqual(fact["rows"], 120)
        self.assertIn('"approvals" INTEGER', fact["ddl"])
        self.assertIn('"month" TEXT', fact["ddl"])
        self.assertEqual(len(result["hashes"]), 4)

    def test_real_q5_query_returns_binding_offer_and_decision(self):
        result = query(ROOT, """
            SELECT month, avg_time_to_decision_days, time_to_binding_offer_days
            FROM fact_lending_monthly WHERE country_code='CZ' AND product_code='MORT'
            ORDER BY month DESC LIMIT 1
        """)
        self.assertEqual(result["columns"][0], "month")
        self.assertEqual(result["rows"][0], ["2026-09", 2.1, 11.3])
        self.assertTrue(result["query_plan"])

    def test_fx_join_retains_eur_countries_and_actual_growth_ranking(self):
        result = query(ROOT, """
            WITH volumes AS (
              SELECT f.month, f.country_code,
                SUM(CASE WHEN c.currency='EUR' THEN f.new_volume_local
                    ELSE f.new_volume_local / x.units_per_eur END) AS eur
              FROM fact_lending_monthly f JOIN dim_country c USING(country_code)
              LEFT JOIN dim_fx_rate x ON x.month=f.month AND x.currency=c.currency
              GROUP BY f.month, f.country_code
            )
            SELECT a.country_code, 100.0 * (b.eur/a.eur-1) growth
            FROM volumes a JOIN volumes b USING(country_code)
            WHERE a.month='2025-10' AND b.month='2026-09' ORDER BY growth DESC
        """)
        self.assertEqual([row[0] for row in result["rows"]], ["RO", "CZ", "AT", "SK", "HU"])

    def test_write_and_external_access_denied(self):
        for sql in [
            "DELETE FROM fact_lending_monthly", "ATTACH DATABASE 'file.db' AS extra",
            "PRAGMA table_info(fact_lending_monthly)",
            "SELECT load_extension('file')", "SELECT readfile('file')",
            "SELECT * FROM sqlite_master",
            "SELECT 1; DROP TABLE dim_country",
            "WITH n AS (SELECT 1) DELETE FROM dim_country",
        ]:
            with self.subTest(sql=sql), self.assertRaises((ValueError, sqlite3.Error)):
                query(ROOT, sql)
        self.assertEqual(query(ROOT, "SELECT COUNT(*) FROM fact_lending_monthly")["rows"], [[120]])

    def test_oversized_results_fail_instead_of_truncating(self):
        with self.assertRaisesRegex(ValueError, "2000 rows"):
            query(ROOT, "SELECT a.month FROM fact_lending_monthly a CROSS JOIN fact_lending_monthly b")

    def test_runaway_query_is_interrupted(self):
        with self.assertRaisesRegex(sqlite3.OperationalError, "interrupted"):
            query(ROOT, """
                WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n)
                SELECT SUM(x) FROM n
            """)

    def test_search_is_question_specific_and_read_returns_real_links(self):
        result = ontology_search(ROOT, ["binding", "approval", "Czech"])
        self.assertIn("grlo:TimeToBindingOffer", [item["id"] for item in result["matches"]])
        subjects = ontology_read(ROOT, ["grlo:TimeToBindingOffer", "grlo:BindingOffer"])
        metric = subjects["subjects"][0]
        self.assertIn('grlo:physicalColumn "time_to_binding_offer_days"', metric["ttl"])
        self.assertIn({"predicate": "grlo:measuresState", "target": "grlo:BindingOffer"},
                      metric["relationships"])
        # The normalized viewer content is valid Turtle, using the returned namespaces.
        from rdflib import Graph
        prefix = "\n".join(f"@prefix {key}: <{value}> ." for key, value in subjects["prefixes"].items())
        self.assertGreater(len(Graph().parse(data=prefix + "\n" + metric["ttl"], format="turtle")), 0)

    def test_invalid_or_empty_lookups_are_explicit(self):
        for ids in [[], ["grlo:DoesNotExist"], [123]]:
            with self.assertRaises(ValueError):
                ontology_read(ROOT, ids)
        with self.assertRaises(ValueError):
            ontology_search(ROOT, [])
        self.assertEqual(ontology_search(ROOT, ["nonexistentxyz"])["matches"], [])

    def test_snapshot_hash_mismatch_fails(self):
        with self.assertRaisesRegex(ValueError, "Fixture changed"):
            dispatch(ROOT, {"action": "query", "sql": "SELECT 1",
                            "expected_hashes": {"fact_lending_monthly.csv": "changed"}})

    def test_worker_result_is_json_serializable(self):
        result = query(ROOT, "SELECT SUM(approvals) approvals FROM fact_lending_monthly")
        self.assertIn("approvals", json.dumps(result, allow_nan=False))


if __name__ == "__main__":
    unittest.main()
