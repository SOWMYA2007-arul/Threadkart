"""Controlled image indexing, one model at a time. Nothing here runs unless you start it.

    python -m image_search.index_cli status                           # read-only: counts per model
    python -m image_search.index_cli estimate --model fashion-clip    # read-only: pending count + timing on a sample (in memory)
    python -m image_search.index_cli run --model clip --limit 20      # WRITES up to 20 new embeddings
    python -m image_search.index_cli run --model clip --all           # WRITES every pending image

Models: clip (OpenCLIP baseline), fashion-clip (FashionCLIP alternative), fabric (descriptor).
`status` and `estimate` use a read-only database session. `run` only inserts rows for the chosen
model (image_embeddings + image_embedding_failures); other models' rows are never touched, and it
does not clear earlier failure records in bulk (failed images are retried by the normal back-off rules).

    python -m image_search.index_cli run --model clip --limit 20 --keep-failure-records

--keep-failure-records: never write to image_embedding_failures. Normally a successful image deletes its
old failure record and a failed image updates its record; with this flag both are skipped, so every
existing failure record stays byte-for-byte as it was. Failed images are only listed in the output.
"""

from __future__ import annotations

import argparse
import json
import sys
import time

from psycopg_pool import ConnectionPool

from core.config import get_settings
from core.main import seed_media_dirs

from .embedders import Embedder, FabricDescriptorEmbedder, load_embedder
from .fetch import FetchError, ImageFetcher
from .imaging import BadImage, decode
from .indexer import Indexer
from .registry import clip_model_name
from .store import ImageRow, PgVectorIndex, _vec_literal

READ_ONLY = "-c default_transaction_read_only=on"
MAX_LIMIT = 100


class KeepFailuresIndex(PgVectorIndex):
    """PgVectorIndex that never writes to image_embedding_failures (for --keep-failure-records).

    upsert(): the same INSERT into image_embeddings as PgVectorIndex.upsert, without the DELETE of the
    image's failure record. mark_failed(): records the failure in memory for the report, not in the
    database.
    """

    def __init__(self, pool, model: str):
        super().__init__(pool, model)
        self.failed: list[tuple[str, str]] = []

    def upsert(self, rows: list[tuple[ImageRow, object, list[dict]]]) -> None:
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

    def mark_failed(self, image_id: str, error: str) -> None:
        self.failed.append((image_id, error[:200]))


def load_model(model: str, settings) -> Embedder:
    """The requested model, with no silent fallback (indexing the wrong model would be worse than failing)."""
    if model == "fabric":
        return FabricDescriptorEmbedder()
    if model == "clip":
        return load_embedder("clip", settings.image_embed_model, allow_fallback=False)[0]
    from .fashion_clip import FashionClipEmbedder  # noqa: PLC0415

    emb = FashionClipEmbedder(settings.fashion_clip_model, settings.fashion_clip_revision or None)
    print(f"FashionCLIP {settings.fashion_clip_model} weights revision: {emb.revision or 'unknown'}")
    return emb


def model_name(model: str, settings) -> str:
    from .fashion_clip import MODEL_NAME  # noqa: PLC0415 (no torch needed for the name)

    return {"clip": clip_model_name(settings.image_embed_model), "fashion-clip": MODEL_NAME, "fabric": "fabric-descriptor-v1"}[model]


def pool_for(settings, read_only: bool) -> ConnectionPool:
    kwargs = {"application_name": "threadkart-index-cli", "client_encoding": "utf8"}
    if read_only:
        kwargs["options"] = READ_ONLY
    return ConnectionPool(settings.database_url, min_size=1, max_size=2, open=True, kwargs=kwargs)


def cmd_status(settings) -> None:
    with pool_for(settings, read_only=True) as pool, pool.connection() as conn:
        total = conn.execute("SELECT count(*) FROM product_images").fetchone()[0]
        emb = dict(conn.execute("SELECT model_name, count(*) FROM image_embeddings GROUP BY 1").fetchall())
        fail = dict(conn.execute("SELECT model_name, count(*) FROM image_embedding_failures GROUP BY 1").fetchall())
        # A failure record whose image now HAS an embedding for the same model is historical: the image was
        # indexed later (e.g. with --keep-failure-records). "Open" failures have no embedding yet.
        hist = dict(
            conn.execute(
                """SELECT f.model_name, count(*) FROM image_embedding_failures f
                     JOIN image_embeddings e ON e.product_image_id = f.product_image_id AND e.model_name = f.model_name
                    GROUP BY 1"""
            ).fetchall()
        )
    print(f"product images: {total}")
    for m in sorted(set(emb) | set(fail) | {model_name("clip", settings), model_name("fashion-clip", settings)}):
        f, h = fail.get(m, 0), hist.get(m, 0)
        print(
            f"  {m:28} embedded {emb.get(m, 0):5}   not embedded {total - emb.get(m, 0):5}   failure records {f:5} (historical, image since embedded: {h}; open: {f - h})"
        )


