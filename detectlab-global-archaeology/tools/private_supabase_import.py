#!/usr/bin/env python3
"""Prepare or privately apply the isolated DetectLab global import.

``prepare`` never connects to a database.  ``apply`` is deliberately a separate
command and requires the operator to supply a private psql connection string.
No API keys, secrets, Edge Functions, or public endpoints are created.

The generated batches use ON CONFLICT DO NOTHING, never an update/upsert.  The
apply transaction also refuses to load when a core isolated table is nonempty.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterable, Iterator, Optional

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from detectlab_archaeology.sql import (  # noqa: E402
    CHANGE_COLUMNS,
    DEDUP_COLUMNS,
    GEOMETRY_COLUMNS,
    NAME_COLUMNS,
    PERIOD_COLUMNS,
    QUALITY_COLUMNS,
    SOURCE_COLUMNS,
    SOURCE_RECORD_COLUMNS,
    SETTLEMENT_COLUMNS,
    _sql_string,
    _sql_value,
    source_rows,
)

SCHEMA = "detectlab_global"
RUN_ID = "18cae031-db1f-5f6d-9b7a-24fc217e4318"
BOUNDARY_110_DATASET = "Natural Earth 1:110m Admin 0 Countries"
BOUNDARY_10_DATASET = "Natural Earth 1:10m Admin 0 Countries"

# Secondary index names must match the applied migration
# `detectlab_global_coverage_foundation` (20261227133408). The migration already
# created these exact names, and `CREATE INDEX IF NOT EXISTS` matches on name
# only, so any other spelling would silently add duplicate indexes to a database
# that already carries the foundation tables.
INDEXES = {
    "source_records_canonical_idx": f"{SCHEMA}.source_records (canonical_id)",
    "source_records_source_entity_idx": f"{SCHEMA}.source_records (source_id, source_entity_id)",
    "source_settlements_source_ids_idx": f"{SCHEMA}.source_settlements USING GIN (source_ids)",
    "settlement_geometries_canonical_idx": f"{SCHEMA}.settlement_geometries (canonical_id)",
    "settlement_geometries_geom_idx": f"{SCHEMA}.settlement_geometries USING GIST (geom)",
    "country_boundaries_geom_idx": f"{SCHEMA}.country_boundaries USING GIST (geom)",
    "country_attributions_canonical_idx": f"{SCHEMA}.country_attributions (canonical_id)",
}

JSON_FIELDS = {
    "entity_keys", "source_ids", "settlement_types", "attributes",
    "review_reasons", "blocking_reasons", "quality_profile", "romanized_forms",
    "date_qualifiers", "source_record_ids", "geometry_warnings", "details",
    "rejection_reasons", "payload", "raw_value", "raw_files", "field_allowlist",
    "excluded_fields", "file_inventory", "summary", "provenance", "row_counts",
    "properties",
}

IMPORT_RUN_COLUMNS = [
    "run_id uuid PRIMARY KEY",
    "started_at timestamptz NOT NULL",
    "finished_at timestamptz",
    "status text NOT NULL",
    "code_sha256 text",
    "registry_sha256 text",
    "notes text",
    "row_counts jsonb NOT NULL DEFAULT '{}'::jsonb",
]

# These are the columns created by the already-applied isolated foundation.
# Additional local lineage columns are added only inside detectlab_global.
REMOTE_SETTLEMENT_COLUMNS = [
    "canonical_id uuid PRIMARY KEY",
    "entity_keys jsonb NOT NULL",
    "source_ids jsonb NOT NULL",
    "source_entity_count integer NOT NULL",
    "display_name text",
    "settlement_types jsonb NOT NULL DEFAULT '[]'::jsonb",
    "attributes jsonb NOT NULL DEFAULT '{}'::jsonb",
    "review_reasons jsonb NOT NULL DEFAULT '[]'::jsonb",
    "blocking_reasons jsonb NOT NULL DEFAULT '[]'::jsonb",
    "production_eligible boolean NOT NULL",
    "review_status text NOT NULL DEFAULT 'pending'",
    "publication_status text NOT NULL DEFAULT 'unpublished'",
    "quality_profile jsonb NOT NULL DEFAULT '{}'::jsonb",
]
REMOTE_GEOMETRY_COLUMNS = [
    "geometry_id uuid PRIMARY KEY",
    "canonical_id uuid NOT NULL REFERENCES detectlab_global.source_settlements(canonical_id)",
    "entity_key text NOT NULL",
    "source_record_id uuid",
    "source_record_ids jsonb NOT NULL DEFAULT '[]'::jsonb",
    "geometry_type text NOT NULL",
    "wkt text NOT NULL",
    "geom public.geometry(Geometry,4326) NOT NULL",
    "geometry_hash text NOT NULL",
    "crs text NOT NULL DEFAULT 'EPSG:4326'",
    "geometry_role text NOT NULL",
    "geometry_quality text",
    "location_precision text",
    "is_representative boolean NOT NULL DEFAULT false",
    "attributes jsonb NOT NULL DEFAULT '{}'::jsonb",
    "provenance jsonb NOT NULL DEFAULT '{}'::jsonb",
]
REMOTE_BOUNDARY_COLUMNS = [
    "boundary_id text PRIMARY KEY",
    "country text NOT NULL",
    "country_code text",
    "iso_a3 text",
    "continent text",
    "subregion text",
    "geom public.geometry(Geometry,4326) NOT NULL",
    "properties jsonb NOT NULL DEFAULT '{}'::jsonb",
    "dataset text NOT NULL",
    "dataset_url text NOT NULL",
    "license text NOT NULL",
    "source_sha256 text NOT NULL",
]
REMOTE_ATTRIBUTION_COLUMNS = [
    "attribution_key text PRIMARY KEY",
    "canonical_id uuid NOT NULL REFERENCES detectlab_global.source_settlements(canonical_id)",
    "geometry_id uuid REFERENCES detectlab_global.settlement_geometries(geometry_id)",
    "country text",
    "country_code text",
    "method text NOT NULL CHECK (method IN ('ORIGINAL_SOURCE', 'SPATIAL_JOIN', 'VERIFIED_EXTERNAL_SOURCE', 'MANUAL_REVIEW', 'UNRESOLVED'))",
    "confidence text NOT NULL",
    "boundary_dataset text",
    "attribution_date timestamptz NOT NULL DEFAULT now()",
    "status text NOT NULL CHECK (status IN ('ATTRIBUTED', 'DISPUTED', 'UNRESOLVED'))",
    "reason text",
]


def _name(column: str) -> str:
    return column.split(" ", 1)[0]


def _create(table: str, columns: list[str]) -> str:
    return f"CREATE TABLE IF NOT EXISTS {table} (\n  " + ",\n  ".join(columns) + "\n);"


def _with_settlement_ref(columns: list[str]) -> list[str]:
    return [
        column.replace(
            "canonical_id uuid NOT NULL",
            "canonical_id uuid NOT NULL REFERENCES detectlab_global.source_settlements(canonical_id)",
            1,
        ) if column.startswith("canonical_id uuid NOT NULL") else column
        for column in columns
    ]


def _extra_columns(remote: list[str], local: list[str]) -> list[str]:
    remote_names = {_name(column) for column in remote}
    result = []
    for column in local:
        name = _name(column)
        if name in remote_names or name in {"canonical_id", "geometry_id"}:
            continue
        # Extra columns are nullable so an already-created, empty foundation can
        # be extended without rewriting or dropping any existing object.
        definition = column
        for token in (" PRIMARY KEY", " NOT NULL", " DEFAULT", " CHECK"):
            definition = definition.split(token, 1)[0]
        result.append(definition)
    return result


def schema_sql() -> str:
    statements = [
        f"CREATE SCHEMA IF NOT EXISTS {SCHEMA};",
        _create(f"{SCHEMA}.source_catalog", SOURCE_COLUMNS),
        _create(f"{SCHEMA}.import_runs", IMPORT_RUN_COLUMNS),
        _create(f"{SCHEMA}.source_records", SOURCE_RECORD_COLUMNS),
        _create(f"{SCHEMA}.source_settlements", REMOTE_SETTLEMENT_COLUMNS),
        _create(f"{SCHEMA}.settlement_geometries", REMOTE_GEOMETRY_COLUMNS),
        _create(f"{SCHEMA}.country_boundaries", REMOTE_BOUNDARY_COLUMNS),
        _create(f"{SCHEMA}.country_attributions", REMOTE_ATTRIBUTION_COLUMNS),
        _create(f"{SCHEMA}.staging_names", _with_settlement_ref(NAME_COLUMNS)),
        _create(f"{SCHEMA}.staging_periods", _with_settlement_ref(PERIOD_COLUMNS)),
        _create(f"{SCHEMA}.staging_changes", _with_settlement_ref(CHANGE_COLUMNS)),
        _create(f"{SCHEMA}.quality_issues", QUALITY_COLUMNS),
        _create(f"{SCHEMA}.dedup_candidates", DEDUP_COLUMNS),
        _create(f"{SCHEMA}.review_mappings", [
            "entity_key text PRIMARY KEY",
            "canonical_id uuid NOT NULL",
            "reviewed_by text",
            "reviewed_at timestamptz",
            "note text",
        ]),
        _create(f"{SCHEMA}.audit_events", [
            "event_id uuid PRIMARY KEY DEFAULT gen_random_uuid()",
            "run_id uuid",
            "event_type text NOT NULL",
            "details jsonb NOT NULL DEFAULT '{}'::jsonb",
            "created_at timestamptz NOT NULL DEFAULT now()",
        ]),
    ]
    extras = {
        f"{SCHEMA}.source_settlements": _extra_columns(REMOTE_SETTLEMENT_COLUMNS, SETTLEMENT_COLUMNS),
        f"{SCHEMA}.settlement_geometries": _extra_columns(REMOTE_GEOMETRY_COLUMNS, GEOMETRY_COLUMNS),
        f"{SCHEMA}.country_attributions": [
            "continent text",
            "boundary_id text",
            "match_count integer",
            "source_ids jsonb NOT NULL DEFAULT '[]'::jsonb",
            "entity_keys jsonb NOT NULL DEFAULT '[]'::jsonb",
            "source_record_ids jsonb NOT NULL DEFAULT '[]'::jsonb",
            "geometry_hash text",
            "provenance jsonb NOT NULL DEFAULT '{}'::jsonb",
        ],
    }
    for table, columns in extras.items():
        statements.extend(f"ALTER TABLE {table} ADD COLUMN IF NOT EXISTS {column};" for column in columns)
    statements.extend(
        f"CREATE INDEX IF NOT EXISTS {name} ON {target};"
        for name, target in INDEXES.items()
    )
    tables = [
        "source_catalog", "import_runs", "source_records", "source_settlements",
        "settlement_geometries", "country_boundaries", "country_attributions",
        "staging_names", "staging_periods", "staging_changes", "quality_issues",
        "dedup_candidates", "review_mappings", "audit_events",
    ]
    statements.append(f"REVOKE ALL ON SCHEMA {SCHEMA} FROM PUBLIC, anon, authenticated;")
    statements.append(f"GRANT USAGE ON SCHEMA {SCHEMA} TO service_role;")
    statements.append(f"REVOKE ALL ON ALL TABLES IN SCHEMA {SCHEMA} FROM PUBLIC, anon, authenticated;")
    statements.append(f"GRANT ALL ON ALL TABLES IN SCHEMA {SCHEMA} TO service_role;")
    for table in tables:
        statements.append(f"ALTER TABLE {SCHEMA}.{table} ENABLE ROW LEVEL SECURITY;")
        statements.append(f"REVOKE ALL ON {SCHEMA}.{table} FROM PUBLIC, anon, authenticated;")
        statements.append(f"GRANT ALL ON {SCHEMA}.{table} TO service_role;")
    statements.append("-- Intentionally no anon/authenticated policies or public download endpoint.")
    return "\n\n".join(statements) + "\n"


def _render_value(column: str, value: Any) -> str:
    # Any dict/list must become jsonb: stringifying it would emit a Python repr
    # with single quotes and Postgres would reject it as invalid JSON.
    if value is not None and (column in JSON_FIELDS or isinstance(value, (dict, list))):
        return _sql_string(json.dumps(value, ensure_ascii=False, separators=(",", ":"))) + "::jsonb"
    return _sql_value(column, value)


def safe_insert_query(table: str, rows: list[dict[str, Any]], columns: list[str], primary_key: str) -> str:
    names = [_name(column) for column in columns]
    values = []
    for row in rows:
        rendered = []
        for column, name in zip(columns, names):
            if name == "geom":
                if row.get("geojson") is not None:
                    geojson = json.dumps(row["geojson"], ensure_ascii=False, separators=(",", ":"))
                    rendered.append(f"public.ST_GeomFromGeoJSON({_sql_string(geojson)})")
                elif row.get("wkt") is not None:
                    rendered.append(f"public.ST_GeomFromText({_sql_string(str(row['wkt']))}, 4326)")
                else:
                    rendered.append("NULL")
            else:
                rendered.append(_render_value(name, row.get(name)))
        values.append("(" + ", ".join(rendered) + ")")
    return (
        f"INSERT INTO {table} (" + ", ".join(names) + ") VALUES\n"
        + ",\n".join(values)
        + f"\nON CONFLICT ({primary_key}) DO NOTHING;\n"
    )


@dataclass
class Spec:
    table: str
    columns: list[str]
    primary_key: str
    path: Optional[Path] = None
    rows: Optional[list[dict[str, Any]]] = None


@dataclass
class Batch:
    table: str
    query: str
    rows: int
    path: Path


def _iter_jsonl(path: Path) -> Iterator[dict[str, Any]]:
    with path.open(encoding="utf-8") as handle:
        for line_number, line in enumerate(handle, start=1):
            if not line.strip():
                continue
            value = json.loads(line)
            if not isinstance(value, dict):
                raise ValueError(f"{path}:{line_number} is not an object")
            yield value


def _rows(spec: Spec) -> Iterable[dict[str, Any]]:
    if spec.rows is not None:
        return iter(spec.rows)
    if spec.path is None:
        raise ValueError(f"No input for {spec.table}")
    return _iter_jsonl(spec.path)


def _batches(spec: Spec, max_rows: int, max_bytes: int) -> Iterator[Batch]:
    batch: list[dict[str, Any]] = []
    estimated = 0
    for row in _rows(spec):
        size = len(json.dumps(row, ensure_ascii=False).encode("utf-8")) + 200
        if batch and (len(batch) >= max_rows or estimated + size > max_bytes):
            yield _make_batch(spec, batch)
            batch = []
            estimated = 0
        batch.append(row)
        estimated += size
    if batch:
        yield _make_batch(spec, batch)


def _make_batch(spec: Spec, rows: list[dict[str, Any]]) -> Batch:
    # The path is filled by prepare; counts mode uses a stable placeholder.
    return Batch(spec.table, safe_insert_query(spec.table, rows, spec.columns, spec.primary_key), len(rows), Path("<counts>"))


def eligible_source_rows(root: Path) -> list[dict[str, Any]]:
    """Only sources cleared for ingestion are copied to the remote catalog."""
    return [row for row in source_rows(root) if row["ingested"]]


def import_run_row(root: Path) -> dict[str, Any]:
    summary = json.loads((root / "data/processed/run_summary.json").read_text(encoding="utf-8"))
    held = summary["licenses"]["held_source_ids"]
    return {
        "run_id": summary["run_id"],
        "started_at": summary["started_at"],
        "finished_at": summary["completed_at"],
        "status": "ok" if summary["ok"] else "failed",
        "code_sha256": summary["code_sha256"],
        "registry_sha256": summary["registry_sha256"],
        "notes": "Verified local ETL run; private database import is a separate explicit operation.",
        "row_counts": {
            "canonical": summary["canonical"],
            "source_records": summary["source_records"],
            "excluded_source_ids": held,
            "excluded_source_count": len(held),
        },
    }


def core_specs(root: Path) -> list[Spec]:
    processed = root / "data/processed"
    return [
        Spec(f"{SCHEMA}.source_catalog", SOURCE_COLUMNS, "id", rows=eligible_source_rows(root)),
        Spec(f"{SCHEMA}.import_runs", IMPORT_RUN_COLUMNS, "run_id", rows=[import_run_row(root)]),
        Spec(f"{SCHEMA}.source_records", SOURCE_RECORD_COLUMNS, "record_id", processed / "source_records.jsonl"),
        Spec(f"{SCHEMA}.source_settlements", SETTLEMENT_COLUMNS, "canonical_id", processed / "staging/settlements.jsonl"),
        Spec(f"{SCHEMA}.staging_names", NAME_COLUMNS, "name_id", processed / "staging/names.jsonl"),
        Spec(f"{SCHEMA}.staging_periods", PERIOD_COLUMNS, "period_id", processed / "staging/periods.jsonl"),
        Spec(f"{SCHEMA}.settlement_geometries", GEOMETRY_COLUMNS, "geometry_id", processed / "staging/geometries.jsonl"),
        Spec(f"{SCHEMA}.staging_changes", CHANGE_COLUMNS, "change_id", processed / "staging/changes.jsonl"),
        Spec(f"{SCHEMA}.quality_issues", QUALITY_COLUMNS, "issue_id", processed / "quality_issues.jsonl"),
        Spec(f"{SCHEMA}.dedup_candidates", DEDUP_COLUMNS, "candidate_id", processed / "dedup_candidates.jsonl"),
    ]


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def boundary_specs(root: Path) -> list[Spec]:
    directory = root / "data/raw/boundaries/natural_earth"
    provenance = json.loads((directory / "provenance.json").read_text(encoding="utf-8"))
    commit = provenance["commit"]
    by_path = {item["path"]: item for item in provenance["files"]}
    columns = REMOTE_BOUNDARY_COLUMNS
    specs = []
    keys = ["ADM0_A3", "NAME", "GEOUNIT", "SOVEREIGNT", "ISO_A2", "ISO_A3", "CONTINENT", "SUBREGION", "TYPE", "NOTE_ADM0", "NE_ID", "WIKIDATAID"]
    for filename, prefix, dataset in [
        ("ne_10m_admin_0_countries.geojson", "ne10", BOUNDARY_10_DATASET),
        ("ne_110m_admin_0_countries.geojson", "ne110", BOUNDARY_110_DATASET),
    ]:
        path = directory / filename
        document = json.loads(path.read_text(encoding="utf-8"))
        source = by_path[f"geojson/{filename}"]
        url = f"https://github.com/nvkelso/natural-earth-vector/blob/{commit}/geojson/{filename}"
        rows = []
        seen = set()
        for index, feature in enumerate(document["features"]):
            properties = feature.get("properties", {})
            geometry = feature.get("geometry")
            if not geometry:
                continue
            base = f"{prefix}:{properties.get('ADM0_A3') or properties.get('ISO_A3') or 'UNKNOWN'}:{properties.get('NE_ID') or index}"
            boundary_id = base
            suffix = 2
            while boundary_id in seen:
                boundary_id = f"{base}:{suffix}"
                suffix += 1
            seen.add(boundary_id)
            code = properties.get("ISO_A2")
            if not isinstance(code, str) or len(code) != 2 or not code.isalpha() or not code.isupper():
                code = None
            rows.append({
                "boundary_id": boundary_id,
                "country": properties.get("GEOUNIT") or properties.get("NAME") or properties.get("ADMIN"),
                "country_code": code,
                "iso_a3": properties.get("ADM0_A3") or properties.get("ISO_A3"),
                "continent": properties.get("CONTINENT"),
                "subregion": properties.get("SUBREGION"),
                "geom": None,
                "geojson": geometry,
                "properties": {key: properties.get(key) for key in keys if key in properties},
                "dataset": dataset,
                "dataset_url": url,
                "license": "Public domain",
                "source_sha256": source["sha256"],
            })
        specs.append(Spec(f"{SCHEMA}.country_boundaries", columns, "boundary_id", rows=rows))
    return specs


def all_specs(root: Path) -> list[Spec]:
    return core_specs(root) + boundary_specs(root)


def _line_key_counts(path: Path, key: str) -> tuple[int, int]:
    """(distinct key count, total line count) for a JSONL export."""
    keys: set[Any] = set()
    total = 0
    with path.open(encoding="utf-8") as handle:
        for line in handle:
            line = line.strip()
            if not line:
                continue
            total += 1
            keys.add(json.loads(line)[key])
    return len(keys), total


def expected_counts(root: Path) -> dict[str, int]:
    summary = json.loads((root / "data/processed/run_summary.json").read_text(encoding="utf-8"))
    related = summary["related_records"]
    counts = {
        f"{SCHEMA}.source_catalog": len(eligible_source_rows(root)),
        f"{SCHEMA}.import_runs": 1,
        f"{SCHEMA}.source_records": summary["source_records"]["total"],
        f"{SCHEMA}.source_settlements": related["staging"]["settlements"],
        f"{SCHEMA}.staging_names": related["staging"]["names"],
        f"{SCHEMA}.staging_periods": related["staging"]["periods"],
        f"{SCHEMA}.settlement_geometries": related["staging"]["geometries"],
        f"{SCHEMA}.staging_changes": related["staging"]["changes"],
        f"{SCHEMA}.quality_issues": summary["quality"]["issues"],
        f"{SCHEMA}.dedup_candidates": summary["deduplication"]["candidates"],
    }
    counts[f"{SCHEMA}.country_boundaries"] = sum(len(spec.rows or []) for spec in boundary_specs(root))
    # The ETL emits a few byte-identical issue records (same issue_id, same
    # payload and provenance); the isolated table keeps one row per issue
    # identity (`issue_id` is its primary key and DO NOTHING skips repeats), so
    # the exact-count assertion must count distinct ids, not export lines.
    distinct_issues, _ = _line_key_counts(
        root / "data/processed/quality_issues.jsonl", "issue_id"
    )
    counts[f"{SCHEMA}.quality_issues"] = distinct_issues
    return counts


def preflight_sql() -> str:
    tables = [
        "source_catalog", "import_runs", "source_records", "source_settlements",
        "settlement_geometries", "staging_names", "staging_periods", "staging_changes",
        "quality_issues", "dedup_candidates", "country_attributions",
    ]
    lines = ["DO $$", "BEGIN"]
    for table in tables:
        lines.append(
            f"  IF (SELECT count(*) FROM {SCHEMA}.{table}) <> 0 THEN\n"
            f"    RAISE EXCEPTION 'Refusing nonempty isolated table {SCHEMA}.{table}; inspect before import';\n"
            "  END IF;"
        )
    lines.extend(["END $$;", ""])
    return "\n".join(lines)


def pre_schema_preflight_sql() -> str:
    """Read-only check before DDL can alter any pre-existing isolated table."""
    tables = [
        "source_catalog", "import_runs", "source_records", "source_settlements",
        "settlement_geometries", "staging_names", "staging_periods", "staging_changes",
        "quality_issues", "dedup_candidates", "country_attributions",
    ]
    values = ", ".join(f"'{SCHEMA}.{table}'" for table in tables)
    return f"""DO $$
