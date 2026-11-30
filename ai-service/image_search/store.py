"""Vector indexes for image embeddings.

* PgVectorIndex: the production path. Vectors live in `image_embeddings` (pgvector, HNSW cosine
  index per model, migration 0006). Deleting a product image cascades to its embedding.
* MemoryIndex: exact brute-force cosine search held in RAM, rebuilt from the database on start.
  For development machines without pgvector and for tests. Fine up to tens of thousands of images.
"""

from __future__ import annotations

import json
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass
from typing import Protocol

import numpy as np

MAX_ATTEMPTS = 5


@dataclass(frozen=True)
class ImageRow:
    image_id: str
    product_id: str
    url: str


@dataclass(frozen=True)
class Hit:
    image_id: str
    product_id: str
    score: float


class VectorIndex(Protocol):
    model: str

    def pending(self, limit: int) -> list[ImageRow]: ...
    def upsert(self, rows: list[tuple[ImageRow, np.ndarray, list[dict]]]) -> None: ...
    def mark_failed(self, image_id: str, error: str) -> None: ...
    def search(self, vec: np.ndarray, k: int) -> list[Hit]: ...
    def count(self) -> int: ...
    def product_vectors(self) -> dict[str, np.ndarray]: ...


def _vec_literal(v: np.ndarray) -> str:
    return "[" + ",".join(f"{x:.6f}" for x in v.tolist()) + "]"


# ---------------------------------------------------------------------------- pgvector


class PgVectorIndex:
    def __init__(self, pool, model: str, ef_search: int = 100):
        self.pool = pool
        self.model = model
        self.ef_search = ef_search

    def reset_failures(self) -> int:
        """Forget earlier failures so every service start retries every image (they're usually transient)."""
        with self.pool.connection() as conn:
            return conn.execute("DELETE FROM image_embedding_failures WHERE model_name = %s", (self.model,)).rowcount

    def pending(self, limit: int) -> list[ImageRow]:
        # Failed images back off exponentially (1, 2, 4, 8 min) and are skipped after MAX_ATTEMPTS.
        with self.pool.connection() as conn:
            rows = conn.execute(
                """SELECT pi.id::text, pi.product_id::text, pi.url
                     FROM product_images pi
                     LEFT JOIN image_embeddings e ON e.product_image_id = pi.id AND e.model_name = %(m)s
                     LEFT JOIN image_embedding_failures f ON f.product_image_id = pi.id AND f.model_name = %(m)s
                    WHERE e.id IS NULL
                      AND (f.product_image_id IS NULL
                           -- recorded by older versions when the API wasn't up yet: not the image's fault, retry
                           OR f.last_error LIKE 'Connect%%'
                           OR (f.attempts < %(max)s AND f.last_attempt_at < now() - make_interval(mins => power(2, f.attempts - 1)::int)))
                    ORDER BY pi.created_at
                    LIMIT %(lim)s""",
                {"m": self.model, "max": MAX_ATTEMPTS, "lim": limit},
            ).fetchall()
        return [ImageRow(*r) for r in rows]

    def upsert(self, rows: list[tuple[ImageRow, np.ndarray, list[dict]]]) -> None:
        if not rows:
            return
        with self.pool.connection() as conn, conn.transaction():
            for row, vec, colours in rows:
                conn.execute(
                    """INSERT INTO image_embeddings (product_image_id, product_id, model_name, embedding, dominant_colours)
                       SELECT %s, %s, %s, %s::vector, %s::jsonb
                        WHERE EXISTS (SELECT 1 FROM product_images WHERE id = %s)
                       ON CONFLICT (product_image_id, model_name)
                       DO UPDATE SET embedding = EXCLUDED.embedding, dominant_colours = EXCLUDED.dominant_colours, created_at = now()""",
                    (row.image_id, row.product_id, self.model, _vec_literal(vec), json.dumps(colours), row.image_id),
                )
                conn.execute("DELETE FROM image_embedding_failures WHERE product_image_id = %s AND model_name = %s", (row.image_id, self.model))

    def mark_failed(self, image_id: str, error: str) -> None:
        with self.pool.connection() as conn:
            conn.execute(
                """INSERT INTO image_embedding_failures (product_image_id, model_name, attempts, last_error, last_attempt_at)
                   SELECT %s, %s, 1, %s, now() WHERE EXISTS (SELECT 1 FROM product_images WHERE id = %s)
                   ON CONFLICT (product_image_id, model_name)
                   DO UPDATE SET attempts = image_embedding_failures.attempts + 1, last_error = EXCLUDED.last_error, last_attempt_at = now()""",
                (image_id, self.model, error[:500], image_id),
            )

    def search(self, vec: np.ndarray, k: int) -> list[Hit]:
        lit = _vec_literal(vec)
        with self.pool.connection() as conn, conn.transaction():
            # The partial HNSW index for this model is used because the WHERE clause matches its predicate.
            conn.execute(f"SET LOCAL hnsw.ef_search = {int(max(self.ef_search, k))}")
            rows = conn.execute(
                """SELECT product_image_id::text, product_id::text, 1 - (embedding <=> %s::vector) AS score
                     FROM image_embeddings WHERE model_name = %s
                    ORDER BY embedding <=> %s::vector LIMIT %s""",
                (lit, self.model, lit, k),
            ).fetchall()
        return [Hit(r[0], r[1], float(r[2])) for r in rows]

    def count(self) -> int:
        with self.pool.connection() as conn:
            return int(conn.execute("SELECT count(*) FROM image_embeddings WHERE model_name = %s", (self.model,)).fetchone()[0])

    def product_vectors(self) -> dict[str, np.ndarray]:
        """Mean photo vector per product (pgvector's avg aggregate), re-normalised. Used by product matching."""
        with self.pool.connection() as conn:
            rows = conn.execute("SELECT product_id::text, avg(embedding)::text FROM image_embeddings WHERE model_name = %s GROUP BY product_id", (self.model,)).fetchall()
        out = {}
        for pid, txt in rows:
            v = np.array([float(x) for x in txt.strip("[]").split(",")], dtype=np.float32)
            out[pid] = v / max(float(np.linalg.norm(v)), 1e-12)
        return out


