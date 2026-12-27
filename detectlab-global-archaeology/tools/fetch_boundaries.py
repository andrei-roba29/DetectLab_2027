#!/usr/bin/env python3
"""Fetch the pinned Natural Earth admin-0 boundaries used for attribution.

The boundary inputs are large and ignored by Git, so a fresh clone does not have
them. This utility downloads the two exact GeoJSON files plus the licence from
the pinned upstream commit, records their SHA-256 hashes in ``provenance.json``
(the file the private importer reads), and never touches a database.

Natural Earth vector data are public domain; attribution is optional.
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
from pathlib import Path
import urllib.error
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
TARGET = ROOT / "data" / "raw" / "boundaries" / "natural_earth"
COMMIT = "ca96624a56bd078437bca8184e78163e5039ad19"
REPOSITORY = "nvkelso/natural-earth-vector"
FILES = (
    "geojson/ne_10m_admin_0_countries.geojson",
    "geojson/ne_110m_admin_0_countries.geojson",
)
LICENSE = "LICENSE.md"


def _headers() -> dict[str, str]:
    headers = {
        "User-Agent": "DetectLab-boundary-fetch/1.0",
        "Accept": "application/vnd.github+json",
    }
    token = os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN")
    if token:
        headers["Authorization"] = f"Bearer {token}"
    return headers


def _request(url: str) -> bytes:
    request = urllib.request.Request(url, headers=_headers())
    try:
        with urllib.request.urlopen(request, timeout=240) as response:
            return response.read()
    except urllib.error.HTTPError as error:
        if error.code in (403, 429):
            reset = error.headers.get("X-RateLimit-Reset")
            hint = (
                "GitHub API rate limit exhausted (60 requests/hour without a token). "
                "Wait for the reset epoch"
                + (f" {reset}" if reset else "")
                + " or set GITHUB_TOKEN to a read-only personal access token, then re-run."
            )
            raise RuntimeError(hint) from error
        raise


def _raw_url(path: str) -> str:
    """Direct file URL; not subject to the api.github.com request quota."""
    return f"https://raw.githubusercontent.com/{REPOSITORY}/{COMMIT}/{path}"


def _fetch_raw(path: str) -> bytes:
    with urllib.request.urlopen(
        urllib.request.Request(_raw_url(path), headers=_headers()), timeout=240
    ) as response:
        return response.read()


def _fetch_blob(path: str) -> bytes:
    """Read one pinned file, following the blob API for large objects."""
    document = json.loads(
        _request(f"https://api.github.com/repos/{REPOSITORY}/contents/{path}?ref={COMMIT}")
    )
    content = document.get("content")
    if document.get("encoding") == "base64" and content:
        return base64.b64decode(content)
    sha = document.get("sha")
    if not sha:
        raise RuntimeError(f"GitHub returned no blob SHA for {path}")
    blob = json.loads(_request(f"https://api.github.com/repos/{REPOSITORY}/git/blobs/{sha}"))
    if blob.get("encoding") != "base64" or not isinstance(blob.get("content"), str):
        raise RuntimeError(f"unexpected blob response for {path}")
    return base64.b64decode(blob["content"])


def _record(path: str, payload: bytes) -> dict[str, object]:
    return {
        "path": path,
        "sha256": hashlib.sha256(payload).hexdigest(),
        "bytes": len(payload),
    }


def main() -> int:
    TARGET.mkdir(parents=True, exist_ok=True)
    records = []
    for path in FILES:
        name = Path(path).name
        destination = TARGET / name
        # Try the unmetered raw host first; only fall back to the rate-limited
        # API when that host is unavailable (proxy, TLS interception, 404).
        try:
            payload = _fetch_raw(path)
        except Exception as raw_error:  # noqa: BLE001 - any failure -> API fallback
            print(f"{name}: raw download unavailable ({raw_error}); using API")
            payload = _fetch_blob(path)
        if not payload.startswith(b"{"):
            raise RuntimeError(f"{name} is not GeoJSON")
        destination.write_bytes(payload)
        records.append(_record(path, payload))
        print(f"{name}: {len(payload):,} bytes sha256={records[-1]['sha256'][:16]}…")

    try:
        licence = _fetch_raw(LICENSE)
    except Exception:  # noqa: BLE001 - any failure -> API fallback
        licence = _fetch_blob(LICENSE)
    (TARGET / LICENSE).write_bytes(licence)
    records.append(_record(LICENSE, licence))

    provenance = {
        "commit": COMMIT,
        "repository": f"https://github.com/{REPOSITORY}",
        "retrieved": "2026-12-27",
        "license": "Public domain",
        "attribution_required": False,
        "files": records,
    }
    (TARGET / "provenance.json").write_text(
        json.dumps(provenance, indent=2) + "\n", encoding="utf-8"
    )
    print(f"wrote {TARGET / 'provenance.json'}")
    print("No database connection was made.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
