"""Small, dependency-free WGS84 geometry parser/validator.

The ETL deliberately does not silently repair geometry.  It parses the WKT and
GeoJSON types used by the selected sources, checks coordinate ranges and basic
ring/line rules, and returns normalized WKT for PostGIS.  PostGIS remains the
authority for final topology validation during database loading.
"""

from __future__ import annotations

from dataclasses import dataclass, field
import hashlib
import json
import math
import re
from typing import Any, Iterable, Optional, Sequence


class GeometryError(ValueError):
    """Raised when a geometry cannot be used without repair."""


@dataclass
class ParsedGeometry:
    geometry_type: str
    coordinates: Any
    warnings: list[str] = field(default_factory=list)

    @property
    def wkt(self) -> str:
        return coordinates_to_wkt(self.geometry_type, self.coordinates)

    @property
    def geojson(self) -> dict:
        # PostGIS geometry is created from the normalized 2D WKT.  Keep the
        # companion GeoJSON identical rather than retaining a source Z/M ordinate
        # that the SQL loader would silently discard.
        return {"type": self.geometry_type, "coordinates": _two_dimensional(self.coordinates)}

    @property
    def bbox(self) -> tuple[float, float, float, float]:
        points = list(iter_positions(self.coordinates))
        if not points:
            raise GeometryError("geometry has no positions")
        xs = [p[0] for p in points]
        ys = [p[1] for p in points]
        return min(xs), min(ys), max(xs), max(ys)

    @property
    def sha256(self) -> str:
        return hashlib.sha256(self.wkt.encode("utf-8")).hexdigest()


def _two_dimensional(value: Any) -> Any:
    """Return GeoJSON-compatible positions without undocumented Z/M values."""

    if isinstance(value, (list, tuple)) and value and isinstance(value[0], (int, float)):
        return [value[0], value[1]]
    if isinstance(value, (list, tuple)):
        return [_two_dimensional(item) for item in value]
    return value


def _number(text: str) -> float:
    try:
        value = float(text)
    except (TypeError, ValueError) as exc:
        raise GeometryError(f"invalid coordinate number: {text!r}") from exc
    if not math.isfinite(value):
        raise GeometryError("non-finite coordinate")
    return value


def _coordinate(text: str) -> tuple[float, ...]:
    parts = text.strip().split()
    if len(parts) < 2:
        raise GeometryError(f"coordinate needs at least two numbers: {text!r}")
    values = tuple(_number(part) for part in parts)
    if len(values) > 2:
        # Keep a warning in the parsed result rather than silently dropping Z/M.
        return values
    return values


def _parse_group(text: str, index: int = 0) -> tuple[Any, int]:
    """Parse one parenthesized WKT group into coordinates or nested groups."""

    while index < len(text) and text[index].isspace():
        index += 1
    if index >= len(text) or text[index] != "(":
        raise GeometryError("expected '(' in WKT")
    index += 1
    while index < len(text) and text[index].isspace():
        index += 1
    if index < len(text) and text[index] == "(":
        items = []
        while True:
            item, index = _parse_group(text, index)
            items.append(item)
            while index < len(text) and text[index].isspace():
                index += 1
            if index < len(text) and text[index] == ",":
                index += 1
                continue
            if index < len(text) and text[index] == ")":
                return items, index + 1
            raise GeometryError("expected ',' or ')' in nested WKT")
    start = index
    while index < len(text) and text[index] != ")":
        if text[index] == "(":
            raise GeometryError("unexpected nested coordinate group")
        index += 1
    if index >= len(text):
        raise GeometryError("unclosed WKT group")
    content = text[start:index]
    if not content.strip():
        raise GeometryError("empty WKT coordinate group")
    coords = [_coordinate(part) for part in content.split(",")]
    return coords, index + 1


def _strip_type(text: str) -> tuple[str, str]:
    match = re.match(r"^\s*([A-Za-z]+)\s*(?:Z|M|ZM)?\s*", text, flags=re.I)
    if not match:
        raise GeometryError("missing WKT geometry type")
    geometry_type = match.group(1).upper()
    if geometry_type not in {
        "POINT", "LINESTRING", "POLYGON", "MULTIPOINT", "MULTILINESTRING",
        "MULTIPOLYGON", "GEOMETRYCOLLECTION",
    }:
        raise GeometryError(f"unsupported WKT geometry type: {geometry_type}")
    return geometry_type, text[match.end():]