DECLARE
  target text;
  row_count bigint;
BEGIN
  FOREACH target IN ARRAY ARRAY[{values}] LOOP
    IF to_regclass(target) IS NOT NULL THEN
      EXECUTE format('SELECT count(*) FROM %s', target) INTO row_count;
      IF row_count <> 0 THEN
        RAISE EXCEPTION 'Refusing nonempty isolated table % before schema changes', target;
      END IF;
    END IF;
  END LOOP;
END $$;
"""


def attribution_sql() -> str:
    # Source labels are retained as labels, not silently rewritten as modern borders.
    source_label = f"""
INSERT INTO {SCHEMA}.country_attributions (
  attribution_key, canonical_id, geometry_id, country, country_code, method, confidence,
  boundary_dataset, attribution_date, status, reason, continent, boundary_id, match_count,
  source_ids, entity_keys, source_record_ids, geometry_hash, provenance
)
SELECT
  'source:' || s.canonical_id::text || ':' || label.value,
  s.canonical_id, NULL, label.value, NULL, 'ORIGINAL_SOURCE',
  CASE WHEN jsonb_array_length(s.attributes->'countries') = 1 THEN 'source_supplied' ELSE 'multiple_source_labels' END,
  NULL, now(),
  CASE WHEN jsonb_array_length(s.attributes->'countries') = 1 THEN 'ATTRIBUTED' ELSE 'DISPUTED' END,
  'Source-supplied country label; not independently verified against modern boundaries',
  NULL, NULL, NULL, s.source_ids, s.entity_keys, '[]'::jsonb, NULL,
  jsonb_build_object('run_id', '{RUN_ID}', 'source', 'source_supplied_label')
