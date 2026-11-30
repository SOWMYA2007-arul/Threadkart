"""Text-to-image search (Option 2A): query cleaning, prompt ensembling, the endpoint, and the text towers.

No model weights are downloaded and no database is used: the encoders are replaced by small fakes that
map text onto vectors of the in-memory test catalogue. The real OpenCLIP/FashionCLIP text towers are
exercised by the Docker-image test run (tests marked torch are skipped where torch isn't installed).
"""

from __future__ import annotations

import contextlib
from types import SimpleNamespace

import numpy as np
import pytest

from image_search import text_query as tq
from image_search.text_query import LazyTextEncoder, build_text_encoder, clean_query, prompts, query_vector

from .conftest import TOKEN

H = {"X-Service-Token": TOKEN}


# ------------------------------------------------------------------ query handling


def test_clean_query_collapses_whitespace_strips_control_chars_and_caps_length():
    assert clean_query("  pink\tdress \n with\x00flowers ") == "pink dress with flowers"
    assert clean_query("") == "" and clean_query("   ") == ""
    assert len(clean_query("a" * 1000)) == tq.MAX_QUERY_CHARS


def test_prompts_wrap_the_query_in_every_template():
    assert prompts("red saree") == ["a photo of red saree.", "a product photo of red saree.", "red saree"]


class VecEncoder:
    """Fake text tower: returns preset vectors (one per prompt) and records what it was asked."""

    def __init__(self, vecs, model_name="m"):
        self.vecs, self.model_name, self.seen = np.asarray(vecs, dtype=np.float32), model_name, []

    def encode(self, texts):
        self.seen.append(list(texts))
        return self.vecs[: len(texts)]


def test_query_vector_is_the_normalised_mean_of_normalised_template_vectors():
    enc = VecEncoder([[2.0, 0, 0], [0, 5.0, 0], [0, 0, 0.5]])
    v = query_vector(enc, "x")
    assert enc.seen == [prompts("x")]
    np.testing.assert_allclose(v, np.ones(3) / np.sqrt(3), rtol=1e-6)  # each template counts equally
    assert v.dtype == np.float32 and abs(np.linalg.norm(v) - 1) < 1e-6


# ------------------------------------------------------------------ encoder selection


def test_fabric_descriptor_has_no_text_side():
    enc, reason = build_text_encoder(SimpleNamespace(kind="fabric", name="fabric-descriptor-v1"), SimpleNamespace())
    assert enc is None and "needs a CLIP model" in reason


def test_text_encoder_load_failure_is_reported_not_raised(monkeypatch):
    def boom(*a, **k):
        raise ImportError("open_clip missing")

    monkeypatch.setattr(tq, "OpenClipText", boom)
    lazy = LazyTextEncoder(SimpleNamespace(kind="clip", name="clip-vit-b-32-laion2b"), SimpleNamespace(image_embed_model="ViT-B-32/x"))
    assert lazy.get() is None and "ImportError" in lazy.reason
    assert lazy.get() is None  # remembered, not retried on every request


def test_encoder_for_a_different_model_is_refused(monkeypatch):
    monkeypatch.setattr(tq, "OpenClipText", lambda emb, spec: VecEncoder([[1.0]], model_name="other-model"))
    lazy = LazyTextEncoder(SimpleNamespace(kind="clip", name="clip-vit-b-32-laion2b"), SimpleNamespace(image_embed_model="ViT-B-32/x"))
    assert lazy.get() is None and "disagree" in lazy.reason


class FakeTensor:
    def __init__(self, a):
        self.a = np.asarray(a, dtype=np.float32)

    def float(self):
        return self

    def cpu(self):
        return self

    def numpy(self):
        return self.a