# ---------------------------------------------------------------------------- in-memory


class MemoryIndex:
    """Exact cosine search over an in-RAM matrix. `list_images` returns every current product image."""

    def __init__(self, model: str, list_images: Callable[[], list[ImageRow]], dim: int = 512):
        self.model = model
        self._list_images = list_images
        self._lock = threading.Lock()
        self._ids: list[str] = []
        self._products: list[str] = []
        self._pos: dict[str, int] = {}
        self._mat = np.zeros((0, dim), dtype=np.float32)
        self._failures: dict[str, tuple[int, float]] = {}

    def pending(self, limit: int) -> list[ImageRow]:
        current = self._list_images()
        live = {r.image_id for r in current}
        self._prune(live)
        now = time.monotonic()
        out = []
        for r in current:
            if r.image_id in self._pos:
                continue
            attempts, last = self._failures.get(r.image_id, (0, 0.0))
            if attempts >= MAX_ATTEMPTS or (attempts and now - last < 60 * 2 ** (attempts - 1)):
                continue
            out.append(r)
            if len(out) >= limit:
                break
        return out

    def _prune(self, live: set[str]) -> None:
        with self._lock:
            gone = [i for i in self._ids if i not in live]
            if not gone:
                return
            keep = [p for p, i in enumerate(self._ids) if i in live]
            self._ids = [self._ids[p] for p in keep]
            self._products = [self._products[p] for p in keep]
            self._mat = self._mat[keep]
            self._pos = {i: p for p, i in enumerate(self._ids)}

    def upsert(self, rows: list[tuple[ImageRow, np.ndarray, list[dict]]]) -> None:
        with self._lock:
            new_vecs = []
            for row, vec, _colours in rows:
                self._failures.pop(row.image_id, None)
                if row.image_id in self._pos:
                    self._mat[self._pos[row.image_id]] = vec
                    continue
                self._pos[row.image_id] = len(self._ids)
                self._ids.append(row.image_id)
                self._products.append(row.product_id)
                new_vecs.append(vec)
            if new_vecs:
                self._mat = np.vstack([self._mat, np.stack(new_vecs).astype(np.float32)])

    def mark_failed(self, image_id: str, error: str) -> None:
        attempts, _ = self._failures.get(image_id, (0, 0.0))
        self._failures[image_id] = (attempts + 1, time.monotonic())

    def search(self, vec: np.ndarray, k: int) -> list[Hit]:
        with self._lock:
            if not self._ids:
                return []
            scores = self._mat @ vec
            k = min(k, len(scores))
            top = np.argpartition(-scores, k - 1)[:k]
            top = top[np.argsort(-scores[top])]
            return [Hit(self._ids[i], self._products[i], float(scores[i])) for i in top]

    def count(self) -> int:
        return len(self._ids)

    def product_vectors(self) -> dict[str, np.ndarray]:
        with self._lock:
            if not self._ids:
                return {}
            prods = np.array(self._products)
            mat = self._mat.copy()
        out = {}
        for pid in set(prods.tolist()):
            v = mat[prods == pid].mean(0)
            out[pid] = v / max(float(np.linalg.norm(v)), 1e-12)
        return out


def list_images_from_db(pool) -> Callable[[], list[ImageRow]]:
    def run() -> list[ImageRow]:
        with pool.connection() as conn:
            rows = conn.execute("SELECT id::text, product_id::text, url FROM product_images ORDER BY created_at").fetchall()
        return [ImageRow(*r) for r in rows]

    return run


def group_by_product(hits: list[Hit], limit: int) -> list[Hit]:
    """Best-scoring image per product, in score order (a product with 6 similar photos counts once)."""
    best: dict[str, Hit] = {}
    for h in hits:
        if h.product_id not in best or h.score > best[h.product_id].score:
            best[h.product_id] = h
    return sorted(best.values(), key=lambda h: -h.score)[:limit]
