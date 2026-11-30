"""Small, dependency-free statistics for trend detection."""

from __future__ import annotations

import math
from dataclasses import dataclass


def binom_sf(k: int, n: int, p: float) -> float:
    """P(X >= k) for X ~ Binomial(n, p), computed in log space (exact for the sizes used here)."""
    if k <= 0:
        return 1.0
    if k > n:
        return 0.0
    logp, logq = math.log(p), math.log1p(-p)
    terms = [math.lgamma(n + 1) - math.lgamma(i + 1) - math.lgamma(n - i + 1) + i * logp + (n - i) * logq for i in range(k, n + 1)]
    m = max(terms)
    return min(1.0, math.exp(m) * sum(math.exp(t - m) for t in terms))


@dataclass(frozen=True)
class Trend:
    current: int
    baseline: float            # average per period over the baseline window
    change_pct: float | None   # None when there is no baseline
    p_value: float | None      # one-sided: current period higher than the baseline rate
    status: str                # "rising" | "new" | "falling" | "steady" | "insufficient"


def trend(current: int, previous: list[int], min_count: int, alpha: float = 0.05, min_change: float = 25.0) -> Trend:
    """Compare this period's count with the previous `len(previous)` periods.

    Under "no change", each of the c + sum(previous) counts is equally likely to fall in any of the m + 1
    periods, so the current count ~ Binomial(c + S, 1 / (m + 1)) (conditional test for equal Poisson rates).
    Counts of distinct searchers are only approximately Poisson, so p-values are a guide, not a guarantee.
    """
    m = len(previous)
    s = sum(previous)
    if current < min_count and s < min_count * max(m, 1):
        return Trend(current, s / m if m else 0.0, None, None, "insufficient")
    if m == 0 or s == 0:
        return Trend(current, 0.0, None, None, "new" if current >= min_count else "insufficient")
    base = s / m
    change = (current - base) / base * 100
    p_up = binom_sf(current, current + s, 1 / (m + 1))
    p_down = 1 - binom_sf(current + 1, current + s, 1 / (m + 1))
    if current >= min_count and p_up < alpha and change >= min_change:
        status = "rising"
    elif p_down < alpha and change <= -min_change:
        status = "falling"
    else:
        status = "steady"
    return Trend(current, base, round(change, 1), round(p_up, 6), status)


def wilson(k: int, n: int, z: float = 1.96) -> tuple[float, float]:
    if n == 0:
        return 0.0, 0.0
    p = k / n
    d = 1 + z * z / n
    c = (p + z * z / (2 * n)) / d
    h = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d
    return max(0.0, c - h), min(1.0, c + h)
