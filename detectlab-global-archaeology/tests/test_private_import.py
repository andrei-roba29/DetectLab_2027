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
        # BEGIN/COMMIT + session settings + one \i line per file.
        self.assertEqual(len(lines), 405)
        self.assertIn("\\i 'D:/data/batch_0001.sql'", lines)
        # Supabase caps sessions at statement_timeout=120000; the spatial
        # attribution join needs longer, so the script lifts the cap itself.
        self.assertIn("SET LOCAL statement_timeout = 0;", lines)
        self.assertLess(lines.index("SET LOCAL statement_timeout = 0;"), len(lines) - 1)
        # The rendered script is a file, so length is irrelevant, but the old
        # per-file "-f" argv would have been ~30k characters here.
        self.assertGreater(len(script), 10000)

    def test_derive_rewrites_only_generated_sql(self):
        import tempfile

        output = Path(tempfile.mkdtemp())
        (output / "manifest.json").write_text("{}", encoding="utf-8")
        (output / "attribution.sql").write_text("stale\n", encoding="utf-8")
        (output / "validation.sql").write_text("stale\n", encoding="utf-8")
        (output / "batch_0001.sql").write_text("-- rows\n", encoding="utf-8")
        result = private.derive(private.ROOT, output)
        self.assertEqual(
            sorted(result["rewritten"]), ["attribution.sql", "validation.sql"]
        )
        self.assertIn("WITH bounds AS", (output / "attribution.sql").read_text())
        self.assertIn("DO $$", (output / "validation.sql").read_text())
        self.assertEqual((output / "batch_0001.sql").read_text(), "-- rows\n")

    def test_attribution_validates_boundaries_once(self):
        sql = private.attribution_sql()
        # ST_IsValid on the boundary side must be evaluated once per boundary,
        # never re-checked inside the join predicate.
        self.assertNotIn("ST_IsValid(b.geom)", sql)
        self.assertNotIn("ST_IsValid(geom) AND public.ST_Intersects", sql)
        self.assertEqual(sql.count("AND public.ST_IsValid(geom)"), 2)
        self.assertEqual(sql.count("JOIN bounds b"), 1)
        self.assertEqual(sql.count("FROM bounds b"), 1)

    def test_only_filter_skips_attribution_and_validation(self):
        chunks = private._chunks(
            self.MANIFEST, Path("/tmp/x"), ["source_settlements"]
        )
        labels = [label for label, _ in chunks]
        self.assertEqual(labels, ["schema", "source_settlements"])
        self.assertEqual([p.name for p in chunks[1][1]], ["batch_0004.sql"])




class ExpectedCountTests(unittest.TestCase):
    """Validation counts must describe what the isolated tables can hold."""

    def test_quality_issue_expectation_counts_distinct_ids(self):
        import json

        path = private.ROOT / "data/processed/quality_issues.jsonl"
        if not path.exists():
            self.skipTest("processed export not restored")
        ids = {
            json.loads(line)["issue_id"]
            for line in path.read_text(encoding="utf-8").splitlines()
            if line.strip()
        }
        counts = private.expected_counts(private.ROOT)
        self.assertEqual(counts[f"{private.SCHEMA}.quality_issues"], len(ids))
        # issue_id is the primary key, so the table can never exceed this.
        self.assertLessEqual(len(ids), sum(1 for line in path.read_text(encoding="utf-8").splitlines() if line.strip()))


class JsonRenderingTests(unittest.TestCase):
    """Every jsonb column must render as JSON, never as a Python repr."""

    COLUMN_SETS = (
        "SOURCE_COLUMNS",
        "IMPORT_RUN_COLUMNS",
        "SOURCE_RECORD_COLUMNS",
        "SETTLEMENT_COLUMNS",
        "REMOTE_SETTLEMENT_COLUMNS",
        "GEOMETRY_COLUMNS",
        "REMOTE_GEOMETRY_COLUMNS",
        "REMOTE_BOUNDARY_COLUMNS",
        "REMOTE_ATTRIBUTION_COLUMNS",
        "NAME_COLUMNS",
        "PERIOD_COLUMNS",
        "CHANGE_COLUMNS",
        "QUALITY_COLUMNS",
        "DEDUP_COLUMNS",
    )

    def test_every_jsonb_column_is_rendered_as_json(self):
        missing = []
        for name in self.COLUMN_SETS:
            for definition in getattr(private, name):
                if "jsonb" not in definition:
                    continue
                column = definition.split()[0]
                if column not in private.JSON_FIELDS:
                    missing.append(f"{name}.{column}")
        self.assertEqual(missing, [], f"jsonb columns rendered as text: {missing}")

    def test_dict_values_render_as_jsonb_anyway(self):
        self.assertEqual(
            private._render_value("not_a_known_json_column", {"a": 1}),
            '\'{"a":1}\'::jsonb',
        )
        self.assertEqual(private._render_value("not_a_known_json_column", [1, 2]), "'[1,2]'::jsonb")

    def test_boundary_batch_is_valid_json_sql(self):
        spec = private.boundary_specs(private.ROOT)[0]
        query = private.safe_insert_query(spec.table, spec.rows[:1], spec.columns, spec.primary_key)
        self.assertIn("::jsonb", query)
        self.assertNotIn("{'", query)


if __name__ == "__main__":
    unittest.main()
