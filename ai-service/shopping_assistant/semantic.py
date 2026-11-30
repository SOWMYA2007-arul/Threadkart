"""Semantic product retrieval for the assistant (the "dense" half of hybrid retrieval).

Product text (name, fibre, pattern, weave, texture, uses, occasions, colours, description) is embedded
with a multilingual sentence-transformer, so "kapda for garmi" can match "breathable summer cotton".
The Node API fuses these ranks with its keyword search (reciprocal rank fusion).

Vectors are stored in product_text_embeddings (pgvector) or in memory, and re-embedded only when the
product's text changes (content_hash). If the model can't load, semantic retrieval is simply off and
the assistant uses keyword search alone; /v1/assistant/status says so.
"""

from __future__ import annotations

import hashlib
import logging
import threading
from collections.abc import Callable
from dataclasses import dataclass
from typing import Protocol

import numpy as np

log = logging.getLogger("ai.assistant.semantic")
TEXT_DIM = 384

PRODUCT_TEXT_SQL = """
SELECT p.id::text, p.name, p.material, p.pattern, coalesce(p.weave_type, ''), coalesce(p.texture, ''),
       array_to_string(p.usage_tags, ' '), array_to_string(p.occasion_tags, ' '),
       left(p.description, 600), coalesce(string_agg(DISTINCT v.colour_name, ', '), '')
  FROM products p LEFT JOIN product_variants v ON v.product_id = p.id AND v.is_active
 GROUP BY p.id"""


@dataclass(frozen=True)
class ProductText:
    product_id: str
    text: str

    @property
    def hash(self) -> str:
        return hashlib.sha256(self.text.encode()).hexdigest()


def product_text(row: tuple) -> ProductText:
    pid, name, material, pattern, weave, texture, usage, occasions, description, colours = row
    words = lambda s: s.replace("_", " ").lower()  # noqa: E731
    text = (
        f"{name}. {words(material)} {words(pattern)} {words(weave)} fabric, {texture}. "
        f"Colours: {colours}. Good for: {words(usage)}. Occasions: {words(occasions)}. {description}"
    )
    return ProductText(pid, " ".join(text.split()))


class TextEmbedder(Protocol):
    name: str

    def embed(self, texts: list[str]) -> np.ndarray: ...


class SentenceTransformerEmbedder:
    def __init__(self, model_id: str):
        from sentence_transformers import SentenceTransformer  # noqa: PLC0415 (optional dependency)

        self.model = SentenceTransformer(model_id, device="cpu")
        dim = self.model.get_sentence_embedding_dimension()
        if dim != TEXT_DIM:
            raise ValueError(f"{model_id} produces {dim}-d vectors; product_text_embeddings is VECTOR({TEXT_DIM})")
        self.name = model_id.rsplit("/", 1)[-1].lower()[:80]

    def embed(self, texts: list[str]) -> np.ndarray:
        return np.asarray(self.model.encode(texts, normalize_embeddings=True, batch_size=32, show_progress_bar=False), dtype=np.float32)


def load_text_embedder(kind: str, model_id: str) -> tuple[TextEmbedder | None, str | None]:
    if kind == "none":
        return None, "TEXT_EMBEDDER=none"
    try:
        return SentenceTransformerEmbedder(model_id), None
    except Exception as err:  # ImportError or weights download failure
        reason = f"semantic retrieval off ({type(err).__name__}: {str(err)[:140]})"
        log.warning("%s; the assistant will use keyword search only", reason)
        return None, reason


def _lit(v: np.ndarray) -> str:
    return "[" + ",".join(f"{x:.6f}" for x in v.tolist()) + "]"


class ProductTextIndex:
    """Keeps product text vectors in sync and searches them. store='pgvector' or 'memory'."""

    def __init__(self, embedder: TextEmbedder, list_products: Callable[[], list[ProductText]], pool=None, store: str = "memory"):
        self.embedder = embedder
        self.list_products = list_products
        self.pool = pool
        self.store = store
        self._lock = threading.Lock()
        self._mem: dict[str, tuple[str, np.ndarray]] = {}

    def sync(self, batch: int = 64) -> int:
        """Embed new or changed products; drop deleted ones (memory store; pgvector cascades). Returns how many were embedded."""
        products = self.list_products()
        known = self._known_hashes()
        todo = [p for p in products if known.get(p.product_id) != p.hash]
        for i in range(0, len(todo), batch):
            chunk = todo[i : i + batch]
            vecs = self.embedder.embed([p.text for p in chunk])
            self._upsert(chunk, vecs)
        if self.store == "memory":
            live = {p.product_id for p in products}
            with self._lock:
                for gone in [k for k in self._mem if k not in live]:
                    del self._mem[gone]
        if todo:
            log.info("embedded text for %d product(s)", len(todo))
        return len(todo)

    def search(self, query: str, k: int = 30) -> list[tuple[str, float]]:
        vec = self.embedder.embed([query])[0]
        if self.store == "memory":
            with self._lock:
                if not self._mem:
                    return []
                ids = list(self._mem)
                mat = np.stack([self._mem[i][1] for i in ids])
            scores = mat @ vec
            top = np.argsort(-scores)[:k]
            return [(ids[i], float(scores[i])) for i in top]
        with self.pool.connection() as conn, conn.transaction():
            conn.execute("SET LOCAL hnsw.ef_search = 100")
            rows = conn.execute(
                "SELECT product_id::text, 1 - (embedding <=> %s::vector) FROM product_text_embeddings WHERE model_name = %s ORDER BY embedding <=> %s::vector LIMIT %s",
                (_lit(vec), self.embedder.name, _lit(vec), k),
            ).fetchall()
        return [(r[0], float(r[1])) for r in rows]

    def count(self) -> int:
        if self.store == "memory":
            return len(self._mem)
        with self.pool.connection() as conn:
            return int(conn.execute("SELECT count(*) FROM product_text_embeddings WHERE model_name = %s", (self.embedder.name,)).fetchone()[0])

    def _known_hashes(self) -> dict[str, str]:
        if self.store == "memory":
            with self._lock:
                return {k: v[0] for k, v in self._mem.items()}
        with self.pool.connection() as conn:
            rows = conn.execute("SELECT product_id::text, content_hash FROM product_text_embeddings WHERE model_name = %s", (self.embedder.name,)).fetchall()
        return dict(rows)

    def _upsert(self, chunk: list[ProductText], vecs: np.ndarray) -> None:
        if self.store == "memory":
            with self._lock:
                for p, v in zip(chunk, vecs, strict=True):
                    self._mem[p.product_id] = (p.hash, v)
            return
        with self.pool.connection() as conn, conn.transaction():
            for p, v in zip(chunk, vecs, strict=True):
                conn.execute(
                    """INSERT INTO product_text_embeddings (product_id, model_name, embedding, content_hash) VALUES (%s, %s, %s::vector, %s)
                       ON CONFLICT (product_id, model_name) DO UPDATE SET embedding = EXCLUDED.embedding, content_hash = EXCLUDED.content_hash, updated_at = now()""",
                    (p.product_id, self.embedder.name, _lit(v), p.hash),
                )


def list_products_from_db(pool) -> Callable[[], list[ProductText]]:
    def run() -> list[ProductText]:
        with pool.connection() as conn:
            return [product_text(r) for r in conn.execute(PRODUCT_TEXT_SQL).fetchall()]

    return run
