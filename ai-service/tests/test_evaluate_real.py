"""Real-photo evaluation: CSV validation, multi-product scoring, live-API-like ranking. No models, no database."""

import numpy as np
import pytest
from PIL import Image

from image_search import evaluate_real as er
from image_search.store import Hit

HEADER = "query_id,file,split,relevant_slugs,text_description,notes\n"


def write(tmp_path, body: str):
    p = tmp_path / "queries.csv"
    p.write_text(HEADER + body, encoding="utf-8")
    return p


def test_load_queries_reads_multiple_relevant_products(tmp_path):
    qs = er.load_queries(write(tmp_path, 'q001,a.jpg,test,"exact-slug; similar-1 ;similar-2",indigo block print,\n'))
    assert qs[0].relevant == ("exact-slug", "similar-1", "similar-2") and qs[0].split == "test"


@pytest.mark.parametrize(
    "row",
    ["q001,a.jpg,dev,x,,\n", "q001,a.jpg,test,,,\n", ",a.jpg,test,x,,\n", "q001,a.jpg,test,x,,\nq001,b.jpg,tune,y,,\n"],
)
def test_load_queries_rejects_bad_rows(tmp_path, row):
    with pytest.raises(ValueError):
        er.load_queries(write(tmp_path, row))


def test_score_with_several_acceptable_products():
    s = er.score(["x", "a", "y", "b"], ("a", "b"))  # correct products at ranks 2 and 4
    assert s["r1"] == 0 and s["r5"] == 1 and s["rr"] == 0.5
    assert np.isclose(s["ap"], (1 / 2 + 2 / 4) / 2)
    assert s["exact1"] == 0


def test_score_exact_first_and_missing():
    assert er.score(["a"], ("a", "b"))["exact1"] == 1
    assert er.score(["z"], ("a",)) == {"r1": 0.0, "r5": 0.0, "r10": 0.0, "rr": 0.0, "ap": 0.0, "exact1": 0.0}


class FakeIndex:
    def __init__(self, hits):
        self.hits = hits

    def search(self, vec, k):
        return self.hits[:k]


def test_run_model_groups_by_product_and_drops_inactive(tmp_path):
    Image.new("RGB", (16, 16), "red").save(tmp_path / "a.jpg")
    hits = [Hit("i1", "p-inactive", 0.99), Hit("i2", "p1", 0.9), Hit("i3", "p1", 0.8), Hit("i4", "p2", 0.7)]
    q = er.Query("q1", "a.jpg", "test", ("one",), "")
    ranked, times, problems = er.run_model("m", lambda im: np.zeros(512), FakeIndex(hits), {"p1": "one", "p2": "two"}, [q], tmp_path)
    assert ranked == {"q1": ["one", "two"]}  # inactive product removed, p1 counted once
    assert len(times) == 1 and problems == []


def test_run_model_reports_unreadable_photos(tmp_path):
    q = er.Query("q1", "missing.jpg", "test", ("one",), "")
    ranked, _, problems = er.run_model("m", lambda im: np.zeros(512), FakeIndex([]), {}, [q], tmp_path)
    assert ranked == {} and "missing.jpg" in problems[0]


def test_evaluate_splits_and_counts_missing():
    queries = [er.Query("t1", "a", "tune", ("a",), ""), er.Query("s1", "b", "test", ("b",), ""), er.Query("s2", "c", "test", ("c",), "")]
    res = er.evaluate({"sys": {"ranked": {"t1": ["a"], "s1": ["b"]}, "latency": (10.0, 20.0)}}, queries)
    assert res["sys"]["test"]["n"] == 1 and res["sys"]["test"]["r1"] == 1.0
    assert res["sys"]["tune"]["n"] == 1 and res["sys"]["missing"] == 1


def test_report_is_written(tmp_path):
    queries = [er.Query("s1", "b", "test", ("b", "c"), "")]
    res = er.evaluate({"OpenCLIP (photo)": {"ranked": {"s1": ["c", "b"]}, "latency": (100.0, 300.0)}}, queries)
    er.write_report(tmp_path / "r.md", res, queries, ["note"])
    text = (tmp_path / "r.md").read_text(encoding="utf-8")
    assert "OpenCLIP (photo)" in text and "100 / 300" in text and "- note" in text
