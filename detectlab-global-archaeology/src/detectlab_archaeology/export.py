"""Local GIS/CSV exports and small audit reports.

These are files for review, not a public API or bulk-download endpoint.
"""

from __future__ import annotations

from hashlib import sha256
import csv
import json
from pathlib import Path
from typing import Any, Iterable, Iterator


def _jsonl(path: Path) -> Iterator[dict[str, Any]]:
    with path.open(encoding="utf-8") as handle:
        for line in handle:
            if line.strip():
                yield json.loads(line)


def _hash(path: Path) -> str:
    digest = sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _write_json(path: Path, value: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2, sort_keys=True) + "\n", encoding="utf-8")


def export_outputs(project_root: Path) -> dict[str, Any]:
    project_root = Path(project_root).resolve()
    processed = project_root / "data" / "processed"
    summary = json.loads((processed / "run_summary.json").read_text(encoding="utf-8"))
    if not summary.get("ok"):
        raise RuntimeError("refusing to export a run with failed reconciliation checks")
    export_root = project_root / "exports"
    export_root.mkdir(parents=True, exist_ok=True)
    settlements = {
        row["canonical_id"]: row
        for row in _jsonl(processed / "production" / "settlements.jsonl")
    }
    geojson_path = export_root / "settlements.geojson"
    feature_count = 0
    with geojson_path.open("w", encoding="utf-8", newline="\n") as handle:
        # Stream features line-by-line so the export does not require a second
        # in-memory copy of the full geometry dataset.
        handle.write('{"type":"FeatureCollection","name":"DetectLab archaeological settlement candidates — unpublished review export","metadata":')
        handle.write(json.dumps({
            "run_id": summary["run_id"], "review_status": "pending", "publication_status": "unpublished",
            "crs": "EPSG:4326", "attribution": "See exports/attribution.txt",
        }, ensure_ascii=False, separators=(",", ":")))
        handle.write(', "features": [\n')
        first = True
        for geometry in _jsonl(processed / "production" / "geometries.jsonl"):
            settlement = settlements.get(geometry["canonical_id"])
            if settlement is None:
                raise ValueError(f"geometry references missing settlement: {geometry['canonical_id']}")
            properties = {
                "canonical_id": geometry["canonical_id"],
                "display_name": settlement.get("display_name"),
                "settlement_types": settlement.get("settlement_types", []),
                "geometry_id": geometry["geometry_id"],
                "source_record_id": geometry.get("source_record_id"),
                "provenance": geometry.get("provenance", {}),
                "geometry_role": geometry.get("geometry_role"),
                "geometry_quality": geometry.get("geometry_quality"),
                "location_precision": geometry.get("location_precision"),
                "is_representative": geometry.get("is_representative"),
                "association_certainty": geometry.get("association_certainty"),
                "valid_after_year": geometry.get("valid_after_year"),
                "valid_before_year": geometry.get("valid_before_year"),
                "valid_after_bound": geometry.get("valid_after_bound"),
                "valid_before_bound": geometry.get("valid_before_bound"),
                "review_status": "pending",
                "publication_status": "unpublished",
                "source_ids": settlement.get("source_ids", []),
            }
            feature = {"type": "Feature", "geometry": geometry["geojson"], "properties": properties}
            if not first:
                handle.write(",\n")
            handle.write(json.dumps(feature, ensure_ascii=False, separators=(",", ":")))
            first = False
            feature_count += 1
        handle.write("\n]}\n")

    periods_path = export_root / "settlement_periods.csv"
    period_fields = [
        "period_id", "canonical_id", "display_name", "period_label", "period_type",
        "start_year", "end_year", "start_year_upper", "end_year_lower", "start_bound", "end_bound",
        "date_semantics", "chronology_confidence", "start_original", "end_original", "source_record_id",
        "provenance_source_file", "provenance_source_file_sha256", "provenance_source_row_number",
        "provenance_source_row_sha256", "provenance_record_key",
    ]
    period_count = 0
    with periods_path.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=period_fields)
        writer.writeheader()
        for period in _jsonl(processed / "production" / "periods.jsonl"):
            settlement = settlements.get(period["canonical_id"])
            if settlement is None:
                raise ValueError(f"period references missing settlement: {period['canonical_id']}")
            provenance = period.get("provenance") or {}
            output_row = {
                **{field: period.get(field) for field in period_fields if field != "display_name"},
                "display_name": settlement.get("display_name"),
                "provenance_source_file": provenance.get("source_file"),
                "provenance_source_file_sha256": provenance.get("source_file_sha256"),
                "provenance_source_row_number": provenance.get("source_row_number"),
                "provenance_source_row_sha256": provenance.get("source_row_sha256"),
                "provenance_record_key": provenance.get("record_key"),
            }
            writer.writerow(output_row)
            period_count += 1

    attribution_path = export_root / "attribution.txt"
    attribution = json.loads((processed / "attribution.json").read_text(encoding="utf-8"))
    ingested_ids = set(summary["licenses"]["ingested_source_ids"])
    with attribution_path.open("w", encoding="utf-8") as handle:
        handle.write("DetectLab settlement review export — attribution and reuse notices\n\n")
        handle.write("This export contains unpublished, pending-review candidates. It is not a public dataset release.\n\n")
        for record in attribution:
            if record["source_id"] not in ingested_ids:
                continue
            handle.write(f"{record['label']} ({record['source_id']})\n")
            handle.write(f"License: {record['license']}\n")
            handle.write(f"Source: {record['source_url']}\n")
            handle.write(f"Attribution/changes: {record['attribution']}\n\n")

    manifest = {
        "run_id": summary["run_id"],
        "public_release": False,
        "review_status": "pending",
        "files": {},
        "counts": {"geojson_features": feature_count, "period_rows": period_count},
    }
    for path in (geojson_path, periods_path, attribution_path):
        manifest["files"][path.name] = {"bytes": path.stat().st_size, "sha256": _hash(path)}
    _write_json(export_root / "manifest.json", manifest)
    (export_root / "README.md").write_text(
        "# DetectLab settlement review exports\n\n"
        "These files are local review artifacts, not a public bulk-download service or endpoint. "
        "All rows are pending review and unpublished. Read `attribution.txt` before reuse. "
        "GeoJSON geometries are WGS84 (EPSG:4326); period CSV years use astronomical integer numbering, "
        "with original source expressions and row-level provenance retained in the processed JSONL and SQL artifacts.\n",
        encoding="utf-8",
    )
    return manifest


