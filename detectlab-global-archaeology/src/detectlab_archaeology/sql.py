"""PostgreSQL/PostGIS schema and idempotent batched insert generation."""

from __future__ import annotations

from dataclasses import dataclass
import json
from pathlib import Path
from typing import Any, Iterable, Iterator, Optional


SETTLEMENT_COLUMNS = [
    "canonical_id uuid PRIMARY KEY",
    "canonical_group text NOT NULL",
    "entity_keys jsonb NOT NULL",
    "source_ids jsonb NOT NULL",
    "source_entity_count integer NOT NULL",
    "display_name text",
    "settlement_types jsonb NOT NULL",
    "attributes jsonb NOT NULL",
    "review_reasons jsonb NOT NULL",
    "blocking_reasons jsonb NOT NULL",
    "production_eligible boolean NOT NULL",
    "review_status text NOT NULL",
    "publication_status text NOT NULL",
    "quality_profile jsonb NOT NULL",
    "name_count integer NOT NULL DEFAULT 0",
    "period_count integer NOT NULL DEFAULT 0",
    "geometry_count integer NOT NULL DEFAULT 0",
    "change_count integer NOT NULL DEFAULT 0",
]
NAME_COLUMNS = [
    "name_id uuid PRIMARY KEY",
    "entity_key text NOT NULL",
    "canonical_id uuid NOT NULL",
    "source_record_id uuid",
    "provenance jsonb NOT NULL",
    "related_record_key text",
    "source_name_id text",
    "name_text text",
    "name_type text",
    "language text",
    "attested_form text",
    "romanized_forms jsonb NOT NULL",
    "association_certainty text",
    "transcription_accuracy text",
    "transcription_completeness text",
    "valid_after_year integer",
    "valid_before_year integer",
    "valid_after_bound text",
    "valid_before_bound text",
    "valid_after_original text",
    "valid_before_original text",
    "valid_after_year_system text",
    "valid_before_year_system text",
    "name_is_working_title boolean NOT NULL DEFAULT false",
]
PERIOD_COLUMNS = [
    "period_id uuid PRIMARY KEY",
    "entity_key text NOT NULL",
    "canonical_id uuid NOT NULL",
    "source_record_id uuid",
    "provenance jsonb NOT NULL",
    "source_period_id text",
    "period_label text",
    "period_type text NOT NULL",
    "start_year integer",
    "end_year integer",
    "start_year_upper integer",
    "end_year_lower integer",
    "start_bound text",
    "end_bound text",
    "date_semantics text NOT NULL",
    "chronology_confidence text NOT NULL",
    "date_qualifiers jsonb NOT NULL",
    "start_original text",
    "end_original text",
    "start_upper_original text",
    "end_lower_original text",
    "start_year_system text",
    "end_year_system text",
    "attributes jsonb NOT NULL",
]
GEOMETRY_COLUMNS = [
    "geometry_id uuid PRIMARY KEY",
    "entity_key text NOT NULL",
    "canonical_id uuid NOT NULL",
    "source_record_id uuid",
    "provenance jsonb NOT NULL",
    "source_record_ids jsonb NOT NULL",
    "source_location_id text",
    "geometry_type text NOT NULL",
    "wkt text NOT NULL",
    "geometry_hash text NOT NULL",
    "crs text NOT NULL DEFAULT 'EPSG:4326'",
    "geometry_role text NOT NULL",
    "geometry_quality text",
    "location_precision text",
    "accuracy_radius_m double precision",
    "association_certainty text",
    "is_representative boolean NOT NULL DEFAULT false",
    "valid_after_year integer",
    "valid_before_year integer",
    "valid_after_bound text",
    "valid_before_bound text",
    "valid_after_original text",
    "valid_before_original text",
    "valid_after_year_system text",
    "valid_before_year_system text",
    "geometry_warnings jsonb NOT NULL",
    "attributes jsonb NOT NULL",
    "geom public.geometry(Geometry,4326) NOT NULL",
]
CHANGE_COLUMNS = [
    "change_id uuid PRIMARY KEY",
    "entity_key text NOT NULL",
    "canonical_id uuid NOT NULL",
    "source_record_id uuid",
    "provenance jsonb NOT NULL",
    "event_type text NOT NULL",
    "event_year integer",
    "event_start_year integer",
    "event_end_year integer",
    "event_start_year_upper integer",
    "event_end_year_lower integer",
    "event_bound text",
    "event_year_source integer",
    "event_year_system text",
    "event_original text",
    "details jsonb NOT NULL",
]
SOURCE_RECORD_COLUMNS = [
    "record_id uuid PRIMARY KEY",
    "source_id text NOT NULL",
    "source_file text NOT NULL",
    "source_file_sha256 text NOT NULL",
    "source_row_number integer NOT NULL",
    "record_key text NOT NULL",
    "source_row_sha256 text NOT NULL",
    "entity_key text NOT NULL",
    "source_entity_id text NOT NULL",
    "canonical_id uuid",
    "record_status text NOT NULL",
    "rejection_reasons jsonb NOT NULL",
    "production_status text NOT NULL",
    "payload jsonb NOT NULL",
]
QUALITY_COLUMNS = [
    "issue_id uuid PRIMARY KEY",
    "entity_key text NOT NULL",
    "source_id text NOT NULL",
    "source_entity_id text NOT NULL",
    "canonical_id uuid",
    "source_record_id uuid",
    "dimension text NOT NULL",
    "code text NOT NULL",
    "severity text NOT NULL",
    "message text NOT NULL",
    "raw_value jsonb",
]
DEDUP_COLUMNS = [
    "candidate_id uuid PRIMARY KEY",
    "entity_a_key text NOT NULL",
    "entity_b_key text NOT NULL",
    "canonical_id_a uuid NOT NULL",
    "canonical_id_b uuid NOT NULL",
    "source_id_a text NOT NULL",
    "source_id_b text NOT NULL",
    "method text NOT NULL",
    "name_similarity double precision NOT NULL",
    "distance_km double precision",
    "chronology_overlap boolean",
    "score_for_review_only double precision NOT NULL",
    "status text NOT NULL",
    "auto_merged boolean NOT NULL DEFAULT false",
    "review_note text NOT NULL",
]
SOURCE_COLUMNS = [
    "id text PRIMARY KEY",
    "label text NOT NULL",
    "status text NOT NULL",
    "ingested boolean NOT NULL",
    "license text NOT NULL",
    "license_status text NOT NULL",
    "commercial_use boolean",
    "attribution_required boolean",
    "share_alike boolean",
    "attribution text",
    "source_url text",
    "version text",
    "commit_sha text",
    "doi text",
    "raw_files jsonb NOT NULL",
    "field_allowlist jsonb",
    "excluded_fields jsonb",
    "notes text",
    "file_inventory jsonb NOT NULL",
]
IMPORT_COLUMNS = [
    "run_id uuid PRIMARY KEY",
    "started_at timestamptz NOT NULL",
    "completed_at timestamptz NOT NULL",
    "ok boolean NOT NULL",
    "summary jsonb NOT NULL",
    "input_inventory_sha256 text NOT NULL",
    "registry_sha256 text NOT NULL",
    "code_sha256 text NOT NULL",
]


