"""Source-specific readers for the approved settlement inputs.

Each reader emits source-row decisions and normalized related records.  No
reader is provided for restricted, non-commercial, or unresolved-license
sources; see config/source_registry.json.
"""

from __future__ import annotations

from collections import Counter, defaultdict
import csv
import json
import math
from pathlib import Path
from typing import Any, Iterable, Optional

from .geometry import GeometryError, from_geojson, point, parse_wkt
from .model import Build, Entity, row_hash
from .sources import PROJECT_ROOT, file_sha256, raw_file
from .time import (
    HISTORIC,
    UNSPECIFIED,
    YearValue,
    parse_ce_year,
    parse_year,
)


SETTLEMENT_TYPES = {
    "settlement", "fortified-settlement",
}
SOUTH_LEVANT_TYPES = {"Settlement", "Fortified Settlement"}
DEVILL_SETTLEMENT_TYPES = {
    "Abandoned Village", "Abandoned Farmstead", "Village", "Abandoned Town",
    "Town", "Existing Village", "Estate",
}
PLEIADES_LOCATION_PAYLOAD_FIELDS = (
    "id", "place_id", "geometry_wkt", "location_precision", "accuracy_radius",
    "association_certainty", "year_after_which", "year_before_which", "accuracy_assessment_uri",
)
PLEIADES_NAME_PAYLOAD_FIELDS = (
    "id", "place_id", "title", "attested_form", "name_type", "language_tag",
    "romanized_form_1", "romanized_form_2", "romanized_form_3", "association_certainty",
    "transcription_accuracy", "transcription_completeness", "year_after_which", "year_before_which",
)

# These are deliberately stronger than "archaeological site", "ruins",
# "fortification", or "castle" alone.  A generic archaeological site is not
# automatically a settlement.  The list is a conservative review rule based on
# the classes documented by the Ghost study, not a new historical assertion.
# Eligibility requires positive settlement evidence.  The source's ancient
# layer also contains generic archaeological sites, ruins, forts, ports and
# other features; those labels are review metadata, not settlement evidence by
# themselves.  A row with both an explicit settlement class and a broader class
# is retained with an accuracy issue for human review.
ANCIENT_SETTLEMENT_CLASSES = {
    "ancient city", "polis", "roman city", "oppidum", "dava", "iberian settlement",
    "vicus", "roman colony", "municipium", "castro", "burgus", "castrum", "hillfort",
    "tell", "city-state", "greek colony", "celtiberian town", "emporium", "kokufu",
    "gallo-roman city", "bronze age settlement", "lost city", "settlement site",
    "mutatio", "mansio", "city-kingdom of cyprus", "byzantine city", "destroyed city",
    "medieval city", "fortified town", "town", "city", "village", "human settlement",
    "proto-city", "cave city", "underground city", "deme", "burh", "celtic town",
    "roman town", "greek town", "ancient town", "former settlement", "destroyed settlement",
    "town of rus'", "civitas foederata", "civitas stipendaria", "colonia augusta",
}
GHOST_SETTLEMENT_CLASSES = {
    "ghost town", "ghost towns in italy", "abandoned village", "deserted medieval village",
    "former village", "abandoned hamlet", "mining community", "former town", "pit village",
    "abandoned town", "abandoned city", "deserted village", "hamlet",
}
ANCIENT_REVIEW_CLASSES = {
    "ancient port", "promontory fort", "german promontory fort", "circular rampart",
    "maya site in mexico", "genoese colonies", "type site",
}
GHOST_REVIEW_CLASSES = {
    "former settlement", "former place", "destroyed settlement",
    "depopulated palestinian village", "submerged settlement",
}
AMBIGUOUS_CLASSES = ANCIENT_REVIEW_CLASSES | GHOST_REVIEW_CLASSES | {
    "titular see", "historical country", "mint", "museum", "island", "harbor", "fortress",
    "fortification", "castle", "archaeological site", "ruins", "mine", "rapids", "valley",
    "river crossing", "park", "oasis", "historic district", "administrative territorial entity",
    "enterprise", "geographic location", "cape", "fortified house",
}


def _text(value: Any) -> str:
    return "" if value is None else str(value).strip()


def _csv_rows(path: Path) -> list[dict[str, str]]:
    with path.open(encoding="utf-8-sig", newline="") as handle:
        return list(csv.DictReader(handle))


def _file_context(build: Build, source: dict[str, Any], file_spec: dict[str, Any], raw_root: Path) -> tuple[Path, str, str]:
    path = raw_file(source, file_spec, raw_root)
    relative = str(path.relative_to(raw_root.parent.parent))
    if relative not in build.file_hashes:
        build.file_hashes[relative] = file_sha256(path)
    return path, relative, build.file_hashes[relative]


def _pick(row: dict[str, Any], fields: Iterable[str]) -> dict[str, Any]:
    return {field: row.get(field) for field in fields if field in row}


