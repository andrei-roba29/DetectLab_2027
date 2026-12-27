import csv
import json
from pathlib import Path
import tempfile
import unittest

from detectlab_archaeology.pipeline import run_etl
from detectlab_archaeology.export import export_outputs, write_reports
from detectlab_archaeology.sql import iter_load_batches


HEADER = [
    "ID", "SiteID", "Toponym", "Type", "Period", "subOcc", "StartDate", "EndDate",
    "duration", "Longitude", "Latitude", "Long_Cord", "Lat_Cord", "Notes", "LocQual", "Sources", "surveyLink",
]


def row(entity, name, kind, period, start, end, lon="33", lat="35"):
    return {
        "ID": entity, "SiteID": "survey-" + entity, "Toponym": name, "Type": kind,
        "Period": period, "subOcc": "0", "StartDate": start, "EndDate": end, "duration": "100",
        "Longitude": "", "Latitude": "", "Long_Cord": lon, "Lat_Cord": lat,
        "Notes": "", "LocQual": "A", "Sources": "Test publication", "surveyLink": "",
    }


class PipelineTests(unittest.TestCase):
    def make_project(self, root: Path):
        raw = root / "data" / "raw"
        source_dir = raw / "Cyprus_Settlements-1.0.0"
        source_dir.mkdir(parents=True)
        rows = [
            row("CY1", "Alpha", "settlement", "P1", "-1000", "-900"),
            row("CY1", "Alpha", "settlement", "P2", "-800", "-700"),
            row("CY2", "Burial", "cemetery", "P1", "-1000", "-900"),
            row("CY3", "Gamma", "settlement", "Unknown", "0", "0", "", ""),
        ]
        with (source_dir / "Cyprus_Settlements.csv").open("w", encoding="utf-8", newline="") as handle:
            writer = csv.DictWriter(handle, fieldnames=HEADER)
            writer.writeheader()
            writer.writerows(rows)
        registry = {
            "schema_version": 1,
            "sources": [
                {
                    "id": "cyprus_settlements", "label": "Test Cyprus", "status": "ingested", "ingest": True,
                    "license": "CC BY 4.0", "license_status": "test", "commercial_use": True,
                    "attribution_required": True, "share_alike": False, "source_url": "https://example.invalid",
                    "raw_files": [{"path": "Cyprus_Settlements-1.0.0/Cyprus_Settlements.csv", "role": "primary_phase_csv"}],
                },
                {
                    "id": "ghost_towns_wikidata", "label": "Held Ghost", "status": "excluded_test", "ingest": False,
                    "license": "CC0", "license_status": "test", "commercial_use": True,
                    "attribution_required": True, "share_alike": False, "excluded_fields": ["desc"],
                },
            ],
        }
        (root / "config").mkdir()
        (root / "config" / "source_registry.json").write_text(json.dumps(registry), encoding="utf-8")
        return root / "config" / "source_registry.json"

    def test_end_to_end_rollup_staging_and_rerun(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            registry = self.make_project(root)
            first = run_etl(root, registry_path=registry)
            self.assertTrue(first["ok"], first["checks"])
            self.assertEqual(first["source_records"]["total"], 4)
            self.assertEqual(first["source_records"]["accepted"], 3)
            self.assertEqual(first["source_records"]["rejected"], 1)
            self.assertEqual(first["canonical"]["total"], 2)
            self.assertEqual(first["canonical"]["production"], 1)
            self.assertEqual(first["canonical"]["staged"], 1)
            self.assertEqual(first["source_counts"]["cyprus_settlements"]["candidate_entities"], 2)
            production_path = root / "data" / "processed" / "production" / "settlements.jsonl"
            production = [json.loads(line) for line in production_path.read_text(encoding="utf-8").splitlines()]
            self.assertEqual(len(production), 1)
            self.assertNotIn("names", production[0])
            self.assertNotIn("periods", production[0])
            self.assertNotIn("geometries", production[0])
            self.assertEqual(production[0]["period_count"], 2)
            self.assertEqual(production[0]["geometry_count"], 1)
            first_ids = {item["canonical_id"] for item in production}
            first_run = first["run_id"]
            second = run_etl(root, registry_path=registry)
            self.assertTrue(second["ok"], second["checks"])
            self.assertEqual(second["run_id"], first_run)
            second_production = [json.loads(line) for line in production_path.read_text(encoding="utf-8").splitlines()]
            self.assertEqual({item["canonical_id"] for item in second_production}, first_ids)
            source_rows = [json.loads(line) for line in (root / "data" / "processed" / "source_records.jsonl").read_text(encoding="utf-8").splitlines()]
            self.assertEqual(len(source_rows), 4)
            self.assertEqual(len({item["record_id"] for item in source_rows}), 4)

            export_manifest = export_outputs(root)
            self.assertFalse(export_manifest["public_release"])
            geojson = json.loads((root / "exports" / "settlements.geojson").read_text(encoding="utf-8"))
            self.assertEqual(geojson["metadata"]["publication_status"], "unpublished")
            self.assertEqual(len(geojson["features"]), 1)
            self.assertEqual(
                {feature["properties"]["canonical_id"] for feature in geojson["features"]},
                first_ids,
            )
            reports = write_reports(root)
            self.assertTrue(all(path.is_file() for path in reports.values()))
            public_lineage_count = sum(
                batch.rows for batch in iter_load_batches(root)
                if batch.table == "public.settlement_source_records"
            )
            self.assertEqual(public_lineage_count, second["source_records"]["production"])


if __name__ == "__main__":
    unittest.main()
