#!/usr/bin/env python3
"""Verify local acquisition provenance without network access or raw-data edits.

The ETL source inventory is regenerated separately.  This small audit repairs
only the manifest's local-file metadata and reports any hash/missing-file
problem; it never downloads a source or changes a raw input.
"""

from __future__ import annotations

from datetime import datetime, timezone
from hashlib import sha256
import json
from pathlib import Path
from typing import Any


ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "data" / "raw"
MANIFEST = RAW / "download_manifest.json"
REGISTRY = ROOT / "config" / "source_registry.json"
REPORTS = ROOT / "reports"


def digest(path: Path) -> str:
    value = sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            value.update(chunk)
    return value.hexdigest()


def relative(path: Path) -> str:
    return path.relative_to(ROOT).as_posix()


def existing_file(value: str) -> Path | None:
    path = Path(value)
    candidates = [path] if path.is_absolute() else [ROOT.parent / path, ROOT / path]
    candidates.append(RAW / path.name)
    return next((candidate for candidate in candidates if candidate.is_file()), None)


def resolve_entry(entry: dict[str, Any]) -> Path | None:
    if entry.get("file"):
        found = existing_file(entry["file"])
        if found:
            return found
    name = entry.get("name", "")
    direct = RAW / name
    if direct.is_file():
        return direct
    archive = RAW / f"{name}.tar.gz"
    if archive.is_file():
        return archive
    # Some historical entries used a basename while the file is in a selected
    # source directory.  Only accept a unique match, never an arbitrary one.
    matches = list(RAW.rglob(Path(name).name)) if name else []
    return matches[0] if len(matches) == 1 else None


def main() -> int:
    entries = json.loads(MANIFEST.read_text(encoding="utf-8"))
    if not isinstance(entries, list):
        raise ValueError("download_manifest.json must contain a list")
    seen_files: set[str] = set()
    missing: list[str] = []
    verified = 0
    for entry in entries:
        if entry.get("file"):
            seen_files.add(entry["file"])
        path = resolve_entry(entry)
        if path is None:
            entry["local_verification"] = "missing"
            entry["file"] = entry.get("file")
            entry.pop("local_bytes", None)
            entry.pop("local_sha256", None)
            missing.append(entry["name"])
            continue
        actual_hash = digest(path)
        actual_bytes = path.stat().st_size
        if entry.get("sha256") and entry["sha256"] != actual_hash:
            raise RuntimeError(f"hash mismatch for {entry['name']}: {entry['sha256']} != {actual_hash}")
        if entry.get("bytes") is not None and entry["bytes"] != actual_bytes:
            raise RuntimeError(f"size mismatch for {entry['name']}: {entry['bytes']} != {actual_bytes}")
        entry["file"] = relative(path)
        entry["local_bytes"] = actual_bytes
        entry["local_sha256"] = actual_hash
        entry["local_verification"] = "verified"
        seen_files.add(entry["file"])
        verified += 1

    registry = json.loads(REGISTRY.read_text(encoding="utf-8"))
    registered = 0
    required_missing: list[str] = []
    for source in registry["sources"]:
        if not source.get("ingest"):
            continue
        for spec in source.get("raw_files", []):
            path = RAW / spec["path"]
            file_name = relative(path)
            if not path.is_file():
                required_missing.append(file_name)
                continue
            registered += 1
            if file_name in seen_files:
                continue
            actual_hash = digest(path)
            entries.append({
                "name": spec["path"],
                "source": source.get("source_url"),
                "file": file_name,
                "bytes": path.stat().st_size,
                "sha256": actual_hash,
                "commit_sha": source.get("commit_sha"),
                "retrieved_at": None,
                "provenance": "registered extracted input; verified locally; see source registry and acquisition archive",
                "local_bytes": path.stat().st_size,
                "local_sha256": actual_hash,
                "local_verification": "verified",
            })
            seen_files.add(file_name)
            verified += 1

    # The three Pleiades JSON samples are audit-only and were not registered as
    # ETL inputs.  Record their actual local hashes without inventing an exact
    # download URL or retrieval timestamp.
    samples = RAW / "pleiades_json_samples"
    for path in sorted(samples.glob("*.json")):
        file_name = relative(path)
        if file_name in seen_files:
            continue
        actual_hash = digest(path)
        entries.append({
            "name": file_name,
            "source": "https://atlantides.org/downloads/pleiades/json/",
            "file": file_name,
            "bytes": path.stat().st_size,
            "sha256": actual_hash,
            "retrieved_at": None,
            "provenance": "local audit sample; exact download URL not recorded; not used as a complete chronology input",
            "local_bytes": path.stat().st_size,
            "local_sha256": actual_hash,
            "local_verification": "verified",
        })
        seen_files.add(file_name)
        verified += 1

    optional_missing = [
        entry["name"] for entry in entries
        if entry.get("local_verification") == "missing" and entry.get("file") not in required_missing
    ]
    entries.sort(key=lambda item: (item.get("name", ""), item.get("file") or ""))
    MANIFEST.write_text(json.dumps(entries, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    report = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "manifest_entries": len(entries),
        "verified_local_files": verified,
        "missing_local_files": missing,
        "missing_required_files": required_missing,
        "missing_optional_files": optional_missing,
        "registered_inputs_checked": registered,
        "raw_inputs_modified": False,
        "network_access_used": False,
        "note": "Hashes and sizes were checked against local files. Null retrieval timestamps denote extracted/audit files without a separately recorded download time. Optional missing audit files do not affect ETL eligibility.",
    }
    REPORTS.mkdir(parents=True, exist_ok=True)
    (REPORTS / "acquisition_audit.json").write_text(json.dumps(report, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    lines = [
        "# Acquisition provenance audit", "",
        f"Manifest entries: **{len(entries)}**  ",
        f"Verified local files: **{verified}**  ",
        f"Registered inputs checked: **{registered}**  ",
        f"Required inputs missing: **{len(required_missing)}**  ",
        f"Optional audit files missing: **{len(optional_missing)}**", "",
        ("All required ETL inputs were hashed locally." if not required_missing else "Required ETL inputs are missing; do not run the ETL."),
        " Raw files were not modified and no network request was made by this audit.", "",
        "Extracted inputs and the three Pleiades JSON samples have null retrieval timestamps when no separate download time was recorded. Their exact local paths and SHA-256 hashes are in `data/raw/download_manifest.json`; the ETL's `data/processed/source_inventory.json` is the authoritative per-run input inventory.", "",
    ]
    if required_missing:
        lines.extend(["## Required inputs missing", ""] + [f"- {name}" for name in required_missing])
    if optional_missing:
        lines.extend(["## Optional audit files unavailable", "", "These are not registered ETL inputs and do not block the run:", ""] + [f"- {name}" for name in optional_missing])
    if not missing:
        lines.append("No recorded acquisition entry is missing a local file.")
    (REPORTS / "acquisition_audit.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(json.dumps(report, indent=2, sort_keys=True))
    return 1 if required_missing else 0


if __name__ == "__main__":
    raise SystemExit(main())