def _related_provenance(
    relative: str,
    digest: str,
    number: int,
    row: dict[str, Any],
    related_key: str,
    fields: Iterable[str],
) -> dict[str, Any]:
    """Identify an exact related CSV row without copying unapproved text."""

    return {
        "source_file": relative,
        "source_file_sha256": digest,
        "source_row_number": number,
        "source_row_sha256": row_hash(row),
        "record_key": related_key,
        "payload": _pick(row, fields),
    }


def _external_id(entity: Entity, namespace: str, value: Any) -> None:
    value = _text(value)
    if not value or value.casefold() in {"na", "n/a", "none", "null", "-", ";"}:
        return
    # Bibliographic references and free-text survey links are deliberately
    # handled by callers as attributes, not global entity identifiers.
    external = entity.attributes.setdefault("external_ids", {})
    key = f"{namespace}:{value}"
    if key not in external:
        external[key] = value


def _quality_once(build: Build, entity: Entity, code: str, dimension: str, message: str, **kwargs: Any) -> None:
    if code not in entity.quality_codes:
        build.add_quality(entity, code, dimension, message, **kwargs)


def _year_problem(
    build: Build,
    entity: Entity,
    record_id: str,
    field: str,
    value: Any,
    parsed: YearValue,
) -> None:
    raw = _text(value)
    if raw and parsed.value is None:
        build.add_quality(
            entity, f"invalid_{field}", "temporal", f"Could not normalize {field}; original value retained.",
            raw_value=raw, source_record_id=record_id,
        )


def _absolute_period(
    build: Build,
    entity: Entity,
    row: dict[str, str],
    record_id: str,
    *,
    start_field: str = "StartDate",
    end_field: str = "EndDate",
    period_label_field: str = "Period",
    dedupe_prefix: str = "phase",
    source_period_id: Optional[str] = None,
    attributes: Optional[dict[str, Any]] = None,
) -> None:
    start_raw = row.get(start_field)
    end_raw = row.get(end_field)
    start = parse_year(start_raw, year_system=HISTORIC)
    end = parse_year(end_raw, year_system=HISTORIC)
    _year_problem(build, entity, record_id, "start_year", start_raw, start)
    _year_problem(build, entity, record_id, "end_year", end_raw, end)
    qualifiers = list(dict.fromkeys([*start.qualifiers, *end.qualifiers]))
    if not _text(start_raw):
        qualifiers.append("missing_start")
    if not _text(end_raw):
        qualifiers.append("missing_end")
    if start.to_astronomical() is not None and end.to_astronomical() is not None:
        if start.to_astronomical() > end.to_astronomical():
            build.add_quality(
                entity, "reversed_date_range", "consistency",
                "Source start year is later than source end year; retained for review.",
                raw_value={"start": start_raw, "end": end_raw}, source_record_id=record_id,
            )
    build.add_period(
        entity,
        period_label=_text(row.get(period_label_field)) or None,
        period_type="occupation_phase",
        source_record_id=record_id,
        dedupe_key=f"{dedupe_prefix}:{source_period_id or record_id}",
        start=start,
        end=end,
        start_bound="exact_source_year" if start.value is not None else None,
        end_bound="exact_source_year" if end.value is not None else None,
        date_semantics="source_absolute_year_range_no_year_zero",
        qualifiers=qualifiers,
        source_period_id=source_period_id,
        attributes=attributes or {},
    )


def _add_point_geometry(
    build: Build,
    entity: Entity,
    record_id: str,
    longitude: Any,
    latitude: Any,
    *,
    role: str,
    dedupe_key: str,
    quality: Optional[str] = None,
    precision: Optional[str] = None,
    representative: bool = False,
    accuracy_radius_m: Optional[float] = None,
    attributes: Optional[dict[str, Any]] = None,
) -> bool:
    try:
        parsed = point(longitude, latitude)
    except GeometryError as exc:
        build.add_quality(
            entity, "invalid_coordinate", "validity", str(exc),
            raw_value={"longitude": longitude, "latitude": latitude}, source_record_id=record_id,
        )
        return False
    build.add_geometry(
        entity, parsed=parsed, source_record_id=record_id, dedupe_key=dedupe_key,
        geometry_role=role, geometry_quality=quality, location_precision=precision,
        accuracy_radius_m=accuracy_radius_m, is_representative=representative,
        attributes=attributes or {},
    )
    return True