def cmd_estimate(settings, model: str, sample: int) -> None:
    name = model_name(model, settings)
    with pool_for(settings, read_only=True) as pool:
        pending = PgVectorIndex(pool, name).pending(100_000)
    print(f"{name}: {len(pending)} image(s) would be indexed by `run --all`")
    if not pending:
        return
    emb = load_model(model, settings)
    fetcher = ImageFetcher(settings.media_base_url, settings.allowed_hosts, seed_dirs=seed_media_dirs(settings))
    images = []
    for row in pending[:sample]:
        try:
            images.append(decode(fetcher.get(row.url)))
        except (FetchError, BadImage) as err:
            print(f"  could not read {row.url}: {err}")
    if not images:
        print("no sample image could be read; check SEED_MEDIA_DIRS / MEDIA_BASE_URL")
        return
    emb.embed(images[:1])  # warm-up, not timed
    t0 = time.perf_counter()
    vecs = emb.embed(images)
    per = (time.perf_counter() - t0) / len(images)
    print(f"sample: {len(images)} image(s) embedded in memory (nothing saved), {per * 1000:.0f} ms per image, vector dim {vecs.shape[1]}")
    print(f"estimated time for all {len(pending)}: about {per * len(pending) / 60:.1f} min (plus image loading)")


def cmd_run(settings, model: str, limit: int | None, yes: bool, keep_failures: bool = False) -> int:
    name = model_name(model, settings)
    scope = f"up to {limit}" if limit else "ALL pending"
    fail_note = "existing failure records are left untouched" if keep_failures else "failure records of indexed images are deleted"
    if not yes:
        answer = input(f"This will add {scope} embeddings for {name} to the database ({fail_note}). Type yes to continue: ")
        if answer.strip().lower() != "yes":
            print("cancelled; nothing was written")
            return 1
    emb = load_model(model, settings)
    if emb.name != name:
        raise SystemExit(f"model loaded as {emb.name!r} but expected {name!r}; nothing was written")
    fetcher = ImageFetcher(settings.media_base_url, settings.allowed_hosts, seed_dirs=seed_media_dirs(settings))
    with pool_for(settings, read_only=False) as pool:
        index = KeepFailuresIndex(pool, name) if keep_failures else PgVectorIndex(pool, name)
        before = index.count()
        indexer = Indexer(index, emb, fetcher, batch_size=limit or settings.index_batch_size)
        t0 = time.perf_counter()
        done = indexer.run_once(max_batches=1 if limit else 1000)
        secs = time.perf_counter() - t0
        after = index.count()
    print(f"{name}: embedded {done} image(s) in {secs:.1f} s; rows for this model {before} -> {after}; failed {indexer.stats.failed}")
    if indexer.stats.last_error:
        print(f"last error: {indexer.stats.last_error}")
    if keep_failures:
        print(f"--keep-failure-records: image_embedding_failures was not written; {len(index.failed)} image(s) failed this run")
        for image_id, err in index.failed:
            print(f"  failed {image_id}: {err}")
    return 0


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="python -m image_search.index_cli", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("status", help="read-only counts per model")
    est = sub.add_parser("estimate", help="read-only: pending count and timing on a few images")
    est.add_argument("--model", choices=["clip", "fashion-clip", "fabric"], required=True)
    est.add_argument("--sample", type=int, default=5)
    run = sub.add_parser("run", help="WRITES embeddings for one model")
    run.add_argument("--model", choices=["clip", "fashion-clip", "fabric"], required=True)
    g = run.add_mutually_exclusive_group(required=True)
    g.add_argument("--limit", type=int, help=f"index at most this many images (1-{MAX_LIMIT})")
    g.add_argument("--all", action="store_true", help="index every pending image")
    run.add_argument("--yes", action="store_true", help="skip the confirmation prompt")
    run.add_argument("--keep-failure-records", action="store_true", help="never delete or update image_embedding_failures rows")
    args = ap.parse_args(argv)

    settings = get_settings()
    if settings.vector_store != "pgvector":
        raise SystemExit("index_cli works with VECTOR_STORE=pgvector only")
    if args.cmd == "status":
        cmd_status(settings)
        return 0
    if args.cmd == "estimate":
        cmd_estimate(settings, args.model, max(1, min(args.sample, 20)))
        return 0
    if args.limit is not None and not 1 <= args.limit <= MAX_LIMIT:
        raise SystemExit(f"--limit must be between 1 and {MAX_LIMIT} (use --all for everything)")
    return cmd_run(settings, args.model, args.limit, args.yes, args.keep_failure_records)


if __name__ == "__main__":
    sys.exit(main())