FROM {SCHEMA}.source_settlements s
CROSS JOIN LATERAL jsonb_array_elements_text(s.attributes->'countries') AS label(value)
WHERE jsonb_typeof(s.attributes->'countries') = 'array'
ON CONFLICT (attribution_key) DO NOTHING;
"""
    spatial = f"""
WITH bounds AS (
  -- One ST_IsValid per boundary (258 rows) instead of per join pair: invalid
  -- rings otherwise make GEOS repair geometry on every intersection test.
  SELECT boundary_id, country, country_code, continent, dataset, properties, geom
  FROM {SCHEMA}.country_boundaries
  WHERE dataset = '{BOUNDARY_10_DATASET}'
    AND public.ST_IsValid(geom)
),
matches AS (
  SELECT g.geometry_id, g.canonical_id, g.geometry_role, g.location_precision,
         g.source_record_ids, g.geometry_hash, g.provenance,
         s.source_ids, s.entity_keys,
         b.boundary_id, b.country, b.country_code, b.continent, b.dataset, b.properties,
         count(*) OVER (PARTITION BY g.geometry_id) AS match_count
  FROM {SCHEMA}.settlement_geometries g
  JOIN {SCHEMA}.source_settlements s ON s.canonical_id = g.canonical_id
  JOIN bounds b ON public.ST_Intersects(g.geom, b.geom)
  WHERE public.ST_IsValid(g.geom)
    AND (jsonb_typeof(s.attributes->'countries') IS DISTINCT FROM 'array'
         OR jsonb_array_length(s.attributes->'countries') = 0)
)
INSERT INTO {SCHEMA}.country_attributions (
  attribution_key, canonical_id, geometry_id, country, country_code, method, confidence,
  boundary_dataset, attribution_date, status, reason, continent, boundary_id, match_count,
  source_ids, entity_keys, source_record_ids, geometry_hash, provenance
)
SELECT
  geometry_id::text || ':' || boundary_id, canonical_id, geometry_id, country, country_code,
  'SPATIAL_JOIN',
  CASE
    WHEN match_count = 1
     AND properties->>'TYPE' IS DISTINCT FROM 'Disputed'
     AND properties->>'NOTE_ADM0' IS DISTINCT FROM 'Disputed'
     AND location_precision = 'precise' AND geometry_role <> 'representative_point'
    THEN 'unique_precise_boundary_match'
    WHEN match_count = 1
     AND properties->>'TYPE' IS DISTINCT FROM 'Disputed'
     AND properties->>'NOTE_ADM0' IS DISTINCT FROM 'Disputed'
    THEN 'approximate_boundary_match'
    ELSE 'multiple_or_disputed_boundary_matches'
  END,
  dataset, now(),
  CASE
    WHEN match_count = 1
     AND properties->>'TYPE' IS DISTINCT FROM 'Disputed'
     AND properties->>'NOTE_ADM0' IS DISTINCT FROM 'Disputed'
    THEN 'ATTRIBUTED' ELSE 'DISPUTED'
  END,
  CASE
    WHEN match_count > 1 THEN 'Multiple boundary matches; review alternatives'
    WHEN properties->>'TYPE' = 'Disputed' OR properties->>'NOTE_ADM0' = 'Disputed' THEN 'Disputed boundary metadata; review'
    WHEN location_precision <> 'precise' OR geometry_role = 'representative_point' THEN 'Unique match using approximate/original geometry; review precision'
    ELSE 'Unique PostGIS ST_Intersects match in EPSG:4326'
  END,
  continent, boundary_id, match_count, source_ids, entity_keys, source_record_ids, geometry_hash,
  provenance || jsonb_build_object('spatial_method', 'ST_Intersects', 'boundary_id', boundary_id)
