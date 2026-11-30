"""Groups search queries that express the same demand.

Three methods, all evaluated on the same labelled set (`python -m demand_intelligence.evaluate`):

* ``exact``   - baseline: identical normalised text only.
* ``vectors`` - baseline: average-linkage agglomerative clustering of query embeddings (the usual
                "embed + cluster" approach).
* ``hybrid``  - used in production: textile lexicon first (fibre, craft, pattern, property; typo
                correction; Hinglish), then embeddings merge groups that differ only by words the
                lexicon doesn't know ("tencel" / "lyocell", "bambo" / "bamboo"). Groups with
                conflicting attributes (cotton vs silk, floral vs striped) are never merged.

Embedders: the multilingual sentence-transformer from the assistant when installed; otherwise a
character n-gram TF-IDF embedder that catches spelling variants but not synonyms. The method name
records which one ran.
"""

from __future__ import annotations

import hashlib
import math
import re
from collections import Counter, defaultdict
from collections.abc import Iterable
from dataclasses import dataclass, field
from typing import Protocol

import numpy as np

from .parse import Parsed, parse_query


class TextEmbedder(Protocol):
    name: str

    def embed(self, texts: list[str]) -> np.ndarray: ...


class CharNgramEmbedder:
    """TF-IDF over character 3- and 4-grams of each word (hashed), L2-normalised. Catches spelling variants
    ("lyocel" ~ "lyocell") but knows no synonyms. IDF is fitted on the texts passed in each call."""

    name = "char-ngram-tfidf"
    prefers = "label"

    def __init__(self, dim: int = 4096):
        self.dim = dim

    def _grams(self, text: str) -> list[int]:
        out = []
        for w in re.findall(r"[a-z]+", text.lower()):
            w = f" {w} "
            for n in (3, 4):
                for i in range(len(w) - n + 1):
                    out.append(int.from_bytes(hashlib.blake2s(w[i : i + n].encode(), digest_size=4).digest(), "little") % self.dim)
        return out

    def embed(self, texts: list[str], idf: bool = True) -> np.ndarray:
        """idf=False: plain n-gram overlap, the right measure for comparing single unknown words."""
        grams = [Counter(self._grams(t)) for t in texts]
        df = Counter(g for c in grams for g in c)
        n = len(texts)
        m = np.zeros((n, self.dim), dtype=np.float32)
        for i, c in enumerate(grams):
            for g, tf in c.items():
                m[i, g] = (1 + math.log(tf)) * ((math.log((1 + n) / (1 + df[g])) + 1) if idf else 1.0)
        norms = np.linalg.norm(m, axis=1, keepdims=True)
        return m / np.where(norms == 0, 1, norms)


class SentenceEmbedderAdapter:
    """Wraps the assistant's sentence-transformer (natural-language queries embed better than labels)."""

    prefers = "query"

    def __init__(self, inner: TextEmbedder):
        self.inner = inner
        self.name = inner.name

    def embed(self, texts: list[str]) -> np.ndarray:
        return self.inner.embed(texts)


# Thresholds chosen on the DEV split (see docs/evaluation/demand-intelligence.md).
DEFAULT_THRESHOLDS = {"char-ngram-tfidf": 0.55, "sentence": 0.72}


def default_threshold(embedder) -> float:
    return DEFAULT_THRESHOLDS["char-ngram-tfidf" if embedder.name == "char-ngram-tfidf" else "sentence"]


@dataclass
class Group:
    key: str
    parsed: Parsed
    weight: float = 0.0
    queries: Counter = field(default_factory=Counter)

    @property
    def top_query(self) -> str:
        return self.queries.most_common(1)[0][0]

    @property
    def core(self) -> frozenset[str]:
        return frozenset(p for p in self.key.split("|") if not p.startswith("r:"))

    @property
    def residual(self) -> tuple[str, ...]:
        return self.parsed.residual


def _mergeable(small: Group, big: Group) -> bool:
    """`small` may join `big` only if its unknown words are another way of saying `big`'s unknown words
    ("bambo" ~ "bamboo", "lyocell" ~ "tencel") or one of `big`'s craft names or properties
    ("eco friendly cotton" ~ "organic cotton"). Never across fibres or patterns, and never into a group
    that simply lacks the word ("cotton bamboo" must not disappear into "cotton").
    """
    if not small.residual:
        return False
    if small.core == big.core:
        return bool(big.residual)
    extra = big.core - small.core
    return small.core < big.core and all(p.startswith(("x:", "n:")) for p in extra)


def _distinct_text(small: Group, big: Group) -> str:
    """What `small`'s unknown words are compared with in `big`."""
    if big.residual:
        return " ".join(big.residual)
    return " ".join(p.split(":", 1)[1] for p in sorted(big.core - small.core))