def _columns_with_ref(columns: list[str], schema: str, table: str) -> list[str]:
    return [
        column.replace("canonical_id uuid NOT NULL", f"canonical_id uuid NOT NULL REFERENCES {schema}.{table}(canonical_id)", 1)
        if column.startswith("canonical_id uuid NOT NULL") else column
        for column in columns
    ]


def _columns_with_optional_ref(columns: list[str], schema: str, table: str) -> list[str]:
    return [
        column.replace("canonical_id uuid", f"canonical_id uuid REFERENCES {schema}.{table}(canonical_id)", 1)
        if column.startswith("canonical_id uuid") else column
        for column in columns
    ]


def _create_table(schema: str, name: str, columns: list[str]) -> str:
    return f"CREATE TABLE IF NOT EXISTS {schema}.{name} (\n  " + ",\n  ".join(columns) + "\n);"


def schema_sql() -> str:
    """Return the complete additive schema; existing archaeology tables are untouched."""

    statements = [
        "CREATE SCHEMA IF NOT EXISTS archaeology;",
        _create_table("public", "archaeological_sources", SOURCE_COLUMNS),
        _create_table("archaeology", "source_records", SOURCE_RECORD_COLUMNS),
        _create_table("archaeology", "staging_settlements", SETTLEMENT_COLUMNS),
        _create_table("archaeology", "staging_names", _columns_with_ref(NAME_COLUMNS, "archaeology", "staging_settlements")),
        _create_table("archaeology", "staging_periods", _columns_with_ref(PERIOD_COLUMNS, "archaeology", "staging_settlements")),
        _create_table("archaeology", "staging_geometries", _columns_with_ref(GEOMETRY_COLUMNS, "archaeology", "staging_settlements")),
        _create_table("archaeology", "staging_changes", _columns_with_ref(CHANGE_COLUMNS, "archaeology", "staging_settlements")),
        _create_table("archaeology", "quality_issues", QUALITY_COLUMNS),
        _create_table("archaeology", "dedup_candidates", DEDUP_COLUMNS),
        _create_table("archaeology", "import_runs", IMPORT_COLUMNS),
        _create_table("archaeology", "review_mappings", [
            "entity_key text PRIMARY KEY",
            "canonical_id uuid NOT NULL",
            "reviewed_by text",
            "reviewed_at timestamptz",
            "note text",
        ]),
        _create_table("public", "archaeological_settlements", SETTLEMENT_COLUMNS),
        _create_table("public", "settlement_names", _columns_with_ref(NAME_COLUMNS, "public", "archaeological_settlements")),
        _create_table("public", "settlement_periods", _columns_with_ref(PERIOD_COLUMNS, "public", "archaeological_settlements")),
        _create_table("public", "settlement_geometries", _columns_with_ref(GEOMETRY_COLUMNS, "public", "archaeological_settlements")),
        _create_table("public", "settlement_change_log", _columns_with_ref(CHANGE_COLUMNS, "public", "archaeological_settlements")),
        _create_table(
            "public", "settlement_source_records",
            _columns_with_optional_ref(SOURCE_RECORD_COLUMNS, "public", "archaeological_settlements"),
        ),
    ]
    statements.extend([
        "CREATE INDEX IF NOT EXISTS archaeological_settlements_source_idx ON public.archaeological_settlements USING GIN (source_ids);",
        "CREATE INDEX IF NOT EXISTS settlement_names_canonical_idx ON public.settlement_names (canonical_id);",
        "CREATE INDEX IF NOT EXISTS settlement_periods_canonical_idx ON public.settlement_periods (canonical_id);",
        "CREATE INDEX IF NOT EXISTS settlement_periods_years_idx ON public.settlement_periods (start_year, end_year);",
        "CREATE INDEX IF NOT EXISTS settlement_geometries_canonical_idx ON public.settlement_geometries (canonical_id);",
        "CREATE INDEX IF NOT EXISTS settlement_geometries_geom_idx ON public.settlement_geometries USING GIST (geom);",
        "CREATE INDEX IF NOT EXISTS settlement_change_log_canonical_idx ON public.settlement_change_log (canonical_id);",
        "CREATE INDEX IF NOT EXISTS settlement_source_records_entity_idx ON public.settlement_source_records (entity_key);",
        "CREATE INDEX IF NOT EXISTS archaeology_source_records_entity_idx ON archaeology.source_records (entity_key);",
        "CREATE INDEX IF NOT EXISTS archaeology_quality_entity_idx ON archaeology.quality_issues (entity_key);",
        "CREATE INDEX IF NOT EXISTS archaeology_dedup_pair_idx ON archaeology.dedup_candidates (canonical_id_a, canonical_id_b);",
        "COMMENT ON COLUMN public.settlement_periods.start_year IS 'Astronomical integer year: 0=1 BCE, -1=2 BCE, +1=AD 1. Original source values and year systems are retained in adjacent columns.';",
        "COMMENT ON COLUMN public.settlement_periods.end_year IS 'Astronomical integer year; see start_year. Null means unknown, not year zero.';",
        "COMMENT ON COLUMN public.settlement_geometries.geom IS 'WGS84 longitude/latitude geometry (SRID 4326). Representative and rough geometries retain explicit role/precision flags.';",
        "COMMENT ON TABLE public.archaeological_settlements IS 'Geometry-bearing, settlement-only production candidates. Rows are pending review and unpublished; no public read policy is created.';",
    ])
    public_tables = [
        "archaeological_sources", "archaeological_settlements", "settlement_names",
        "settlement_periods", "settlement_geometries", "settlement_change_log", "settlement_source_records",
    ]
    for table in public_tables:
        statements.append(f"ALTER TABLE public.{table} ENABLE ROW LEVEL SECURITY;")
        statements.append(f"REVOKE ALL ON public.{table} FROM PUBLIC, anon, authenticated;")
        statements.append(f"GRANT ALL ON public.{table} TO service_role;")
    statements.extend([
        "REVOKE ALL ON SCHEMA archaeology FROM PUBLIC, anon, authenticated;",
        "GRANT USAGE ON SCHEMA archaeology TO service_role;",
        "REVOKE ALL ON ALL TABLES IN SCHEMA archaeology FROM PUBLIC, anon, authenticated;",
        "GRANT ALL ON ALL TABLES IN SCHEMA archaeology TO service_role;",
        "ALTER TABLE archaeology.source_records ENABLE ROW LEVEL SECURITY;",
        "ALTER TABLE archaeology.staging_settlements ENABLE ROW LEVEL SECURITY;",
        "ALTER TABLE archaeology.staging_names ENABLE ROW LEVEL SECURITY;",
        "ALTER TABLE archaeology.staging_periods ENABLE ROW LEVEL SECURITY;",
        "ALTER TABLE archaeology.staging_geometries ENABLE ROW LEVEL SECURITY;",
        "ALTER TABLE archaeology.staging_changes ENABLE ROW LEVEL SECURITY;",
        "ALTER TABLE archaeology.quality_issues ENABLE ROW LEVEL SECURITY;",
        "ALTER TABLE archaeology.dedup_candidates ENABLE ROW LEVEL SECURITY;",
        "ALTER TABLE archaeology.import_runs ENABLE ROW LEVEL SECURITY;",
        "ALTER TABLE archaeology.review_mappings ENABLE ROW LEVEL SECURITY;",
        "-- Intentionally no INSERT/SELECT/UPDATE/DELETE policies for anon or authenticated.",
    ])
    return "\n\n".join(statements) + "\n"