def write_reports(project_root: Path) -> dict[str, Path]:
    """Write compact, human-readable reports from the verified run summary."""

    project_root = Path(project_root).resolve()
    processed = project_root / "data" / "processed"
    reports = project_root / "reports"
    reports.mkdir(parents=True, exist_ok=True)
    summary = json.loads((processed / "run_summary.json").read_text(encoding="utf-8"))
    registry = json.loads((processed / "source_registry.json").read_text(encoding="utf-8"))
    lines = [
        "# Archaeological settlement ETL — verified run report", "",
        f"Run ID: `{summary['run_id']}`  ",
        f"Code SHA-256: `{summary['code_sha256']}`  ",
        f"Registry SHA-256: `{summary['registry_sha256']}`  ",
        f"Reconciliation: **{'PASS' if summary['ok'] else 'FAIL'}**  ",
        f"Completed: {summary['completed_at']}", "",
        "## Source-row and entity counts", "",
        "Counts below are computed from this run, not copied from website headlines.", "",
        "| Source | Rows read | Accepted rows | Rejected rows | Candidate entities | Production candidates | Staged only |",
        "|---|---:|---:|---:|---:|---:|---:|",
    ]
    for source_id, counts in summary["source_counts"].items():
        lines.append(
            f"| {source_id} | {counts['rows']} | {counts['accepted_rows']} | {counts['rejected_rows']} | "
            f"{counts['candidate_entities']} | {counts['production_entities']} | {counts['staged_entities']} |"
        )
    lines.extend([
        "", "## Canonical and related records", "",
        f"- Provisional canonical groups: **{summary['canonical']['total']}**",
        f"- Geometry-bearing production candidates: **{summary['canonical']['production']}**",
        f"- Staged-only candidates: **{summary['canonical']['staged']}**",
        f"- Automatic merges: **{summary['canonical']['merged_groups']}** (deduplication remains review-only)",
        f"- Source rows: **{summary['source_records']['total']}** ({summary['source_records']['accepted']} accepted, {summary['source_records']['rejected']} rejected)",
        "", "| Output | Settlements | Names | Periods | Geometries | Changes |",
        "|---|---:|---:|---:|---:|---:|",
    ])
    for label, counts in summary["related_records"].items():
        lines.append(f"| {label} | {counts['settlements']} | {counts['names']} | {counts['periods']} | {counts['geometries']} | {counts['changes']} |")
    lines.extend([
        "", "## Geometry and chronology coverage", "",
        f"- Candidate entities with geometry: **{summary['entities']['with_geometry']}**; without geometry: **{summary['entities']['without_geometry']}**",
        f"- Valid geometry rows: **{summary['geometry']['valid_geometry_rows']}**; representative rows: **{summary['geometry']['representative_geometry_rows']}**",
        f"- Entities with normalized chronology: **{summary['entities']['with_normalized_chronology']}**; with any source chronology: **{summary['entities']['with_source_chronology']}**",
        f"- Occupation phase rows: **{summary['chronology']['occupation_phase_rows']}**; existence-window rows: **{summary['chronology']['existence_window_rows']}**",
        f"- Name attestation-bound rows: **{summary['chronology']['name_attestation_bound_rows']}**; geometry attestation-bound rows: **{summary['chronology']['geometry_attestation_bound_rows']}**",
        f"- Change/abandonment rows: **{summary['chronology']['change_or_abandonment_rows']}**; unverified year-convention rows: **{summary['chronology']['unverified_year_convention_rows']}**",
        "", "## Quality dimensions", "",
        f"Total quality issues: **{summary['quality']['issues']}**. These are review findings, not automatic rejections.", "",
        "| Dimension | Issues |", "|---|---:|",
    ])
    for dimension, count in summary["quality"]["by_dimension"].items():
        lines.append(f"| {dimension} | {count} |")
    lines.extend([
        "", "## Deduplication", "",
        f"Review candidates: **{summary['deduplication']['candidates']}**; automatic merges: **{summary['deduplication']['auto_merged']}**.", "",
        "| Method | Candidates |", "|---|---:|",
    ])
    for method, count in summary["deduplication"]["by_method"].items():
        lines.append(f"| {method} | {count} |")
    lines.extend(["", "## Reconciliation checks", "", "| Check | Result |", "|---|---|"])
    for check in summary["checks"]:
        lines.append(f"| {check['name']} | {'PASS' if check['passed'] else 'FAIL'} |")
    lines.extend([
        "", "## Interpretation limits", "",
        "- Production candidates have valid geometry but remain pending review and unpublished.",
        "- Representative/rough points are not exact site locations; accuracy and precision remain separate fields.",
        "- Pleiades attestation bounds are not occupation phases. DeVill four-date windows are not exact dates.",
        "- Ghost dissolution integers retain an unspecified year convention and are not silently converted.",
        "- Ghost eligibility requires explicit settlement evidence; broader Wikidata classes are review flags, not standalone settlement proof.",
        "- No restricted, non-commercial, or unresolved-rights source is included in the production export.",
        "",
    ])
    (reports / "run_report.md").write_text("\n".join(lines) + "\n", encoding="utf-8")

    audit_lines = [
        "# Source and licence audit", "",
        "The registry is the controlling list of ingested and held sources. A repository CC0 label is not treated as sufficient when upstream terms conflict.", "",
        "| Source | Status | Ingested | License / terms | Reason / next action |", "|---|---|---|---|---|",
    ]
    for source in registry["sources"]:
        audit_lines.append(
            f"| {source['id']} | {source.get('status')} | {'yes' if source.get('ingest') else 'no'} | "
            f"{source.get('license')} | {source.get('notes', '')} |"
        )
    audit_lines.extend([
        "", "## Required attribution", "",
        "See `data/processed/attribution.json` (generated local artifact) and `exports/attribution.txt` for the exact notices attached to an export. Raw license texts remain in the local raw acquisition directory.", "",
        "## Held work", "",
        "Luwian Zenodo metadata is CC BY 4.0 but the complete raw files were not downloaded. WHG dataset-level terms, LimesLimits upstream derivations, national registers, and full Pleiades JSON chronology remain pending. Tokyo/JASOSR is excluded because official Tokyo terms conflict with the repository label.",
        "",
    ])
    (reports / "source_audit.md").write_text("\n".join(audit_lines), encoding="utf-8")

    issue_counts: dict[str, int] = {}
    issue_examples: dict[str, list[dict[str, Any]]] = {}
    for issue in _jsonl(processed / "quality_issues.jsonl"):
        code = issue["code"]
        issue_counts[code] = issue_counts.get(code, 0) + 1
        if len(issue_examples.setdefault(code, [])) < 3:
            issue_examples[code].append(issue)
    quality_lines = [
        "# Quality review report", "",
        "Quality issues are separated by completeness, accuracy, consistency, temporal, provenance, and validity dimensions. They do not represent a single confidence score.", "",
        "| Code | Count | Example entity | Example message |", "|---|---:|---|---|",
    ]
    for code, count in sorted(issue_counts.items(), key=lambda item: (-item[1], item[0])):
        example = issue_examples[code][0]
        message = str(example["message"]).replace("|", "\\|")
        quality_lines.append(f"| {code} | {count} | {example['entity_key']} | {message} |")
    (reports / "quality_report.md").write_text("\n".join(quality_lines) + "\n", encoding="utf-8")
    _write_json(reports / "validation_summary.json", summary)
    return {name: reports / name for name in ("run_report.md", "source_audit.md", "quality_report.md", "validation_summary.json")}
