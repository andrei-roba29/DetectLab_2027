"""Resumable, deterministic settlement ETL orchestration."""

from __future__ import annotations

from collections import Counter
from datetime import datetime, timezone
from hashlib import sha256
import json
from pathlib import Path
from typing import Any, Iterable, Optional

from . import __version__
from .dedup import generate_candidates
from .geometry import GeometryError, parse_wkt
from .model import Build, Entity, json_text, stable_uuid
from . import readers
from .sources import (
    PROJECT_ROOT,
    assert_no_restricted_ingest,
    attribution_records,
    file_sha256,
    inventory,
    load_registry,
    source_map,
)
from .time import UNSPECIFIED


READER_FUNCTIONS = {
    "cyprus_settlements": readers.read_cyprus,
    "south_levant_habitation": readers.read_south_levant,
    "pleiades_gis": readers.read_pleiades,
    "ghost_towns_wikidata": readers.read_ghost_wikidata,
    "devill_metadata": readers.read_devill,
}
SOURCE_PRIORITY = {
    "cyprus_settlements": 0,
    "south_levant_habitation": 1,
    "pleiades_gis": 2,
    "devill_metadata": 3,
    "ghost_towns_wikidata": 4,
}


class ReconciliationError(RuntimeError):
    pass


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _write_json(path: Path, value: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2, sort_keys=True) + "\n", encoding="utf-8")


def _write_jsonl(path: Path, records: Iterable[dict[str, Any]]) -> int:
    path.parent.mkdir(parents=True, exist_ok=True)
    count = 0
    with path.open("w", encoding="utf-8", newline="\n") as handle:
        for record in records:
            handle.write(json.dumps(record, ensure_ascii=False, sort_keys=True, separators=(",", ":")) + "\n")
            count += 1
    return count


def _merge_attributes(target: dict[str, Any], incoming: dict[str, Any]) -> None:
    for key, value in incoming.items():
        if value is None or value == "":
            continue
        if key == "external_ids" and isinstance(value, dict):
            target.setdefault(key, {}).update(value)
            continue
        values = value if isinstance(value, list) else [value]
        if key not in target:
            target[key] = list(values) if isinstance(value, list) else value
            continue
        existing = target[key]
        if not isinstance(existing, list):
            existing = [existing]
            target[key] = existing
        for item in values:
            if item not in existing:
                existing.append(item)


def _entity_source_types(entity: Entity) -> list[str]:
    value = entity.attributes.get("source_types", [])
    return value if isinstance(value, list) else [value]


def _apply_overrides(build: Build, project_root: Path) -> None:
    path = project_root / "config" / "entity_overrides.json"
    if not path.exists():
        return
    document = json.loads(path.read_text(encoding="utf-8"))
    groups = document.get("groups", []) if isinstance(document, dict) else document
    assigned: dict[str, str] = {}
    group_keys: set[str] = set()
    for group in groups:
        group_key = str(group["key"])
        if group_key in group_keys:
            raise ValueError(f"duplicate override group: {group_key}")
        group_keys.add(group_key)
        for entity_key in group.get("entity_keys", []):
            if entity_key in assigned:
                raise ValueError(f"entity assigned to multiple override groups: {entity_key}")
            if entity_key not in build.entities or not build.entities[entity_key].eligible:
                raise ValueError(f"override references unknown/ineligible entity: {entity_key}")
            assigned[entity_key] = group_key
    for entity_key, group_key in assigned.items():
        entity = build.entities[entity_key]
        entity.canonical_group = group_key
        entity.canonical_id = stable_uuid("canonical", group_key)


def _finalize_quality(build: Build) -> None:
    for entity in build.entities.values():
        if not entity.eligible:
            continue
        if not entity.names:
            build.add_quality(entity, "missing_name", "completeness", "No source name is available for this settlement entity.")
        if not entity.geometries:
            build.add_quality(entity, "missing_geometry", "completeness", "No valid WGS84 geometry is available; entity remains in staging.")
        if not entity.has_source_chronology:
            build.add_quality(entity, "missing_chronology", "temporal", "No occupation, existence, attestation, or dissolution chronology is available.")
        if len(_entity_source_types(entity)) > 1:
            build.add_quality(entity, "mixed_source_types", "consistency", "Source entity has multiple type labels; settlement eligibility comes from an explicit eligible row.", raw_value=_entity_source_types(entity))


