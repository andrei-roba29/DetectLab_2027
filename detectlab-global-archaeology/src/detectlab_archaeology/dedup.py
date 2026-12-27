"""Conservative cross-entity duplicate candidates.

Candidates are evidence for a human review queue, never automatic merges.
"""

from __future__ import annotations

from difflib import SequenceMatcher
import math
import re
import unicodedata
from typing import Any, Iterable, Optional

from .model import Entity, stable_uuid
from .time import ranges_overlap


def normalize_name(value: object) -> str:
    text = unicodedata.normalize("NFKD", "" if value is None else str(value))
    text = "".join(char for char in text if not unicodedata.combining(char))
    text = text.casefold().replace("&", " and ")
    text = "".join(char if char.isalnum() else " " for char in text)
    return " ".join(text.split())


GENERIC_NAMES = {
    "city", "village", "town", "settlement", "site", "archaeological site",
    "no name", "unknown", "untitled", "name", "place", "human settlement",
}
DEDUP_EXTERNAL_PREFIXES = (
    "wikidata:", "wikidata_uri:", "pleiades:", "pleiades_uri:",
    "devill:", "devill_endpoint:", "devill_api:",
)


def meaningful_name(value: object) -> bool:
    normalized = normalize_name(value)
    if len(normalized) < 3 or normalized in GENERIC_NAMES:
        return False
    if re.fullmatch(r"(?:no name|unknown|untitled|name|site|settlement)(?: \d+)?", normalized):
        return False
    return True


def name_similarity(left: str, right: str) -> float:
    if not left or not right:
        return 0.0
    if left == right:
        return 1.0
    sequence = SequenceMatcher(None, left, right).ratio()
    left_tokens = set(left.split())
    right_tokens = set(right.split())
    union = left_tokens | right_tokens
    jaccard = len(left_tokens & right_tokens) / len(union) if union else 0.0
    return round(max(sequence, jaccard), 6)


def haversine_km(left: tuple[float, float], right: tuple[float, float]) -> float:
    lon1, lat1 = left
    lon2, lat2 = right
    radius = 6371.0088
    phi1, phi2 = math.radians(lat1), math.radians(lat2)
    dphi = math.radians(lat2 - lat1)
    dlambda = math.radians(lon2 - lon1)
    a = math.sin(dphi / 2) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(dlambda / 2) ** 2
    return 2 * radius * math.asin(min(1.0, math.sqrt(a)))