def read_cyprus(build: Build, source: dict[str, Any], raw_root: Path) -> None:
    spec = next(item for item in source["raw_files"] if item["role"] == "primary_phase_csv")
    path, relative, digest = _file_context(build, source, spec, raw_root)
    rows = _csv_rows(path)
    for number, row in enumerate(rows, start=1):
        raw_id = _text(row.get("ID"))
        entity_id = raw_id or f"row-{number}"
        entity = build.entity(source["id"], entity_id)
        source_type = _text(row.get("Type"))
        eligible = source_type.casefold() == "settlement" and bool(raw_id)
        reasons = []
        if not raw_id:
            reasons.append("missing_entity_id")
            build.add_quality(entity, "missing_entity_id", "provenance", "Settlement row has no source ID.", blocking=True, source_record_id=None)
        if source_type.casefold() != "settlement":
            reasons.append(f"non_settlement_type:{source_type or 'blank'}")
        record_key = f"{entity_id}:{number}"
        record = build.add_source_record(
            source_id=source["id"], source_file=relative, source_file_sha256=digest,
            entity=entity, record_key=record_key, row_number=number,
            raw_payload=dict(row), payload=_pick(row, row.keys()), eligible=eligible,
            rejection_reasons=reasons,
        )
        if not eligible:
            continue
        record_id = record["record_id"]
        entity.add_attribute("source_types", [source_type])
        entity.add_attribute("countries", ["Cyprus"])
        _external_id(entity, "cyprus", raw_id)
        if _text(row.get("SiteID")):
            entity.add_attribute("survey_site_ids", [_text(row.get("SiteID"))])
        if _text(row.get("surveyLink")):
            entity.add_attribute("survey_links", [_text(row.get("surveyLink"))])
        if _text(row.get("Toponym")):
            build.add_name(
                entity, name_text=_text(row.get("Toponym")), name_type="title",
                source_record_id=record_id, dedupe_key=f"cyprus-title:{raw_id}",
                source_name_id=f"{raw_id}:Toponym",
            )
        if _text(row.get("Sources")):
            entity.add_attribute("source_references", [_text(row.get("Sources"))])
        else:
            _quality_once(build, entity, "missing_source_reference", "provenance", "No source publication is supplied for this settlement.")
        entity.add_attribute("location_quality_codes", [_text(row.get("LocQual"))] if _text(row.get("LocQual")) else [])
        _absolute_period(
            build, entity, row, record_id,
            source_period_id=f"{raw_id}:{row.get('Period')}:{row.get('subOcc')}:{number}",
            attributes={"sub_occurrence": _text(row.get("subOcc")) or None, "duration_source": _text(row.get("duration")) or None},
        )
        quality = _text(row.get("LocQual")) or None
        _add_point_geometry(
            build, entity, record_id, row.get("Long_Cord"), row.get("Lat_Cord"),
            role="source_point", dedupe_key=f"cyprus-point:{raw_id}:{row.get('Long_Cord')}:{row.get('Lat_Cord')}:{quality}",
            quality=quality, precision=f"source_LocQual_{quality}" if quality else None,
            attributes={"locqual": quality, "notes": _text(row.get("Notes")) or None},
        )
        if not quality:
            _quality_once(build, entity, "unknown_location_quality", "accuracy", "Cyprus LocQual is blank.")


def read_south_levant(build: Build, source: dict[str, Any], raw_root: Path) -> None:
    spec = next(item for item in source["raw_files"] if item["role"] == "primary_phase_csv")
    path, relative, digest = _file_context(build, source, spec, raw_root)
    rows = _csv_rows(path)
    phase_keys = Counter((row.get("SiteID", ""), row.get("Period", "")) for row in rows)
    for number, row in enumerate(rows, start=1):
        raw_id = _text(row.get("SiteID")) or f"row-{number}"
        entity = build.entity(source["id"], raw_id)
        source_type = _text(row.get("Type"))
        eligible = source_type in SOUTH_LEVANT_TYPES and bool(_text(row.get("SiteID")))
        reasons = []
        if not _text(row.get("SiteID")):
            reasons.append("missing_entity_id")
        if source_type not in SOUTH_LEVANT_TYPES:
            reasons.append(f"non_settlement_type:{source_type or 'blank'}")
        record = build.add_source_record(
            source_id=source["id"], source_file=relative, source_file_sha256=digest,
            entity=entity, record_key=f"{raw_id}:{number}", row_number=number,
            raw_payload=dict(row), payload=_pick(row, row.keys()), eligible=eligible,
            rejection_reasons=reasons,
        )
        if not eligible:
            continue
        record_id = record["record_id"]
        entity.add_attribute("source_types", [source_type])
        _external_id(entity, "south_levant", raw_id)
        if _text(row.get("SourceID")):
            entity.add_attribute("bibliographic_source_ids", [_text(row.get("SourceID"))])
        if _text(row.get("AltSourceID")):
            entity.add_attribute("bibliographic_alt_source_ids", [_text(row.get("AltSourceID"))])
        for field, name_type in (("Name", "title"), ("NameAlt", "alternate"), ("AncientName", "ancient")):
            if _text(row.get(field)):
                build.add_name(
                    entity, name_text=_text(row.get(field)), name_type=name_type,
                    source_record_id=record_id, dedupe_key=f"south-levant:{raw_id}:{field}:{_text(row.get(field))}",
                    source_name_id=f"{raw_id}:{field}",
                )
        for field in ("Region", "Source", "AltSource", "ArchaeoStatus", "Morphology", "Subtype"):
            if _text(row.get(field)):
                entity.add_attribute(field.casefold().replace(" ", "_"), [_text(row.get(field))])
        if _text(row.get("SizeHa")):
            entity.add_attribute("size_hectares", [_text(row.get("SizeHa"))])
        _absolute_period(
            build, entity, row, record_id,
            source_period_id=f"{raw_id}:{row.get('Period')}:{number}",
            attributes={"size_hectares": _text(row.get("SizeHa")) or None, "size_quality": _text(row.get("SizeQual")) or None},
        )
        quality = _text(row.get("LocQual")) or None
        radius = {"B": 1000.0, "C": 3000.0, "D": 5000.0}.get(quality)
        _add_point_geometry(
            build, entity, record_id, row.get("Longitude"), row.get("Latitude"),
            role="source_point", dedupe_key=f"south-levant-point:{raw_id}:{row.get('Longitude')}:{row.get('Latitude')}:{quality}",
            quality=quality, precision=f"source_LocQual_{quality}" if quality else None,
            accuracy_radius_m=radius,
            attributes={"locqual": quality, "accuracy_radius_documented_m": radius},
        )
        if not _text(row.get("Latitude")) or not _text(row.get("Longitude")):
            build.add_quality(entity, "missing_coordinate", "completeness", "Phase row has no latitude/longitude.", raw_value={"SiteID": raw_id, "Period": row.get("Period")}, source_record_id=record_id)
        phase_key = (raw_id, _text(row.get("Period")))
        if phase_keys[phase_key] > 1:
            _quality_once(build, entity, "duplicate_site_period_label", "consistency", "Multiple rows share a SiteID and Period label; rows are retained and flagged.", raw_value=phase_key)