def _canonicalize(build: Build, project_root: Path) -> dict[str, dict[str, Any]]:
    _apply_overrides(build, project_root)
    # Propagate canonical IDs to every related record and lineage record.
    for entity in build.entities.values():
        for collection in (entity.names, entity.periods, entity.geometries, entity.changes):
            for record in collection:
                record["canonical_id"] = entity.canonical_id
    for record in build.source_records:
        entity = build.entities[record["entity_key"]]
        record["canonical_id"] = entity.canonical_id if entity.eligible else None
    for issue in build.quality_issues:
        entity = build.entities[issue["entity_key"]]
        issue["canonical_id"] = entity.canonical_id

    canonical: dict[str, dict[str, Any]] = {}
    for entity in sorted((item for item in build.entities.values() if item.eligible), key=lambda item: item.key):
        if entity.canonical_id not in canonical:
            canonical[entity.canonical_id] = {
                "canonical_id": entity.canonical_id,
                "canonical_group": entity.canonical_group,
                "entity_keys": [],
                "source_ids": [],
                "source_entity_count": 0,
                "names": [],
                "periods": [],
                "geometries": [],
                "changes": [],
                "attributes": {},
                "review_reasons": set(),
                "blocking_reasons": set(),
                "members": [],
            }
        record = canonical[entity.canonical_id]
        record["entity_keys"].append(entity.key)
        record["source_ids"].append(entity.source_id)
        record["source_entity_count"] += 1
        record["members"].append(entity)
        record["names"].extend(entity.names)
        record["periods"].extend(entity.periods)
        record["geometries"].extend(entity.geometries)
        record["changes"].extend(entity.changes)
        _merge_attributes(record["attributes"], entity.attributes)
        record["review_reasons"].update(entity.review_reasons)
        record["blocking_reasons"].update(entity.blocking_reasons)

    for record in canonical.values():
        members = sorted(record.pop("members"), key=lambda entity: (SOURCE_PRIORITY.get(entity.source_id, 99), entity.key))
        record["entity_keys"].sort()
        record["source_ids"] = sorted(set(record["source_ids"]))
        record["display_name"] = next((entity.display_name for entity in members if entity.display_name), None)
        types = set()
        for entity in members:
            types.update(_entity_source_types(entity))
        record["settlement_types"] = sorted(types)
        record["review_status"] = "pending"
        record["publication_status"] = "unpublished"
        # A group is publishable only if at least one member has geometry and
        # no member retains a blocking contradiction (e.g. unlocated).
        record["production_eligible"] = (
            any(entity.production_eligible for entity in members)
            and not any(entity.blocking_reasons for entity in members)
        )
        record["review_reasons"] = sorted(record["review_reasons"])
        record["blocking_reasons"] = sorted(record["blocking_reasons"])
        for collection_name in ("names", "periods", "geometries", "changes"):
            id_field = {"names": "name_id", "periods": "period_id", "geometries": "geometry_id", "changes": "change_id"}[collection_name]
            record[collection_name].sort(key=lambda item: item[id_field])
    return canonical


