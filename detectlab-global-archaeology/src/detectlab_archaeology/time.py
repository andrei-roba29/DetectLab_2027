"""Historical-year handling with explicit source conventions.

Two common conventions occur in the input data:

* ``historic_no_year_zero``: -11000 means 11000 BCE and +1 means AD 1.
  This is the convention documented by Pleiades and used by the Cyprus and
  South Levant absolute-year columns.
* ``astronomical``: year zero exists (0 = 1 BCE, -1 = 2 BCE).

The normalized database stores integer ``start_year``/``end_year`` values in
astronomical numbering so that ranges can be compared and durations calculated.
The original value, source convention, and original expression are retained.
No source zero is silently converted into a real date: zero is unknown when
the source uses a no-year-zero or CE-only convention.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date
import re
from typing import Optional

HISTORIC = "historic_no_year_zero"
ASTRONOMICAL = "astronomical"
CE = "ce"
UNSPECIFIED = "unspecified"


@dataclass(frozen=True)
class YearValue:
    """A source year plus enough metadata to reproduce its conversion."""

    value: Optional[int] = None
    year_system: str = HISTORIC
    original: Optional[str] = None
    qualifiers: tuple[str, ...] = ()

    @property
    def known(self) -> bool:
        return self.value is not None

    def to_astronomical(self) -> Optional[int]:
        if self.value is None:
            return None
        if self.year_system == HISTORIC:
            # -1 (1 BCE) -> 0; +1 (AD 1) -> +1.
            return self.value + 1 if self.value < 0 else self.value
        if self.year_system in {ASTRONOMICAL, CE}:
            return self.value
        if self.year_system == UNSPECIFIED:
            # Do not invent a BCE/astronomical conversion when the upstream
            # representation does not document its year-zero convention.
            return None
        raise ValueError(f"unsupported year system: {self.year_system}")

    def to_historic(self) -> Optional[int]:
        value = self.to_astronomical()
        if value is None:
            return None
        # 0 (1 BCE) -> -1; -1 (2 BCE) -> -2; positive years unchanged.
        return value - 1 if value <= 0 else value

    def display(self) -> Optional[str]:
        value = self.to_historic()
        if value is None:
            return None
        return f"{abs(value)} BCE" if value < 0 else f"{value} CE"

    def as_dict(self) -> dict:
        return {
            "source_value": self.value,
            "year_system": self.year_system,
            "original": self.original,
            "qualifiers": list(self.qualifiers),
            "astronomical_year": self.to_astronomical(),
            "historic_year": self.to_historic(),
        }


def historic_to_astronomical(year: int) -> int:
    """Convert a no-year-zero historic year to astronomical numbering."""

    if year == 0:
        raise ValueError("historic values have no year zero")
    return year + 1 if year < 0 else year


def astronomical_to_historic(year: int) -> int:
    """Convert an astronomical year to a no-year-zero historic year."""

    return year - 1 if year <= 0 else year


def parse_year(
    value: object,
    *,
    year_system: str = HISTORIC,
    original: Optional[str] = None,
) -> YearValue:
    """Parse an integer year without inventing a date for zero/unknown values."""

    if year_system not in {HISTORIC, ASTRONOMICAL, CE, UNSPECIFIED}:
        raise ValueError(f"unsupported year system: {year_system}")
    raw = "" if value is None else str(value).strip()
    source_original = original if original is not None else (raw or None)
    if not raw or raw.upper() in {"NULL", "UNKNOWN", "UNK", "NA", "N/A", "NONE"}:
        return YearValue(year_system=year_system, original=source_original)
    if isinstance(value, float) and not value.is_integer():
        return YearValue(year_system=year_system, original=source_original, qualifiers=("non_integer",))
    if not re.fullmatch(r"[+-]?\d+", raw):
        return YearValue(year_system=year_system, original=source_original, qualifiers=("unparsed",))
    number = int(raw)
    if number == 0 and year_system in {HISTORIC, CE}:
        return YearValue(
            value=None,
            year_system=year_system,
            original=source_original,
            qualifiers=("source_zero",),
        )
    if year_system == CE and number < 0:
        return YearValue(
            value=None,
            year_system=year_system,
            original=source_original,
            qualifiers=("not_ce",),
        )
    return YearValue(value=number, year_system=year_system, original=source_original)


def parse_historic_expression(value: object) -> YearValue:
    """Parse signed years and common ``1 BCE``/``AD 1`` expressions.

    The returned value uses the historic no-year-zero convention.  Ambiguous
    or malformed input remains unknown and retains its original expression.
    """

    raw = "" if value is None else str(value).strip()
    if not raw:
        return YearValue(original=None)
    match = re.fullmatch(
        r"(?i)(?:(AD|BC|BCE|CE)\s*)?([+-]?\d+)(?:\s*(AD|BC|BCE|CE))?",
        raw,
    )
    if not match:
        return parse_year(raw)
    prefix, number_text, suffix = match.groups()
    era = (suffix or prefix or "").upper()
    number = int(number_text)
    if era in {"BC", "BCE"}:
        # An explicit BCE label is a magnitude, even if a signed input was used.
        number = -abs(number)
    elif era in {"AD", "CE"}:
        number = abs(number)
    return parse_year(number, year_system=HISTORIC, original=raw)


def parse_ce_year(value: object) -> YearValue:
    """Parse DeVill's documented year-CE values (optional ISO timestamps)."""

    raw = "" if value is None else str(value).strip()
    if not raw:
        return YearValue(year_system=CE, original=None)
    match = re.fullmatch(r"([+-]?\d+)(?:-\d{2}-\d{2})(?:[ T].*)?", raw)
    if not match:
        match = re.fullmatch(r"([+-]?\d+)", raw)
    if not match:
        return YearValue(year_system=CE, original=raw, qualifiers=("unparsed",))
    return parse_year(int(match.group(1)), year_system=CE, original=raw)


def ce_date_to_historic(value: object) -> YearValue:
    """Convert an ISO CE date to a historic year, retaining the exact input."""

    raw = "" if value is None else str(value).strip()
    if not raw:
        return YearValue(original=None)
    try:
        parsed = date.fromisoformat(raw[:10])
    except ValueError:
        return parse_ce_year(raw)
    if parsed.year <= 0:
        return YearValue(year_system=CE, original=raw, qualifiers=("not_ce",))
    return YearValue(value=parsed.year, year_system=CE, original=raw)


def ranges_overlap(
    start_a: Optional[int], end_a: Optional[int], start_b: Optional[int], end_b: Optional[int]
) -> Optional[bool]:
    """Return overlap for astronomical ranges; None means unknowable.

    Open bounds are treated as unbounded for candidate generation only.  The
    caller must retain the original bound semantics and must not use this as
    proof that two entities are the same place.
    """

    if start_a is not None and end_a is not None and start_a > end_a:
        return False
    if start_b is not None and end_b is not None and start_b > end_b:
        return False
    if start_a is not None and end_b is not None and start_a > end_b:
        return False
    if start_b is not None and end_a is not None and start_b > end_a:
        return False
    if all(x is None for x in (start_a, end_a, start_b, end_b)):
        return None
    return True


def format_historic_year(value: int) -> str:
    """Format a no-year-zero integer for human-readable reports."""

    if value == 0:
        raise ValueError("historic values have no year zero")
    return f"{abs(value)} BCE" if value < 0 else f"{value} CE"