FROM matches
ON CONFLICT (attribution_key) DO NOTHING;
"""
    unmatched = f"""
WITH bounds AS (
  SELECT geom FROM {SCHEMA}.country_boundaries
  WHERE dataset = '{BOUNDARY_10_DATASET}' AND public.ST_IsValid(geom)
)
INSERT INTO {SCHEMA}.country_attributions (
  attribution_key, canonical_id, geometry_id, country, country_code, method, confidence,
  boundary_dataset, attribution_date, status, reason, continent, boundary_id, match_count,
  source_ids, entity_keys, source_record_ids, geometry_hash, provenance
)
SELECT
  'unmatched:' || g.geometry_id::text, g.canonical_id, g.geometry_id, NULL, NULL, 'UNRESOLVED', 'none',
  NULL, now(), 'UNRESOLVED', 'No 1:10m boundary intersection; no nearest-country fallback',
  NULL, NULL, 0, s.source_ids, s.entity_keys, g.source_record_ids, g.geometry_hash,
  g.provenance || jsonb_build_object('run_id', '{RUN_ID}', 'reason', 'no_boundary_match')
FROM {SCHEMA}.settlement_geometries g
JOIN {SCHEMA}.source_settlements s ON s.canonical_id = g.canonical_id
WHERE public.ST_IsValid(g.geom)
  AND (jsonb_typeof(s.attributes->'countries') IS DISTINCT FROM 'array'
       OR jsonb_array_length(s.attributes->'countries') = 0)
  AND NOT EXISTS (SELECT 1 FROM bounds b WHERE public.ST_Intersects(g.geom, b.geom))