def _entity_quality_scores(build: Build, entity: Entity) -> dict[str, float]:
    codes = entity.quality_codes
    completeness = 1.0
    completeness -= 0.25 * ("missing_name" in codes)
    completeness -= 0.25 * ("missing_geometry" in codes)
    completeness -= 0.15 * ("missing_chronology" in codes)
    completeness -= 0.10 * ("missing_source_reference" in codes)
    if entity.geometries:
        accuracy_values = []
        for geometry in entity.geometries:
            precision = str(geometry.get("location_precision") or "").casefold()
            quality = str(geometry.get("geometry_quality") or "").casefold()
            if geometry.get("is_representative"):
                value = 0.45
            elif "rough" in precision or "rough" in quality:
                value = 0.55
            elif precision in {"precise"} or quality in {"a", "shape", "area"}:
                value = 0.90
            else:
                value = 0.65
            if geometry.get("association_certainty") in {"uncertain", "less-certain"}:
                value -= 0.20
            accuracy_values.append(max(0.0, value))
        accuracy = sum(accuracy_values) / len(accuracy_values)
    else:
        accuracy = 0.0
    consistency = 1.0 - 0.15 * len(codes & {
        "invalid_coordinate", "invalid_location_geometry", "invalid_geometry_representation",
        "geometry_representation_mismatch", "reversed_date_range", "reversed_beginning_window",
        "reversed_end_window", "duplicate_site_period_label", "mixed_source_types",
    })
    if entity.has_normalized_chronology:
        temporal = 1.0
    elif entity.has_source_chronology:
        temporal = 0.45
    else:
        temporal = 0.10
    provenance = 1.0 if entity.source_id in build.source_counts and build.file_hashes else 0.5
    return {
        "completeness": round(max(0.0, min(1.0, completeness)), 3),
        "accuracy": round(max(0.0, min(1.0, accuracy)), 3),
        "consistency": round(max(0.0, min(1.0, consistency)), 3),
        "temporal": round(max(0.0, min(1.0, temporal)), 3),
        "provenance": round(provenance, 3),
    }


def _quality_profiles(build: Build, canonical: dict[str, dict[str, Any]]) -> None:
    issues_by_entity: dict[str, list[dict[str, Any]]] = {}
    for issue in build.quality_issues:
        issues_by_entity.setdefault(issue["entity_key"], []).append(issue)
    for record in canonical.values():
        members = [build.entities[key] for key in record["entity_keys"]]
        scores = [_entity_quality_scores(build, entity) for entity in members]
        dimension_counts = Counter()
        severity_counts = Counter()
        for entity in members:
            for issue in issues_by_entity.get(entity.key, []):
                dimension_counts[issue["dimension"]] += 1
                severity_counts[issue["severity"]] += 1
        record["quality_profile"] = {
            "scores": {
                dimension: round(sum(score[dimension] for score in scores) / len(scores), 3)
                for dimension in ("completeness", "accuracy", "consistency", "temporal", "provenance")
            },
            "dimension_issue_counts": dict(sorted(dimension_counts.items())),
            "severity_issue_counts": dict(sorted(severity_counts.items())),
            "note": "Dimension scores are heuristic review aids, not historical truth or a composite confidence score.",
        }


def _update_source_record_statuses(build: Build, canonical: dict[str, dict[str, Any]]) -> None:
    for record in build.source_records:
        entity = build.entities[record["entity_key"]]
        record["canonical_id"] = entity.canonical_id if entity.eligible else None
        if record["record_status"] == "rejected":
            record["production_status"] = "excluded"
            continue
        # Public lineage follows the canonical group, not just an individual
        # source row.  A group with a blocking member must remain private even
        # when another member happens to have geometry.
        group = canonical.get(entity.canonical_id)
        if group is not None and group["production_eligible"]:
            record["production_status"] = "candidate_pending_review"
        elif group is not None and group["blocking_reasons"]:
            record["production_status"] = "staged_blocked"
        else:
            record["production_status"] = "staged_missing_geometry"


def _finalize_counts(build: Build) -> None:
    for source_id, counts in build.source_counts.items():
        entities = [entity for entity in build.entities.values() if entity.source_id == source_id]
        counts["candidate_entities"] = sum(entity.eligible for entity in entities)
        counts["production_entities"] = sum(entity.eligible and entity.production_eligible for entity in entities)
        counts["staged_entities"] = counts["candidate_entities"] - counts["production_entities"]


def _check(name: str, passed: bool, details: Any = None) -> dict[str, Any]:
    return {"name": name, "passed": bool(passed), "details": details}


