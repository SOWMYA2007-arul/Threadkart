"""Demand intelligence: parsing, grouping, statistics, opportunities and grounded summaries (no database)."""

import json
import math
import random

import pytest

from demand_intelligence.grouping import CharNgramEmbedder, bcubed, group_exact, group_hybrid
from demand_intelligence.opportunities import ClusterWindow, Market, Supply, build, classify, template
from demand_intelligence.parse import correct, label_for, parse_filters, parse_query
from demand_intelligence.stats import binom_sf, trend, wilson
from demand_intelligence.summarise import Summariser, grounded
from demand_intelligence.supply import ProductTokens, matches, supply_for
from shopping_assistant.llm import LLMUnavailable


# ------------------------------------------------------------------ parsing
@pytest.mark.parametrize(
    ("query", "key"),
    [
        ("floral cotton fabric", "m:COTTON|p:FLORAL"),
        ("cotton flower print", "m:COTTON|p:FLORAL"),
        ("phool print suti kapda", "m:COTTON|p:FLORAL"),  # Hinglish
        ("florel cotton", "m:COTTON|p:FLORAL"),  # typo
        ("blue floral cotton for kurti", "m:COTTON|p:FLORAL"),  # colour and garment are facets
        ("organic cotton", "m:COTTON|x:organic"),  # property keeps the fibre
        ("chanderi silk", "n:chanderi"),  # craft absorbs the fibre
        ("chanderi cotton", "n:chanderi"),
        ("ajrakh block print", "n:ajrakh"),  # implied pattern not repeated
        ("varanasi silk saree", "n:banarasi"),  # spelling/place variant
        ("block printed cotton", "m:COTTON|p:ETHNIC"),  # "block" is not a typo of "black"
        ("black out curtain cloth", "x:blackout"),
        ("bamboo fabric for towels", "r:bamboo"),  # unknown word kept, garment dropped
        ("linen cotton blend", "m:COTTON|m:LINEN"),
        ("kurti fabric", "u:KURTA"),  # garment-only fallback
        ("maroon cloth", "c:RED"),  # colour-only fallback
        ("fabric", ""),
    ],
)
def test_parse_keys(query, key):
    assert parse_query(query).key == key


def test_parse_keeps_facets_and_labels():
    p = parse_query("maroon velvet for blouse")
    assert p.key == "n:velvet" and p.colours == ("RED",) and p.usage == ("BLOUSE",)
    assert label_for(parse_query("floral cotton")) == "Floral cotton"
    assert label_for(parse_query("cotton linen")) == "Cotton linen blend"
    assert label_for(parse_query("kurti fabric")) == "Kurta fabric (any)"
    assert parse_query("ajrakh print").attributes["patterns"] == ["ETHNIC"]  # implied pattern counts in statistics


def test_typo_correction_is_conservative():
    assert correct("cottn") == "cotton"
    assert correct("georgete") == "georgette"
    assert correct("tencel") == "tencel"  # unknown word is not forced onto a known one
    assert correct("bag") == "bag"  # short words untouched


def test_parse_assistant_filters():
    assert parse_filters({"materials": ["SILK"], "keywords": ["banarasi"]}).key == "n:banarasi"
    assert parse_filters({"materials": ["COTTON"], "keywords": ["organic"]}).key == "m:COTTON|x:organic"
    assert parse_filters({"keywords": ["bamboo"]}).key == "r:bamboo"
    assert parse_filters({"usage": ["KURTA"], "colours": ["RED"]}).key == "u:KURTA"


# ------------------------------------------------------------------ grouping
def test_hybrid_merges_spelling_variants_but_never_across_fibres():
    qs = [("bamboo fabric", 9.0), ("bambo fabric", 2.0), ("cotton fabric", 8.0), ("silk fabric", 7.0), ("cotton bambo", 1.0)]
    g = group_hybrid(qs, CharNgramEmbedder(), 0.55)
    assert g.assignment["bambo fabric"] == g.assignment["bamboo fabric"] == "r:bamboo"
    assert g.assignment["cotton fabric"] != g.assignment["silk fabric"]
    assert g.assignment["cotton bambo"] != "r:bamboo"  # cotton blend is a different product
    assert g.redirect == {"r:bambo": "r:bamboo"}


