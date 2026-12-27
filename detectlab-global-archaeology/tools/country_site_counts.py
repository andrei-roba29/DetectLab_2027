#!/usr/bin/env python3
"""Local per-country site counts for the verified DetectLab global run.

Counts are computed from the processed artifacts of one verified run and the
pinned Natural Earth boundaries. Nothing here connects to a database: the
remote isolated schema still contains boundaries only, no settlements.

Attribution is kept in two separate columns, as required by the project rules:

* ``source`` labels - country names supplied by the source record itself.
* ``spatial`` labels - calculated point-in-polygon matches against the pinned
  Natural Earth 1:10m admin-0 boundaries (the same layer the private importer
  uses for PostGIS attribution).

A single site may carry both. Sites with no source label and no (or an
ambiguous) spatial match stay unresolved and are reported separately.
"""

from __future__ import annotations

import argparse
import collections
import json
import math
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_RUN = "18cae031-db1f-5f6d-9b7a-24fc217e4318"
BOUNDARY_110 = ROOT / "data/raw/boundaries/natural_earth/ne_110m_admin_0_countries.geojson"
BOUNDARY_10 = ROOT / "data/raw/boundaries/natural_earth/ne_10m_admin_0_countries.geojson"

# Source-supplied names that differ from the Natural Earth NAME field.
SOURCE_NAME_ALIASES = {
    "Akrotiri Sovereign Base Area": "Akrotiri",
    "Bosnia and Herzegovina": "Bosnia and Herz.",
    "British Indian Ocean Territory": "Br. Indian Ocean Ter.",
    "Czech Republic": "Czechia",
    "Northern Cyprus": "N. Cyprus",
    "United States": "United States of America",
    "United States Minor Outlying Islands": "U.S. Minor Outlying Is.",
    "Western Sahara": "W. Sahara",
}


def iter_polygons(geometry):
    """Yield (exterior, [holes]) rings as lists of (lon, lat)."""
    gtype = geometry.get("type")
    coords = geometry.get("coordinates") or []
    if gtype == "Polygon":
        polys = [coords]
    elif gtype == "MultiPolygon":
        polys = coords
    else:
        return
    for poly in polys:
        if not poly:
            continue
        exterior = [(float(x), float(y)) for x, y, *_ in poly[0]]
        holes = [[(float(x), float(y)) for x, y, *_ in ring] for ring in poly[1:]]
        yield exterior, holes


def ring_bbox(ring):
    xs = [p[0] for p in ring]
    ys = [p[1] for p in ring]
    return min(xs), min(ys), max(xs), max(ys)


def point_in_ring(x, y, ring):
    inside = False
    n = len(ring)
    if n < 3:
        return False
    j = n - 1
    for i in range(n):
        xi, yi = ring[i]
        xj, yj = ring[j]
        if (yi > y) != (yj > y):
            x_cross = xi + (y - yi) * (xj - xi) / (yj - yi)
            if x < x_cross:
                inside = not inside
        j = i
    return inside


def ring_area(ring):
    total = 0.0
    n = len(ring)
    for i in range(n):
        x1, y1 = ring[i]
        x2, y2 = ring[(i + 1) % n]
        total += x1 * y2 - x2 * y1
    return total / 2.0


def polygon_centroid(exterior):
    area = ring_area(exterior)
    if abs(area) < 1e-12:
        xs = [p[0] for p in exterior]
        ys = [p[1] for p in exterior]
        return sum(xs) / len(xs), sum(ys) / len(ys)
    cx = cy = 0.0
    n = len(exterior)
    for i in range(n):
        x1, y1 = exterior[i]
        x2, y2 = exterior[(i + 1) % n]
        cross = x1 * y2 - x2 * y1
        cx += (x1 + x2) * cross
        cy += (y1 + y2) * cross
    return cx / (6.0 * area), cy / (6.0 * area)


