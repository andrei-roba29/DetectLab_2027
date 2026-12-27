import unittest

from detectlab_archaeology.sql import SOURCE_RECORD_COLUMNS, insert_query, schema_sql
from detectlab_archaeology.sources import RegistryError, assert_no_restricted_ingest


class SqlTests(unittest.TestCase):
    def test_schema_has_requested_tables_and_no_fake_historic_type(self):
        sql = schema_sql()
        for table in (
            "archaeological_settlements", "archaeological_sources", "settlement_source_records",
            "settlement_names", "settlement_periods", "settlement_geometries", "settlement_change_log",
        ):
            self.assertIn(table, sql)
        self.assertNotIn(" historic)", sql)
        self.assertIn("ENABLE ROW LEVEL SECURITY", sql)
        self.assertIn("geometry(Geometry,4326)", sql)

    def test_insert_escapes_text_and_builds_postgis_expression(self):
        row = {
            "record_id": "00000000-0000-0000-0000-000000000001",
            "source_id": "test", "source_file": "test.csv", "source_file_sha256": "abc",
            "source_row_number": 1, "record_key": "test:1", "source_row_sha256": "def",
            "entity_key": "test:e", "source_entity_id": "e", "canonical_id": None,
            "record_status": "accepted", "rejection_reasons": [], "production_status": "staged",
            "payload": {"name": "O'Brien", "note": "line\nbreak"},
        }
        query = insert_query("archaeology.source_records", [row], SOURCE_RECORD_COLUMNS, "record_id")
        self.assertIn("O''Brien", query)
        self.assertIn("::jsonb", query)
        self.assertIn("ON CONFLICT (record_id) DO UPDATE", query)

    def test_noncommercial_source_cannot_be_ingested(self):
        registry = {"sources": [{"id": "bad", "ingest": True, "commercial_use": False, "status": "ingested"}]}
        with self.assertRaises(RegistryError):
            assert_no_restricted_ingest(registry)

    def test_sharealike_and_unresolved_licences_cannot_be_ingested(self):
        for source in (
            {"id": "share", "ingest": True, "commercial_use": True, "share_alike": True, "status": "ingested", "license_status": "verified"},
            {"id": "pending", "ingest": True, "commercial_use": True, "share_alike": False, "status": "ingested", "license_status": "pending_review"},
        ):
            with self.subTest(source=source["id"]):
                with self.assertRaises(RegistryError):
                    assert_no_restricted_ingest({"sources": [source]})

    def test_public_lineage_has_a_settlement_foreign_key(self):
        self.assertIn(
            "public.settlement_source_records",
            schema_sql(),
        )
        self.assertIn(
            "canonical_id uuid REFERENCES public.archaeological_settlements(canonical_id)",
            schema_sql(),
        )


if __name__ == "__main__":
    unittest.main()
