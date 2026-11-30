import numpy as np

from shopping_assistant.basic import basic_answer, describe
from shopping_assistant.grounding import check, is_safe
from shopping_assistant.kb import KnowledgeBase
from shopping_assistant.schema import POLICY, Answer, AnswerRequest, Filters, ProductFact, Understanding
from shopping_assistant.semantic import ProductText, ProductTextIndex
from shopping_assistant.service import redact


def product(ref="P1", price=240.0, **kw) -> ProductFact:
    return ProductFact(ref=ref, name=f"Indigo Dabu Cotton {ref}", material="COTTON", pattern="ETHNIC", priceFrom=price, priceUnit="METRE", inStock=True, seller="Rao Weaves", **kw)


def req(intent="search", products=None, **f) -> AnswerRequest:
    return AnswerRequest(message="cotton for kurta", understanding=Understanding(intent=intent, filters=Filters(**f)), products=products or [], total=len(products or []))


def test_guides_fill_policy_numbers_from_code():
    kb = KnowledgeBase()
    g = {x.slug: x for x in kb.guides}["shipping-returns"]
    assert f"₹{POLICY['freeShippingThreshold']}" in g.text and f"{POLICY['returnWindowDays']} days" in g.text
    assert "{" not in g.text
    assert kb.search("what is your return policy")[0][0].slug == "shipping-returns"
    assert kb.search("difference between mulmul and cambric")[0][0].slug == "cotton-types"


def test_grounding_removes_unknown_citations_links_and_flags_invented_prices():
    r = req(products=[product("P1", 240), product("P2", 310)], priceMax=320)
    ans, v = check(Answer(text="Try [P1] at ₹240/m or [P2] from ₹310. Also [P7]! See www.evil.example or call 9876543210.", recommended=["P2", "P9", "P1"]), r, set())
    assert "[P7]" not in ans.text and "evil" not in ans.text and "9876543210" not in ans.text
    assert ans.recommended == ["P2", "P1"]
    assert is_safe(v)
    _, v2 = check(Answer(text="[P1] is just ₹199 today!"), r, set())
    assert not is_safe(v2)
    _, v3 = check(Answer(text=f"Shipping is free above ₹{POLICY['freeShippingThreshold']} and your budget ₹320 works."), r, set())
    assert is_safe(v3)


def test_basic_answers_only_use_supplied_facts():
    a = basic_answer(req(products=[product("P1", 240), product("P2", 180)], materials=["COTTON"], usage=["KURTA"], priceMax=300), [])
    assert "[P1]" in a.text and "₹240" in a.text and a.recommended == ["P1", "P2"]
    none = basic_answer(req(products=[], colours=["RED"], materials=["SILK"]), [])
    assert "couldn't find red silk" in none.text
    kb = KnowledgeBase()
    g = kb.search("what is gsm")[0][0]
    k = basic_answer(req(intent="knowledge"), [("K1", g)])
    assert "[K1]" in k.text and g.title in k.text
    assert "only help with fabrics" in basic_answer(req(intent="off_topic"), []).text
    assert describe(Filters(colours=["BLUE"], materials=["LINEN"], usage=["SHIRT"], priceMax=500)) == "blue linen for shirt under ₹500"


def test_redact_personal_data():
    t = redact("I'm asha@example.com, call +91 98765 43210, PIN 395003, order 1234567")
    assert "asha@" not in t and "98765" not in t and "395003" not in t and "[email]" in t and "[phone]" in t


class HashingEmbedder:
    """Test double: bag-of-words hashed into 384 dims (deterministic, no model download)."""

    name = "test-hash"

    def embed(self, texts):
        out = np.zeros((len(texts), 384), dtype=np.float32)
        for i, t in enumerate(texts):
            for w in t.lower().split():
                out[i, hash(w.strip(".,")) % 384] += 1
        return out / np.maximum(np.linalg.norm(out, axis=1, keepdims=True), 1e-9)


def test_text_index_embeds_only_changed_products_and_prunes_deleted():
    items = [ProductText("a", "breathable summer cotton mulmul"), ProductText("b", "heavy wool suiting for winter")]
    idx = ProductTextIndex(HashingEmbedder(), lambda: list(items), None, "memory")
    assert idx.sync() == 2 and idx.sync() == 0
    items[1] = ProductText("b", "heavy wool tweed suiting for winter")
    assert idx.sync() == 1
    assert idx.search("summer cotton", 2)[0][0] == "a"
    items.pop(0)
    idx.sync()
    assert idx.count() == 1