ON CONFLICT (attribution_key) DO NOTHING;
"""
    invalid = f"""
INSERT INTO {SCHEMA}.country_attributions (
  attribution_key, canonical_id, geometry_id, country, country_code, method, confidence,
  boundary_dataset, attribution_date, status, reason, continent, boundary_id, match_count,
  source_ids, entity_keys, source_record_ids, geometry_hash, provenance
)
SELECT
  'invalid:' || g.geometry_id::text, g.canonical_id, g.geometry_id, NULL, NULL, 'UNRESOLVED', 'none',
  NULL, now(), 'UNRESOLVED', 'Invalid original geometry; retained for review',
  NULL, NULL, 0, s.source_ids, s.entity_keys, g.source_record_ids, g.geometry_hash,
  g.provenance || jsonb_build_object('run_id', '{RUN_ID}', 'reason', 'invalid_geometry')
FROM {SCHEMA}.settlement_geometries g
JOIN {SCHEMA}.source_settlements s ON s.canonical_id = g.canonical_id
WHERE NOT public.ST_IsValid(g.geom)
ON CONFLICT (attribution_key) DO NOTHING;
"""
    missing = f"""
INSERT INTO {SCHEMA}.country_attributions (
  attribution_key, canonical_id, geometry_id, country, country_code, method, confidence,
  boundary_dataset, attribution_date, status, reason, continent, boundary_id, match_count,
  source_ids, entity_keys, source_record_ids, geometry_hash, provenance
)
SELECT
  'missing-entity:' || s.canonical_id::text, s.canonical_id, NULL, NULL, NULL, 'UNRESOLVED', 'none',
  NULL, now(), 'UNRESOLVED', 'Missing original geometry; retained in staging',
  NULL, NULL, 0, s.source_ids, s.entity_keys, '[]'::jsonb, NULL,
  jsonb_build_object('run_id', '{RUN_ID}', 'reason', 'missing_geometry')
