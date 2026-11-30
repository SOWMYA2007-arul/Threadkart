"""Sourcing suggestions: rule-based classification and a transparent opportunity score.

Every suggestion carries the numbers it is based on (`evidence`). Its sentence is written from a template,
or - if Gemini is configured - by Gemini from those numbers only, and rejected if it mentions any number
that isn't in the evidence (see summarise.py).

Kinds
  SOURCE_NEW        no active listing matches the demand group
  RESTOCK           matching listings exist but most are out of stock
  EXPAND_RANGE      few matching listings and many searches end without a good match (or demand is rising)
  IMPROVE_LISTINGS  enough listings and clicks, but clicks rarely turn into cart adds (price, photos, MOQ?)
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field

WEIGHTS = {"demand": 0.35, "unmet": 0.30, "growth": 0.20, "gap": 0.15}


@dataclass
class ClusterWindow:
    cluster_id: int
    key: str
    label: str
    searchers: int
    searches: int
    zero: int
    unmet: int
    unique_unmet: int
    clicked: int
    carted: int
    purchased: int
    prev_searchers: int = 0
    trend_status: str = "insufficient"
    trend_change: float | None = None
    trend_p: float | None = None
    facets: dict[str, list[tuple[str, int]]] = field(default_factory=dict)

    @property
    def unmet_share(self) -> float:
        return self.unique_unmet / self.searchers if self.searchers else 0.0


@dataclass
class Supply:
    listings: int = 0
    in_stock: int = 0
    low_stock: int = 0
    sellers: int = 0


@dataclass
class Market:
    click_rate: float   # searches with a click / searches
    cart_per_click: float


@dataclass
class Opportunity:
    cluster_id: int
    kind: str
    score: float
    evidence: dict
    summary: str
    summary_source: str = "TEMPLATE"


def classify(c: ClusterWindow, s: Supply, m: Market) -> str | None:
    if s.listings == 0:
        return "SOURCE_NEW"
    if s.in_stock / s.listings <= 0.5:
        return "RESTOCK"
    if s.listings <= 5 and (c.unmet_share >= 0.3 or c.trend_status in ("rising", "new")):
        return "EXPAND_RANGE"
    if s.listings >= 3 and c.clicked >= 10 and m.cart_per_click > 0 and c.carted / c.clicked < 0.5 * m.cart_per_click:
        return "IMPROVE_LISTINGS"
    return None


def growth_signal(c: ClusterWindow) -> float:
    if c.trend_status == "new":
        return 1.0
    if c.trend_status == "rising" and c.trend_p is not None:
        return max(0.5, 1 - c.trend_p * 10)
    if c.trend_change is None:
        return 0.0
    return min(1.0, max(0.0, c.trend_change / 200))


def score(c: ClusterWindow, s: Supply, kind: str, max_searchers: int, m: Market) -> float:
    demand = math.log1p(c.searchers) / math.log1p(max(max_searchers, 1))
    if kind == "IMPROVE_LISTINGS":
        ratio = (c.carted / c.clicked) / m.cart_per_click if c.clicked and m.cart_per_click else 1.0
        unmet = max(0.0, 1 - ratio)
    else:
        unmet = c.unmet_share
    gap = 1 / (1 + s.in_stock)
    v = WEIGHTS["demand"] * demand + WEIGHTS["unmet"] * unmet + WEIGHTS["growth"] * growth_signal(c) + WEIGHTS["gap"] * gap
    return round(min(1.0, v), 4)


def _pct(a: int, b: int) -> int:
    return round(100 * a / b) if b else 0


def evidence(c: ClusterWindow, s: Supply, m: Market, weeks: int) -> dict:
    return {
        "weeks": weeks,
        "searchers": c.searchers,
        "searches": c.searches,
        "unmetSharePct": round(100 * c.unmet_share),
        "zeroSharePct": _pct(c.zero, c.searches),
        "previousSearchers": c.prev_searchers,
        "trend": c.trend_status,
        "changePct": None if c.trend_change is None else round(c.trend_change),
        "trendP": c.trend_p,
        "listings": s.listings,
        "inStock": s.in_stock,
        "lowStock": s.low_stock,
        "sellers": s.sellers,
        "clickRatePct": _pct(c.clicked, c.searches),
        "cartPerClickPct": _pct(c.carted, c.clicked),
        "marketCartPerClickPct": round(100 * m.cart_per_click),
        "purchasedSearches": c.purchased,
        "topColours": [v for v, _ in c.facets.get("colours", [])[:3]],
        "topUses": [v for v, _ in c.facets.get("usage", [])[:3]],
    }


def _words(vals: list[str]) -> str:
    vals = [v.replace("_", " ").lower() for v in vals]
    return vals[0] if len(vals) == 1 else ", ".join(vals[:-1]) + " and " + vals[-1]


def template(kind: str, label: str, e: dict) -> str:
    name = label.replace(" (any fabric)", "").replace(" (any)", "")
    name = name[:1].lower() + name[1:]
    trend = ""
    if e["trend"] == "rising" and e["changePct"] is not None:
        trend = f", up {e['changePct']}% on recent weeks"
    elif e["trend"] == "new":
        trend = ", a new search this period"
    uses = f" Most searches mention {_words(e['topUses'])}." if e["topUses"] else ""
    colours = f" Most asked-for colours: {_words(e['topColours'])}." if e["topColours"] else ""
    who = f"{e['searchers']} shoppers searched for {name} in the last {e['weeks']} weeks{trend}"
    if kind == "SOURCE_NEW":
        return (
            f"{who}. No active listing matches, so they saw no results ({e['zeroSharePct']}% of searches) or only loosely related ones. "
            f"Invite sellers who stock {name}.{uses}{colours}"
        )
    if kind == "RESTOCK":
        return f"{who}. Only {e['inStock']} of {e['listings']} matching listings are in stock. Ask those sellers to restock.{colours}"
    if kind == "EXPAND_RANGE":
        listing = "listing matches" if e["listings"] == 1 else "listings match"
        unmet = f" and {e['unmetSharePct']}% of searchers didn't find a good match" if e["unmetSharePct"] >= 10 else ""
        return f"{who}. Only {e['listings']} {listing}{unmet}. Add more choice before demand outgrows supply.{uses}{colours}"
    return (
        f"{who}. {e['clickRatePct']}% of searches lead to a click, but only {e['cartPerClickPct']}% of clicks lead to an add-to-cart "
        f"(marketplace: {e['marketCartPerClickPct']}%). Review prices, photos and minimum order sizes of these listings."
    )


def build(clusters: list[ClusterWindow], supply: dict[int, Supply], market: Market, weeks: int, limit: int = 25) -> list[Opportunity]:
    if not clusters:
        return []
    top = max(c.searchers for c in clusters)
    out: list[Opportunity] = []
    for c in clusters:
        s = supply.get(c.cluster_id, Supply())
        kind = classify(c, s, market)
        if not kind:
            continue
        e = evidence(c, s, market, weeks)
        out.append(Opportunity(c.cluster_id, kind, score(c, s, kind, top, market), e, template(kind, c.label, e)))
    out.sort(key=lambda o: (-o.score, o.cluster_id))
    return out[:limit]