def _related_provenance_ok(build: Build, canonical: dict[str, dict[str, Any]]) -> tuple[bool, dict[str, int]]:
    source_ids = {record["record_id"] for record in build.source_records}
    related_rows = 0
    provenance_rows = 0
    for record in canonical.values():
        for collection in ("names", "periods", "geometries", "changes"):
            for item in record[collection]:
                related_rows += 1
                if item.get("source_record_id") not in source_ids:
                    return False, {"related_rows": related_rows, "provenance_rows": provenance_rows}
                provenance = item.get("provenance") or {}
                related_key = item.get("related_record_key") or item.get("attributes", {}).get("related_record_key")
                if related_key:
                    if not provenance or provenance.get("record_key") != related_key:
                        return False, {"related_rows": related_rows, "provenance_rows": provenance_rows}
                if provenance:
                    provenance_rows += 1
                    required = {"source_file", "source_file_sha256", "source_row_number", "source_row_sha256", "record_key", "payload"}
                    if not required <= set(provenance):
                        return False, {"related_rows": related_rows, "provenance_rows": provenance_rows}
                    if build.file_hashes.get(provenance["source_file"]) != provenance["source_file_sha256"]:
                        return False, {"related_rows": related_rows, "provenance_rows": provenance_rows}
                    if not isinstance(provenance["source_row_number"], int) or provenance["source_row_number"] < 1:
                        return False, {"related_rows": related_rows, "provenance_rows": provenance_rows}
                    if not isinstance(provenance["source_row_sha256"], str) or len(provenance["source_row_sha256"]) != 64:
                        return False, {"related_rows": related_rows, "provenance_rows": provenance_rows}
                    if not isinstance(provenance["payload"], dict):
                        return False, {"related_rows": related_rows, "provenance_rows": provenance_rows}
    return True, {"related_rows": related_rows, "provenance_rows": provenance_rows}


def _reconcile(
    build: Build,
    canonical: dict[str, dict[str, Any]],
    candidates: list[dict[str, Any]],
    registry: dict[str, Any],
) -> list[dict[str, Any]]:
    checks = []
    row_ok = all(counts["rows"] == counts["accepted_rows"] + counts["rejected_rows"] for counts in build.source_counts.values())
    checks.append(_check("source_row_reconciliation", row_ok, build.source_counts))
    candidate_ok = all(
        counts["candidate_entities"] == sum(
            entity.eligible for entity in build.entities.values() if entity.source_id == source_id
        )
        for source_id, counts in build.source_counts.items()
    )
    checks.append(_check("candidate_entity_reconciliation", candidate_ok))
    production = [record for record in canonical.values() if record["production_eligible"]]
    production_ids = {record["canonical_id"] for record in production}
    production_source_rows = [
        record for record in build.source_records
        if record["record_status"] == "accepted" and record["canonical_id"] in production_ids
    ]
    source_lineage_ok = all(
        (record["production_status"] == "candidate_pending_review")
        == (record["record_status"] == "accepted" and record["canonical_id"] in production_ids)
        for record in build.source_records
    )
    checks.append(_check(
        "public_source_lineage_matches_production",
        source_lineage_ok,
        {"production_source_rows": len(production_source_rows)},
    ))
    geometry_ok = all(record["geometries"] for record in production)
    checks.append(_check("production_entities_have_geometry", geometry_ok, {"production_entities": len(production)}))
    related_ok = True
    for record in production:
        for collection in ("names", "periods", "geometries", "changes"):
            if any(item["canonical_id"] != record["canonical_id"] for item in record[collection]):
                related_ok = False
    checks.append(_check("production_related_record_lineage", related_ok))
    provenance_ok, provenance_details = _related_provenance_ok(build, canonical)
    checks.append(_check("related_record_provenance", provenance_ok, provenance_details))
    source_ids = [record["record_id"] for record in build.source_records]
    checks.append(_check("unique_source_record_ids", len(source_ids) == len(set(source_ids)), {"rows": len(source_ids)}))
    held_ids = {source["id"] for source in registry["sources"] if not source.get("ingest")}
    restricted_ok = not any(record["source_id"] in held_ids for record in build.source_records)
    ghost = source_map(registry)["ghost_towns_wikidata"]
    excluded_fields = set(ghost.get("excluded_fields", []))
    ghost_payload_ok = all(
        not (excluded_fields & set(record["payload"]))
        for record in build.source_records if record["source_id"] == "ghost_towns_wikidata"
    )
    checks.append(_check("restricted_and_mixed_fields_excluded", restricted_ok and ghost_payload_ok, {"held_source_ids": sorted(held_ids)}))
    geometry_error = None
    geometry_count = 0
    for record in canonical.values():
        for geometry in record["geometries"]:
            geometry_count += 1
            try:
                parsed = parse_wkt(geometry["wkt"])
                if geometry["crs"] != "EPSG:4326":
                    raise GeometryError("unexpected CRS")
                if parsed.sha256 != geometry["geometry_hash"]:
                    raise GeometryError("geometry hash mismatch")
            except GeometryError as exc:
                geometry_error = str(exc)
                break
        if geometry_error:
            break
    checks.append(_check("normalized_geometry_reparse", geometry_error is None, {"geometry_rows": geometry_count, "error": geometry_error}))
    chronology_ok = all(
        period.get("period_type") != "attestation"
        for record in canonical.values() for period in record["periods"]
    )
    checks.append(_check("attestation_bounds_not_mislabelled_as_phases", chronology_ok))
    review_ok = all(
        record["review_status"] == "pending" and record["publication_status"] == "unpublished"
        for record in production
    )
    checks.append(_check("production_rows_unpublished_pending_review", review_ok))
    candidate_ok = all(candidate["status"] == "needs_review" and not candidate["auto_merged"] for candidate in candidates)
    checks.append(_check("deduplication_is_review_only", candidate_ok, {"candidates": len(candidates)}))
    return checks