def parse_wkt(text: object) -> ParsedGeometry:
    """Parse a WKT geometry, retaining any extra coordinate dimensions."""

    raw = "" if text is None else str(text).strip()
    if raw.upper().startswith("SRID="):
        raw = raw.split(";", 1)[-1].strip()
    if not raw or raw.upper().endswith(" EMPTY"):
        raise GeometryError("empty geometry")
    geometry_type, body = _strip_type(raw)
    try:
        coordinates, end = _parse_group(body)
    except GeometryError:
        raise
    if body[end:].strip():
        raise GeometryError("trailing content after WKT geometry")
    warnings: list[str] = []
    # Normalize the common two-dimensional forms and record Z/M explicitly.
    def check_dimensions(value: Any) -> None:
        if isinstance(value, (list, tuple)) and value and isinstance(value[0], (int, float)):
            if len(value) > 2:
                warnings.append("z_or_m_dimension_dropped")
        elif isinstance(value, (list, tuple)):
            for item in value:
                check_dimensions(item)
    check_dimensions(coordinates)
    if geometry_type == "POINT":
        if not isinstance(coordinates, list) or len(coordinates) != 1:
            raise GeometryError("POINT must contain one coordinate")
        coordinates = coordinates[0]
    elif geometry_type == "MULTIPOINT":
        # Accept both MULTIPOINT (x y, x y) and MULTIPOINT ((x y), (x y)).
        normalized = []
        for item in coordinates:
            if (
                isinstance(item, list) and len(item) == 1
                and isinstance(item[0], (list, tuple)) and item[0]
                and isinstance(item[0][0], (int, float))
            ):
                normalized.append(item[0])
            else:
                normalized.append(item)
        coordinates = normalized
    parsed = ParsedGeometry(geometry_type, coordinates, warnings)
    validate_geometry(parsed)
    return parsed


def _positions(value: Any) -> Iterable[tuple[float, ...]]:
    if isinstance(value, (list, tuple)) and value and isinstance(value[0], (int, float)):
        yield value  # type: ignore[misc]
    elif isinstance(value, (list, tuple)):
        for item in value:
            yield from _positions(item)


def iter_positions(value: Any) -> Iterable[tuple[float, ...]]:
    """Yield every coordinate position in a nested geometry value."""

    yield from _positions(value)


def _validate_position(position: Sequence[float]) -> None:
    if len(position) < 2:
        raise GeometryError("coordinate has fewer than two dimensions")
    lon, lat = position[:2]
    if not (-180 <= lon <= 180 and -90 <= lat <= 90):
        raise GeometryError(f"WGS84 coordinate out of range: {position[:2]!r}")


def _ring_area(ring: Sequence[Sequence[float]]) -> float:
    return abs(sum(
        ring[i][0] * ring[(i + 1) % len(ring)][1]
        - ring[(i + 1) % len(ring)][0] * ring[i][1]
        for i in range(len(ring))
    )) / 2


def _validate_ring(ring: Any) -> None:
    if not isinstance(ring, list) or len(ring) < 4:
        raise GeometryError("polygon ring needs at least four positions")
    for position in ring:
        _validate_position(position)
    first = tuple(ring[0][:2])
    last = tuple(ring[-1][:2])
    if first != last:
        raise GeometryError("polygon ring is not closed")
    if len({tuple(p[:2]) for p in ring[:-1]}) < 3:
        raise GeometryError("polygon ring has fewer than three distinct positions")
    if _ring_area(ring) == 0:
        raise GeometryError("polygon ring has zero area")


def validate_geometry(parsed: ParsedGeometry) -> None:
    """Validate basic WGS84 and topology rules without changing geometry."""

    kind = parsed.geometry_type
    value = parsed.coordinates
    if kind == "POINT":
        _validate_position(value)
    elif kind == "LINESTRING":
        if not isinstance(value, list) or len(value) < 2:
            raise GeometryError("LINESTRING needs at least two positions")
        for position in value:
            _validate_position(position)
        if len({tuple(p[:2]) for p in value}) < 2:
            raise GeometryError("LINESTRING has no length")
    elif kind == "POLYGON":
        if not isinstance(value, list) or not value:
            raise GeometryError("POLYGON needs at least one ring")
        for ring in value:
            _validate_ring(ring)
    elif kind == "MULTIPOINT":
        if not isinstance(value, list) or not value:
            raise GeometryError("MULTIPOINT needs positions")
        for position in value:
            if not isinstance(position, (list, tuple)) or not position or not isinstance(position[0], (int, float)):
                raise GeometryError("invalid MULTIPOINT position")
            _validate_position(position)
    elif kind == "MULTILINESTRING":
        if not isinstance(value, list) or not value:
            raise GeometryError("MULTILINESTRING needs lines")
        for line in value:
            if not isinstance(line, list) or len(line) < 2:
                raise GeometryError("invalid line in MULTILINESTRING")
            for position in line:
                _validate_position(position)
    elif kind == "MULTIPOLYGON":
        if not isinstance(value, list) or not value:
            raise GeometryError("MULTIPOLYGON needs polygons")
        for polygon in value:
            if not isinstance(polygon, list) or not polygon:
                raise GeometryError("invalid polygon in MULTIPOLYGON")
            for ring in polygon:
                _validate_ring(ring)
    elif kind == "GEOMETRYCOLLECTION":
        raise GeometryError("geometry collections are not accepted; split them during review")
    else:  # pragma: no cover - parse_wkt guards this
        raise GeometryError(f"unsupported geometry type: {kind}")