JSON_COLUMNS = {
    "entity_keys", "source_ids", "settlement_types", "attributes", "review_reasons",
    "blocking_reasons", "quality_profile", "romanized_forms", "date_qualifiers",
    "source_record_ids", "geometry_warnings", "details", "rejection_reasons", "payload",
    "raw_value", "raw_files", "field_allowlist", "excluded_fields", "file_inventory", "summary", "provenance",
}
BOOLEAN_COLUMNS = {
    "production_eligible", "name_is_working_title", "is_representative", "ingested",
    "commercial_use", "attribution_required", "share_alike", "auto_merged", "chronology_overlap", "ok",
}
NUMERIC_COLUMNS = {
    "source_entity_count", "name_count", "period_count", "geometry_count", "change_count",
    "source_row_number", "start_year", "end_year", "start_year_upper", "end_year_lower",
    "valid_after_year", "valid_before_year", "event_year", "event_start_year", "event_end_year",
    "event_start_year_upper", "event_end_year_lower", "event_year_source", "accuracy_radius_m",
    "name_similarity", "distance_km", "score_for_review_only",
}


def _sql_string(value: str) -> str:
    if "\x00" in value:
        raise ValueError("PostgreSQL text cannot contain NUL characters")
    return "'" + value.replace("'", "''") + "'"