@dataclass
class Grouping:
    method: str
    assignment: dict[str, str]          # query -> group key ("" = unclassified)
    groups: dict[str, Group]            # key -> group (hybrid only; baselines use synthetic groups)
    redirect: dict[str, str] = field(default_factory=dict)  # lexicon key -> group it was merged into


def group_exact(queries: Iterable[tuple[str, float]]) -> Grouping:
    a = {q: q for q, _ in queries}
    return Grouping("exact", a, {})


def group_vectors(queries: list[tuple[str, float]], embedder, threshold: float) -> Grouping:
    """Average-linkage agglomerative clustering on cosine similarity (O(n^3); fine for evaluation sizes)."""
    texts = [q for q, _ in queries]
    if not texts:
        return Grouping(f"vectors/{embedder.name}", {}, {})
    v = embedder.embed(texts)
    sim = v @ v.T
    clusters: list[list[int]] = [[i] for i in range(len(texts))]
    while True:
        best, pair = threshold, None
        for i in range(len(clusters)):
            for j in range(i + 1, len(clusters)):
                s = float(sim[np.ix_(clusters[i], clusters[j])].mean())
                if s >= best:
                    best, pair = s, (i, j)
        if pair is None:
            break
        i, j = pair
        clusters[i] += clusters.pop(j)
    a = {texts[i]: f"v{n}" for n, c in enumerate(clusters) for i in c}
    return Grouping(f"vectors/{embedder.name}", a, {})


def group_hybrid(queries: list[tuple[str, float]], embedder=None, threshold: float | None = None, parse=parse_query) -> Grouping:
    """`queries` are (normalised query, weight) pairs; weight = how many distinct people searched it."""
    groups: dict[str, Group] = {}
    assignment: dict[str, str] = {}
    for q, w in queries:
        p = parse(q)
        key = p.key
        assignment[q] = key
        if not key:
            continue
        g = groups.setdefault(key, Group(key, p))
        g.weight += w
        g.queries[q] += w

    method = "hybrid/lexicon"
    if embedder is not None and groups:
        method = f"hybrid/{embedder.name}"
        tau = threshold if threshold is not None else default_threshold(embedder)
        merged = _merge_by_vectors(list(groups.values()), embedder, tau)
        for src, dst in merged.items():
            groups[dst].weight += groups[src].weight
            groups[dst].queries.update(groups[src].queries)
            del groups[src]
        for q, k in assignment.items():
            assignment[q] = merged.get(k, k)
        return Grouping(method, assignment, groups, merged)
    return Grouping(method, assignment, groups)


def _merge_by_vectors(groups: list[Group], embedder, tau: float) -> dict[str, str]:
    """Largest groups first; a group with unknown words joins the most similar compatible larger group."""
    order = sorted(groups, key=lambda g: (-g.weight, g.key))
    words_only = getattr(embedder, "prefers", "query") == "label"
    kept: list[int] = []
    target: dict[str, str] = {}
    for i, g in enumerate(order):
        best, best_j = tau, None
        cands = [j for j in kept if g.residual and _mergeable(g, order[j])]
        if cands:
            # Character n-grams compare just the unknown words; a sentence model compares whole queries.
            mine = " ".join(g.residual) if words_only else g.top_query
            theirs = [_distinct_text(g, order[j]) if words_only else order[j].top_query for j in cands]
            v = embedder.embed([mine, *theirs], idf=False) if words_only else embedder.embed([mine, *theirs])
            for j, s in zip(cands, (v[1:] @ v[0]).tolist(), strict=True):
                if s >= best:
                    best, best_j = s, j
        if best_j is None:
            kept.append(i)
        else:
            target[g.key] = order[best_j].key
    # resolve chains (a -> b where b itself merged)
    for k in list(target):
        seen = {k}
        while target[k] in target and target[k] not in seen:
            seen.add(target[k])
            target[k] = target[target[k]]
    return target


# ----------------------------------------------------------------------------------- metrics
def bcubed(pred: dict[str, str], gold: dict[str, str]) -> tuple[float, float, float]:
    """B-cubed precision, recall, F1 (Amigó et al., 2009). Unclassified ("") predictions are singletons."""
    items = list(gold)
    pred_of = {q: (pred.get(q) or f"__single__{q}") for q in items}
    by_pred: dict[str, set[str]] = defaultdict(set)
    by_gold: dict[str, set[str]] = defaultdict(set)
    for q in items:
        by_pred[pred_of[q]].add(q)
        by_gold[gold[q]].add(q)
    p = sum(len(by_pred[pred_of[q]] & by_gold[gold[q]]) / len(by_pred[pred_of[q]]) for q in items) / len(items)
    r = sum(len(by_pred[pred_of[q]] & by_gold[gold[q]]) / len(by_gold[gold[q]]) for q in items) / len(items)
    return p, r, (2 * p * r / (p + r) if p + r else 0.0)