def _summary(
    build: Build,
    canonical: dict[str, dict[str, Any]],
    candidates: list[dict[str, Any]],
    registry: dict[str, Any],
    checks: list[dict[str, Any]],
    inventory_rows: list[dict[str, Any]],
    run_id: str,
    started_at: str,
) -> dict[str, Any]:
    production = [record for record in canonical.values() if record["production_eligible"]]
    staged_only = [record for record in canonical.values() if not record["production_eligible"]]
    staging = list(canonical.values())
    eligible_entities = [entity for entity in build.entities.values() if entity.eligible]
    source_counts = {key: dict(value) for key, value in sorted(build.source_counts.items())}
    related_counts = {}
    for label, records in (("staging", staging), ("staged_only", staged_only), ("production", production)):
        related_counts[label] = {
            "settlements": len(records),
            "names": sum(len(record["names"]) for record in records),
            "periods": sum(len(record["periods"]) for record in records),
            "geometries": sum(len(record["geometries"]) for record in records),
            "changes": sum(len(record["changes"]) for record in records),
        }
    quality_dimensions = Counter(issue["dimension"] for issue in build.quality_issues)
    quality_severities = Counter(issue["severity"] for issue in build.quality_issues)
    methods = Counter(candidate["method"] for candidate in candidates)
    unspecified_years = sum(
        change.get("event_year_system") == UNSPECIFIED
        for entity in eligible_entities for change in entity.changes
    )
    return {
        "schema_version": 1,
        "etl_version": __version__,
        "run_id": run_id,
        "started_at": started_at,
        "completed_at": _now(),
        "ok": all(check["passed"] for check in checks),
        "input_inventory_sha256": file_sha256_from_rows(inventory_rows),
        "source_counts": source_counts,
        "canonical": {
            "total": len(canonical),
            "production": len(production),
            "staged": len(staged_only),
            "merged_groups": sum(record["source_entity_count"] > 1 for record in canonical.values()),
        },
        "related_records": related_counts,
        "source_records": {
            "total": len(build.source_records),
            "accepted": sum(record["record_status"] == "accepted" for record in build.source_records),
            "rejected": sum(record["record_status"] == "rejected" for record in build.source_records),
            "production": sum(
                record["record_status"] == "accepted" and record["production_status"] == "candidate_pending_review"
                for record in build.source_records
            ),
        },
        "entities": {
            "all_source_entities": len(build.entities),
            "candidate_entities": len(eligible_entities),
            "with_geometry": sum(entity.has_geometry for entity in eligible_entities),
            "without_geometry": sum(not entity.has_geometry for entity in eligible_entities),
            "with_normalized_chronology": sum(entity.has_normalized_chronology for entity in eligible_entities),
            "with_source_chronology": sum(entity.has_source_chronology for entity in eligible_entities),
        },
        "chronology": {
            "occupation_phase_rows": sum(period["period_type"] == "occupation_phase" for entity in eligible_entities for period in entity.periods),
            "existence_window_rows": sum(period["period_type"] == "existence_window" for entity in eligible_entities for period in entity.periods),
            "name_attestation_bound_rows": sum(
                name.get("valid_after_year") is not None or name.get("valid_before_year") is not None
                for entity in eligible_entities for name in entity.names
            ),
            "geometry_attestation_bound_rows": sum(
                geometry.get("valid_after_year") is not None or geometry.get("valid_before_year") is not None
                for entity in eligible_entities for geometry in entity.geometries
            ),
            "change_or_abandonment_rows": sum(len(entity.changes) for entity in eligible_entities),
            "unverified_year_convention_rows": unspecified_years,
        },
        "geometry": {
            "valid_geometry_rows": sum(len(entity.geometries) for entity in eligible_entities),
            "representative_geometry_rows": sum(geometry.get("is_representative") for entity in eligible_entities for geometry in entity.geometries),
            "candidate_entities_with_geometry": sum(entity.has_geometry for entity in eligible_entities),
            "candidate_entities_without_geometry": sum(not entity.has_geometry for entity in eligible_entities),
        },
        "quality": {
            "issues": len(build.quality_issues),
            "by_dimension": dict(sorted(quality_dimensions.items())),
            "by_severity": dict(sorted(quality_severities.items())),
        },
        "deduplication": {
            "candidates": len(candidates),
            "needs_review": sum(candidate["status"] == "needs_review" for candidate in candidates),
            "auto_merged": sum(bool(candidate["auto_merged"]) for candidate in candidates),
            "by_method": dict(sorted(methods.items())),
        },
        "licenses": {
            "ingested_source_ids": sorted(source["id"] for source in registry["sources"] if source.get("ingest")),
            "held_source_ids": sorted(source["id"] for source in registry["sources"] if not source.get("ingest")),
            "ingested_count": sum(bool(source.get("ingest")) for source in registry["sources"]),
            "held_count": sum(not bool(source.get("ingest")) for source in registry["sources"]),
        },
        "checks": checks,
        "input_files": len(inventory_rows),
    }