def entity_point(entity: Entity) -> Optional[tuple[float, float]]:
    """Choose a review-search point without changing stored geometries."""

    if not entity.geometries:
        return None
    # Prefer actual/source locations over representative points, then points
    # over polygons.  This is only for candidate generation.
    def rank(geometry: dict[str, Any]) -> tuple[int, int, str]:
        representative = 1 if geometry.get("is_representative") else 0
        non_point = 1 if geometry.get("geometry_type") != "POINT" else 0
        return representative, non_point, geometry.get("geometry_id", "")

    geometry = sorted(entity.geometries, key=rank)[0]
    if geometry.get("geometry_type") == "POINT":
        # The normalized WKT is the source of truth; avoid a second parser here
        # by using the GeoJSON coordinates retained with the geometry.
        coordinates = geometry.get("geojson", {}).get("coordinates")
        if isinstance(coordinates, (list, tuple)) and len(coordinates) >= 2:
            return float(coordinates[0]), float(coordinates[1])
    bbox = geometry.get("attributes", {}).get("bbox")
    if bbox:
        return (bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2
    # For non-point geometries, use the GeoJSON bounding box calculated from
    # positions.  This is a search heuristic, not a replacement geometry.
    from .geometry import iter_positions
    positions = list(iter_positions(geometry.get("geojson", {}).get("coordinates")))
    if not positions:
        return None
    xs = [position[0] for position in positions]
    ys = [position[1] for position in positions]
    return (min(xs) + max(xs)) / 2, (min(ys) + max(ys)) / 2


def _names(entity: Entity) -> set[str]:
    values = set()
    for name in entity.names:
        for field in ("name_text", "attested_form"):
            if meaningful_name(name.get(field)):
                values.add(normalize_name(name.get(field)))
        for value in name.get("romanized_forms", []):
            if meaningful_name(value):
                values.add(normalize_name(value))
    return values


def _time_range(entity: Entity) -> tuple[Optional[int], Optional[int]]:
    starts = []
    ends = []
    for period in entity.periods:
        if period.get("start_year") is not None:
            starts.append(period["start_year"])
        if period.get("start_year_upper") is not None:
            starts.append(period["start_year_upper"])
        if period.get("end_year") is not None:
            ends.append(period["end_year"])
        if period.get("end_year_lower") is not None:
            ends.append(period["end_year_lower"])
    for change in entity.changes:
        if change.get("event_year") is not None:
            starts.append(change["event_year"])
            ends.append(change["event_year"])
        if change.get("event_start_year") is not None:
            starts.append(change["event_start_year"])
        if change.get("event_end_year") is not None:
            ends.append(change["event_end_year"])
    return (min(starts) if starts else None, max(ends) if ends else None)


def generate_candidates(entities: Iterable[Entity]) -> list[dict[str, Any]]:
    """Generate deterministic, review-only candidate pairs.

    Exact external identifiers are candidates at any distance.  Name/proximity
    candidates require a usable point and a deliberately limited radius.  No
    pair is collapsed into a canonical entity by this function.
    """

    entities = sorted((entity for entity in entities if entity.eligible), key=lambda entity: entity.key)
    by_key = {entity.key: entity for entity in entities}
    points = {entity.key: entity_point(entity) for entity in entities}
    names = {entity.key: _names(entity) for entity in entities}
    ranges = {entity.key: _time_range(entity) for entity in entities}
    pairs: dict[tuple[str, str], dict[str, Any]] = {}

    def consider(left: Entity, right: Entity, method: str, similarity: float, distance: Optional[float], external: bool = False) -> None:
        if left.key == right.key:
            return
        # Name/proximity matching is cross-source only.  Same-source rows have
        # already been rolled up by source entity ID; nearby sites are not
        # presumed duplicates merely because they share a source.
        if left.source_id == right.source_id and not external:
            return
        key = tuple(sorted((left.key, right.key)))
        if key in pairs:
            return
        if left.canonical_id == right.canonical_id:
            return
        overlap = ranges_overlap(*ranges[left.key], *ranges[right.key])
        proximity = 0.0 if distance is None else max(0.0, 1.0 - distance / 25.0)
        external_score = 1.0 if external else 0.0
        chronology_score = 1.0 if overlap is True else 0.0
        score = round(0.40 * similarity + 0.25 * proximity + 0.25 * external_score + 0.10 * chronology_score, 6)
        pairs[key] = {
            "candidate_id": stable_uuid("dedup-candidate", key[0], key[1]),
            "entity_a_key": key[0],
            "entity_b_key": key[1],
            "canonical_id_a": by_key[key[0]].canonical_id,
            "canonical_id_b": by_key[key[1]].canonical_id,
            "source_id_a": by_key[key[0]].source_id,
            "source_id_b": by_key[key[1]].source_id,
            "method": method,
            "name_similarity": round(similarity, 6),
            "distance_km": round(distance, 6) if distance is not None else None,
            "chronology_overlap": overlap,
            "score_for_review_only": score,
            "status": "needs_review",
            "auto_merged": False,
            "review_note": "Candidate only; verify identity, chronology, and geometry before merging.",
        }

    # Exact shared external identifiers.
    external_index: dict[str, list[Entity]] = {}
    for entity in entities:
        for external_key in entity.attributes.get("external_ids", {}):
            if external_key.startswith(DEDUP_EXTERNAL_PREFIXES):
                external_index.setdefault(external_key, []).append(entity)
    for external_key, matches in external_index.items():
        if len(matches) < 2:
            continue
        for index, left in enumerate(matches):
            for right in matches[index + 1:]:
                distance = None
                if points[left.key] and points[right.key]:
                    distance = haversine_km(points[left.key], points[right.key])
                similarity = max((name_similarity(a, b) for a in names[left.key] for b in names[right.key]), default=0.0)
                consider(left, right, f"exact_external_id:{external_key}", similarity, distance, external=True)

    # Exact normalized names within 25 km.  A name alone is not enough.
    name_index: dict[str, list[Entity]] = {}
    for entity in entities:
        for name in names[entity.key]:
            name_index.setdefault(name, []).append(entity)
    for name, matches in name_index.items():
        if len(matches) < 2:
            continue
        for index, left in enumerate(matches):
            for right in matches[index + 1:]:
                if not points[left.key] or not points[right.key]:
                    continue
                distance = haversine_km(points[left.key], points[right.key])
                overlap = ranges_overlap(*ranges[left.key], *ranges[right.key])
                if distance <= 25.0 and (overlap is True or distance <= 2.0):
                    consider(left, right, "exact_name_within_25km", 1.0, distance)

    # A small spatial grid avoids an all-pairs comparison across the world.
    cell_degrees = 0.25  # roughly 25 km at the equator; neighboring cells are searched
    grid: dict[tuple[int, int], list[Entity]] = {}
    for entity in entities:
        point_value = points[entity.key]
        if not point_value:
            continue
        lon, lat = point_value
        cell = (math.floor(lon / cell_degrees), math.floor(lat / cell_degrees))
        grid.setdefault(cell, []).append(entity)
    for (cell_x, cell_y), members in grid.items():
        nearby: list[Entity] = []
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                nearby.extend(grid.get((cell_x + dx, cell_y + dy), []))
        for left in members:
            for right in nearby:
                if left.key >= right.key or not points[right.key]:
                    continue
                distance = haversine_km(points[left.key], points[right.key])
                if distance > 2.0:
                    continue
                similarity = max((name_similarity(a, b) for a in names[left.key] for b in names[right.key]), default=0.0)
                overlap = ranges_overlap(*ranges[left.key], *ranges[right.key])
                if distance <= 0.25 and similarity >= 0.50:
                    consider(left, right, "close_proximity_with_name_similarity", similarity, distance)
                elif distance <= 2.0 and similarity >= 0.80 and (overlap is True or distance <= 0.5):
                    consider(left, right, "fuzzy_name_within_2km", similarity, distance)

    return sorted(pairs.values(), key=lambda candidate: candidate["candidate_id"])
