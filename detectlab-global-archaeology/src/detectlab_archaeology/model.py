"""Normalization data model and deterministic identifiers."""

from __future__ import annotations

from dataclasses import dataclass, field
from hashlib import sha256
import json
import uuid
from typing import Any, Optional


def stable_uuid(kind: str, *parts: object) -> str:
    """Return a stable UUID for a source-keyed object (not a random ID)."""

    value = "detectlab.archaeology." + kind + "." + ":".join(str(part) for part in parts)
    return str(uuid.uuid5(uuid.NAMESPACE_DNS, value))


def json_text(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def row_hash(value: Any) -> str:
    return sha256(json_text(value).encode("utf-8")).hexdigest()


@dataclass
class Entity:
    key: str
    source_id: str
    source_entity_id: str
    eligible: bool = False
    canonical_group: str = field(init=False)
    canonical_id: str = field(init=False)
    names: list[dict[str, Any]] = field(default_factory=list)
    periods: list[dict[str, Any]] = field(default_factory=list)
    geometries: list[dict[str, Any]] = field(default_factory=list)
    changes: list[dict[str, Any]] = field(default_factory=list)
    source_rows: list[str] = field(default_factory=list)
    attributes: dict[str, Any] = field(default_factory=dict)
    quality_codes: set[str] = field(default_factory=set)
    review_reasons: set[str] = field(default_factory=set)
    blocking_reasons: set[str] = field(default_factory=set)
    _name_keys: set[str] = field(default_factory=set, repr=False)
    _geometry_keys: set[str] = field(default_factory=set, repr=False)
    _change_keys: set[str] = field(default_factory=set, repr=False)

    def __post_init__(self) -> None:
        self.canonical_group = self.key
        self.canonical_id = stable_uuid("entity", self.key)

    @property
    def display_name(self) -> Optional[str]:
        for name in self.names:
            if name.get("name_type") == "title" and name.get("name_text"):
                return name["name_text"]
        for name in self.names:
            if name.get("name_text"):
                return name["name_text"]
        return None

    @property
    def has_geometry(self) -> bool:
        return bool(self.geometries)

    @property
    def has_normalized_chronology(self) -> bool:
        for period in self.periods:
            if period.get("start_year") is not None or period.get("end_year") is not None:
                return True
            if period.get("start_year_upper") is not None or period.get("end_year_lower") is not None:
                return True
        for name in self.names:
            if name.get("valid_after_year") is not None or name.get("valid_before_year") is not None:
                return True
        for change in self.changes:
            if change.get("event_year") is not None or change.get("event_start_year") is not None or change.get("event_end_year") is not None:
                return True
        return False

    @property
    def has_source_chronology(self) -> bool:
        if self.has_normalized_chronology:
            return True
        return any(change.get("event_year_source") is not None for change in self.changes)

    @property
    def production_eligible(self) -> bool:
        # A candidate without a usable geometry remains in private staging.
        return self.eligible and self.has_geometry and not self.blocking_reasons

    def add_attribute(self, key: str, value: Any) -> None:
        if value is None or value == "":
            return
        if key not in self.attributes:
            self.attributes[key] = value
        elif isinstance(self.attributes[key], list) and isinstance(value, list):
            for item in value:
                if item not in self.attributes[key]:
                    self.attributes[key].append(item)
        elif self.attributes[key] != value:
            # Preserve conflicting source values rather than overwriting them.
            existing = self.attributes[key]
            if not isinstance(existing, list):
                existing = [existing]
                self.attributes[key] = existing
            if value not in existing:
                existing.append(value)


@dataclass
class Build:
    """Mutable normalization result; serialization happens in the pipeline."""

    entities: dict[str, Entity] = field(default_factory=dict)
    source_records: list[dict[str, Any]] = field(default_factory=list)
    quality_issues: list[dict[str, Any]] = field(default_factory=list)
    source_counts: dict[str, dict[str, int]] = field(default_factory=dict)
    file_hashes: dict[str, str] = field(default_factory=dict)

    def entity(self, source_id: str, source_entity_id: str) -> Entity:
        key = f"{source_id}:{source_entity_id}"
        if key not in self.entities:
            self.entities[key] = Entity(key=key, source_id=source_id, source_entity_id=source_entity_id)
        return self.entities[key]

    def count(self, source_id: str) -> dict[str, int]:
        return self.source_counts.setdefault(source_id, {
            "rows": 0, "accepted_rows": 0, "rejected_rows": 0,
            "candidate_entities": 0, "production_entities": 0,
        })

    def add_source_record(
        self,
        *,
        source_id: str,
        source_file: str,
        source_file_sha256: str,
        entity: Entity,
        record_key: str,
        row_number: int,
        raw_payload: dict[str, Any],
        payload: dict[str, Any],
        eligible: bool,
        rejection_reasons: Optional[list[str]] = None,
    ) -> dict[str, Any]:
        entity.eligible = entity.eligible or eligible
        record_id = stable_uuid("source-record", source_id, record_key)
        record = {
            "record_id": record_id,
            "source_id": source_id,
            "source_file": source_file,
            "source_file_sha256": source_file_sha256,
            "source_row_number": row_number,
            "record_key": record_key,
            "source_row_sha256": row_hash(raw_payload),
            "entity_key": entity.key,
            "source_entity_id": entity.source_entity_id,
            "canonical_id": entity.canonical_id if eligible else None,
            "record_status": "accepted" if eligible else "rejected",
            "rejection_reasons": rejection_reasons or ([] if eligible else ["not_eligible"]),
            "production_status": "staged" if eligible else "excluded",
            "payload": payload,
        }
        self.source_records.append(record)
        entity.source_rows.append(record_id)
        counts = self.count(source_id)
        counts["rows"] += 1
        counts["accepted_rows" if eligible else "rejected_rows"] += 1
        return record

    def add_quality(
        self,
        entity: Entity,
        code: str,
        dimension: str,
        message: str,
        *,
        severity: str = "review",
        raw_value: Any = None,
        source_record_id: Optional[str] = None,
        blocking: bool = False,
    ) -> dict[str, Any]:
        issue_id = stable_uuid("quality", entity.key, code, source_record_id or "entity", row_hash(raw_value))
        issue = {
            "issue_id": issue_id,
            "entity_key": entity.key,
            "source_id": entity.source_id,
            "source_entity_id": entity.source_entity_id,
            "canonical_id": entity.canonical_id,
            "source_record_id": source_record_id,
            "dimension": dimension,
            "code": code,
            "severity": severity,
            "message": message,
            "raw_value": raw_value,
        }
        self.quality_issues.append(issue)
        entity.quality_codes.add(code)
        entity.review_reasons.add(code)
        if blocking:
            entity.blocking_reasons.add(code)
        return issue

    def add_name(
        self,
        entity: Entity,
        *,
        name_text: Optional[str],
        name_type: str,
        source_record_id: str,
        dedupe_key: str,
        source_name_id: Optional[str] = None,
        related_record_key: Optional[str] = None,
        language: Optional[str] = None,
        attested_form: Optional[str] = None,
        romanized_forms: Optional[list[str]] = None,
        association_certainty: Optional[str] = None,
        transcription_accuracy: Optional[str] = None,
        transcription_completeness: Optional[str] = None,
        valid_after: Any = None,
        valid_before: Any = None,
        valid_after_bound: Optional[str] = None,
        valid_before_bound: Optional[str] = None,
        name_is_working_title: bool = False,
    ) -> Optional[dict[str, Any]]:
        if dedupe_key in entity._name_keys:
            return None
        entity._name_keys.add(dedupe_key)
        name = {
            "name_id": stable_uuid("name", entity.key, dedupe_key),
            "entity_key": entity.key,
            "canonical_id": entity.canonical_id,
            "source_record_id": source_record_id,
            "provenance": {},
            "related_record_key": related_record_key,
            "source_name_id": source_name_id,
            "name_text": name_text,
            "name_type": name_type,
            "language": language,
            "attested_form": attested_form,
            "romanized_forms": romanized_forms or [],
            "association_certainty": association_certainty,
            "transcription_accuracy": transcription_accuracy,
            "transcription_completeness": transcription_completeness,
            "valid_after_year": valid_after.to_astronomical() if valid_after is not None else None,
            "valid_before_year": valid_before.to_astronomical() if valid_before is not None else None,
            "valid_after_bound": valid_after_bound,
            "valid_before_bound": valid_before_bound,
            "valid_after_original": valid_after.original if valid_after is not None else None,
            "valid_before_original": valid_before.original if valid_before is not None else None,
            "valid_after_year_system": valid_after.year_system if valid_after is not None else None,
            "valid_before_year_system": valid_before.year_system if valid_before is not None else None,
            "name_is_working_title": name_is_working_title,
        }
        entity.names.append(name)
        return name

    def add_period(
        self,
        entity: Entity,
        *,
        period_label: Optional[str],
        period_type: str,
        source_record_id: str,
        dedupe_key: str,
        start: Any = None,
        end: Any = None,
        start_upper: Any = None,
        end_lower: Any = None,
        start_bound: Optional[str] = None,
        end_bound: Optional[str] = None,
        date_semantics: str = "exact_year_range",
        chronology_confidence: str = "source_reported",
        qualifiers: Optional[list[str]] = None,
        source_period_id: Optional[str] = None,
        attributes: Optional[dict[str, Any]] = None,
    ) -> dict[str, Any]:
        period = {
            "period_id": stable_uuid("period", entity.key, dedupe_key),
            "entity_key": entity.key,
            "canonical_id": entity.canonical_id,
            "source_record_id": source_record_id,
            "provenance": {},
            "source_period_id": source_period_id,
            "period_label": period_label,
            "period_type": period_type,
            "start_year": start.to_astronomical() if start is not None else None,
            "end_year": end.to_astronomical() if end is not None else None,
            "start_year_upper": start_upper.to_astronomical() if start_upper is not None else None,
            "end_year_lower": end_lower.to_astronomical() if end_lower is not None else None,
            "start_bound": start_bound,
            "end_bound": end_bound,
            "date_semantics": date_semantics,
            "chronology_confidence": chronology_confidence,
            "date_qualifiers": qualifiers or [],
            "start_original": start.original if start is not None else None,
            "end_original": end.original if end is not None else None,
            "start_upper_original": start_upper.original if start_upper is not None else None,
            "end_lower_original": end_lower.original if end_lower is not None else None,
            "start_year_system": start.year_system if start is not None else None,
            "end_year_system": end.year_system if end is not None else None,
            "attributes": attributes or {},
        }
        entity.periods.append(period)
        return period

    def add_geometry(
        self,
        entity: Entity,
        *,
        parsed: Any,
        source_record_id: str,
        dedupe_key: str,
        geometry_role: str,
        geometry_quality: Optional[str] = None,
        location_precision: Optional[str] = None,
        accuracy_radius_m: Optional[float] = None,
        association_certainty: Optional[str] = None,
        is_representative: bool = False,
        source_location_id: Optional[str] = None,
        valid_after: Any = None,
        valid_before: Any = None,
        valid_after_bound: Optional[str] = None,
        valid_before_bound: Optional[str] = None,
        attributes: Optional[dict[str, Any]] = None,
    ) -> Optional[dict[str, Any]]:
        if dedupe_key in entity._geometry_keys:
            return None
        entity._geometry_keys.add(dedupe_key)
        geometry = {
            "geometry_id": stable_uuid("geometry", entity.key, dedupe_key),
            "entity_key": entity.key,
            "canonical_id": entity.canonical_id,
            "source_record_id": source_record_id,
            "provenance": {},
            "source_record_ids": [source_record_id],
            "source_location_id": source_location_id,
            "geometry_type": parsed.geometry_type,
            "wkt": parsed.wkt,
            "geojson": parsed.geojson,
            "geometry_hash": parsed.sha256,
            "crs": "EPSG:4326",
            "geometry_role": geometry_role,
            "geometry_quality": geometry_quality,
            "location_precision": location_precision,
            "accuracy_radius_m": accuracy_radius_m,
            "association_certainty": association_certainty,
            "is_representative": is_representative,
            "valid_after_year": valid_after.to_astronomical() if valid_after is not None else None,
            "valid_before_year": valid_before.to_astronomical() if valid_before is not None else None,
            "valid_after_bound": valid_after_bound,
            "valid_before_bound": valid_before_bound,
            "valid_after_original": valid_after.original if valid_after is not None else None,
            "valid_before_original": valid_before.original if valid_before is not None else None,
            "valid_after_year_system": valid_after.year_system if valid_after is not None else None,
            "valid_before_year_system": valid_before.year_system if valid_before is not None else None,
            "geometry_warnings": parsed.warnings,
            "attributes": attributes or {},
        }
        entity.geometries.append(geometry)
        return geometry

    def add_change(
        self,
        entity: Entity,
        *,
        event_type: str,
        source_record_id: str,
        dedupe_key: str,
        event_year: Any = None,
        event_start: Any = None,
        event_end: Any = None,
        event_start_upper: Any = None,
        event_end_lower: Any = None,
        event_bound: Optional[str] = None,
        event_year_source: Optional[int] = None,
        event_year_system: Optional[str] = None,
        event_original: Optional[str] = None,
        details: Optional[dict[str, Any]] = None,
    ) -> Optional[dict[str, Any]]:
        if dedupe_key in entity._change_keys:
            return None
        entity._change_keys.add(dedupe_key)
        change = {
            "change_id": stable_uuid("change", entity.key, dedupe_key),
            "entity_key": entity.key,
            "canonical_id": entity.canonical_id,
            "source_record_id": source_record_id,
            "provenance": {},
            "event_type": event_type,
            "event_year": event_year.to_astronomical() if event_year is not None else None,
            "event_start_year": event_start.to_astronomical() if event_start is not None else None,
            "event_end_year": event_end.to_astronomical() if event_end is not None else None,
            "event_start_year_upper": event_start_upper.to_astronomical() if event_start_upper is not None else None,
            "event_end_year_lower": event_end_lower.to_astronomical() if event_end_lower is not None else None,
            "event_bound": event_bound,
            "event_year_source": event_year_source,
            "event_year_system": event_year_system,
            "event_original": event_original,
            "details": details or {},
        }
        entity.changes.append(change)
        return change