def _sql_value(column: str, value: Any) -> str:
    if value is None:
        return "NULL"
    if column == "geom":
        raise ValueError("geom must be supplied as a WKT expression")
    if column in JSON_COLUMNS:
        return _sql_string(json.dumps(value, ensure_ascii=False, separators=(",", ":"))) + "::jsonb"
    if column in BOOLEAN_COLUMNS:
        if not isinstance(value, bool):
            raise ValueError(f"{column} expects a boolean, got {value!r}")
        return "TRUE" if value else "FALSE"
    if column in NUMERIC_COLUMNS:
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise ValueError(f"{column} expects a number, got {value!r}")
        return repr(value)
    return _sql_string(str(value))


def insert_query(table: str, rows: list[dict[str, Any]], columns: list[str], primary_key: str) -> str:
    names = [column.split(" ", 1)[0] for column in columns]
    values = []
    for row in rows:
        rendered = []
        for column, name in zip(columns, names):
            if name == "geom":
                wkt = row.get("wkt")
                rendered.append("NULL" if wkt is None else f"public.ST_GeomFromText({_sql_string(str(wkt))}, 4326)")
            else:
                rendered.append(_sql_value(name, row.get(name)))
        values.append("(" + ", ".join(rendered) + ")")
    assignments = ", ".join(f"{name}=EXCLUDED.{name}" for name in names if name != primary_key)
    conflict = f"ON CONFLICT ({primary_key}) DO UPDATE SET {assignments}" if assignments else f"ON CONFLICT ({primary_key}) DO NOTHING"
    return f"INSERT INTO {table} (" + ", ".join(names) + ") VALUES\n" + ",\n".join(values) + "\n" + conflict + ";"


