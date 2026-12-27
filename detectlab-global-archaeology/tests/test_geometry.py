import unittest

from detectlab_archaeology.geometry import GeometryError, from_geojson, parse_wkt, point


class GeometryTests(unittest.TestCase):
    def test_point_and_bbox(self):
        geometry = parse_wkt("POINT (33.5 35.25)")
        self.assertEqual(geometry.geometry_type, "POINT")
        self.assertEqual(geometry.bbox, (33.5, 35.25, 33.5, 35.25))
        self.assertEqual(geometry.wkt, "POINT (33.5 35.25)")

    def test_polygon_and_multipoint_forms(self):
        polygon = parse_wkt("POLYGON ((0 0, 2 0, 2 2, 0 0))")
        self.assertEqual(polygon.geometry_type, "POLYGON")
        self.assertEqual(parse_wkt("MULTIPOINT (1 2, 3 4)").wkt, "MULTIPOINT ((1 2), (3 4))")
        self.assertEqual(parse_wkt("MULTIPOINT ((1 2), (3 4))").wkt, "MULTIPOINT ((1 2), (3 4))")

    def test_geojson_point(self):
        geometry = from_geojson('{"type":"Point","coordinates":[16.2,48.6]}')
        self.assertEqual(geometry.wkt, "POINT (16.2 48.6)")

    def test_z_dimensions_are_recorded_and_removed_consistently(self):
        geometry = parse_wkt("POINT Z (16.2 48.6 100)")
        self.assertIn("z_or_m_dimension_dropped", geometry.warnings)
        self.assertEqual(geometry.wkt, "POINT (16.2 48.6)")
        self.assertEqual(geometry.geojson["coordinates"], [16.2, 48.6])
        geojson = from_geojson('{"type":"Point","coordinates":[16.2,48.6,100]}')
        self.assertEqual(geojson.geojson["coordinates"], [16.2, 48.6])
        self.assertIn("z_or_m_dimension_dropped", geojson.warnings)

    def test_invalid_coordinate_and_ring_are_rejected(self):
        with self.assertRaises(GeometryError):
            point(200, 35)
        with self.assertRaises(GeometryError):
            parse_wkt("POLYGON ((0 0, 1 0, 1 1, 0 1))")
        with self.assertRaises(GeometryError):
            parse_wkt("POLYGON ((0 0, 1 0, 1 1, 0 0))".replace("0 0))", "0 0, 0 0)"))

    def test_geometry_collection_is_not_silently_accepted(self):
        with self.assertRaises(GeometryError):
            parse_wkt("GEOMETRYCOLLECTION (POINT (1 2))")


if __name__ == "__main__":
    unittest.main()
