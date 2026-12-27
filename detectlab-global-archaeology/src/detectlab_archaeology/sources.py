"""Source registry, provenance, and license-aware file handling."""

from __future__ import annotations

from hashlib import sha256
import json
from pathlib import Path
from typing import Any, Iterable, Optional


PROJECT_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_REGISTRY = PROJECT_ROOT / "config" / "source_registry.json"


class RegistryError(ValueError):
    pass


def load_registry(path: Optional[Path] = None) -> dict[str, Any]:
    registry_path = path or DEFAULT_REGISTRY
    with registry_path.open(encoding="utf-8") as handle:
        registry = json.load(handle)
    sources = registry.get("sources")
    if not isinstance(sources, list):
        raise RegistryError("source registry must contain a sources list")
    ids = [source.get("id") for source in sources]
    if len(ids) != len(set(ids)) or any(not source_id for source_id in ids):
        raise RegistryError("source IDs must be present and unique")
    for source in sources:
        if source.get("ingest") and source.get("status", "").startswith("excluded"):
            raise RegistryError(f"excluded source cannot be ingested: {source['id']}")
        if source.get("ingest") and not source.get("raw_files"):
            raise RegistryError(f"ingested source has no raw files: {source['id']}")
    return registry


def source_map(registry: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return {source["id"]: source for source in registry["sources"]}


def raw_file(source: dict[str, Any], file_spec: dict[str, Any], raw_root: Path) -> Path:
    relative = Path(file_spec["path"])
    if relative.is_absolute() or ".." in relative.parts:
        raise RegistryError(f"unsafe raw path: {relative}")
    return raw_root / relative


def file_sha256(path: Path) -> str:
    digest = sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def inventory(registry: dict[str, Any], raw_root: Path) -> list[dict[str, Any]]:
    """Hash every registered input and fail clearly if a required file is absent."""

    result = []
    for source in registry["sources"]:
        for file_spec in source.get("raw_files", []):
            path = raw_file(source, file_spec, raw_root)
            if not path.is_file():
                raise FileNotFoundError(f"registered input missing: {path}")
            result.append({
                "source_id": source["id"],
                "role": file_spec.get("role"),
                "path": str(path.relative_to(raw_root.parent.parent)),
                "bytes": path.stat().st_size,
                "sha256": file_sha256(path),
                "license": source.get("license"),
                "license_status": source.get("license_status"),
                "commit_sha": source.get("commit_sha"),
            })
    return result


def ingested_sources(registry: dict[str, Any]) -> list[dict[str, Any]]:
    return [source for source in registry["sources"] if source.get("ingest")]


def held_sources(registry: dict[str, Any]) -> list[dict[str, Any]]:
    return [source for source in registry["sources"] if not source.get("ingest")]


def assert_no_restricted_ingest(registry: dict[str, Any]) -> None:
    """Defense-in-depth: rights-conflict/noncommercial sources cannot be ingested."""

    for source in ingested_sources(registry):
        source_id = source["id"]
        if source.get("commercial_use") is False:
            raise RegistryError(f"noncommercial source marked ingestible: {source_id}")
        if source.get("share_alike") is True:
            raise RegistryError(f"share-alike source marked ingestible: {source_id}")
        if "rights_conflict" in source.get("status", ""):
            raise RegistryError(f"rights-conflict source marked ingestible: {source_id}")
        license_status = str(source.get("license_status", "")).casefold()
        unresolved = ("pending", "unverified", "not_verified", "restricted", "conflict")
        if any(marker in license_status for marker in unresolved):
            raise RegistryError(f"unresolved licence status marked ingestible: {source_id}")


def attribution_records(registry: dict[str, Any]) -> list[dict[str, Any]]:
    records = []
    for source in registry["sources"]:
        records.append({
            "source_id": source["id"],
            "label": source.get("label"),
            "status": source.get("status"),
            "license": source.get("license"),
            "license_status": source.get("license_status"),
            "commercial_use": source.get("commercial_use"),
            "attribution_required": source.get("attribution_required"),
            "share_alike": source.get("share_alike"),
            "attribution": source.get("attribution"),
            "source_url": source.get("source_url"),
            "version": source.get("version"),
            "commit_sha": source.get("commit_sha"),
            "notes": source.get("notes"),
        })
    return records
