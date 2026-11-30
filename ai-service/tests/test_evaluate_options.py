"""Stage E evaluation options: photos-first gallery, mAP, per-query latency. No models, no database."""

import json

import numpy as np
from PIL import Image

from image_search import evaluate as ev


def _seed_dir(tmp_path):
    (tmp_path / "images").mkdir()
    (tmp_path / "photos").mkdir()
    cat = {
        "products": [
            {
                "key": "p1",
                "pattern": "floral",
                "variants": [{"sku": "a", "image": "a.jpg", "colourFamily": "red"}, {"sku": "b", "image": "b.jpg", "colourFamily": "blue"}],
            }
        ]
    }
    (tmp_path / "catalogue.json").write_text(json.dumps(cat), encoding="utf-8")
    for name in ("a.jpg", "b.jpg"):
        Image.new("RGB", (8, 8), "red").save(tmp_path / "images" / name)
    Image.new("RGB", (8, 8), "blue").save(tmp_path / "photos" / "a.jpg")  # a real photo exists only for a.jpg
    return tmp_path


def test_default_gallery_is_unchanged_illustrations(tmp_path, monkeypatch):
    monkeypatch.setattr(ev, "SEEDS", _seed_dir(tmp_path))
    assert [i.source for i in ev.load_catalogue()] == ["images", "images"]


def test_catalogue_gallery_prefers_real_photos(tmp_path, monkeypatch):
    monkeypatch.setattr(ev, "SEEDS", _seed_dir(tmp_path))
    assert {i.image: i.source for i in ev.load_catalogue("catalogue")} == {"a.jpg": "photos", "b.jpg": "images"}


def test_map_equals_mrr_with_one_relevant_product():
    gallery = [ev.Item(f"{p}.jpg", p, p, "plain", "red", "test") for p in ("p1", "p2", "p3")]
    queries = [ev.Item("q", "p2", "p2", "plain", "red", "test"), ev.Item("q", "p1", "p1", "plain", "red", "test")]
    sim = np.array([[0.9, 0.5, 0.1], [0.9, 0.5, 0.1]])  # query 1: p2 ranked 2nd; query 2: p1 ranked 1st
    m = ev.metrics(sim, queries, gallery)
    assert np.isclose(m["map"], (1 / 2 + 1) / 2) and np.isclose(m["map"], m["mrr"])


def test_query_latency_times_single_queries():
    calls = []
    p50, p95 = ev.query_latency(lambda im: calls.append(im) or np.ones(4), np.ones((10, 4)), list(range(6)), n=5)
    assert len(calls) == 6  # one warm-up + 5 timed, one at a time
    assert 0 <= p50 <= p95
