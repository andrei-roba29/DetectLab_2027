import unittest

from tools import country_site_counts as counts


class CountryCountTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.index = counts.CountryIndex(counts.BOUNDARY_10)

    def test_known_land_points_resolve_to_one_country(self):
        cases = {
            (12.4964, 41.9028): "Italy",
            (-74.0060, 40.7128): "United States of America",
            (23.7275, 37.9838): "Greece",
            (22.8850, 47.7900): "Romania",
            (35.9300, 31.9500): "Jordan",
        }
        for point, expected in cases.items():
            names, _ = self.index.match(*point)
            self.assertEqual(names, [expected], msg=f"{point} -> {names}")

    def test_ocean_points_match_nothing(self):
        # Mid-Atlantic, well away from any land polygon.
        names, _ = self.index.match(-30.0, 40.0)
        self.assertEqual(names, [])

    def test_holes_are_excluded(self):
        # A point inside a polygon hole must not count as that country.
        exterior = [(0.0, 0.0), (4.0, 0.0), (4.0, 4.0), (0.0, 4.0), (0.0, 0.0)]
        hole = [(1.0, 1.0), (3.0, 1.0), (3.0, 3.0), (1.0, 3.0), (1.0, 1.0)]
        self.assertTrue(counts.point_in_ring(0.5, 0.5, exterior))
        self.assertTrue(counts.point_in_ring(2.0, 2.0, hole))
        self.assertFalse(counts.point_in_ring(0.5, 0.5, hole))

    def test_source_aliases_map_onto_natural_earth_names(self):
        self.assertEqual(
            counts.SOURCE_NAME_ALIASES["United States"], "United States of America"
        )
        self.assertEqual(counts.SOURCE_NAME_ALIASES["Czech Republic"], "Czechia")
        self.assertEqual(counts.SOURCE_NAME_ALIASES["Northern Cyprus"], "N. Cyprus")
        self.assertEqual(
            counts.SOURCE_NAME_ALIASES["Bosnia and Herzegovina"], "Bosnia and Herz."
        )

    def test_geometry_point_prefers_polygon_centroid(self):
        geojson = {
            "type": "POLYGON",
            "coordinates": [[[0.0, 0.0], [2.0, 0.0], [2.0, 2.0], [0.0, 2.0], [0.0, 0.0]]],
        }
        x, y = counts.geometry_point(geojson)
        self.assertAlmostEqual(x, 1.0)
        self.assertAlmostEqual(y, 1.0)


if __name__ == "__main__":
    unittest.main()