class CountryIndex:
    """Point-in-polygon index over one Natural Earth admin-0 layer."""

    def __init__(self, geojson_path: Path):
        data = json.loads(geojson_path.read_text(encoding="utf-8"))
        self.features = []
        for feature in data["features"]:
            props = feature["properties"]
            name = props.get("NAME")
            for exterior, holes in iter_polygons(feature["geometry"]):
                self.features.append(
                    {
                        "name": name,
                        "iso_a3": props.get("ISO_A3"),
                        "continent": props.get("CONTINENT"),
                        "exterior": exterior,
                        "holes": holes,
                        "bbox": ring_bbox(exterior),
                        "hole_bboxes": [ring_bbox(h) for h in holes],
                    }
                )

    def match(self, x: float, y: float):
        found = []
        for f in self.features:
            minx, miny, maxx, maxy = f["bbox"]
            if x < minx or x > maxx or y < miny or y > maxy:
                continue
            if not point_in_ring(x, y, f["exterior"]):
                continue
            in_hole = False
            for hole, hbbox in zip(f["holes"], f["hole_bboxes"]):
                hminx, hminy, hmaxx, hmaxy = hbbox
                if hminx <= x <= hmaxx and hminy <= y <= hmaxy and point_in_ring(x, y, hole):
                    in_hole = True
                    break
            if not in_hole:
                found.append(f)
        names = sorted({f["name"] for f in found})
        return names, found


def load_geometries(path: Path):
    """canonical_id -> representative coordinate, preferring the flagged row."""
    chosen = {}
    with path.open(encoding="utf-8") as handle:
        for line in handle:
            row = json.loads(line)
            cid = row.get("canonical_id")
            geojson = row.get("geojson") or {}
            point = geometry_point(geojson)
            if point is None:
                continue
            current = chosen.get(cid)
            if current is None or (
                row.get("is_representative") and not current["is_representative"]
            ):
                chosen[cid] = {
                    "point": point,
                    "is_representative": bool(row.get("is_representative")),
                    "geometry_type": row.get("geometry_type"),
                }
    return chosen


def geometry_point(geojson):
    gtype = geojson.get("type") if geojson else None
    coords = geojson.get("coordinates") if geojson else None
    if not coords:
        return None
    try:
        if gtype == "POINT":
            return float(coords[0]), float(coords[1])
        if gtype == "POLYGON":
            exterior = [(float(c[0]), float(c[1])) for c in coords[0]]
            if exterior:
                return polygon_centroid(exterior)
        if gtype == "MULTIPOLYGON":
            best = max(coords, key=lambda poly: abs(ring_area([(c[0], c[1]) for c in poly[0]])))
            exterior = [(float(c[0]), float(c[1])) for c in best[0]]
            if exterior:
                return polygon_centroid(exterior)
    except (TypeError, ValueError, IndexError, ZeroDivisionError):
        return None
    return None


def load_settlements(path: Path):
    rows = []
    with path.open(encoding="utf-8") as handle:
        for line in handle:
            d = json.loads(line)
            labels = (d.get("attributes") or {}).get("countries") or []
            rows.append(
                {
                    "canonical_id": d["canonical_id"],
                    "source_ids": d.get("source_ids") or [],
                    "labels": sorted({SOURCE_NAME_ALIASES.get(c, c) for c in labels}),
                    "raw_labels": sorted(labels),
                }
            )
    return rows


