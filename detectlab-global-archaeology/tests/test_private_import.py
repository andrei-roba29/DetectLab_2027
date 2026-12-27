import re
import unittest
from pathlib import Path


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




class IndexNamingTests(unittest.TestCase):
    """Index names must converge with the applied foundation migration."""

    EXPECTED = {
        "source_records_canonical_idx",
        "source_records_source_entity_idx",
        "source_settlements_source_ids_idx",
        "settlement_geometries_canonical_idx",
        "settlement_geometries_geom_idx",
        "country_boundaries_geom_idx",
        "country_attributions_canonical_idx",
    }

    def test_index_names_match_the_applied_migration(self):
        sql = private.schema_sql()
        names = re.findall(r"CREATE INDEX IF NOT EXISTS (\w+)", sql)
        self.assertEqual(len(names), len(set(names)), "duplicate index statements")
        self.assertEqual(set(names), self.EXPECTED)
        self.assertEqual(set(private.INDEXES), self.EXPECTED)

    def test_no_schema_prefixed_index_duplicates(self):
        sql = private.schema_sql()
        self.assertNotIn("detectlab_global_source_records", sql)
        self.assertNotIn("detectlab_global_geometries", sql)
        self.assertNotIn("detectlab_global_boundaries", sql)
        self.assertNotIn("detectlab_global_attributions", sql)

    def test_index_targets_are_unchanged(self):
        sql = private.schema_sql()
        self.assertIn(
            "source_settlements_source_ids_idx ON detectlab_global.source_settlements "
            "USING GIN (source_ids);",
            sql,
        )
        self.assertIn(
            "settlement_geometries_geom_idx ON detectlab_global.settlement_geometries "
            "USING GIST (geom);",
            sql,
        )
        self.assertIn(
            "country_boundaries_geom_idx ON detectlab_global.country_boundaries "
            "USING GIST (geom);",
            sql,
        )


class PhasedApplyTests(unittest.TestCase):
    """Phased mode groups the package into per-table transactions."""

    MANIFEST = {
        "batches": [
            {"file": "batch_0001.sql", "table": "detectlab_global.source_catalog"},
            {"file": "batch_0002.sql", "table": "detectlab_global.source_records"},
            {"file": "batch_0003.sql", "table": "detectlab_global.source_records"},
            {"file": "batch_0004.sql", "table": "detectlab_global.source_settlements"},
        ]
    }

    def test_chunks_wrap_schema_and_validation(self):
        chunks = private._chunks(self.MANIFEST, Path("/tmp/x"), None)
        labels = [label for label, _ in chunks]
        self.assertEqual(
            labels,
            [
                "schema",
                "source_catalog",
                "source_records",
                "source_settlements",
                "attribution",
                "validation",
            ],
        )
        self.assertEqual(
            [p.name for p in chunks[2][1]], ["batch_0002.sql", "batch_0003.sql"]
        )
        self.assertEqual(
            [p.name for p in chunks[0][1]],
            ["pre_schema_preflight.sql", "schema.sql", "preflight.sql"],
        )

    def test_resume_skips_the_nonempty_guards(self):
        chunks = private._chunks(self.MANIFEST, Path("/tmp/x"), None, resume=True)
        self.assertEqual([p.name for p in chunks[0][1]], ["schema.sql"])

    def test_psql_script_avoids_command_line_limits(self):
        files = [Path("D:\\data\\batch_%04d.sql" % i) for i in range(1, 401)]
        script = private._psql_script(files)
        lines = script.splitlines()
        self.assertEqual(lines[0], "BEGIN;")
        self.assertEqual(lines[-1], "COMMIT;")
        self.assertEqual(len(lines), 402)
        self.assertEqual(lines[1], "\\i 'D:/data/batch_0001.sql'")
        # The rendered script is a file, so length is irrelevant, but the old
        # per-file "-f" argv would have been ~30k characters here.
        self.assertGreater(len(script), 10000)

    def test_only_filter_skips_attribution_and_validation(self):
        chunks = private._chunks(
            self.MANIFEST, Path("/tmp/x"), ["source_settlements"]
        )
        labels = [label for label, _ in chunks]
        self.assertEqual(labels, ["schema", "source_settlements"])
        self.assertEqual([p.name for p in chunks[1][1]], ["batch_0004.sql"])


if __name__ == "__main__":
    unittest.main()