@dataclass
class LoadBatch:
    table: str
    query: str
    rows: int
    bytes: int


def _iter_jsonl(path: Path) -> Iterator[dict[str, Any]]:
    with path.open(encoding="utf-8") as handle:
        for line_number, line in enumerate(handle, start=1):
            if not line.strip():
                continue
            value = json.loads(line)
            if not isinstance(value, dict):
                raise ValueError(f"{path}:{line_number} is not an object")
            yield value


def _spec(
    table: str,
    path: Path,
    columns: list[str],
    primary_key: str,
    *,
    filter_accepted: bool = False,
    filter_production: bool = False,
    rows: Optional[list[dict[str, Any]]] = None,
) -> dict[str, Any]:
    spec = {
        "table": table, "path": path, "columns": columns,
        "primary_key": primary_key, "filter_accepted": filter_accepted,
        "filter_production": filter_production,
    }
    if rows is not None:
        spec["rows"] = rows
    return spec


def load_specs(project_root: Path) -> list[dict[str, Any]]:
    project_root = Path(project_root).resolve()
    processed = project_root / "data" / "processed"
    settlement_names = [column.split(" ", 1)[0] for column in NAME_COLUMNS]
    period_names = [column.split(" ", 1)[0] for column in PERIOD_COLUMNS]
    geometry_names = [column.split(" ", 1)[0] for column in GEOMETRY_COLUMNS]
    change_names = [column.split(" ", 1)[0] for column in CHANGE_COLUMNS]
    settlement_names_cols = [column.split(" ", 1)[0] for column in SETTLEMENT_COLUMNS]
    source_record_names = [column.split(" ", 1)[0] for column in SOURCE_RECORD_COLUMNS]
    return [
        _spec(
            "public.archaeological_sources", processed / "source_registry.json",
            SOURCE_COLUMNS, "id", rows=source_rows(project_root),
        ),
        _spec(
            "archaeology.import_runs", processed / "run_summary.json",
            IMPORT_COLUMNS, "run_id", rows=[import_run_row(project_root)],
        ),
        _spec("archaeology.source_records", processed / "source_records.jsonl", SOURCE_RECORD_COLUMNS, "record_id"),
        _spec("archaeology.staging_settlements", processed / "staging" / "settlements.jsonl", SETTLEMENT_COLUMNS, "canonical_id"),
        _spec("archaeology.staging_names", processed / "staging" / "names.jsonl", NAME_COLUMNS, "name_id"),
        _spec("archaeology.staging_periods", processed / "staging" / "periods.jsonl", PERIOD_COLUMNS, "period_id"),
        _spec("archaeology.staging_geometries", processed / "staging" / "geometries.jsonl", GEOMETRY_COLUMNS, "geometry_id"),
        _spec("archaeology.staging_changes", processed / "staging" / "changes.jsonl", CHANGE_COLUMNS, "change_id"),
        _spec("public.archaeological_settlements", processed / "production" / "settlements.jsonl", SETTLEMENT_COLUMNS, "canonical_id"),
        _spec("public.settlement_names", processed / "production" / "names.jsonl", NAME_COLUMNS, "name_id"),
        _spec("public.settlement_periods", processed / "production" / "periods.jsonl", PERIOD_COLUMNS, "period_id"),
        _spec("public.settlement_geometries", processed / "production" / "geometries.jsonl", GEOMETRY_COLUMNS, "geometry_id"),
        _spec("public.settlement_change_log", processed / "production" / "changes.jsonl", CHANGE_COLUMNS, "change_id"),
        _spec("public.settlement_source_records", processed / "source_records.jsonl", SOURCE_RECORD_COLUMNS, "record_id", filter_production=True),
        _spec("archaeology.quality_issues", processed / "quality_issues.jsonl", QUALITY_COLUMNS, "issue_id"),
        _spec("archaeology.dedup_candidates", processed / "dedup_candidates.jsonl", DEDUP_COLUMNS, "candidate_id"),
    ]


