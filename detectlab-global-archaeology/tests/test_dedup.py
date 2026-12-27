import unittest

from detectlab_archaeology.dedup import generate_candidates, normalize_name
from detectlab_archaeology.geometry import point
from detectlab_archaeology.model import Build
from detectlab_archaeology.readers import _devill_settlement_type, _ghost_class_eligible
from detectlab_archaeology.time import HISTORIC, parse_year


def make_entity(build, source, entity_id, name, lon, lat, start=-1000, end=-900):
    entity = build.entity(source, entity_id)
    entity.eligible = True
    if name:
        build.add_name(entity, name_text=name, name_type="title", source_record_id="row", dedupe_key=name)
    if lon is not None:
        build.add_geometry(
            entity, parsed=point(lon, lat), source_record_id="row", dedupe_key="point",
            geometry_role="source_point",
        )
    if start is not None:
        build.add_period(
            entity, period_label="test", period_type="occupation_phase", source_record_id="row",
            dedupe_key="period", start=parse_year(start, year_system=HISTORIC),
            end=parse_year(end, year_system=HISTORIC),
        )
    return entity


class DedupTests(unittest.TestCase):
    def test_cross_source_name_and_proximity_is_review_only(self):
        build = Build()
        make_entity(build, "source_a", "1", "Tel Example", 35.0, 32.0)
        make_entity(build, "source_b", "2", "Tel Example", 35.01, 32.01, -950, -800)
        candidates = generate_candidates(build.entities.values())
        self.assertEqual(len(candidates), 1)
        self.assertEqual(candidates[0]["method"], "exact_name_within_25km")
        self.assertEqual(candidates[0]["status"], "needs_review")
        self.assertFalse(candidates[0]["auto_merged"])

    def test_same_source_nearby_rows_are_not_auto_candidates(self):
        build = Build()
        make_entity(build, "source_a", "1", "Tel Example", 35.0, 32.0)
        make_entity(build, "source_a", "2", "Tel Example", 35.001, 32.001)
        self.assertEqual(generate_candidates(build.entities.values()), [])

    def test_generic_names_and_bibliographic_ids_do_not_create_candidates(self):
        build = Build()
        make_entity(build, "source_a", "1", "City", 35.0, 32.0, None, None)
        make_entity(build, "source_b", "2", "City", 35.001, 32.001, None, None)
        first = build.entities["source_a:1"]
        second = build.entities["source_b:2"]
        first.attributes["external_ids"] = {"south_levant_source:1": "1"}
        second.attributes["external_ids"] = {"south_levant_source:1": "1"}
        self.assertEqual(generate_candidates(build.entities.values()), [])

    def test_name_normalization_preserves_meaningful_distinctions(self):
        self.assertEqual(normalize_name("  Tel   Älexander "), "tel alexander")
        self.assertNotEqual(normalize_name("Tel Alexander"), normalize_name("Tel Alexandria"))

    def test_ghost_layer_requires_explicit_settlement_evidence(self):
        self.assertTrue(_ghost_class_eligible({"ancient city", "archaeological site"}, 2))
        self.assertFalse(_ghost_class_eligible({"archaeological site", "ruins"}, 2))
        self.assertFalse(_ghost_class_eligible({"ancient port", "harbor"}, 2))
        self.assertTrue(_ghost_class_eligible({"ghost town", "fortified house"}, 0))
        self.assertFalse(_ghost_class_eligible({"former settlement"}, 0))
        self.assertFalse(_ghost_class_eligible({"ghost town"}, 99))

    def test_devill_uses_explicit_settlement_hierarchy(self):
        self.assertTrue(_devill_settlement_type({"type": "Estate", "path": "Place > Settlement > Rural Settlement > Estate"}))
        self.assertTrue(_devill_settlement_type({"type": "Abandoned Village", "path": ""}))
        self.assertFalse(_devill_settlement_type({"type": "Abandoned Fortification", "path": "Place > Military Facility > Fortification"}))
        self.assertFalse(_devill_settlement_type({"type": "Abandoned Monastery", "path": "Place > Ritual Place > Monastery"}))
        self.assertFalse(_devill_settlement_type({"type": "Economic Site", "path": "Place > Economic Site"}))


if __name__ == "__main__":
    unittest.main()
