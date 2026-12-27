#!/usr/bin/env python3
"""Restore the recorded acquisition files from GitHub with hash verification.

This is a recovery/reproducibility utility, not an ingestion step.  It never
changes source registry eligibility and never uploads data.  Optional audit
samples without a recorded exact URL are reported rather than guessed.
"""

from __future__ import annotations

import base64
import json
import os
from pathlib import Path, PurePosixPath
import tarfile
import urllib.error
import urllib.request
from typing import Any


ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "data" / "raw"
MANIFEST = RAW / "download_manifest.json"
REGISTRY = ROOT / "config" / "source_registry.json"

# Use the exact recorded archive URLs.  The SHA-256 guard rejects a mutable
# branch archive if it no longer matches the acquisition record; we never
# substitute a different archive silently.
PINNED_ARCHIVES: dict[str, str] = {}
ARCHIVE_ROOTS = {
    "cyprus_settlements_v1.0.0": "Cyprus_Settlements-1.0.0",
    "south_levant_habitation_main": "villages-to-empire-dataset-main",
    "south_levant_habitation_a3537c67.tar.gz": "villages-to-empire-dataset-a3537c67cc736fb929291c50a4928a0cd7136dd9",
    "ghost_towns_main": "ghost-towns-main",
    "devill_metadata_main": "devill-metadata-main",
    "limeslimits_archaeological_main": "Archaeological-data-main",
    "open_archeocsean_main": "open-archeocsean-main",
}


def sha256(path: Path) -> str:
    from hashlib import sha256 as hashlib_sha256
    value = hashlib_sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            value.update(chunk)
    return value.hexdigest()


def request_bytes(url: str) -> bytes:
    headers = {
        "User-Agent": "DetectLab-acquisition-restore/1.0",
        "Accept": "application/vnd.github+json",
    }
    token = os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN")
    if token:
        headers["Authorization"] = f"Bearer {token}"
    request = urllib.request.Request(url, headers=headers)
    try:
        with urllib.request.urlopen(request, timeout=180) as response:
            return response.read()
    except urllib.error.HTTPError as error:
        if error.code in (403, 429) and "api.github.com" in url:
            reset = error.headers.get("X-RateLimit-Reset")
            raise RuntimeError(
                "GitHub API rate limit exhausted (60 requests/hour without a token); "
                "wait for reset"
                + (f" epoch {reset}" if reset else "")
                + " or set GITHUB_TOKEN to a read-only personal access token."
            ) from error
        raise


def write_verified(path: Path, content: bytes, expected_hash: str | None) -> None:
    from hashlib import sha256 as hashlib_sha256
    actual = hashlib_sha256(content).hexdigest()
    if expected_hash and actual != expected_hash:
        raise RuntimeError(f"downloaded hash mismatch for {path}: {actual} != {expected_hash}")
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + ".restore-tmp")
    temporary.write_bytes(content)
    temporary.replace(path)


def api_file(url: str, destination: Path, expected_hash: str | None) -> None:
    document = json.loads(request_bytes(url))
    content = document.get("content")
    if document.get("encoding") == "base64" and isinstance(content, str) and content:
        write_verified(destination, base64.b64decode(content), expected_hash)
        return
    # GitHub omits inline content for large blobs.  Resolve the same pinned
    # blob through the API instead of following a raw.githubusercontent.com
    # URL or silently accepting an empty response.
    if not document.get("sha"):
        raise ValueError(f"GitHub contents response has no blob SHA for {url}")
    repo_path = url.split("/repos/", 1)[1].split("/contents/", 1)[0]
    blob_url = f"https://api.github.com/repos/{repo_path}/git/blobs/{document['sha']}"
    blob = json.loads(request_bytes(blob_url))
    if blob.get("encoding") != "base64" or not isinstance(blob.get("content"), str):
        raise ValueError(f"unexpected GitHub blob response for {blob_url}")
    write_verified(destination, base64.b64decode(blob["content"]), expected_hash)


def extract_archive(archive: Path, destination_root: str | None = None) -> None:
    with tarfile.open(archive, mode="r:gz") as bundle:
        members = [member for member in bundle.getmembers() if member.isfile()]
        roots = {PurePosixPath(member.name).parts[0] for member in members if PurePosixPath(member.name).parts}
        remap_root = destination_root if destination_root and len(roots) == 1 else None
        for member in members:
            name = PurePosixPath(member.name)
            if name.is_absolute() or ".." in name.parts:
                raise ValueError(f"unsafe archive member: {member.name}")
            parts = name.parts[1:] if remap_root and len(name.parts) > 1 else name.parts
            if not parts:
                continue
            destination = RAW.joinpath(*( (remap_root,) + parts if remap_root else parts ))
            destination.parent.mkdir(parents=True, exist_ok=True)
            source = bundle.extractfile(member)
            if source is None:
                continue
            with source, destination.open("wb") as output:
                while chunk := source.read(1024 * 1024):
                    output.write(chunk)