def test_bcubed():
    gold = {"a": "x", "b": "x", "c": "y"}
    assert bcubed({"a": "1", "b": "1", "c": "2"}, gold) == (1.0, 1.0, 1.0)
    p, r, _ = bcubed({"a": "1", "b": "2", "c": "3"}, gold)
    assert p == 1.0 and r == pytest.approx(2 / 3)
    assert group_exact([("a", 1)]).assignment == {"a": "a"}


def test_hybrid_beats_exact_on_dev_split():
    rows = [json.loads(line) for line in open("demand_intelligence/eval/queries.jsonl", encoding="utf-8")]
    dev = [r for r in rows if r["split"] == "DEV"]
    gold = {r["q"]: r["gold"] for r in dev}
    qs = [(r["q"], 1.0) for r in dev]
    f_exact = bcubed(group_exact(qs).assignment, gold)[2]
    f_hybrid = bcubed(group_hybrid(qs, CharNgramEmbedder()).assignment, gold)[2]
    assert f_hybrid > 0.9 > f_exact


# ------------------------------------------------------------------ statistics
def test_binom_sf_matches_brute_force():
    for n, k, p in [(10, 7, 0.5), (30, 20, 0.2), (5, 0, 0.3), (5, 6, 0.3)]:
        brute = sum(math.comb(n, i) * p**i * (1 - p) ** (n - i) for i in range(k, n + 1)) if k <= n else 0.0
        assert binom_sf(k, n, p) == pytest.approx(min(1.0, brute), abs=1e-12)


def test_trend_status():
    assert trend(40, [20, 18, 22, 20], 5).status == "rising"
    assert trend(21, [20, 18, 22, 20], 5).status == "steady"
    assert trend(5, [20, 18, 22, 20], 5).status == "falling"
    assert trend(8, [0, 0], 5).status == "new"
    assert trend(2, [1, 0], 5).status == "insufficient"


def test_trend_false_positive_rate_is_controlled():
    """Steady Poisson demand should rarely be called 'rising' (one-sided alpha 0.05, plus a +25% floor)."""
    rng = random.Random(7)

    def poisson(lam):
        k, p, lim = 0, 1.0, math.exp(-lam)
        while True:
            p *= rng.random()
            if p < lim:
                return k
            k += 1

    flagged = sum(trend(poisson(20), [poisson(20) for _ in range(4)], 5).status == "rising" for _ in range(2000))
    assert flagged / 2000 < 0.05


def test_wilson():
    lo, hi = wilson(19, 24)
    assert 0.5 < lo < 0.79 < hi < 1


# ------------------------------------------------------------------ opportunities
def cw(**kw) -> ClusterWindow:
    base = dict(cluster_id=1, key="r:bamboo", label="Bamboo", searchers=40, searches=60, zero=10, unmet=30, unique_unmet=20,
                clicked=20, carted=2, purchased=1, prev_searchers=20, trend_status="rising", trend_change=100.0, trend_p=0.001)
    base.update(kw)
    return ClusterWindow(**base)


MARKET = Market(click_rate=0.4, cart_per_click=0.16)


def test_classify():
    assert classify(cw(), Supply(), MARKET) == "SOURCE_NEW"
    assert classify(cw(), Supply(listings=4, in_stock=1), MARKET) == "RESTOCK"
    assert classify(cw(), Supply(listings=3, in_stock=3), MARKET) == "EXPAND_RANGE"
    assert classify(cw(trend_status="steady", unique_unmet=2, clicked=30, carted=1), Supply(listings=10, in_stock=10), MARKET) == "IMPROVE_LISTINGS"
    assert classify(cw(trend_status="steady", unique_unmet=2, clicked=30, carted=8), Supply(listings=10, in_stock=10), MARKET) is None


