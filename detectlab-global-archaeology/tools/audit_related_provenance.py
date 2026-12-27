#!/usr/bin/env python3
"""Independently recompute related-row provenance from local CSV inputs."""

from __future__ import annotations

from hashlib import sha256
import csv
import json
from pathlib import Path
from typing import Any


ROOT = Path(__file__).resolve().parents[1]
PROCESSED = ROOT / "data" / "processed"
REPORTS = ROOT / "reports"


def file_hash(path: Path) -> str:
    value = sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            value.update(chunk)
    return value.hexdigest()


def row_hash(row: dict[str, Any]) -> str:
    text = json.dumps(row, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return sha256(text.encode("utf-8")).hexdigest()


def main() -> int:
    cache: dict[Path, list[dict[str, str]]] = {}
    file_hashes: dict[Path, str] = {}
    checked = 0
    mismatches: list[dict[str, Any]] = []
    for collection in ("names", "periods", "geometries", "changes"):
        path = PROCESSED / "staging" / f"{collection}.jsonl"
        with path.open(encoding="utf-8") as handle:
            for line in handle:
                if not line.strip():
                    continue
                record = json.loads(line)
                provenance = record.get("provenance") or {}
                if not provenance:
                    continue
                checked += 1
                source = ROOT / provenance["source_file"]
                if source not in cache:
                    with source.open(encoding="utf-8-sig", newline="") as source_handle:
                        cache[source] = list(csv.DictReader(source_handle))
                    file_hashes[source] = file_hash(source)
                rows = cache[source]
                number = provenance["source_row_number"]
                problem = None
                if file_hashes[source] != provenance["source_file_sha256"]:
                    problem = "source_file_hash"
                elif not isinstance(number, int) or number < 1 or number > len(rows):
                    problem = "source_row_number"
                else:
                    row = rows[number - 1]
                    if row_hash(row) != provenance["source_row_sha256"]:
                        problem = "source_row_hash"
                    else:
                        expected_payload = {key: row.get(key) for key in provenance["payload"]}
                        if expected_payload != provenance["payload"]:
                            problem = "payload"
                if problem:
                    mismatches.append({
                        "collection": collection,
                        "record_id": record.get("name_id") or record.get("period_id") or record.get("geometry_id") or record.get("change_id"),
                        "problem": problem,
                        "source_file": provenance["source_file"],
                        "source_row_number": number,
                    })
    report = {
        "related_rows_checked": checked,
        "source_files_checked": len(cache),
        "mismatches": mismatches,
        "ok": not mismatches,
        "network_access_used": False,
    }
    REPORTS.mkdir(parents=True, exist_ok=True)
    (REPORTS / "related_provenance_audit.json").write_text(json.dumps(report, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    lines = [
        "# Related-record provenance audit", "",
        f"Related rows independently checked: **{checked}**  ",
        f"Source CSV files checked: **{len(cache)}**  ",
        f"Mismatches: **{len(mismatches)}**", "",
        "Each provenance row number, source-file hash, row hash, and allowlisted payload was recomputed from the local restored CSV. No network request was made.", "",
    ]
    if mismatches:
        lines.extend(["## Mismatches", ""] + [f"- {item}" for item in mismatches[:50]])
    else:
        lines.append("All checked related-row provenance records match the raw CSV inputs.")
    (REPORTS / "related_provenance_audit.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(json.dumps({"ok": report["ok"], "related_rows_checked": checked, "source_files_checked": len(cache), "mismatches": len(mismatches)}, indent=2))
    return 0 if not mismatches else 1


if __name__ == "__main__":
    raise SystemExit(main())
