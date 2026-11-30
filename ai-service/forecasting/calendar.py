"""Indian retail calendar features for weekly textile demand.

Festival dates (Hindu festivals follow the lunisolar calendar, Eid the lunar one) are listed for 2023-2028
from published calendars; sources differ by up to a day, which does not matter at weekly resolution.
Extend FESTIVALS when adding years. Seasons are approximate and the same every year:
wedding seasons (mid-Nov to Feb, mid-Apr to Jun), summer (Mar-Jun: cotton, linen, mulmul),
winter (Nov-Jan: wool, velvet).
"""

from __future__ import annotations

import math
from datetime import date, timedelta
from functools import lru_cache

FESTIVALS: dict[str, list[date]] = {
    "diwali": [date(2023, 11, 12), date(2024, 11, 1), date(2025, 10, 21), date(2026, 11, 8), date(2027, 10, 29), date(2028, 10, 17)],
    "navratri": [date(2023, 10, 15), date(2024, 10, 3), date(2025, 9, 22), date(2026, 10, 11), date(2027, 10, 1), date(2028, 9, 20)],
    "raksha_bandhan": [date(2023, 8, 30), date(2024, 8, 19), date(2025, 8, 9), date(2026, 8, 28), date(2027, 8, 17), date(2028, 8, 5)],
    "holi": [date(2023, 3, 8), date(2024, 3, 25), date(2025, 3, 14), date(2026, 3, 4), date(2027, 3, 22), date(2028, 3, 11)],
    "eid": [date(2023, 4, 22), date(2024, 4, 11), date(2025, 3, 31), date(2026, 3, 21), date(2027, 3, 10), date(2028, 2, 27)],
}
FESTIVAL_LABEL = {"diwali": "Diwali", "navratri": "Navratri", "raksha_bandhan": "Raksha Bandhan", "holi": "Holi", "eid": "Eid"}


def week_start(d: date) -> date:
    return d - timedelta(days=d.weekday())


def weeks_until(festival: str, week: date) -> int | None:
    """Whole weeks from `week` (a Monday) to the festival's week: 0 = festival week, 1 = next week, ...;
    None if none within the next 8 weeks."""
    for f in FESTIVALS[festival]:
        n = (week_start(f) - week).days // 7
        if 0 <= n <= 8:
            return n
    return None


def in_wedding_season(week: date) -> bool:
    m, d = week.month, week.day
    return (m == 11 and d >= 15) or m in (12, 1, 2) or (m == 4 and d >= 15) or m in (5, 6)


def season(week: date) -> str | None:
    if week.month in (3, 4, 5, 6):
        return "summer"
    if week.month in (11, 12, 1):
        return "winter"
    return None


@lru_cache(maxsize=4096)
def features(week: date) -> dict[str, float]:
    """Calendar features of the week starting on `week` (cached: callers must not modify the dict)."""
    woy = week.isocalendar().week
    f: dict[str, float] = {
        "woy_sin": math.sin(2 * math.pi * woy / 52.18),
        "woy_cos": math.cos(2 * math.pi * woy / 52.18),
        "month": float(week.month),
        "wedding": float(in_wedding_season(week)),
        "summer": float(season(week) == "summer"),
        "winter": float(season(week) == "winter"),
    }
    for name in FESTIVALS:
        n = weeks_until(name, week)
        # Fabric is bought ahead of the festival (stitching takes time): 0-3 weeks before matters most.
        f[f"{name}_lead"] = float(n) if n is not None else 9.0
        f[f"{name}_window"] = float(n is not None and n <= 3)
    return f


def reason(week: date) -> str | None:
    """Short explanation for a demand peak in this week, if a festival or season explains it."""
    best = None
    for name in FESTIVALS:
        n = weeks_until(name, week)
        if n is not None and n <= 3 and (best is None or n < best[1]):
            best = (name, n)
    if best:
        return f"{FESTIVAL_LABEL[best[0]]} shopping"
    if in_wedding_season(week):
        return "Wedding season"
    s = season(week)
    return {"summer": "Summer", "winter": "Winter"}.get(s) if s else None