def iter_load_batches(project_root: Path, *, max_rows: int = 500, max_bytes: int = 1_000_000) -> Iterator[LoadBatch]:
    """Yield bounded INSERT statements without loading a whole dataset in memory."""

    for spec in load_specs(project_root):
        if "rows" in spec:
            input_rows = iter(spec["rows"])
        else:
            if not spec["path"].is_file():
                raise FileNotFoundError(spec["path"])
            input_rows = _iter_jsonl(spec["path"])
        batch: list[dict[str, Any]] = []
        estimated_bytes = 0
        for row in input_rows:
            if spec["filter_accepted"] and row.get("record_status") != "accepted":
                continue
            if spec["filter_production"] and not (
                row.get("record_status") == "accepted"
                and row.get("production_status") == "candidate_pending_review"
            ):
                continue
            row_size = len(json.dumps(row, ensure_ascii=False).encode("utf-8")) + 100
            if batch and (len(batch) >= max_rows or estimated_bytes + row_size > max_bytes):
                query = insert_query(spec["table"], batch, spec["columns"], spec["primary_key"])
                yield LoadBatch(spec["table"], query, len(batch), len(query.encode("utf-8")))
                batch = []
                estimated_bytes = 0
            batch.append(row)
            estimated_bytes += row_size
        if batch:
            query = insert_query(spec["table"], batch, spec["columns"], spec["primary_key"])
            yield LoadBatch(spec["table"], query, len(batch), len(query.encode("utf-8")))


def source_rows(project_root: Path) -> list[dict[str, Any]]:
    registry = json.loads((project_root / "data" / "processed" / "source_registry.json").read_text(encoding="utf-8"))
    inventory_by_source: dict[str, list[dict[str, Any]]] = {}
    for item in registry.get("file_inventory", []):
        inventory_by_source.setdefault(item["source_id"], []).append(item)
    rows = []
    for source in registry["sources"]:
        rows.append({
            "id": source["id"], "label": source.get("label"), "status": source.get("status"),
            "ingested": bool(source.get("ingest")), "license": source.get("license"),
            "license_status": source.get("license_status"), "commercial_use": source.get("commercial_use"),
            "attribution_required": source.get("attribution_required"), "share_alike": source.get("share_alike"),
            "attribution": source.get("attribution"), "source_url": source.get("source_url"),
            "version": source.get("version"), "commit_sha": source.get("commit_sha"), "doi": source.get("doi"),
            "raw_files": source.get("raw_files", []), "field_allowlist": source.get("field_allowlist"),
            "excluded_fields": source.get("excluded_fields"), "notes": source.get("notes"),
            "file_inventory": inventory_by_source.get(source["id"], []),
        })
    return rows


def import_run_row(project_root: Path) -> dict[str, Any]:
    summary = json.loads((project_root / "data" / "processed" / "run_summary.json").read_text(encoding="utf-8"))
    return {
        "run_id": summary["run_id"], "started_at": summary["started_at"], "completed_at": summary["completed_at"],
        "ok": summary["ok"], "summary": summary, "input_inventory_sha256": summary["input_inventory_sha256"],
        "registry_sha256": summary["registry_sha256"], "code_sha256": summary["code_sha256"],
    }