FROM {SCHEMA}.source_settlements s
WHERE NOT EXISTS (SELECT 1 FROM {SCHEMA}.settlement_geometries g WHERE g.canonical_id = s.canonical_id)
ON CONFLICT (attribution_key) DO NOTHING;
"""
    return "\n".join([source_label, spatial, unmatched, invalid, missing])


def validation_sql(root: Path) -> str:
    counts = expected_counts(root)
    lines = [
        "-- Post-load checks. Any failed assertion aborts the apply transaction.",
        "DO $$",
        "BEGIN",
    ]
    for table, expected in counts.items():
        lines.extend([
            f"  IF (SELECT count(*) FROM {table}) <> {expected} THEN",
            f"    RAISE EXCEPTION 'Count mismatch for {table}: expected {expected}';",
            "  END IF;",
        ])
    expected_values = ", ".join(f"('{table}', {expected}::bigint)" for table, expected in counts.items())
    actual_values = "\n  UNION ALL\n  ".join(
        f"SELECT '{table}' AS table_name, count(*) AS actual_count FROM {table}"
        for table in counts
    )
    count_report = (
        "SELECT e.table_name, e.expected_count, a.actual_count, "
        "(e.expected_count = a.actual_count) AS matches\n"
        f"FROM (VALUES {expected_values}) AS e(table_name, expected_count)\n"
        "JOIN (\n"
        f"  {actual_values}\n"
        ") AS a USING (table_name)\n"
        "ORDER BY table_name;"
    )
    lines.extend([
        f"  IF EXISTS (SELECT 1 FROM {SCHEMA}.source_settlements WHERE publication_status <> 'unpublished') THEN",
        "    RAISE EXCEPTION 'A settlement was unexpectedly published';",
        "  END IF;",
        f"  IF EXISTS (SELECT 1 FROM {SCHEMA}.settlement_geometries WHERE public.ST_SRID(geom) <> 4326) THEN",
        "    RAISE EXCEPTION 'Geometry SRID is not EPSG:4326';",
        "  END IF;",
        f"  IF EXISTS (SELECT 1 FROM {SCHEMA}.country_boundaries WHERE public.ST_SRID(geom) <> 4326) THEN",
        "    RAISE EXCEPTION 'Boundary SRID is not EPSG:4326';",
        "  END IF;",
        "  IF EXISTS (",
        "    SELECT 1 FROM pg_policies WHERE schemaname = 'detectlab_global'",
        "    AND (roles @> ARRAY['anon']::name[] OR roles @> ARRAY['authenticated']::name[])",
        "  ) THEN",
        "    RAISE EXCEPTION 'Unexpected anon/authenticated policy';",
        "  END IF;",
        "END $$;",
        "",
        count_report,
        "",
        f"SELECT status, method, count(*) FROM {SCHEMA}.country_attributions GROUP BY status, method ORDER BY status, method;",
        f"SELECT country, continent, count(*) FROM {SCHEMA}.country_attributions WHERE status = 'ATTRIBUTED' GROUP BY country, continent ORDER BY country, continent;",
        f"SELECT source_id, record_status, production_status, count(*) FROM {SCHEMA}.source_records GROUP BY source_id, record_status, production_status ORDER BY source_id, record_status, production_status;",
        f"SELECT count(*) AS duplicate_review_candidates, count(*) FILTER (WHERE auto_merged) AS auto_merged FROM {SCHEMA}.dedup_candidates;",
        f"SELECT count(*) AS missing_geometry_entities FROM {SCHEMA}.source_settlements s WHERE NOT EXISTS (SELECT 1 FROM {SCHEMA}.settlement_geometries g WHERE g.canonical_id = s.canonical_id);",
        f"SELECT count(*) AS invalid_geometries FROM {SCHEMA}.settlement_geometries WHERE NOT public.ST_IsValid(geom);",
        f"SELECT count(*) AS invalid_boundaries FROM {SCHEMA}.country_boundaries WHERE NOT public.ST_IsValid(geom);",
        "SELECT schemaname, tablename, rowsecurity FROM pg_tables WHERE schemaname = 'detectlab_global' ORDER BY tablename;",
        "SELECT grantee, table_name, privilege_type FROM information_schema.role_table_grants WHERE table_schema = 'detectlab_global' AND grantee IN ('anon', 'authenticated') ORDER BY grantee, table_name, privilege_type;",
        "",
    ])
    return "\n".join(lines)


def _input_files(root: Path) -> list[Path]:
    files = [
        root / "data/processed/run_summary.json",
        root / "data/processed/source_registry.json",
        root / "data/processed/source_records.jsonl",
        root / "data/processed/staging/settlements.jsonl",
        root / "data/processed/staging/names.jsonl",
        root / "data/processed/staging/periods.jsonl",
        root / "data/processed/staging/geometries.jsonl",
        root / "data/processed/staging/changes.jsonl",
        root / "data/processed/quality_issues.jsonl",
        root / "data/processed/dedup_candidates.jsonl",
        root / "data/raw/boundaries/natural_earth/provenance.json",
        root / "data/raw/boundaries/natural_earth/ne_10m_admin_0_countries.geojson",
        root / "data/raw/boundaries/natural_earth/ne_110m_admin_0_countries.geojson",
        root / "data/raw/boundaries/natural_earth/LICENSE.md",
    ]
    return files


def prepare(root: Path, output: Path, max_rows: int, max_bytes: int, counts_only: bool) -> dict[str, Any]:
    specs = all_specs(root)
    batches: list[Batch] = []
    for spec in specs:
        batches.extend(_batches(spec, max_rows, max_bytes))
    result = {
        "run_id": RUN_ID,
        "schema": SCHEMA,
        "executed": False,
        "batches": len(batches),
        "rows": sum(batch.rows for batch in batches),
        "max_batch_bytes": max((len(batch.query.encode("utf-8")) for batch in batches), default=0),
        "expected_counts": expected_counts(root),
    }
    issue_ids, issue_lines = _line_key_counts(
        root / "data/processed/quality_issues.jsonl", "issue_id"
    )
    result["quality_issue_dedup"] = {
        "export_lines": issue_lines,
        "distinct_issue_ids": issue_ids,
        "identical_duplicate_lines": issue_lines - issue_ids,
    }
    if counts_only:
        return result
    output.mkdir(parents=True, exist_ok=True)
    (output / "schema.sql").write_text(schema_sql(), encoding="utf-8")
    (output / "pre_schema_preflight.sql").write_text(pre_schema_preflight_sql(), encoding="utf-8")
    (output / "preflight.sql").write_text(preflight_sql(), encoding="utf-8")
    (output / "attribution.sql").write_text(attribution_sql(), encoding="utf-8")
    (output / "validation.sql").write_text(validation_sql(root), encoding="utf-8")
    manifest_batches = []
    for index, batch in enumerate(batches, start=1):
        path = output / f"batch_{index:04d}.sql"
        path.write_text(batch.query, encoding="utf-8")
        manifest_batches.append({
            "file": path.name,
            "table": batch.table,
            "rows": batch.rows,
            "bytes": path.stat().st_size,
            "sha256": _sha256(path),
        })
    inputs = [{"file": str(path.relative_to(root)), "sha256": _sha256(path)} for path in _input_files(root)]
    manifest = {
        "run_id": RUN_ID,
        "schema": SCHEMA,
        "executed": False,
        "source": "Verified local ETL run; no database connection used by prepare",
        "inputs": inputs,
        "expected_counts": result["expected_counts"],
        "batches": manifest_batches,
        "sql_files": ["pre_schema_preflight.sql", "schema.sql", "preflight.sql", "attribution.sql", "validation.sql"],
        "notes": "Apply only with a private operator-supplied connection. The apply transaction refuses nonempty core tables and uses DO NOTHING, never updates.",
    }
    (output / "manifest.json").write_text(json.dumps(manifest, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    result["output"] = str(output)
    result["manifest"] = str(output / "manifest.json")
    return result


def derive(root: Path, output: Path) -> dict[str, Any]:
    """Rewrite only the generated SQL files (no row batches, no data reads).

    The spatial attribution and validation SQL are generated rather than data
    derived, so a fix to either does not require re-preparing the whole 194 MiB
    package: this rewrites the two files in place and leaves batches untouched.
    """
    manifest = output / "manifest.json"
    if not manifest.exists():
        raise SystemExit(f"No manifest.json in {output}; run prepare first")
    rewritten = {}
    for name, text in (
        ("attribution.sql", attribution_sql()),
        ("validation.sql", validation_sql(root)),
    ):
        path = output / name
        path.write_text(text, encoding="utf-8")
        rewritten[name] = {"bytes": path.stat().st_size, "sha256": _sha256(path)}
    return {
        "run_id": RUN_ID,
        "schema": SCHEMA,
        "output": str(output),
        "rewritten": rewritten,
        "batches_untouched": True,
    }


def _chunks(
    manifest: dict[str, Any],
    output: Path,
    only: Optional[list[str]],
    resume: bool = False,
) -> list[tuple[str, list[Path]]]:
    """Group the package into independently committed chunks, in table order."""
    schema_files = [output / "schema.sql"]
    if not resume:
        schema_files = [
            output / "pre_schema_preflight.sql",
            output / "schema.sql",
            output / "preflight.sql",
        ]
    chunks: list[tuple[str, list[Path]]] = [("schema", schema_files)]
    order: list[str] = []
    by_table: dict[str, list[Path]] = {}
    for item in manifest["batches"]:
        name = str(item["table"]).split(".")[-1]
        if only and name not in only:
            continue
        if name not in by_table:
            by_table[name] = []
            order.append(name)
        by_table[name].append(output / item["file"])
    chunks.extend((name, by_table[name]) for name in order)
    if only:
        return chunks
    chunks.append(("attribution", [output / "attribution.sql"]))
    chunks.append(("validation", [output / "validation.sql"]))
    return chunks


def _psql_script(files: list[Path]) -> str:
    """One BEGIN/COMMIT script that includes each file with \\i.

    Passing every batch as its own ``-f`` argument overflows the Windows
    command line (32,767 characters) once a phase has a few hundred batches, so
    the file list goes into a client script instead.
    """
    lines = [
        "BEGIN;",
        # Supabase ships statement_timeout=120000; the spatial join legitimately
        # needs longer, and this is a single-purpose maintenance session.
        "SET LOCAL statement_timeout = 0;",
        "SET LOCAL idle_in_transaction_session_timeout = 0;",
        "SET LOCAL client_min_messages = warning;",
    ]
    for path in files:
        included = str(path).replace("\\", "/")
        lines.append(f"\\i '{included}'")
    lines.append("COMMIT;")
    return "\n".join(lines) + "\n"


def _run_psql(db_url: str, files: list[Path]) -> tuple[int, str]:
    """Run one BEGIN/COMMIT transaction over the given SQL files."""
    with tempfile.TemporaryDirectory() as directory:
        script = Path(directory) / "run.sql"
        script.write_text(_psql_script(files), encoding="utf-8")
        command = [
            "psql", db_url, "-X", "-v", "ON_ERROR_STOP=1", "-q", "-f", str(script)
        ]
        environment = dict(os.environ)
        environment["PGCLIENTENCODING"] = "UTF8"
        process = subprocess.run(
            command,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            env=environment,
        )
    message = process.stdout.decode("utf-8", errors="replace").replace(db_url, "[redacted]")
    return process.returncode, message


def apply_import(
    root: Path,
    output: Path,
    db_url: str,
    phased: bool = False,
    only: Optional[list[str]] = None,
    resume: bool = False,
) -> int:
    if not shutil.which("psql"):
        raise RuntimeError(
            "psql is required for the private apply step; install PostgreSQL client tools "
            "or use your Supabase SQL interface"
        )
    manifest = json.loads((output / "manifest.json").read_text(encoding="utf-8"))
    for item in manifest["batches"]:
        path = output / item["file"]
        if _sha256(path) != item["sha256"]:
            raise RuntimeError(f"Hash mismatch for {path}; refusing to apply")
    # Check existing rows before any DDL, then repeat the check after idempotent
    # schema creation for a fresh target.
    (output / "pre_schema_preflight.sql").write_text(
        pre_schema_preflight_sql(), encoding="utf-8"
    )
    chunks = _chunks(manifest, output, only, resume)
    if not chunks:
        print(f"No batches matched --only {only}", file=sys.stderr)
        return 2

    if not phased:
        files = [path for _, paths in chunks for path in paths]
        return_code, message = _run_psql(db_url, files)
        if message:
            print(message, end="")
        if return_code:
            print(
                "Private import failed; the transaction was rolled back.", file=sys.stderr
            )
        else:
            print("Private import committed and validation passed.")
        return return_code

    # Phased mode: one transaction per table, so WAL and table growth are
    # recycled between phases. Useful when the target volume is tight. Earlier
    # phases stay committed if a later one fails; rows are unpublished and the
    # load is idempotent (ON CONFLICT DO NOTHING), so it can be re-run.
    total = len(chunks)
    for index, (label, files) in enumerate(chunks, start=1):
        print(f"[{index}/{total}] {label} ...", flush=True)
        return_code, message = _run_psql(db_url, files)
        if message.strip():
            print(message, end="")
        if return_code:
            print(
                f"Phase '{label}' failed; earlier phases remain committed. "
                "Re-run the same command to resume (idempotent, DO NOTHING).",
                file=sys.stderr,
            )
            return return_code
    if only:
        print(
            "Selected tables imported. Attribution and validation were skipped; "
            "re-run without --only for the full load.",
            file=sys.stderr,
        )
        return 0
    print("Private import committed in phases and validation passed.")
    return 0



def main(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    prepare_parser = sub.add_parser("prepare", help="write ignored SQL artifacts without database access")
    prepare_parser.add_argument("--root", type=Path, default=ROOT)
    prepare_parser.add_argument("--output", type=Path)
    prepare_parser.add_argument("--counts", action="store_true", help="only report batch/count statistics")
    prepare_parser.add_argument("--max-rows", type=int, default=250)
    prepare_parser.add_argument("--max-bytes", type=int, default=750_000)
    derive_parser = sub.add_parser(
        "derive",
        help="rewrite the generated attribution/validation SQL without re-preparing batches",
    )
    derive_parser.add_argument("--root", type=Path, default=ROOT)
    derive_parser.add_argument("--output", type=Path, required=True)
    apply_parser = sub.add_parser("apply", help="explicit private transactional apply; requires psql")
    apply_parser.add_argument("--root", type=Path, default=ROOT)
    apply_parser.add_argument("--output", type=Path, required=True)
    apply_parser.add_argument("--db-url", required=True, help="operator-supplied private connection string; never print or store it")
    apply_parser.add_argument(
        "--phased",
        action="store_true",
        help="commit one transaction per table instead of one giant transaction (lower peak disk use)",
    )
    apply_parser.add_argument(
        "--only",
        help="comma-separated table names to load, e.g. source_settlements,settlement_geometries",
    )
    apply_parser.add_argument(
        "--resume",
        action="store_true",
        help="skip the nonempty-core-table guard when resuming a partially committed phased load",
    )
    args = parser.parse_args(argv)
    root = args.root.resolve()
    if args.command == "prepare":
        output = args.output or root / "sql/batches" / f"detectlab_global_{RUN_ID}"
        result = prepare(root, output.resolve(), args.max_rows, args.max_bytes, args.counts)
        print(json.dumps(result, indent=2, sort_keys=True))
        return 0
    if args.command == "derive":
        print(json.dumps(derive(root, args.output.resolve()), indent=2, sort_keys=True))
        return 0
    only = [name.strip() for name in (args.only or "").split(",") if name.strip()] or None
    return apply_import(
        root, args.output.resolve(), args.db_url, args.phased, only, args.resume
    )


if __name__ == "__main__":
    raise SystemExit(main())
