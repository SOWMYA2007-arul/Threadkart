"""The demand job against the real schema (PostgreSQL with all migrations applied).

Skipped unless AI_TEST_DATABASE_URL points at a *test* database (name ending in _test), e.g. after
`npm test` has migrated threadkart_test:
    $env:AI_TEST_DATABASE_URL = "postgresql://threadkart:<password>@localhost:5432/threadkart_test"
It truncates the search/demand tables of that database.
"""

import os

import pytest
from psycopg.types.json import Jsonb
from psycopg_pool import ConnectionPool

from demand_intelligence.grouping import CharNgramEmbedder
from demand_intelligence.job import DemandJob

URL = os.environ.get("AI_TEST_DATABASE_URL", "")
pytestmark = pytest.mark.skipif(not URL.rstrip("/").endswith("_test"), reason="AI_TEST_DATABASE_URL (a *_test database) not set")

LAST_WEEK = "(date_trunc('week', now() AT TIME ZONE 'Asia/Kolkata') - interval '3 days') AT TIME ZONE 'Asia/Kolkata'"


@pytest.fixture()
def pool():
    with ConnectionPool(URL, min_size=1, max_size=2, kwargs={"client_encoding": "utf8"}) as p:
        with p.connection() as c:
            c.execute("TRUNCATE search_events, search_queries, query_clusters, demand_runs RESTART IDENTITY CASCADE")
        yield p


def search(conn, query: str | None, actors: range, *, results=0, synthetic=False, assistant: dict | None = None):
    qid = None
    if query:
        qid = conn.execute(
            "INSERT INTO search_queries (normalized_query) VALUES (%s) ON CONFLICT (normalized_query) DO UPDATE SET last_seen_at = now() RETURNING id", (query,)
        ).fetchone()[0]
    for a in actors:
        conn.execute(
            f"""INSERT INTO search_events (actor_hash, query_id, raw_query, search_type, filters, result_count, is_synthetic, created_at)
                VALUES (%s, %s, %s, %s, %s, %s, %s, {LAST_WEEK})""",
            (f"{a:064x}", qid, query, "ASSISTANT" if assistant else "KEYWORD", Jsonb(assistant or {"matchMode": "exact"}), results, synthetic),
        )


def test_job_groups_aggregates_and_suggests_with_k_anonymity(pool):
    with pool.connection() as c:
        search(c, "bamboo fabric", range(1, 7))  # 6 people
        search(c, "bambo fabric", range(7, 9))  # typo, 2 more people
        search(c, None, range(9, 10), assistant={"keywords": ["bamboo"], "relaxed": ["keywords"]})  # assistant request
        search(c, "hemp fabric", range(20, 24))  # 4 people: below k
        search(c, "tencel fabric", range(30, 40), synthetic=True)  # simulated only

    job = DemandJob(pool, min_users=5, window_weeks=4, embedder=CharNgramEmbedder())
    out = job.run()
    assert out["status"] == "OK" and out["queries"] == 4 and out["unclassifiedQueries"] == 0

    with pool.connection() as c:
        clusters = dict(c.execute("SELECT cluster_key, id FROM query_clusters WHERE is_active").fetchall())
        assert set(clusters) == {"r:bamboo", "r:hemp", "r:tencel"}  # "bambo" merged into "bamboo"
        unassigned = c.execute("SELECT count(*) FROM search_events WHERE cluster_id IS NULL").fetchone()[0]
        assert unassigned == 0
        bamboo = clusters["r:bamboo"]
        agg = c.execute(
            "SELECT scope::text, search_count, unique_searchers, zero_result_count, unique_unmet FROM demand_aggregates WHERE grain = 'WEEK' AND cluster_id = %s ORDER BY scope",
            (bamboo,),
        ).fetchall()
        assert agg == [("ALL", 9, 9, 9, 9), ("REAL", 9, 9, 9, 9)]
        opps = c.execute(
            "SELECT o.scope::text, q.cluster_key, o.kind, (o.evidence->>'searchers')::int FROM demand_opportunities o JOIN query_clusters q ON q.id = o.cluster_id ORDER BY 1, 2"
        ).fetchall()
        # hemp (4 people) never appears; tencel only when simulated data is included
        assert opps == [("ALL", "r:bamboo", "SOURCE_NEW", 9), ("ALL", "r:tencel", "SOURCE_NEW", 10), ("REAL", "r:bamboo", "SOURCE_NEW", 9)]
        run = c.execute("SELECT status, method->>'grouping' FROM demand_runs").fetchall()
        assert run == [("OK", "hybrid/char-ngram-tfidf")]

    # Re-running keeps group ids stable (trends compare the same groups week to week).
    job.run()
    with pool.connection() as c:
        assert dict(c.execute("SELECT cluster_key, id FROM query_clusters WHERE is_active").fetchall()) == clusters


class LongNamedEmbedder(CharNgramEmbedder):
    """Same vectors as CharNgramEmbedder, but named like the default sentence-transformers model
    (the assistant's TEXT_EMBED_MODEL), whose name made the grouping label 44 characters long."""

    name = "paraphrase-multilingual-minilm-l12-v2"


def test_job_runs_with_a_long_text_model_name(pool):
    # Regression: query_clusters.method is VARCHAR(40); "hybrid/paraphrase-multilingual-minilm-l12-v2"
    # (44 characters) made every run with searches fail with StringDataRightTruncation.
    with pool.connection() as c:
        search(c, "bamboo fabric", range(1, 7))
    job = DemandJob(pool, min_users=5, window_weeks=4, embedder=LongNamedEmbedder())
    out = job.run()
    assert out["status"] == "OK"
    with pool.connection() as c:
        assert c.execute("SELECT DISTINCT method FROM query_clusters").fetchall() == [("hybrid/semantic",)]
        # the full name is kept in the run record (JSONB, no length limit)
        run = c.execute("SELECT status, method->>'grouping' FROM demand_runs").fetchall()
        assert run == [("OK", "hybrid/paraphrase-multilingual-minilm-l12-v2")]
