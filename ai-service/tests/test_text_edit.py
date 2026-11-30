"""Photo + text search (Option 2B): parsing the shopper's words, composing the query vector, the endpoint.

No model weights: the text tower is a fake that returns preset vectors, and the image model is the
fabric descriptor from conftest (no text side of its own).
"""

from __future__ import annotations

import numpy as np
import pytest

from image_search.text_edit import compose_query, parse_edit

from .conftest import TOKEN, jpeg

H = {"X-Service-Token": TOKEN}


# ------------------------------------------------------------------ parsing


@pytest.mark.parametrize(
    ("text", "colours", "patterns", "ex_colours", "ex_patterns", "embed"),
    [
        ("in blue", ["BLUE"], [], [], [], "in blue"),
        ("same dress in navy blue", ["BLUE"], [], [], [], "same dress in navy blue"),
        ("maroon with checks", ["RED"], ["CHECKS"], [], [], "maroon with checks"),
        ("gingham", [], ["CHECKS"], [], [], "gingham"),
        ("not black", [], [], ["BLACK"], [], ""),
        ("green but not floral", ["GREEN"], [], [], ["FLORAL"], "green"),
        ("without stripes, in mustard", ["YELLOW"], [], [], ["STRIPES"], "in mustard"),
        ("sleeveless", [], [], [], [], "sleeveless"),
        ("in teal", ["GREEN", "BLUE"], [], [], [], "in teal"),  # in-between shades match both families
        ("wine or coral", ["RED", "PURPLE", "ORANGE", "PINK"], [], [], [], "wine or coral"),
        ("", [], [], [], [], ""),
    ],
)
def test_parse_edit(text, colours, patterns, ex_colours, ex_patterns, embed):
    e = parse_edit(text)
    assert (e.colours, e.patterns, e.exclude_colours, e.exclude_patterns, e.embed_text) == (colours, patterns, ex_colours, ex_patterns, embed)


def test_parse_edit_reports_camel_case_for_the_api():
    assert parse_edit("red, not polka dots").as_dict() == {
        "colours": ["RED"],
        "patterns": [],
        "excludeColours": [],
        "excludePatterns": ["POLKA"],
        "garments": [],
        "fabric": False,
    }


@pytest.mark.parametrize(
    ("text", "garments", "fabric"),
    [
        ("green kurti", ["KURTA"], False),
        ("black dress", ["DRESS"], False),
        ("yellow cotton nighty", ["NIGHTWEAR"], False),
        ("red saree with gold border", ["SAREE"], False),
        ("chaniya choli", ["LEHENGA"], False),
        ("dress material", ["SALWAR_SUIT"], False),  # its own category, not a dress and not "fabric"
        ("blue floral fabric", [], True),
        ("cotton for kurti", [], True),  # cloth to make a kurti: a fabric request
        ("kurta fabric", [], True),
        ("banarasi silk", [], False),
    ],
)
def test_parse_edit_finds_the_kind_of_garment_or_a_fabric_request(text, garments, fabric):
    e = parse_edit(text)
    assert (e.garments, e.fabric) == (garments, fabric)


# ------------------------------------------------------------------ composing


def test_compose_query_is_the_normalised_weighted_sum():
    img, txt = np.array([1.0, 0, 0], dtype=np.float32), np.array([0, 1.0, 0], dtype=np.float32)
    np.testing.assert_allclose(compose_query(img, txt, 1.0), [2**-0.5, 2**-0.5, 0], rtol=1e-6)
    np.testing.assert_allclose(compose_query(img, txt, 2.0), np.array([1, 2, 0]) / np.sqrt(5), rtol=1e-6)
    assert compose_query(img, txt, 0.0) is img  # weight 0: the photo alone


# ------------------------------------------------------------------ the endpoint


class VecEncoder:
    def __init__(self, vec, model_name):
        self.vec, self.model_name, self.seen = np.asarray(vec, dtype=np.float32), model_name, []

    def encode(self, texts):
        self.seen.append(list(texts))
        return np.stack([self.vec] * len(texts))