def _read_pleiades_vocabularies(base: Path) -> tuple[dict[str, str], dict[str, str], dict[str, set[str]]]:
    place_types = {}
    with (base / "place_types.csv").open(encoding="utf-8-sig", newline="") as handle:
        for row in csv.DictReader(handle):
            place_types[row.get("key", "")] = row.get("term", "")
    name_types = {}
    with (base / "name_types.csv").open(encoding="utf-8-sig", newline="") as handle:
        for row in csv.DictReader(handle):
            name_types[row.get("key", "")] = row.get("term", "")
    links: dict[str, set[str]] = defaultdict(set)
    with (base / "places_place_types.csv").open(encoding="utf-8-sig", newline="") as handle:
        for row in csv.DictReader(handle):
            links[row.get("place_id", "")].add(row.get("place_type", ""))
    return place_types, name_types, links


def read_pleiades(build: Build, source: dict[str, Any], raw_root: Path) -> None:
    specs = {item["role"]: item for item in source["raw_files"]}
    base = raw_root / "pleiades_gis_main"
    # Hash all registered files, including vocabulary/documentation inputs.
    for file_spec in source["raw_files"]:
        _file_context(build, source, file_spec, raw_root)
    place_types, name_types, links = _read_pleiades_vocabularies(base)
    places_path, places_relative, places_digest = _file_context(build, source, specs["places"], raw_root)
    places = _csv_rows(places_path)
    place_records: dict[str, dict[str, Any]] = {}
    place_rows: dict[str, dict[str, str]] = {}
    eligible_ids: set[str] = set()
    place_payload_fields = (
        "id", "uri", "title", "description", "details", "provenance", "created",
        "representative_latitude", "representative_longitude", "bounding_box_wkt", "location_precision",
    )
    for number, row in enumerate(places, start=1):
        place_id = _text(row.get("id")) or f"row-{number}"
        entity = build.entity(source["id"], place_id)
        types = links.get(place_id, set())
        eligible = bool(types & SETTLEMENT_TYPES) and bool(_text(row.get("id")))
        record = build.add_source_record(
            source_id=source["id"], source_file=places_relative, source_file_sha256=places_digest,
            entity=entity, record_key=f"{place_id}:{number}", row_number=number,
            raw_payload=dict(row), payload=_pick(row, place_payload_fields), eligible=eligible,
            rejection_reasons=[] if eligible else [f"non_settlement_place_types:{','.join(sorted(types)) or 'none'}"],
        )
        if not eligible:
            continue
        eligible_ids.add(place_id)
        place_records[place_id] = record
        place_rows[place_id] = row
        record_id = record["record_id"]
        entity.add_attribute("source_types", sorted(types))
        entity.add_attribute("place_types", sorted(types))
        entity.add_attribute("place_type_terms", [place_types.get(item, item) for item in sorted(types)])
        _external_id(entity, "pleiades", place_id)
        _external_id(entity, "pleiades_uri", row.get("uri"))
        for field in ("uri", "description", "details", "provenance", "created", "bounding_box_wkt"):
            if _text(row.get(field)):
                entity.add_attribute(field, [_text(row.get(field))])
        if _text(row.get("title")):
            build.add_name(
                entity, name_text=_text(row.get("title")), name_type="title", source_record_id=record_id,
                dedupe_key=f"pleiades-title:{place_id}", source_name_id=f"{place_id}:title",
            )
        if "?" in _text(row.get("title")):
            build.add_quality(entity, "uncertain_title", "accuracy", "Pleiades title contains a question mark.", raw_value=row.get("title"), source_record_id=record_id)
        if "unlocated" in types:
            build.add_quality(entity, "unlocated_place", "validity", "Pleiades place is explicitly typed unlocated; held out of production.", blocking=True, source_record_id=record_id)
        precision = _text(row.get("location_precision")) or None
        if precision == "rough":
            build.add_quality(entity, "rough_representative_location", "accuracy", "Representative location is marked rough and may be a bounding-box centroid.", raw_value=precision, source_record_id=record_id)
        if _text(row.get("representative_latitude")) and _text(row.get("representative_longitude")):
            _add_point_geometry(
                build, entity, record_id, row.get("representative_longitude"), row.get("representative_latitude"),
                role="representative_point", dedupe_key=f"pleiades-representative:{place_id}",
                quality="representative", precision=precision, representative=True,
                attributes={"location_precision": precision},
            )
        else:
            build.add_quality(entity, "missing_representative_coordinate", "completeness", "No representative coordinate is supplied; actual locations may still be present.", source_record_id=record_id)

    # Actual locations are related records, not additional settlement entities.
    for role, filename in (("location_point", "location_points.csv"), ("location_polygon", "location_polygons.csv")):
        spec = specs["point_locations" if role == "location_point" else "polygon_locations"]
        path, relative, digest = _file_context(build, source, spec, raw_root)
        for number, row in enumerate(_csv_rows(path), start=1):
            place_id = _text(row.get("place_id"))
            if place_id not in eligible_ids:
                continue
            entity = build.entities[f"{source['id']}:{place_id}"]
            record_id = place_records[place_id]["record_id"]
            related_key = f"{filename}:{row.get('id')}:{number}"
            try:
                parsed = parse_wkt(row.get("geometry_wkt"))
            except GeometryError as exc:
                build.add_quality(entity, "invalid_location_geometry", "validity", str(exc), raw_value=row.get("geometry_wkt"), source_record_id=record_id)
                continue
            after = parse_year(row.get("year_after_which"), year_system=HISTORIC)
            before = parse_year(row.get("year_before_which"), year_system=HISTORIC)
            _year_problem(build, entity, record_id, "location_year_after", row.get("year_after_which"), after)
            _year_problem(build, entity, record_id, "location_year_before", row.get("year_before_which"), before)
            radius = None
            if _text(row.get("accuracy_radius")):
                try:
                    radius = float(row["accuracy_radius"])
                    if not math.isfinite(radius) or radius < 0:
                        raise ValueError
                except ValueError:
                    build.add_quality(entity, "invalid_accuracy_radius", "accuracy", "Accuracy radius is not a nonnegative number.", raw_value=row.get("accuracy_radius"), source_record_id=record_id)
            precision = _text(row.get("location_precision")) or None
            certainty = _text(row.get("association_certainty")) or None
            geometry_record = build.add_geometry(
                entity, parsed=parsed, source_record_id=record_id, dedupe_key=f"pleiades-location:{place_id}:{row.get('id')}",
                geometry_role=role, geometry_quality="location", location_precision=precision,
                accuracy_radius_m=radius, association_certainty=certainty,
                source_location_id=_text(row.get("id")) or related_key,
                valid_after=after, valid_before=before,
                valid_after_bound="terminus_post_quem" if after.value is not None else None,
                valid_before_bound="terminus_ante_quem" if before.value is not None else None,
                attributes={"related_record_key": related_key, "accuracy_assessment_uri": _text(row.get("accuracy_assessment_uri")) or None},
            )
            if geometry_record is not None:
                geometry_record["provenance"] = _related_provenance(
                    relative, digest, number, row, related_key, PLEIADES_LOCATION_PAYLOAD_FIELDS,
                )
            if precision == "rough":
                build.add_quality(entity, "rough_location", "accuracy", "Pleiades location precision is rough.", raw_value=precision, source_record_id=record_id)
            if certainty and certainty != "certain":
                build.add_quality(entity, "location_association_uncertain", "accuracy", f"Location association certainty is {certainty}.", raw_value=certainty, source_record_id=record_id)

    names_path, names_relative, names_digest = _file_context(build, source, specs["names"], raw_root)
    for number, row in enumerate(_csv_rows(names_path), start=1):
        place_id = _text(row.get("place_id"))
        if place_id not in eligible_ids:
            continue
        entity = build.entities[f"{source['id']}:{place_id}"]
        record_id = place_records[place_id]["record_id"]
        name_text = _text(row.get("title")) or _text(row.get("attested_form"))
        if not name_text:
            build.add_quality(entity, "missing_name_value", "completeness", "Pleiades name row has no title or attested form.", source_record_id=record_id)
            continue
        after = parse_year(row.get("year_after_which"), year_system=HISTORIC)
        before = parse_year(row.get("year_before_which"), year_system=HISTORIC)
        _year_problem(build, entity, record_id, "name_year_after", row.get("year_after_which"), after)
        _year_problem(build, entity, record_id, "name_year_before", row.get("year_before_which"), before)
        romanized = [_text(row.get(field)) for field in ("romanized_form_1", "romanized_form_2", "romanized_form_3") if _text(row.get(field))]
        name_record = build.add_name(
            entity, name_text=name_text, name_type=name_types.get(_text(row.get("name_type")), _text(row.get("name_type")) or "name"),
            source_record_id=record_id, dedupe_key=f"pleiades-name:{place_id}:{row.get('id')}",
            source_name_id=_text(row.get("id")) or None, related_record_key=f"names.csv:{row.get('id')}:{number}",
            language=_text(row.get("language_tag")) or None, attested_form=_text(row.get("attested_form")) or None,
            romanized_forms=romanized, association_certainty=_text(row.get("association_certainty")) or None,
            transcription_accuracy=_text(row.get("transcription_accuracy")) or None,
            transcription_completeness=_text(row.get("transcription_completeness")) or None,
            valid_after=after, valid_before=before,
            valid_after_bound="terminus_post_quem" if after.value is not None else None,
            valid_before_bound="terminus_ante_quem" if before.value is not None else None,
        )
        if name_record is not None:
            name_record["provenance"] = _related_provenance(
                names_relative, names_digest, number, row,
                f"names.csv:{row.get('id')}:{number}", PLEIADES_NAME_PAYLOAD_FIELDS,
            )