def file_sha256_from_rows(rows: list[dict[str, Any]]) -> str:
    return sha256(json_text(rows).encode("utf-8")).hexdigest()


def code_fingerprint() -> str:
    """Fingerprint the normalization/ETL modules used for this run."""

    digest = sha256()
    for path in sorted(Path(__file__).parent.glob("*.py")):
        digest.update(path.name.encode("utf-8"))
        digest.update(b"\\0")
        digest.update(path.read_bytes())
        digest.update(b"\\0")
    return digest.hexdigest()


def run_etl(
    project_root: Path = PROJECT_ROOT,
    *,
    registry_path: Optional[Path] = None,
    write_outputs: bool = True,
) -> dict[str, Any]:
    """Run all approved readers and write reconciled staging/production artifacts."""

    project_root = Path(project_root).resolve()
    raw_root = project_root / "data" / "raw"
    output_root = project_root / "data" / "processed"
    registry = load_registry(registry_path)
    assert_no_restricted_ingest(registry)
    sources = source_map(registry)
    missing_readers = {source["id"] for source in registry["sources"] if source.get("ingest")} - set(READER_FUNCTIONS)
    if missing_readers:
        raise ValueError(f"ingested sources without readers: {sorted(missing_readers)}")
    started_at = _now()
    inventory_rows = inventory(registry, raw_root)
    build = Build()
    for source in registry["sources"]:
        if source.get("ingest"):
            build.count(source["id"])
    for source_id, reader in READER_FUNCTIONS.items():
        if source_id in sources and sources[source_id].get("ingest"):
            reader(build, sources[source_id], raw_root)
    _finalize_quality(build)
    canonical = _canonicalize(build, project_root)
    _update_source_record_statuses(build, canonical)
    _finalize_counts(build)
    # Provenance scores use registered, hashed inputs, not a claim that every
    # upstream source is equally accurate.
    _quality_profiles(build, canonical)
    candidates = generate_candidates(build.entities.values())
    checks = _reconcile(build, canonical, candidates, registry)
    inventory_hash = file_sha256_from_rows(inventory_rows)
    registry_hash = file_sha256_from_rows(registry["sources"])
    code_hash = code_fingerprint()
    run_id = stable_uuid("etl-run", inventory_hash, registry_hash, code_hash, __version__)
    summary = _summary(build, canonical, candidates, registry, checks, inventory_rows, run_id, started_at)
    summary["registry_sha256"] = registry_hash
    summary["code_sha256"] = code_hash
    if write_outputs:
        _write_outputs(project_root, output_root, build, canonical, candidates, registry, inventory_rows, summary)
    return summary