def test_fashion_clip_text_uses_text_model_pooled_output_and_projection():
    calls = {}

    def tokenizer(texts, **kw):
        calls["tok"] = (list(texts), kw)
        return {"input_ids": "ids", "attention_mask": "mask"}

    def text_model(input_ids, attention_mask):
        calls["model"] = (input_ids, attention_mask)
        return SimpleNamespace(pooler_output="pooled")

    def text_projection(pooled):
        calls["proj"] = pooled
        return FakeTensor([[3.0, 4.0]])

    emb = SimpleNamespace(
        model=SimpleNamespace(text_model=text_model, text_projection=text_projection),
        _torch=SimpleNamespace(inference_mode=contextlib.nullcontext),
        name="fashion-clip-v1",
    )
    out = tq.FashionClipText(emb, tokenizer=tokenizer).encode(["a", "b"])
    assert calls["tok"] == (["a", "b"], {"padding": True, "truncation": True, "max_length": 77, "return_tensors": "pt"})
    assert calls["model"] == ("ids", "mask") and calls["proj"] == "pooled"
    np.testing.assert_array_equal(out, [[3.0, 4.0]])


# ------------------------------------------------------------------ the endpoint


class FixedLazy:
    """Stands in for LazyTextEncoder on app.state."""

    def __init__(self, encoder, reason=None):
        self.encoder, self.reason, self._done = encoder, reason, True

    def get(self):
        return self.encoder


def test_text_search_needs_a_clip_model(client):
    r = client.post("/v1/text-search", headers=H, json={"q": "red saree"})
    assert r.status_code == 503 and "needs a CLIP model" in r.json()["detail"]
    s = client.get("/v1/text-search/status", headers=H).json()
    assert s["kind"] == "fabric" and s["loaded"] is False


def test_text_search_returns_products_whose_images_match_the_text_vector(client, deps):
    # The fake text tower maps every prompt onto the stored vector of img-10 (product prod-5), so the
    # endpoint must return prod-5 first: it searches the IMAGE embeddings with the TEXT vector.
    target = deps.index._mat[deps.index._ids.index("img-10")]
    client.app.state.text_encoder = FixedLazy(VecEncoder([target] * 3, model_name=deps.embedder.name))
    r = client.post("/v1/text-search", headers=H, json={"q": "  printed   cotton ", "limit": 5})
    assert r.status_code == 200
    body = r.json()
    assert body["model"] == deps.embedder.name
    assert body["understood"]["colours"] == [] and body["understood"]["fabric"] is False
    ids = [x["productId"] for x in body["results"]]
    assert ids[0] == "prod-5" and len(ids) == 5 == len(set(ids))  # one row per product, limit respected
    scores = [x["score"] for x in body["results"]]
    assert scores == sorted(scores, reverse=True)


def test_text_search_reports_what_the_words_ask_for(client, deps):
    client.app.state.text_encoder = FixedLazy(VecEncoder([deps.index._mat[0]] * 3, model_name=deps.embedder.name))
    u = client.post("/v1/text-search", headers=H, json={"q": "green kurti with checks"}).json()["understood"]
    assert (u["colours"], u["patterns"], u["garments"], u["fabric"]) == (["GREEN"], ["CHECKS"], ["KURTA"], False)


def test_text_search_validates_input(client, deps):
    client.app.state.text_encoder = FixedLazy(VecEncoder([[1.0] * 512] * 3, model_name=deps.embedder.name))
    assert client.post("/v1/text-search", headers=H, json={"q": "   "}).status_code == 400
    assert client.post("/v1/text-search", headers=H, json={"q": ""}).status_code == 422
    assert client.post("/v1/text-search", headers=H, json={"q": "x", "limit": 61}).status_code == 422
    assert client.post("/v1/text-search", headers=H, json={"q": "x" * 501}).status_code == 422


def test_text_search_writes_nothing(client, deps):
    before = (list(deps.index._ids), deps.index._mat.copy())
    target = deps.index._mat[0]
    client.app.state.text_encoder = FixedLazy(VecEncoder([target] * 3, model_name=deps.embedder.name))
    assert client.post("/v1/text-search", headers=H, json={"q": "anything"}).status_code == 200
    assert deps.index._ids == before[0]
    np.testing.assert_array_equal(deps.index._mat, before[1])


# ------------------------------------------------------------------ real towers (Docker image only)


@pytest.mark.skipif(not __import__("importlib").util.find_spec("open_clip"), reason="open_clip not installed")
def test_openclip_tokenizer_is_bundled_and_works_offline():
    import open_clip

    tok = open_clip.get_tokenizer("ViT-B-32")
    assert tuple(tok(prompts("red saree")).shape) == (3, 77)