def validation_sql(project_root: Optional[Path] = None) -> str:
    """Return post-load checks, optionally pinned to an ETL run's expected counts.

    The generated count query is deliberately explicit: a failed import can be
    compared with the same run summary without trusting a client-side total.
    """

    count_queries = [
        ("public.archaeological_sources", "public.archaeological_sources"),
        ("archaeology.import_runs", "archaeology.import_runs"),
        ("archaeology.source_records", "archaeology.source_records"),
        ("archaeology.staging_settlements", "archaeology.staging_settlements"),
        ("archaeology.staging_names", "archaeology.staging_names"),
        ("archaeology.staging_periods", "archaeology.staging_periods"),
        ("archaeology.staging_geometries", "archaeology.staging_geometries"),
        ("archaeology.staging_changes", "archaeology.staging_changes"),
        ("public.archaeological_settlements", "public.archaeological_settlements"),
        ("public.settlement_names", "public.settlement_names"),
        ("public.settlement_periods", "public.settlement_periods"),
        ("public.settlement_geometries", "public.settlement_geometries"),
        ("public.settlement_change_log", "public.settlement_change_log"),
        ("public.settlement_source_records", "public.settlement_source_records"),
        ("archaeology.quality_issues", "archaeology.quality_issues"),
        ("archaeology.dedup_candidates", "archaeology.dedup_candidates"),
    ]
    if project_root is None:
        counts = "\nUNION ALL\n".join(
            f"SELECT {_sql_string(name)} AS table_name, count(*) AS actual_count FROM {table}"
            for name, table in count_queries
        )
        count_section = counts + ";"
    else:
        project_root = Path(project_root).resolve()
        processed = project_root / "data" / "processed"
        summary = json.loads((processed / "run_summary.json").read_text(encoding="utf-8"))
        related = summary["related_records"]
        expected = {
            "public.archaeological_sources": summary["licenses"]["ingested_count"] + summary["licenses"]["held_count"],
            "archaeology.import_runs": 1,
            "archaeology.source_records": summary["source_records"]["total"],
            "archaeology.staging_settlements": related["staging"]["settlements"],
            "archaeology.staging_names": related["staging"]["names"],
            "archaeology.staging_periods": related["staging"]["periods"],
            "archaeology.staging_geometries": related["staging"]["geometries"],
            "archaeology.staging_changes": related["staging"]["changes"],
            "public.archaeological_settlements": related["production"]["settlements"],
            "public.settlement_names": related["production"]["names"],
            "public.settlement_periods": related["production"]["periods"],
            "public.settlement_geometries": related["production"]["geometries"],
            "public.settlement_change_log": related["production"]["changes"],
            "public.settlement_source_records": summary["source_records"]["production"],
            "archaeology.quality_issues": summary["quality"]["issues"],
            "archaeology.dedup_candidates": summary["deduplication"]["candidates"],
        }
        values = ",\n  ".join(
            f"({_sql_string(name)}, {expected[name]}::bigint)" for name, _ in count_queries
        )
        actual = "\nUNION ALL\n".join(
            f"SELECT {_sql_string(name)} AS table_name, count(*) AS actual_count FROM {table}"
            for name, table in count_queries
        )
        count_section = f"""WITH expected(table_name, expected_count) AS (
  VALUES
  {values}
), actual(table_name, actual_count) AS (
{actual}
)
SELECT e.table_name, e.expected_count, a.actual_count,
       (e.expected_count = a.actual_count) AS matches
FROM expected e JOIN actual a USING (table_name)
ORDER BY e.table_name;"""

    return f"""-- Run after loading. The first query reconciles every table to this run.
{count_section}

SELECT count(*) AS invalid_geometries
FROM public.settlement_geometries WHERE NOT public.ST_IsValid(geom);
SELECT count(*) AS wrong_srid
FROM public.settlement_geometries WHERE public.ST_SRID(geom) <> 4326;

SELECT 'public.settlement_names' AS table_name, count(*) AS orphan_rows
FROM public.settlement_names n
LEFT JOIN public.archaeological_settlements s USING (canonical_id)
WHERE s.canonical_id IS NULL
UNION ALL
SELECT 'public.settlement_periods', count(*)
FROM public.settlement_periods p
LEFT JOIN public.archaeological_settlements s USING (canonical_id)
WHERE s.canonical_id IS NULL
UNION ALL
SELECT 'public.settlement_geometries', count(*)
FROM public.settlement_geometries g
LEFT JOIN public.archaeological_settlements s USING (canonical_id)
WHERE s.canonical_id IS NULL
UNION ALL
SELECT 'public.settlement_change_log', count(*)
FROM public.settlement_change_log c
LEFT JOIN public.archaeological_settlements s USING (canonical_id)
WHERE s.canonical_id IS NULL
UNION ALL
SELECT 'public.settlement_source_records', count(*)
FROM public.settlement_source_records r
LEFT JOIN public.archaeological_settlements s USING (canonical_id)
WHERE s.canonical_id IS NULL;

SELECT schemaname, tablename, rowsecurity
FROM pg_tables
WHERE schemaname IN ('public', 'archaeology')
  AND tablename IN (
    'archaeological_sources', 'archaeological_settlements', 'settlement_names',
    'settlement_periods', 'settlement_geometries', 'settlement_change_log',
    'settlement_source_records', 'source_records', 'staging_settlements',
    'staging_names', 'staging_periods', 'staging_geometries', 'staging_changes',
    'quality_issues', 'dedup_candidates', 'import_runs', 'review_mappings'
  )
ORDER BY schemaname, tablename;
"""
