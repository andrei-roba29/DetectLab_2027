import unittest

from tools import fetch_boundaries
from tools import restore_acquisition


class RawUrlTests(unittest.TestCase):
    """Downloads prefer the unmetered raw host over the rate-limited API."""

    def test_boundary_raw_url_is_pinned(self):
        url = fetch_boundaries._raw_url("geojson/ne_10m_admin_0_countries.geojson")
        self.assertEqual(
            url,
            "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/"
            "ca96624a56bd078437bca8184e78163e5039ad19/geojson/ne_10m_admin_0_countries.geojson",
        )

    def test_pleiades_raw_urls(self):
        commit = "e6580617d23e80aa3575d0cc5493cb5d5610d1e8"
        self.assertEqual(
            restore_acquisition.pleiades_raw_url("pleiades_gis_main/places.csv", commit),
            "https://raw.githubusercontent.com/isawnyu/pleiades.datasets/"
            f"{commit}/data/gis/places.csv",
        )
        self.assertEqual(
            restore_acquisition.pleiades_raw_url("pleiades_gis_main/LICENSE", commit),
            f"https://raw.githubusercontent.com/isawnyu/pleiades.datasets/{commit}/LICENSE",
        )
        self.assertIsNone(
            restore_acquisition.pleiades_raw_url(
                "pleiades_gis_main/github_tree_main.json", commit
            )
        )
        self.assertIsNone(
            restore_acquisition.pleiades_raw_url("ghost_towns_main/other.csv", commit)
        )

    def test_api_urls_remain_available_as_fallback(self):
        commit = "e6580617d23e80aa3575d0cc5493cb5d5610d1e8"
        self.assertIn(
            "api.github.com",
            restore_acquisition.pleiades_url("pleiades_gis_main/places.csv", commit),
        )


if __name__ == "__main__":
    unittest.main()