def _classes(row: dict[str, Any]) -> set[str]:
    return {part.strip().casefold() for part in _text(row.get("extra")).split(";") if part.strip()}


def _ghost_class_eligible(classes: set[str], layer: int) -> bool:
    """Require positive settlement evidence, not just an ancient/ghost label."""

    if layer == 2:
        return bool(classes & ANCIENT_SETTLEMENT_CLASSES)
    if layer == 0:
        return bool(classes & GHOST_SETTLEMENT_CLASSES)
    return False


def read_ghost_wikidata(build: Build, source: dict[str, Any], raw_root: Path) -> None:
    spec = next(item for item in source["raw_files"] if item["role"] == "Wikidata_only_points")
    path, relative, digest = _file_context(build, source, spec, raw_root)
    with path.open(encoding="utf-8") as handle:
        document = json.load(handle)
    fields = document.get("fields")
    rows = document.get("p")
    if not isinstance(fields, list) or not isinstance(rows, list):
        raise ValueError("Ghost Wikidata JSON must contain fields and p lists")
    allowlist = set(source.get("field_allowlist", []))
    for number, values in enumerate(rows, start=1):
        if not isinstance(values, list) or len(values) != len(fields):
            raise ValueError(f"Ghost Wikidata row {number} does not match fields")
        row = dict(zip(fields, values))
        raw_id = _text(row.get("id")) or f"row-{number}"
        entity = build.entity(source["id"], raw_id)
        classes = _classes(row)
        try:
            layer = int(row.get("src"))
        except (TypeError, ValueError):
            layer = -1
        class_eligible = _ghost_class_eligible(classes, layer)
        eligible = class_eligible and bool(_text(row.get("id")))
        if layer == 2:
            rejection = [] if eligible else ["no_explicit_settlement_class"]
        elif layer == 0:
            rejection = [] if eligible else ["no_explicit_ghost_settlement_class"]
        else:
            rejection = ["unknown_source_layer"]
        if not _text(row.get("id")):
            rejection.append("missing_entity_id")
            eligible = False
        payload = {key: row.get(key) for key in sorted(allowlist) if key in row}
        record = build.add_source_record(
            source_id=source["id"], source_file=relative, source_file_sha256=digest,
            entity=entity, record_key=f"{raw_id}:{number}", row_number=number,
            raw_payload=row, payload=payload, eligible=eligible, rejection_reasons=rejection,
        )
        if not eligible:
            continue
        record_id = record["record_id"]
        entity.add_attribute("source_types", sorted(classes))
        entity.add_attribute("source_classes", sorted(classes))
        entity.add_attribute("source_layer", ["ancient" if layer == 2 else "ghost_town"])
        entity.add_attribute("countries", [_text(row.get("country"))] if _text(row.get("country")) else [])
        entity.add_attribute("regions", [_text(row.get("region"))] if _text(row.get("region")) else [])
        _external_id(entity, "wikidata", raw_id)
        _external_id(entity, "wikidata_uri", f"https://www.wikidata.org/wiki/{raw_id}")
        if _text(row.get("name")):
            build.add_name(entity, name_text=_text(row.get("name")), name_type="wikidata_label", source_record_id=record_id, dedupe_key=f"ghost-name:{raw_id}")
        if classes & AMBIGUOUS_CLASSES:
            build.add_quality(entity, "ambiguous_source_class", "accuracy", "Source classes include a non-settlement or ambiguous context; review before publication.", raw_value=sorted(classes & AMBIGUOUS_CLASSES), source_record_id=record_id)
        _add_point_geometry(
            build, entity, record_id, row.get("lon"), row.get("lat"), role="wikidata_point",
            dedupe_key=f"ghost-point:{raw_id}", quality="unspecified", precision="unspecified",
            attributes={"wikidata_id": raw_id},
        )
        year_value = row.get("year")
        if year_value is not None:
            try:
                source_year = int(year_value)
            except (TypeError, ValueError):
                source_year = None
            parsed_year = YearValue(
                value=source_year,
                year_system=UNSPECIFIED,
                original=str(year_value),
                qualifiers=("year_convention_unverified",),
            )
            build.add_change(
                entity, event_type="dissolution_or_abandonment", source_record_id=record_id,
                dedupe_key=f"ghost-dissolution:{raw_id}", event_year=parsed_year,
                event_year_source=source_year, event_year_system=UNSPECIFIED,
                event_original=str(year_value), details={"source_field": "year"},
            )
            build.add_quality(
                entity, "wikidata_year_convention_unverified", "temporal",
                "Ghost study extracts a Wikidata dissolution year without documenting year-zero semantics; source integer retained, normalized year left null.",
                raw_value=year_value, source_record_id=record_id,
            )