def pleiades_raw_url(file_name: str, commit: str) -> str | None:
    """Direct file URL on the unmetered raw host, for pinned Pleiades inputs."""
    base = f"https://raw.githubusercontent.com/isawnyu/pleiades.datasets/{commit}"
    prefix = "pleiades_gis_main/"
    if not file_name.startswith(prefix):
        return None
    basename = file_name[len(prefix):]
    if basename in {"LICENSE", "REPOSITORY_README.md"}:
        return f"{base}/{'LICENSE' if basename == 'LICENSE' else 'README.md'}"
    if basename == "README.md":
        return f"{base}/data/gis/README.md"
    if basename == "github_tree_main.json":
        return None
    if basename.endswith(".csv"):
        return f"{base}/data/gis/{basename}"
    return None


def pleiades_url(file_name: str, commit: str) -> str | None:
    prefix = "pleiades_gis_main/"
    if not file_name.startswith(prefix):
        return None
    basename = file_name[len(prefix):]
    if basename == "github_tree_main.json":
        return f"https://api.github.com/repos/isawnyu/pleiades.datasets/git/trees/{commit}?recursive=1"
    if basename == "README.md":
        path = "data/gis/README.md"
    elif basename in {"LICENSE", "REPOSITORY_README.md"}:
        path = "README.md" if basename == "REPOSITORY_README.md" else "LICENSE"
    elif basename.endswith(".csv"):
        path = f"data/gis/{basename}"
    else:
        return None
    return f"https://api.github.com/repos/isawnyu/pleiades.datasets/contents/{path}?ref={commit}"


def main() -> int:
    entries = json.loads(MANIFEST.read_text(encoding="utf-8"))
    registry = json.loads(REGISTRY.read_text(encoding="utf-8"))
    sources = {source["id"]: source for source in registry["sources"]}
    pleiades_commit = sources["pleiades_gis"]["commit_sha"]
    required_files = {
        str(RAW / spec["path"])
        for source in registry["sources"] if source.get("ingest")
        for spec in source.get("raw_files", [])
    }
    errors: list[str] = []
    optional_errors: list[str] = []

    def optional_entry(entry: dict[str, Any]) -> bool:
        return (
            entry["name"] == "pleiades_gis_main/github_tree_main.json"
            or "pleiades_json_samples" in entry.get("file", "")
        )

    # First restore entries with an exact recorded URL and extract their archives.
    for entry in entries:
        destination = ROOT / entry["file"] if entry.get("file") else None
        if destination and destination.is_file() and sha256(destination) == entry.get("sha256"):
            continue
        url = PINNED_ARCHIVES.get(entry["name"], entry.get("url"))
        if not url or destination is None:
            continue
        try:
            if "api.github.com" in url and "/contents/" in url:
                api_file(url, destination, entry.get("sha256"))
            elif "codeload.github.com" in url:
                write_verified(destination, request_bytes(url), entry.get("sha256"))
                extract_archive(destination, ARCHIVE_ROOTS.get(entry["name"]))
            elif "git/trees/" in url:
                write_verified(destination, request_bytes(url), entry.get("sha256"))
            else:
                errors.append(f"unsupported URL for {entry['name']}: {url}")
        except Exception as exc:
            message = f"{entry['name']}: {type(exc).__name__}: {exc}"
            (optional_errors if optional_entry(entry) else errors).append(message)

    # Extracted files and Pleiades per-file API inputs need a second pass.
    for entry in entries:
        if not entry.get("file"):
            continue
        destination = ROOT / entry["file"]
        if destination.is_file() and sha256(destination) == entry.get("sha256"):
            continue
        relative = entry["file"].removeprefix("data/raw/")
        raw = pleiades_raw_url(relative, pleiades_commit)
        url = pleiades_url(relative, pleiades_commit)
        if raw:
            # Prefer the unmetered raw host; fall back to the API only if needed.
            try:
                write_verified(destination, request_bytes(raw), entry.get("sha256"))
                continue
            except Exception:  # noqa: BLE001 - any failure -> API fallback
                pass
        if url:
            try:
                if "git/trees/" in url:
                    write_verified(destination, request_bytes(url), entry.get("sha256"))
                else:
                    api_file(url, destination, entry.get("sha256"))
            except Exception as exc:
                message = f"{entry['name']}: {type(exc).__name__}: {exc}"
                (optional_errors if optional_entry(entry) else errors).append(message)

    expected_hashes = {
        str((ROOT / entry["file"]).resolve()): entry.get("sha256")
        for entry in entries
        if entry.get("file") and entry.get("sha256")
    }
    missing_required = []
    required_hash_errors = []
    for value in sorted(required_files):
        path = Path(value)
        if not path.is_file():
            missing_required.append(value)
            continue
        expected = expected_hashes.get(str(path.resolve()))
        if not expected:
            required_hash_errors.append(f"no recorded SHA-256 for required input: {value}")
        elif sha256(path) != expected:
            required_hash_errors.append(f"hash mismatch for required input: {value}")
    missing_optional = []
    for entry in entries:
        if not entry.get("file"):
            continue
        path = ROOT / entry["file"]
        if not path.is_file() and str(path) not in required_files:
            missing_optional.append(entry["name"])
    print(json.dumps({
        "required_inputs": len(required_files),
        "missing_required": missing_required,
        "required_hash_errors": required_hash_errors,
        "missing_optional_audit_files": missing_optional,
        "optional_errors": optional_errors,
        "errors": errors,
        "note": "No source registry or database state was changed.",
    }, indent=2))
    return 1 if missing_required or required_hash_errors or errors else 0


if __name__ == "__main__":
    raise SystemExit(main())