class FixedLazy:
    def __init__(self, encoder):
        self.encoder, self.reason, self._done = encoder, None, True

    def get(self):
        return self.encoder


def _photo(seed_files, i):
    from PIL import Image

    return jpeg(Image.open(seed_files[i]).convert("RGB"))


def _search(client, photo, **form):
    return client.post("/v1/image-search", headers=H, files={"file": ("p.jpg", photo, "image/jpeg")}, data=form)


def test_photo_without_text_is_unchanged(client, seed_files):
    body = _search(client, _photo(seed_files, 10)).json()
    assert body["text"] is None and body["results"][0]["productId"] == "prod-5"


def test_text_moves_the_query_toward_what_the_words_describe(client, deps, seed_files):
    # Photo of prod-5; the fake text tower points at prod-20's image. A strong weight must bring prod-20 to the top.
    target = deps.index._mat[deps.index._ids.index("img-40")]
    enc = VecEncoder(target, deps.embedder.name)
    client.app.state.text_encoder = FixedLazy(enc)
    photo = _photo(seed_files, 10)
    plain = [r["productId"] for r in _search(client, photo).json()["results"]]
    body = _search(client, photo, text="in blue, not black", text_weight="3").json()
    moved = [r["productId"] for r in body["results"]]
    assert moved.index("prod-20") < plain.index("prod-20")
    assert moved[0] == "prod-20"
    assert body["text"] == {
        "applied": True,
        "weight": 3.0,
        "colours": ["BLUE"],
        "patterns": [],
        "excludeColours": ["BLACK"],
        "excludePatterns": [],
        "garments": [],
        "fabric": False,
    }
    assert enc.seen and all("black" not in p for p in enc.seen[0])  # the negated words were not embedded


def test_low_confidence_is_judged_on_the_photo_not_on_the_mixed_query(client, deps, seed_files, monkeypatch):
    # Mixing in words lowers every score; the "no close match" warning must still reflect the photo's own best match.
    client.app.state.text_encoder = FixedLazy(VecEncoder(deps.index._mat[deps.index._ids.index("img-40")], deps.embedder.name))
    photo = _photo(seed_files, 10)
    alone_top = _search(client, photo).json()["results"][0]["score"]
    mixed_top = _search(client, photo, text="in blue", text_weight="3").json()["results"][0]["score"]
    assert mixed_top < alone_top  # the mixed query scores lower...
    monkeypatch.setattr(deps.embedder, "min_confident_score", (alone_top + mixed_top) / 2, raising=False)
    assert _search(client, photo).json()["lowConfidence"] is False
    assert _search(client, photo, text="in blue", text_weight="3").json()["lowConfidence"] is False  # ...but the photo has a close match


def test_text_weight_zero_or_only_negations_leave_the_vector_alone(client, deps, seed_files):
    client.app.state.text_encoder = FixedLazy(VecEncoder(deps.index._mat[0], deps.embedder.name))
    photo = _search(client, _photo(seed_files, 10)).json()["results"]
    assert _search(client, _photo(seed_files, 10), text="in blue", text_weight="0").json()["results"] == photo
    body = _search(client, _photo(seed_files, 10), text="not black").json()
    assert body["results"] == photo and body["text"]["applied"] is False and body["text"]["excludeColours"] == ["BLACK"]


def test_without_a_clip_text_side_the_words_are_still_parsed(client, seed_files):
    # conftest's image model is the fabric descriptor (no text tower): the vector can't move, but Node still gets the colour.
    body = _search(client, _photo(seed_files, 10), text="maroon").json()
    assert body["text"]["applied"] is False and body["text"]["colours"] == ["RED"]
    assert body["results"][0]["productId"] == "prod-5"


def test_text_input_is_validated(client, seed_files):
    assert _search(client, _photo(seed_files, 10), text="x" * 201).status_code == 422
    assert _search(client, _photo(seed_files, 10), text="red", text_weight="4").status_code == 422
