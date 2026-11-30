"""Exercises PgVectorIndex against real PostgreSQL + pgvector.

Skipped unless AI_TEST_DATABASE_URL points at a server with the extension (the Docker `db` service has it):
    $env:AI_TEST_DATABASE_URL = "postgresql://threadkart:<password>@localhost:5432/threadkart_test"
Uses session-local TEMP tables with the production names, so it never touches real data.
"""

import os

import numpy as np
import pytest

from image_search.store import ImageRow, PgVectorIndex

URL = os.environ.get("AI_TEST_DATABASE_URL")
pytestmark = [pytest.mark.pgvector, pytest.mark.skipif(not URL, reason="AI_TEST_DATABASE_URL not set")]

DDL = """
CREATE EXTENSION IF NOT EXISTS vector;
CREATE TEMP TABLE product_images (id uuid PRIMARY KEY, product_id uuid NOT NULL, url text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
CREATE TEMP TABLE image_embeddings (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), product_image_id uuid NOT NULL REFERENCES product_images(id) ON DELETE CASCADE,
  product_id uuid NOT NULL, model_name varchar(80) NOT NULL, embedding vector(3) NOT NULL, dominant_colours jsonb NOT NULL DEFAULT '[]',
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (product_image_id, model_name));
CREATE INDEX ON image_embeddings USING hnsw (embedding vector_cosine_ops) WHERE model_name = 'm';
CREATE TEMP TABLE image_embedding_failures (product_image_id uuid NOT NULL REFERENCES product_images(id) ON DELETE CASCADE, model_name varchar(80) NOT NULL,
  attempts int NOT NULL DEFAULT 1, last_error text, last_attempt_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (product_image_id, model_name));
"""


@pytest.fixture()
def index():
    from psycopg_pool import ConnectionPool

    pool = ConnectionPool(URL, min_size=1, max_size=1, open=True, kwargs={"autocommit": True, "client_encoding": "utf8"})
    with pool.connection() as c:
        c.execute(DDL)
    yield PgVectorIndex(pool, "m")
    pool.close()  # temp tables vanish with the session


def test_pending_upsert_search_failures_and_cascade(index):
    ids = ["00000000-0000-0000-0000-00000000000" + str(i) for i in range(1, 4)]
    prod = ["10000000-0000-0000-0000-000000000001", "10000000-0000-0000-0000-000000000001", "10000000-0000-0000-0000-000000000002"]
    with index.pool.connection() as c:
        for i, p in zip(ids, prod, strict=True):
            c.execute("INSERT INTO product_images (id, product_id, url) VALUES (%s, %s, '/media/x')", (i, p))
    pending = index.pending(10)
    assert [r.image_id for r in pending] == ids
    v = np.eye(3, dtype=np.float32)
    index.upsert([(ImageRow(ids[0], prod[0], ""), v[0], [{"hex": "#000000"}]), (ImageRow(ids[1], prod[1], ""), v[1], [])])
    index.mark_failed(ids[2], "boom")
    assert index.pending(10) == []  # third one is backing off
    assert index.count() == 2
    hits = index.search(np.array([0.9, 0.1, 0], dtype=np.float32), 5)
    assert [h.image_id for h in hits] == ids[:2] and hits[0].score > hits[1].score
    with index.pool.connection() as c:
        c.execute("DELETE FROM product_images WHERE id = %s", (ids[0],))
    assert index.count() == 1