def _write_outputs(
    project_root: Path,
    output_root: Path,
    build: Build,
    canonical: dict[str, dict[str, Any]],
    candidates: list[dict[str, Any]],
    registry: dict[str, Any],
    inventory_rows: list[dict[str, Any]],
    summary: dict[str, Any],
) -> None:
    staging = sorted((record for record in canonical.values() if not record["production_eligible"]), key=lambda record: record["canonical_id"])
    production = sorted((record for record in canonical.values() if record["production_eligible"]), key=lambda record: record["canonical_id"])
    all_records = sorted(canonical.values(), key=lambda record: record["canonical_id"])
    related_fields = {"names", "periods", "geometries", "changes"}
    for label, records in (("staging", all_records), ("production", production)):
        settlement_rows = []
        for record in records:
            row = {key: value for key, value in record.items() if key not in related_fields}
            row.update({
                "name_count": len(record["names"]),
                "period_count": len(record["periods"]),
                "geometry_count": len(record["geometries"]),
                "change_count": len(record["changes"]),
            })
            settlement_rows.append(row)
        _write_jsonl(output_root / label / "settlements.jsonl", settlement_rows)
        for collection, filename in (("names", "names.jsonl"), ("periods", "periods.jsonl"), ("geometries", "geometries.jsonl"), ("changes", "changes.jsonl")):
            rows = [item for record in records for item in record[collection]]
            _write_jsonl(output_root / label / filename, rows)
    _write_jsonl(output_root / "source_records.jsonl", sorted(build.source_records, key=lambda record: (record["source_id"], record["record_key"])))
    _write_jsonl(output_root / "quality_issues.jsonl", sorted(build.quality_issues, key=lambda issue: issue["issue_id"]))
    _write_jsonl(output_root / "dedup_candidates.jsonl", candidates)
    _write_json(output_root / "source_inventory.json", inventory_rows)
    registry_output = dict(registry)
    registry_output["file_inventory"] = inventory_rows
    _write_json(output_root / "source_registry.json", registry_output)
    _write_json(output_root / "attribution.json", attribution_records(registry))
    _write_json(output_root / "run_summary.json", summary)
    # A small machine-readable manifest makes reruns and upload selection clear.
    _write_json(output_root / "artifact_manifest.json", {
        "run_id": summary["run_id"],
        "ok": summary["ok"],
        "code_sha256": summary["code_sha256"],
        "registry_sha256": summary["registry_sha256"],
        "input_inventory_sha256": summary["input_inventory_sha256"],
        "staging": "data/processed/staging/",
        "production": "data/processed/production/",
        "source_records": "data/processed/source_records.jsonl",
        "quality_issues": "data/processed/quality_issues.jsonl",
        "dedup_candidates": "data/processed/dedup_candidates.jsonl",
    })