def test_build_ranks_and_explains():
    a = cw(cluster_id=1)
    b = cw(cluster_id=2, key="m:SILK", label="Silk", searchers=10, unique_unmet=1, trend_status="steady", trend_change=0.0, trend_p=0.5)
    opps = build([a, b], {1: Supply(), 2: Supply(listings=2, in_stock=2)}, MARKET, 4)
    assert [o.cluster_id for o in opps] == [1]  # silk: few listings but nothing unmet or rising
    o = opps[0]
    assert o.kind == "SOURCE_NEW" and 0 < o.score <= 1
    assert o.evidence["searchers"] == 40 and o.evidence["listings"] == 0
    assert "40 shoppers searched for bamboo" in o.summary and "No active listing matches" in o.summary


def test_template_omits_negligible_unmet_share():
    e = {"weeks": 4, "searchers": 30, "trend": "rising", "changePct": 40, "topUses": [], "topColours": [], "unmetSharePct": 3, "listings": 2}
    assert "didn't find" not in template("EXPAND_RANGE", "Cotton linen blend", e)


# ------------------------------------------------------------------ grounded summaries
def test_grounding_rejects_invented_numbers():
    e = {"searchers": 40, "unmetSharePct": 53, "listings": 0, "changePct": 69, "weeks": 4}
    assert grounded("40 shoppers looked for bamboo in 4 weeks; 53% found no match.", e)
    assert not grounded("40 shoppers looked for bamboo; 75% found no match.", e)  # invented percentage
    assert not grounded("Stock bamboo at ₹250/m.", e)  # prices are never in evidence
    assert not grounded("See https://example.com", e)


class FakeLLM:
    model = "fake"

    def __init__(self, texts):
        self.texts = list(texts)
        self.calls = 0

    def generate_json(self, *a, **kw):
        self.calls += 1
        t = self.texts.pop(0)
        if isinstance(t, Exception):
            raise t
        return json.dumps({"text": t})


def test_summariser_uses_llm_only_when_grounded():
    opps = build([cw(cluster_id=1), cw(cluster_id=2, label="Tencel", key="r:tencel")], {1: Supply(), 2: Supply()}, MARKET, 4)
    templates = [o.summary for o in opps]
    s = Summariser(FakeLLM(["Bamboo: 40 people searched in 4 weeks with no listing. Find sellers.", "Tencel demand rose 900%."]))
    s.apply(opps, {1: "Bamboo", 2: "Tencel"})
    assert opps[0].summary_source == "LLM" and opps[0].summary.startswith("Bamboo: 40")
    assert opps[1].summary_source == "TEMPLATE" and opps[1].summary == templates[1] and s.rejected == 1


def test_summariser_keeps_templates_when_llm_unavailable():
    opps = build([cw()], {1: Supply()}, MARKET, 4)
    llm = FakeLLM([LLMUnavailable("quota")])
    Summariser(llm).apply(opps, {1: "Bamboo"})
    assert opps[0].summary_source == "TEMPLATE" and llm.calls == 1


# ------------------------------------------------------------------ supply
def test_supply_matching():
    p = ProductTokens("p1", "s1", frozenset({"chanderi"}), frozenset({"SILK"}), frozenset({"FLORAL", "PRINTED"}), frozenset({"chanderi", "silk", "organic"}),
                      frozenset({"KURTA"}), frozenset({"PINK"}), 10.0, False)
    q = ProductTokens("p2", "s2", frozenset(), frozenset({"COTTON"}), frozenset({"SOLID"}), frozenset({"cotton"}), frozenset(), frozenset({"WHITE"}), 0.0, False)
    assert matches("n:chanderi", p) and matches("n:chanderi|p:FLORAL", p) and matches("u:KURTA", p) and matches("c:PINK", p)
    assert not matches("m:COTTON|p:FLORAL", p) and not matches("r:bamboo", p) and not matches("", p)
    s = supply_for({1: "m:COTTON", 2: "n:chanderi", 3: "r:bamboo"}, [p, q])
    assert (s[1].listings, s[1].in_stock) == (1, 0)
    assert (s[2].listings, s[2].in_stock, s[2].sellers) == (1, 1, 1)
    assert s[3].listings == 0
