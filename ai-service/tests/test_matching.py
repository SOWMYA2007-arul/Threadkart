import numpy as np
import pytest
from fastapi.testclient import TestClient

from core.main import create_app
from matching.harmony import harmony
from matching.profiles import catalogue_profiles
from matching.scoring import Colour, Profile, complements, similar
from matching.service import Matcher

from .conftest import TOKEN

H = {"X-Service-Token": TOKEN}


def prof(pid, usage, pattern="SOLID", colours=(("Navy", "#2E3A87", "BLUE"),), gsm=120, price=200.0, seller="s1", material="COTTON", occasions=("CASUAL",), vec=None, name=None):
    return Profile(pid, name or pid, "cotton", material, pattern, gsm, list(usage), list(occasions), price, "METRE", seller, [Colour(*c) for c in colours], vector=vec)


@pytest.mark.parametrize(
    ("a", "b", "relation"),
    [("#2E3A87", "#E0A526", "complementary"), ("#2E3A87", "#9AA8E0", "tonal"), ("#2E3A87", "#FAFAF7", "neutral"), ("#151515", "#FAFAF7", "neutral-contrast"), ("#F08A24", "#2F7A4B", "clash")],
)
def test_harmony_relations(a, b, relation):
    assert harmony(a, b).relation == relation


def test_complements_need_a_matching_role_and_explain_the_score():
    anchor = prof("kurta", ["KURTA"], pattern="FLORAL", colours=[("Indigo", "#2E3A87", "BLUE")], gsm=110)
    mustard_dupatta = prof("d1", ["DUPATTA"], colours=[("Mustard", "#E0A526", "YELLOW"), ("Orange", "#F08A24", "ORANGE")], gsm=60, seller="s1")
    clashing_dupatta = prof("d2", ["DUPATTA"], pattern="PAISLEY", colours=[("Moss", "#556B2F", "GREEN")], gsm=200, seller="s2", occasions=("FESTIVE",))
    shirt = prof("shirt", ["SHIRT"], colours=[("Mustard", "#E0A526", "YELLOW")])
    out = complements(anchor, [anchor, mustard_dupatta, clashing_dupatta, shirt])
    assert [m.product_id for m in out] == ["d1", "d2"]  # a shirt is not a coordinate for a kurta
    best = out[0].as_dict()
    assert best["role"] == "as a dupatta" and best["colour"] == "Mustard"
    texts = " | ".join(r["text"] for r in best["reasons"])
    assert "Mustard with your Indigo: opposite hues" in texts and "solid that balances the print" in texts
    assert out[0].score > out[1].score
    # every shown reason comes from a component that scored well
    assert best["components"]["colour"] == 1.0 and best["components"]["pattern"] == 1.0
    assert all("Same seller" not in r.text for r in out[1].reasons)
    assert any("Same seller" in r.text for r in out[0].reasons)


def test_shoppers_selected_colour_drives_the_harmony():
    anchor = prof("kurta", ["KURTA"], colours=[("Indigo", "#2E3A87", "BLUE"), ("Ivory", "#F4EFE1", "WHITE")])
    d = prof("d", ["DUPATTA"], colours=[("Mustard", "#E0A526", "YELLOW")])
    as_indigo = complements(anchor, [d], colour=anchor.colours[0])[0]
    as_ivory = complements(anchor, [d], colour=anchor.colours[1])[0]
    assert as_indigo.components["colour"] > as_ivory.components["colour"]
    assert "your Ivory" in as_ivory.reasons[0].text


def test_similar_ranks_alternatives_explains_and_limits_each_seller():
    v = np.eye(4, dtype=np.float32)
    anchor = prof("a", ["KURTA"], vec=v[0], price=300)
    twins = [prof(f"t{i}", ["KURTA"], vec=(v[0] + 0.05 * v[1]) / np.linalg.norm(v[0] + 0.05 * v[1]), price=240, seller="same") for i in range(3)]
    other = prof("o", ["CURTAIN"], material="POLYESTER", pattern="GEOMETRIC", colours=[("Red", "#B0182B", "RED")], vec=v[2], gsm=300, seller="x")
    out = similar(anchor, [anchor, *twins, other], k=5, per_seller=2)
    ids = [m.product_id for m in out]
    assert ids[:2] == ["t0", "t1"] and "t2" not in ids and ids[-1] == "o"
    texts = [r["text"] for r in out[0].as_dict()["reasons"]]
    assert "Also cotton, solid" in texts and "₹60 cheaper per metre" in " ".join(r.text for r in out[0].reasons)


def test_seed_catalogue_matches_are_sensible():
    profiles, _ = catalogue_profiles(with_vectors=False)
    pool = list(profiles.values())
    sarees = [p for p in pool if p.usage == ["SAREE"]]
    for anchor in sarees[:3]:
        for m in complements(anchor, pool, 5):
            assert set(profiles[m.product_id].usage) & {"SAREE_BLOUSE", "BLOUSE", "LINING"}


class FakeStore:
    def __init__(self, profiles):
        self.p = profiles

    def all(self):
        return self.p

    def invalidate(self):
        pass


def test_matching_api(deps):
    anchor = prof("11111111-1111-1111-1111-111111111111", ["KURTA"], pattern="FLORAL")
    d = prof("22222222-2222-2222-2222-222222222222", ["DUPATTA"], colours=[("Mustard", "#E0A526", "YELLOW")], gsm=60)
    deps.matcher = Matcher(FakeStore({anchor.id: anchor, d.id: d}))
    with TestClient(create_app(deps, start_indexer=False)) as c:
        r = c.post("/v1/matching/complements", headers=H, json={"productId": anchor.id, "colourHex": "#2E3A87"}).json()
        assert r["results"][0]["productId"] == d.id and r["anchorColour"] == "Navy"
        assert c.post("/v1/matching/similar", headers=H, json={"productId": "33333333-3333-3333-3333-333333333333"}).status_code == 404
        assert c.post("/v1/matching/similar", headers=H, json={"productId": "../../etc"}).status_code == 422
        assert c.post("/v1/matching/similar", json={"productId": anchor.id}).status_code == 401