def count_stage(run_dir: Path, stage: str, index10: CountryIndex, index110: CountryIndex):
    settlements = load_settlements(run_dir / stage / "settlements.jsonl")
    geometries = load_geometries(run_dir / stage / "geometries.jsonl")

    per_country = collections.defaultdict(
        lambda: {
            "source_labelled": 0,
            "spatial_10m": 0,
            "spatial_110m": 0,
            "any_match": 0,
            "source_and_spatial": 0,
            "spatial_only": 0,
            "source_only": 0,
            "continent": set(),
        }
    )
    counters = {
        "spatial_10m": 0,
        "spatial_110m": 0,
        "matched_10m_not_110m": 0,
        "any_attribution": 0,
    }
    unresolved = {
        "no_geometry": 0,
        "no_label_no_match": 0,
        "no_label_multi_match": 0,
        "label_conflicts": 0,
        "labels": collections.Counter(),
    }
    multi_country_sites = []

    for row in settlements:
        geom = geometries.get(row["canonical_id"])
        names10 = []
        names110 = []
        if geom is not None:
            x, y = geom["point"]
            if math.isfinite(x) and math.isfinite(y):
                names10, _ = index10.match(x, y)
                names110, _ = index110.match(x, y)
                if names10:
                    counters["spatial_10m"] += 1
                if names110:
                    counters["spatial_110m"] += 1
                if names10 and not names110:
                    counters["matched_10m_not_110m"] += 1
            if len(names10) > 1:
                multi_country_sites.append(
                    {"canonical_id": row["canonical_id"], "matches": names10}
                )
        labels = row["labels"]
        union = set(labels) | set(names10)
        if union:
            counters["any_attribution"] += 1
        if not labels and not names10:
            if geom is None:
                unresolved["no_geometry"] += 1
            elif len(names110) > 1 or len(names10) > 1:
                unresolved["no_label_multi_match"] += 1
            else:
                unresolved["no_label_no_match"] += 1
            for lbl in row["raw_labels"]:
                unresolved["labels"][lbl] += 1
        if labels and names10 and not (set(labels) & set(names10)):
            unresolved["label_conflicts"] += 1
        for country in union:
            entry = per_country[country]
            if country in labels:
                entry["source_labelled"] += 1
            if country in names10:
                entry["spatial_10m"] += 1
            if country in names110:
                entry["spatial_110m"] += 1
            entry["any_match"] += 1
            if country in labels and country in names10:
                entry["source_and_spatial"] += 1
            elif country in names10:
                entry["spatial_only"] += 1
            else:
                entry["source_only"] += 1

    index10_names = {f["name"]: f for f in index10.features}
    for country, entry in per_country.items():
        feature = index10_names.get(country)
        entry["continent"] = feature["continent"] if feature else ""
        entry["iso_a3"] = feature["iso_a3"] if feature else ""
    return {
        "entities": len(settlements),
        "with_geometry": sum(1 for r in settlements if r["canonical_id"] in geometries),
        "source_labelled_entities": sum(1 for r in settlements if r["labels"]),
        "entities_with_any_attribution": counters["any_attribution"],
        "spatial_matched_entities_10m": counters["spatial_10m"],
        "spatial_matched_entities_110m": counters["spatial_110m"],
        "matched_10m_not_110m": counters["matched_10m_not_110m"],
        "per_country": dict(per_country),
        "unresolved": {
            "no_geometry": unresolved["no_geometry"],
            "no_label_no_match": unresolved["no_label_no_match"],
            "no_label_multi_match": unresolved["no_label_multi_match"],
            "label_conflicts": unresolved["label_conflicts"],
        },
        "multi_country_sites": len(multi_country_sites),
        "multi_country_examples": multi_country_sites[:10],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run-id", default=DEFAULT_RUN)
    parser.add_argument("--json-out", default=str(ROOT / "reports/country_site_counts.json"))
    parser.add_argument("--md-out", default=str(ROOT / "reports/country_site_counts.md"))
    args = parser.parse_args()

    run_dir = ROOT / "data/processed"
    summary_path = run_dir / "run_summary.json"
    if summary_path.exists():
        recorded = json.loads(summary_path.read_text(encoding="utf-8")).get("run_id")
        if recorded and recorded != args.run_id:
            raise SystemExit(f"run_id mismatch: artifacts say {recorded}, got {args.run_id}")

    index10 = CountryIndex(BOUNDARY_10)
    index110 = CountryIndex(BOUNDARY_110)

    stages = {}
    for stage in ("production", "staging"):
        stages[stage] = count_stage(run_dir, stage, index10, index110)
        print(f"{stage}: {stages[stage]['entities']} entities counted")

    production = stages["production"]["per_country"]
    rows = sorted(
        production.items(),
        key=lambda kv: (-kv[1]["any_match"], kv[0]),
    )
    payload = {
        "run_id": args.run_id,
        "method": (
            "Representative geometry point (is_representative preferred; polygon centroid) "
            "tested with pure-Python point-in-polygon against Natural Earth 1:10m admin-0 "
            "(pinned commit ca96624a56bd078437bca8184e78163e5039ad19). Source-supplied "
            "country labels are reported separately and never overwrite spatial results."
        ),
        "boundary_layer": str(BOUNDARY_10.relative_to(ROOT)),
        "production": stages["production"],
        "staging": stages["staging"],
    }
    Path(args.json_out).write_text(
        json.dumps(payload, indent=2, sort_keys=True, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )

    total_any = sum(e["any_match"] for e in production.values())
    lines = [
        "# Sites per country (local verified run)",
        "",
        f"Run `{args.run_id}`. Counts are computed **locally** from the verified processed "
        "artifacts; the remote isolated schema still holds boundaries only, so these are not "
        "remote counts yet.",
        "",
        "- Geography: pinned Natural Earth 1:10m admin-0 boundaries.",
        "- One row per country; a site matched to more than one country is counted once in "
        "each of those countries.",
        "- `Source label` = country supplied by the source record. `Spatial match` = calculated "
        "point-in-polygon result. They are never merged or substituted for one another.",
        "",
        "## Production stage (the 27,206 entities intended for publication)",
        "",
        f"Entities with at least one country attribution: "
        f"{stages['production']['entities_with_any_attribution']} of "
        f"{stages['production']['entities']}. Country rows: {total_any} across "
        f"{len(production)} countries (the row total is larger than the entity count because "
        "records whose source label conflicts with the spatial match appear under both "
        "countries and stay flagged for review).",
        "",
        "| Country | Continent | Source label | Spatial match | Any attribution | Calculated only | Source only |",
        "|---|---|---:|---:|---:|---:|---:|",
    ]
    for country, e in rows:
        lines.append(
            f"| {country} | {e['continent']} | {e['source_labelled']} | {e['spatial_10m']} | "
            f"{e['any_match']} | {e['spatial_only']} | {e['source_only']} |"
        )
    prod_unres = stages["production"]["unresolved"]
    lines += [
        "",
        "### Production gaps",
        "",
        f"- Sites with no source label and no spatial match: {prod_unres['no_label_no_match']}",
        f"- Sites with no source label and an ambiguous multi-country match: {prod_unres['no_label_multi_match']}",
        f"- Sites where a source label and the spatial match disagree: {prod_unres['label_conflicts']}",
        f"- Sites with multiple boundary matches: {stages['production']['multi_country_sites']}",
        "",
        "## Staging stage (29,840 entities, includes blocked and no-geometry rows)",
        "",
        "| Country | Continent | Source label | Spatial match | Any attribution |",
        "|---|---|---:|---:|---:|",
    ]
    for country, e in sorted(
        stages["staging"]["per_country"].items(), key=lambda kv: (-kv[1]["any_match"], kv[0])
    ):
        lines.append(
            f"| {country} | {e['continent']} | {e['source_labelled']} | {e['spatial_10m']} | "
            f"{e['any_match']} |"
        )
    stag_unres = stages["staging"]["unresolved"]
    lines += [
        "",
        "### Staging gaps",
        "",
        f"- No geometry, therefore unattributable: {stag_unres['no_geometry']}",
        f"- No source label and no spatial match: {stag_unres['no_label_no_match']}",
        f"- No source label and an ambiguous multi-country match: {stag_unres['no_label_multi_match']}",
        f"- Source label versus spatial mismatch: {stag_unres['label_conflicts']}",
        "",
        "## Caveats",
        "",
        "- These are settlement/entity counts, not a claim that every entity is a distinct "
        "archaeological site: duplicate review is still pending (2,471 review-only candidate "
        "pairs, zero automatic merges).",
        "- Country borders are modern reference geography, not historical polities. The "
        "Natural Earth layer splits the southern Levant between Israel and Palestine "
        "(West Bank/Gaza) and Cyprus between Cyprus and N. Cyprus; those splits follow the "
        "boundary layer and stay reviewable, they carry no political claim.",
        "- Source labels and spatial matches are stored side by side. Where they disagree "
        "(383 production entities) both countries are reported and the row stays flagged "
        "for review instead of one value overwriting the other.",
        "- Points that fall outside every polygon usually reflect coastal/island geometry "
        "simplification in the boundary layer; they stay unresolved rather than being snapped "
        "to the nearest country.",
        "",
        "Machine-readable form: `reports/country_site_counts.json`.",
    ]
    Path(args.md_out).write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"wrote {args.md_out} and {args.json_out}")


if __name__ == "__main__":
    main()
