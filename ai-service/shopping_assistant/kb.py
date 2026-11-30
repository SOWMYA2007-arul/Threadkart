"""The fabric knowledge base: short guides in ./knowledge/*.md, retrieved with BM25.

Each guide is one retrievable unit (they are short on purpose). Policy numbers are filled in from
vocab.json (exported from the code), so guides can't quote a stale shipping fee or return window.
"""

from __future__ import annotations

import math
import re
from collections import Counter
from dataclasses import dataclass
from pathlib import Path

from .schema import POLICY

KB_DIR = Path(__file__).with_name("knowledge")
_STOP = {"the", "a", "an", "and", "or", "of", "for", "to", "in", "on", "is", "it", "do", "i", "my", "me", "what", "how", "which", "can", "you", "your", "with", "be", "are", "will", "does", "should", "about", "this", "that"}


def _tokens(text: str) -> list[str]:
    out = []
    for w in re.findall(r"[a-z0-9]+", text.lower()):
        if w in _STOP:
            continue
        if len(w) > 4 and w.endswith("es") and not w.endswith("ses"):
            w = w[:-2]
        elif len(w) > 3 and w.endswith("s") and not w.endswith("ss"):
            w = w[:-1]
        out.append({"meter": "metre", "color": "colour", "sari": "saree"}.get(w, w))
    return out


@dataclass(frozen=True)
class Guide:
    slug: str
    title: str
    tags: tuple[str, ...]
    text: str


def load_guides(directory: Path = KB_DIR) -> list[Guide]:
    guides = []
    for path in sorted(directory.glob("*.md")):
        raw = path.read_text(encoding="utf-8")
        for key, val in POLICY.items():
            raw = raw.replace("{" + key + "}", str(val))
        if "{" in raw and re.search(r"\{[a-zA-Z]+\}", raw):
            raise ValueError(f"{path.name} has an unknown placeholder")
        lines = raw.strip().splitlines()
        title = lines[0].lstrip("# ").strip()
        tags: tuple[str, ...] = ()
        body_start = 1
        if len(lines) > 1 and lines[1].lower().startswith("tags:"):
            tags = tuple(t.strip() for t in lines[1][5:].split(",") if t.strip())
            body_start = 2
        guides.append(Guide(path.stem, title, tags, "\n".join(lines[body_start:]).strip()))
    return guides


class KnowledgeBase:
    def __init__(self, guides: list[Guide] | None = None, k1: float = 1.4, b: float = 0.75):
        self.guides = guides if guides is not None else load_guides()
        # Title and tags count three times: they say what the guide is about.
        self._docs = [Counter(_tokens(g.text) + 3 * _tokens(g.title + " " + " ".join(g.tags))) for g in self.guides]
        self._len = [sum(d.values()) for d in self._docs]
        self._avg = sum(self._len) / max(1, len(self._len))
        n = len(self._docs)
        df = Counter(t for d in self._docs for t in d)
        self._idf = {t: math.log(1 + (n - c + 0.5) / (c + 0.5)) for t, c in df.items()}
        self.k1, self.b = k1, b

    def search(self, query: str, k: int = 3, min_score: float = 2.5, relative: float = 0.5) -> list[tuple[Guide, float]]:
        """Top guides scoring at least `min_score` and at least `relative` × the best score."""
        q = set(_tokens(query))
        scored = []
        for g, d, length in zip(self.guides, self._docs, self._len, strict=True):
            s = 0.0
            for t in q:
                f = d.get(t, 0)
                if f:
                    s += self._idf[t] * f * (self.k1 + 1) / (f + self.k1 * (1 - self.b + self.b * length / self._avg))
            if s >= min_score:
                scored.append((g, s))
        scored.sort(key=lambda x: -x[1])
        return [x for x in scored if x[1] >= relative * scored[0][1]][:k] if scored else []
