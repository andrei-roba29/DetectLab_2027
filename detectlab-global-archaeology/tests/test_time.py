import unittest

from detectlab_archaeology.time import (
    HISTORIC,
    UNSPECIFIED,
    YearValue,
    parse_ce_year,
    parse_historic_expression,
    parse_year,
    ranges_overlap,
)


class HistoricalYearTests(unittest.TestCase):
    def test_negative_bce_label_is_not_astronomical_by_assumption(self):
        value = parse_year("-11000", year_system=HISTORIC)
        self.assertEqual(value.to_astronomical(), -10999)
        self.assertEqual(value.to_historic(), -11000)
        self.assertEqual(value.display(), "11000 BCE")

    def test_no_year_zero_boundaries(self):
        self.assertEqual(parse_year("-1", year_system=HISTORIC).to_astronomical(), 0)
        self.assertEqual(parse_year("1", year_system=HISTORIC).to_astronomical(), 1)
        self.assertEqual(parse_historic_expression("1 BCE").to_historic(), -1)
        self.assertEqual(parse_historic_expression("AD 1").to_historic(), 1)

    def test_source_zero_is_unknown_not_a_real_date(self):
        value = parse_year("0", year_system=HISTORIC)
        self.assertIsNone(value.value)
        self.assertIsNone(value.to_astronomical())
        self.assertIn("source_zero", value.qualifiers)

    def test_ce_parser_rejects_negative_values(self):
        self.assertEqual(parse_ce_year("1200").to_astronomical(), 1200)
        self.assertIsNone(parse_ce_year("-10").to_astronomical())
        self.assertIn("not_ce", parse_ce_year("-10").qualifiers)

    def test_unspecified_ghost_year_is_retained_but_not_converted(self):
        value = YearValue(value=-716, year_system=UNSPECIFIED, original="-716")
        self.assertIsNone(value.to_astronomical())
        self.assertEqual(value.original, "-716")

    def test_range_overlap_handles_open_and_unknown_bounds(self):
        self.assertTrue(ranges_overlap(-100, -50, -75, 10))
        self.assertFalse(ranges_overlap(-100, -50, 10, 20))
        self.assertIsNone(ranges_overlap(None, None, None, None))


if __name__ == "__main__":
    unittest.main()