def _devill_settlement_type(row: dict[str, Any]) -> bool:
    """Accept explicit settlement types or an explicit Settlement hierarchy."""

    return (
        _text(row.get("type")) in DEVILL_SETTLEMENT_TYPES
        or _text(row.get("path")).startswith("Place > Settlement")
    )


def read_devill(build: Build, source: dict[str, Any], raw_root: Path) -> None:
    spec = next(item for item in source["raw_files"] if item["role"] == "primary_object_csv")
    path, relative, digest = _file_context(build, source, spec, raw_root)
    rows = _csv_rows(path)
    payload_fields = (
        "parent_id", "name", "id", "type", "path", "description", "begin_from", "begin_to",
        "end_from", "end_to", "class", "geometry_quality", "devill_endpoint", "api_endpoint",
    )
    for number, row in enumerate(rows, start=1):
        raw_id = _text(row.get("id")) or f"row-{number}"
        entity = build.entity(source["id"], raw_id)
        object_class = _text(row.get("class"))
        object_type = _text(row.get("type"))
        settlement_type = _devill_settlement_type(row)
        eligible = object_class == "place" and settlement_type and bool(_text(row.get("id")))
        reasons = []
        if object_class != "place":
            reasons.append(f"non_place_class:{object_class or 'blank'}")
        elif not settlement_type:
            reasons.append(f"non_settlement_type:{object_type or 'blank'}")
        if not _text(row.get("id")):
            reasons.append("missing_entity_id")
            eligible = False
        record = build.add_source_record(
            source_id=source["id"], source_file=relative, source_file_sha256=digest,
            entity=entity, record_key=f"{raw_id}:{number}", row_number=number,
            raw_payload=dict(row), payload=_pick(row, payload_fields), eligible=eligible,
            rejection_reasons=reasons,
        )
        if not eligible:
            continue
        record_id = record["record_id"]
        entity.add_attribute("source_types", [object_type])
        entity.add_attribute("object_paths", [_text(row.get("path"))] if _text(row.get("path")) else [])
        entity.add_attribute("descriptions", [_text(row.get("description"))] if _text(row.get("description")) else [])
        _external_id(entity, "devill", raw_id)
        _external_id(entity, "devill_endpoint", row.get("devill_endpoint"))
        _external_id(entity, "devill_api", row.get("api_endpoint"))
        working_title = _text(row.get("name")).endswith("*")
        if _text(row.get("name")):
            build.add_name(
                entity, name_text=_text(row.get("name")), name_type="title", source_record_id=record_id,
                dedupe_key=f"devill-title:{raw_id}", source_name_id=f"{raw_id}:name",
                name_is_working_title=working_title,
            )
        if working_title:
            build.add_quality(entity, "working_title", "provenance", "DeVill name has an asterisk denoting an archaeologically identified working title.", raw_value=row.get("name"), source_record_id=record_id)

        begin_from = parse_ce_year(row.get("begin_from"))
        begin_to = parse_ce_year(row.get("begin_to"))
        end_from = parse_ce_year(row.get("end_from"))
        end_to = parse_ce_year(row.get("end_to"))
        for field, parsed in (("begin_from", begin_from), ("begin_to", begin_to), ("end_from", end_from), ("end_to", end_to)):
            _year_problem(build, entity, record_id, field, row.get(field), parsed)
        qualifiers = list(dict.fromkeys([*begin_from.qualifiers, *begin_to.qualifiers, *end_from.qualifiers, *end_to.qualifiers]))
        if begin_from.value is not None and begin_to.value is not None:
            start_bound = "beginning_window"
            if begin_from.to_astronomical() > begin_to.to_astronomical():
                build.add_quality(entity, "reversed_beginning_window", "temporal", "begin_from is later than begin_to.", raw_value={"begin_from": row.get("begin_from"), "begin_to": row.get("begin_to")}, source_record_id=record_id)
        elif begin_from.value is not None:
            start_bound = "terminus_post_quem"
        elif begin_to.value is not None:
            start_bound = "terminus_ante_quem"
        else:
            start_bound = None
        if end_from.value is not None and end_to.value is not None:
            end_bound = "end_window"
            if end_from.to_astronomical() > end_to.to_astronomical():
                build.add_quality(entity, "reversed_end_window", "temporal", "end_from is later than end_to.", raw_value={"end_from": row.get("end_from"), "end_to": row.get("end_to")}, source_record_id=record_id)
        elif end_from.value is not None:
            end_bound = "terminus_post_quem"
        elif end_to.value is not None:
            end_bound = "terminus_ante_quem"
        else:
            end_bound = None
        if any(value is not None for value in (begin_from.value, begin_to.value, end_from.value, end_to.value)):
            build.add_period(
                entity, period_label=object_type, period_type="existence_window", source_record_id=record_id,
                dedupe_key=f"devill-existence:{raw_id}", start=begin_from, end=end_to,
                start_upper=begin_to, end_lower=end_from, start_bound=start_bound, end_bound=end_bound,
                date_semantics="openatlas_expanded_dates_year_ce", qualifiers=qualifiers,
                attributes={"begin_from": row.get("begin_from"), "begin_to": row.get("begin_to"), "end_from": row.get("end_from"), "end_to": row.get("end_to")},
            )
            build.add_change(
                entity, event_type="end_or_abandonment", source_record_id=record_id,
                dedupe_key=f"devill-end:{raw_id}", event_start=end_from, event_end=end_to,
                event_end_lower=end_from, event_bound=end_bound,
                event_original=json.dumps({"end_from": row.get("end_from"), "end_to": row.get("end_to")}, ensure_ascii=False),
                details={"semantics": "OpenAtlas end window; not necessarily complete abandonment"},
            )

        parsed_wkt = None
        parsed_geojson = None
        wkt_error = None
        geojson_error = None
        if _text(row.get("WKT")):
            try:
                parsed_wkt = parse_wkt(row.get("WKT"))
            except GeometryError as exc:
                wkt_error = str(exc)
        if _text(row.get("GeoJSON")):
            try:
                parsed_geojson = from_geojson(row.get("GeoJSON"))
            except GeometryError as exc:
                geojson_error = str(exc)
        parsed = None
        if parsed_wkt is not None and parsed_geojson is not None:
            if parsed_wkt.sha256 == parsed_geojson.sha256:
                parsed = parsed_wkt
            else:
                build.add_quality(entity, "geometry_representation_mismatch", "validity", "DeVill WKT and GeoJSON represent different geometries; geometry withheld for review.", source_record_id=record_id, blocking=True)
        elif parsed_wkt is not None:
            parsed = parsed_wkt
        elif parsed_geojson is not None:
            parsed = parsed_geojson
        if wkt_error or geojson_error:
            build.add_quality(entity, "invalid_geometry_representation", "validity", "One DeVill geometry representation could not be parsed; the other valid representation was used if available.", raw_value={"wkt": wkt_error, "geojson": geojson_error}, source_record_id=record_id)
        if parsed is not None:
            quality = _text(row.get("geometry_quality")) or None
            build.add_geometry(
                entity, parsed=parsed, source_record_id=record_id, dedupe_key=f"devill-geometry:{raw_id}:{parsed.sha256}",
                geometry_role="source_geometry", geometry_quality=quality, location_precision=quality,
                is_representative=quality == "centerpoint", attributes={"geometry_quality": quality},
            )
        elif _text(row.get("lon")) and _text(row.get("lat")):
            _add_point_geometry(
                build, entity, record_id, row.get("lon"), row.get("lat"), role="fallback_point",
                dedupe_key=f"devill-fallback:{raw_id}", quality=_text(row.get("geometry_quality")) or None,
                precision="fallback_from_lon_lat", representative=False,
                attributes={"fallback_reason": "no valid WKT/GeoJSON geometry"},
            )
            build.add_quality(entity, "geometry_fallback_point", "validity", "DeVill geometry was unavailable or invalid; lon/lat fallback is explicitly marked.", source_record_id=record_id)
