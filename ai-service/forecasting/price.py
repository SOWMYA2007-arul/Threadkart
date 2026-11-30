"""Market price trends per fibre: a weekly price index per metre, and its trend.

Each listing sold per metre counts once per week (its average selling price that week), so one big
seller can't move the index by volume. A week is published only when at least MIN_SELLERS different
sellers sold that fibre, so no single competitor's prices can be read off the chart.

Trend: Theil-Sen slope (robust to promotions and outliers) of log median price over the last 26 weeks.
The projection extends that slope; its range combines the slope's 80% confidence interval with the
spread of weekly deviations. It describes where prices have been heading, not a prediction of what
any seller will charge.
"""

from __future__ import annotations

from collections import defaultdict
from datetime import date, timedelta

import numpy as np
from scipy.stats import theilslopes

from .data import Series

MIN_SELLERS = 3


def weekly_index(series: list[Series], weeks: int = 52) -> dict[str, list[dict]]:
    """Matched-listing price index per fibre, in rupees per metre.

    Each listing's weekly price is divided by its own median over the window; the index is the median of
    those ratios across listings selling that week. Comparing every listing with itself removes the
    "different listings sold this week" mix effect that a plain median of prices suffers from. The
    index is shown at the level of today's median listing price, so its scale is in rupees per metre.
    """
    by: dict[tuple[str, date], list[tuple[float, float, str]]] = defaultdict(list)
    level: dict[str, list[float]] = defaultdict(list)
    for s in series:
        if s.profile.unit != "METRE":
            continue
        q, p = s.qty[-weeks:], s.price[-weeks:]
        sold = (q > 0) & ~np.isnan(p)
        if sold.sum() < 4:
            continue
        own = float(np.median(p[sold]))
        level[s.profile.material].append(s.profile.price)
        for w, ok, pr in zip(s.weeks[-weeks:], sold, p, strict=True):
            if ok:
                by[(s.profile.material, w)].append((float(pr) / own, float(pr), s.profile.seller_id))
    raw: dict[str, list[tuple[date, float, float, float, int, int]]] = defaultdict(list)
    for (mat, w), vals in by.items():
        sellers = len({sid for *_, sid in vals})
        if sellers < MIN_SELLERS:
            continue
        rel = np.array([r for r, _, _ in vals])
        raw[mat].append((w, float(np.median(rel)), float(np.percentile(rel, 25)), float(np.percentile(rel, 75)), len(rel), sellers))
    out: dict[str, list[dict]] = {}
    for mat, pts in raw.items():
        pts.sort()
        scale = float(np.median(level[mat])) / pts[-1][1] if pts else 1.0  # last week's index = today's median list price
        out[mat] = [{"week": w.isoformat(), "median": round(m * scale, 2), "p25": round(a * scale, 2), "p75": round(b * scale, 2),
                     "listings": n, "sellers": k} for w, m, a, b, n, k in pts]
    return out


def trend(points: list[dict], horizon: int, last_week: date, window: int = 26) -> dict | None:
    pts = points[-window:]
    if len(pts) < 12:
        return None
    x = np.array([(date.fromisoformat(p["week"]) - last_week).days / 7 for p in pts])
    y = np.log(np.array([p["median"] for p in pts]))
    slope, icpt, lo, hi = theilslopes(y, x, alpha=0.8)
    resid = y - (icpt + slope * x)
    r10, r90 = np.percentile(resid, [10, 90])
    base = icpt + slope * x[-1]
    proj = []
    for k in range(1, horizon + 1):
        proj.append({
            "week": (last_week + timedelta(weeks=k)).isoformat(),
            "median": round(float(np.exp(base + slope * k)), 2),
            "lower": round(float(np.exp(base + min(lo, slope) * k + min(r10, 0))), 2),
            "upper": round(float(np.exp(base + max(hi, slope) * k + max(r90, 0))), 2),
        })
    return {
        "changePerYearPct": round(float((np.exp(slope * 52) - 1) * 100), 1),
        "changePerYearRangePct": [round(float((np.exp(lo * 52) - 1) * 100), 1), round(float((np.exp(hi * 52) - 1) * 100), 1)],
        "weeksUsed": len(pts),
        "projection": proj,
    }