def from_geojson(value: object) -> ParsedGeometry:
    """Convert a GeoJSON geometry (or a single Feature) to parsed geometry."""

    if isinstance(value, str):
        try:
            value = json.loads(value)
        except json.JSONDecodeError as exc:
            raise GeometryError("invalid GeoJSON JSON") from exc
    if not isinstance(value, dict):
        raise GeometryError("GeoJSON value must be an object")
    if value.get("type") == "Feature":
        value = value.get("geometry")
    if not isinstance(value, dict):
        raise GeometryError("GeoJSON Feature has no geometry")
    kind = str(value.get("type", "")).upper()
    if kind == "GEOMETRYCOLLECTION":
        raise GeometryError("geometry collections are not accepted")
    if kind not in {"POINT", "LINESTRING", "POLYGON", "MULTIPOINT", "MULTILINESTRING", "MULTIPOLYGON"}:
        raise GeometryError(f"unsupported GeoJSON type: {kind}")
    try:
        parsed = ParsedGeometry(kind, value.get("coordinates"))
        validate_geometry(parsed)
    except (TypeError, GeometryError) as exc:
        if isinstance(exc, GeometryError):
            raise
        raise GeometryError("invalid GeoJSON coordinates") from exc
    # GeoJSON positions may have Z/M; retain a warning just as WKT does.
    if any(len(position) > 2 for position in iter_positions(parsed.coordinates)):
        parsed.warnings.append("z_or_m_dimension_dropped")
    return parsed


def point(longitude: object, latitude: object) -> ParsedGeometry:
    try:
        lon = float(longitude)
        lat = float(latitude)
    except (TypeError, ValueError) as exc:
        raise GeometryError("point coordinates must be numeric") from exc
    return parse_wkt(f"POINT ({lon} {lat})")


def _format_number(value: float) -> str:
    if value == 0:
        return "0"
    return format(value, ".15g")


def _positions_wkt(value: Any) -> str:
    return ", ".join(
        " ".join(_format_number(float(part)) for part in position[:2])
        for position in value
    )


def coordinates_to_wkt(geometry_type: str, coordinates: Any) -> str:
    """Serialize parsed coordinates to standardized WKT (longitude first)."""

    kind = geometry_type.upper()
    if kind == "POINT":
        return f"POINT ({_positions_wkt([coordinates])})"
    if kind == "LINESTRING":
        return f"LINESTRING ({_positions_wkt(coordinates)})"
    if kind == "POLYGON":
        return "POLYGON (" + ", ".join(f"({_positions_wkt(ring)})" for ring in coordinates) + ")"
    if kind == "MULTIPOINT":
        return "MULTIPOINT (" + ", ".join(f"({_positions_wkt([p])})" for p in coordinates) + ")"
    if kind == "MULTILINESTRING":
        return "MULTILINESTRING (" + ", ".join(f"({_positions_wkt(line)})" for line in coordinates) + ")"
    if kind == "MULTIPOLYGON":
        return "MULTIPOLYGON (" + ", ".join(
            "(" + ", ".join(f"({_positions_wkt(ring)})" for ring in polygon) + ")"
            for polygon in coordinates
        ) + ")"
    raise GeometryError(f"cannot serialize {kind}")


def geojson_geometry(parsed: ParsedGeometry) -> dict:
    """Return a GeoJSON geometry with two-dimensional WGS84 coordinates."""

    def clean(value: Any) -> Any:
        if isinstance(value, (list, tuple)) and value and isinstance(value[0], (int, float)):
            return [value[0], value[1]]
        if isinstance(value, (list, tuple)):
            return [clean(item) for item in value]
        return value

    return {"type": parsed.geometry_type, "coordinates": clean(parsed.coordinates)}
