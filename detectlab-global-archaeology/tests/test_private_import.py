import unittest

from tools import private_supabase_import as private


class PrivateImportTests(unittest.TestCase):
    def test_schema_is_isolated_and_private(self):
        sql = private.schema_sql()
        self.assertIn("CREATE SCHEMA IF NOT EXISTS detectlab_global", sql)
        self.assertIn("ENABLE ROW LEVEL SECURITY", sql)
        self.assertIn("REVOKE ALL ON SCHEMA detectlab_global FROM PUBLIC, anon, authenticated", sql)
        self.assertNotIn("public.archaeological_settlements", sql)
        self.assertNotIn("archaeology.staging_", sql)
        self.assertNotIn("canonical_group canonical_group", sql)

    def test_private_batches_never_update_existing_rows(self):
        row = {
            "record_id": "00000000-0000-0000-0000-000000000001",
            "source_id": "test",
            "source_file": "test.csv",
            "source_file_sha256": "abc",
            "source_row_number": 1,
            "record_key": "test:1",
            "source_row_sha256": "def",
            "entity_key": "test:e",
            "source_entity_id": "e",
            "canonical_id": None,
            "record_status": "accepted",
            "rejection_reasons": [],
            "production_status": "staged",
            "payload": {"name": "O'Brien"},
        }
        from detectlab_archaeology.sql import SOURCE_RECORD_COLUMNS
        query = private.safe_insert_query(
            "detectlab_global.source_records", [row], SOURCE_RECORD_COLUMNS, "record_id"
        )
        self.assertIn("ON CONFLICT (record_id) DO NOTHING", query)
        self.assertNotIn("DO UPDATE", query)
        self.assertIn("O''Brien", query)

    def test_attribution_uses_original_geometry_and_preserves_unresolved(self):
        sql = private.attribution_sql()
        self.assertIn("public.ST_Intersects(g.geom, b.geom)", sql)
        self.assertIn("no nearest-country fallback", sql)
        self.assertIn("Missing original geometry; retained in staging", sql)
        self.assertIn("ORIGINAL_SOURCE", sql)
        self.assertIn("DISPUTED", sql)

    def test_preflight_refuses_nonempty_core_tables(self):
        sql = private.preflight_sql()
        self.assertIn("Refusing nonempty isolated table detectlab_global.source_records", sql)
        self.assertIn("Refusing nonempty isolated table detectlab_global.country_attributions", sql)


if __name__ == "__main__":
    unittest.main()
