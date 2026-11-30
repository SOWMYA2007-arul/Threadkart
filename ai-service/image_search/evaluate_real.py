"""Evaluation on REAL query photos against the embeddings stored in the database (read-only).

The simulated benchmark (image_search.evaluate) photographs the catalogue's own images. This one uses
photos you took or collected, each labelled with the catalogue products that count as a correct answer,
and searches exactly like the live API: embed the photo, fetch the nearest stored images for the model,
keep the best image per product, drop products that are not ACTIVE (the API does the same), rank.

    python -m image_search.evaluate_real --queries /q/queries.csv --photos /q/photos --models clip fashion-clip \\
        --text-results /q/text-results.json --report /q/real-eval.md

queries.csv columns (UTF-8, header row):
    query_id           unique id, e.g. q001
    file               photo file name inside --photos
    split              tune | test   (choose thresholds/weights on tune; report test)
    relevant_slugs     catalogue product slugs that count as correct, separated by ";"
                       (put the exact product first if the photo shows one; similar acceptable products after it)
    text_description   what a shopper would type for this photo (used by the text-search comparison)
    notes              optional

Database access is a read-only session (default_transaction_read_only=on). Nothing is written. The query
photos are read from disk only; they are not stored anywhere.
"""

from __future__ import annotations

import argparse
import csv
import json
import time
from dataclasses import dataclass
from datetime import date
from pathlib import Path

import numpy as np
from psycopg_pool import ConnectionPool

from .imaging import BadImage, decode
from .store import PgVectorIndex, group_by_product

CANDIDATE_IMAGES = 200  # same as the live API (routes.CANDIDATE_IMAGES)
RANK_DEPTH = 60  # products kept per query (live API maximum)
READ_ONLY = "-c default_transaction_read_only=on"


@dataclass(frozen=True)
class Query:
    query_id: str
    file: str
    split: str
    relevant: tuple[str, ...]
    text: str


def load_queries(path: Path) -> list[Query]:
    out, seen = [], set()
    with path.open(encoding="utf-8-sig", newline="") as f:
        for i, row in enumerate(csv.DictReader(f), start=2):
            qid = (row.get("query_id") or "").strip()
            rel = tuple(s.strip() for s in (row.get("relevant_slugs") or "").split(";") if s.strip())
            split = (row.get("split") or "").strip().lower()
            if not qid or not (row.get("file") or "").strip() or not rel or split not in ("tune", "test"):
                raise ValueError(f"{path.name} line {i}: need query_id, file, split (tune|test) and at least one relevant slug")
            if qid in seen:
                raise ValueError(f"{path.name} line {i}: duplicate query_id {qid!r}")
            seen.add(qid)
            out.append(Query(qid, row["file"].strip(), split, rel, (row.get("text_description") or "").strip()))
    return out


def score(ranked: list[str], relevant: tuple[str, ...]) -> dict:
    """Recall@k (any relevant product in the top k), reciprocal rank of the first hit, and average precision
    over ALL relevant products (several acceptable products per query are allowed)."""
    rel = set(relevant)
    hits, ap, first = 0, 0.0, None
    for i, slug in enumerate(ranked, start=1):
        if slug in rel:
            hits += 1
            ap += hits / i
            first = first or i
    return {
        "r1": float(first is not None and first <= 1),
        "r5": float(first is not None and first <= 5),
        "r10": float(first is not None and first <= 10),
        "rr": 1 / first if first else 0.0,
        "ap": ap / len(rel),
        "exact1": float(bool(ranked) and ranked[0] == relevant[0]),
    }


def summarise(per_query: list[dict]) -> dict:
    if not per_query:
        return {"n": 0}
    keys = ("r1", "r5", "r10", "rr", "ap", "exact1")
    return {"n": len(per_query), **{k: float(np.mean([q[k] for q in per_query])) for k in keys}}


def percentiles(ms: list[float]) -> tuple[float, float]:
    return (float(np.percentile(ms, 50)), float(np.percentile(ms, 95))) if ms else (0.0, 0.0)


def active_slugs(pool) -> dict[str, str]:
    with pool.connection() as conn:
        return {pid: slug for pid, slug in conn.execute("SELECT id::text, slug FROM products WHERE status = 'ACTIVE'").fetchall()}


def load_model(model: str, settings_like):
    if model == "clip":
        from .embedders import load_embedder  # noqa: PLC0415

        return load_embedder("clip", settings_like["clip_spec"], allow_fallback=False)[0]
    from .fashion_clip import FashionClipEmbedder  # noqa: PLC0415

    return FashionClipEmbedder(settings_like["fashion_repo"])


def run_model(
    model_name: str, embed_one, index, slugs: dict[str, str], queries: list[Query], photos: Path
) -> tuple[dict[str, list[str]], list[float], list[str]]:
    ranked, times, problems = {}, [], []
    for q in queries:
        try:
            img = decode((photos / q.file).read_bytes())
        except (OSError, BadImage) as err:
            problems.append(f"{q.query_id}: cannot read {q.file} ({err})")
            continue
        t0 = time.perf_counter()
        hits = index.search(embed_one(img), CANDIDATE_IMAGES)
        products = [h for h in group_by_product(hits, len(hits) or 1) if h.product_id in slugs][:RANK_DEPTH]
        times.append((time.perf_counter() - t0) * 1000)
        ranked[q.query_id] = [slugs[h.product_id] for h in products]
    return ranked, times, problems


def evaluate(systems: dict[str, dict], queries: list[Query]) -> dict:
    """systems: name -> {"ranked": {query_id: [slugs]}, "latency": (p50, p95)}. Scores per split."""
    out = {}
    for name, s in systems.items():
        res = {}
        for split in ("tune", "test"):
            qs = [q for q in queries if q.split == split and q.query_id in s["ranked"]]
            res[split] = summarise([score(s["ranked"][q.query_id], q.relevant) for q in qs])
        res["latency"] = s["latency"]
        res["missing"] = len([q for q in queries if q.query_id not in s["ranked"]])
        out[name] = res
    return out


def write_report(path: Path, results: dict, queries: list[Query], notes: list[str]) -> None:
    pct = lambda x: f"{x * 100:.1f}%"  # noqa: E731
    rows = []
    for name, r in results.items():
        t = r["test"]
        lat = f"{r['latency'][0]:.0f} / {r['latency'][1]:.0f}" if r["latency"][1] else "–"
        if t.get("n"):
            rows.append(
                f"| {name} | {t['n']} | {pct(t['r1'])} | {pct(t['r5'])} | {pct(t['r10'])} | {t['rr']:.3f} | {t['ap']:.3f} | {pct(t['exact1'])} | {lat} | {r['missing']} |"
            )
        else:
            rows.append(f"| {name} | 0 | – | – | – | – | – | – | {lat} | {r['missing']} |")
    n_tune = sum(q.split == "tune" for q in queries)
    multi = sum(len(q.relevant) > 1 for q in queries)
    path.write_text(
        f"""# Image search evaluation on real query photos

_Generated by `python -m image_search.evaluate_real` on {date.today().isoformat()}. Do not edit by hand._

- **Queries:** {len(queries)} labelled photos ({n_tune} TUNE, {len(queries) - n_tune} TEST); {multi} have more than one acceptable product.
- **Search path:** the same as the live API: embed the photo, nearest {CANDIDATE_IMAGES} stored images for the model, best image per product, ACTIVE products only. Database read-only.
- **Metrics (TEST):** R@k = a correct product in the top k; MRR = 1 / rank of the first correct product; mAP = average precision over *all* acceptable products; exact@1 = the first listed product (the exact item) is ranked first; latency = one query end to end (embedding + database search; text search: the API's search query).
- **Text search** uses each query's `text_description` with the website's own search (searchProgressive), so it measures typing a description, not the photo.

| System | TEST queries | R@1 | R@5 | R@10 | MRR | mAP | exact@1 | p50 / p95 ms | not run |
|---|---|---|---|---|---|---|---|---|---|
{chr(10).join(rows)}

{chr(10).join("- " + n for n in notes) if notes else ""}
""",
        encoding="utf-8",
    )


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="python -m image_search.evaluate_real", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--queries", required=True, type=Path)
    ap.add_argument("--photos", required=True, type=Path)
    ap.add_argument("--models", nargs="+", choices=["clip", "fashion-clip"], default=["clip", "fashion-clip"])
    ap.add_argument("--text-results", type=Path, help="JSON written by backend/scripts/eval-text-search.ts (optional)")
    ap.add_argument("--report", required=True, type=Path)
    args = ap.parse_args(argv)

    from core.config import get_settings  # noqa: PLC0415

    from .fashion_clip import MODEL_NAME as FASHION_NAME  # noqa: PLC0415
    from .registry import clip_model_name  # noqa: PLC0415

    settings = get_settings()
    queries = load_queries(args.queries)
    print(f"{len(queries)} queries ({sum(q.split == 'test' for q in queries)} TEST)")
    systems, notes = {}, []
    kwargs = {"application_name": "threadkart-eval-real", "client_encoding": "utf8", "options": READ_ONLY}
    with ConnectionPool(settings.database_url, min_size=1, max_size=2, open=True, kwargs=kwargs) as pool:
        slugs = active_slugs(pool)
        known = set(slugs.values())
        unknown = sorted({s for q in queries for s in q.relevant} - known)
        if unknown:
            notes.append(f"{len(unknown)} relevant slug(s) are not ACTIVE products and can never be found: {', '.join(unknown[:10])}")
        for model in args.models:
            emb = load_model(model, {"clip_spec": settings.image_embed_model, "fashion_repo": settings.fashion_clip_model})
            name = clip_model_name(settings.image_embed_model) if model == "clip" else FASHION_NAME
            index = PgVectorIndex(pool, name)
            if index.count() == 0:
                notes.append(f"{name}: no stored embeddings; skipped")
                continue
            embed_one = lambda im, e=emb: e.embed([im])[0]  # noqa: E731
            embed_one(decode((args.photos / queries[0].file).read_bytes()))  # warm-up, not timed
            ranked, times, problems = run_model(name, embed_one, index, slugs, queries, args.photos)
            notes.extend(problems)
            label = "OpenCLIP (photo)" if model == "clip" else "FashionCLIP (photo)"
            systems[label] = {"ranked": ranked, "latency": percentiles(times)}
            print(f"{label}: {len(ranked)} queries searched")
    if args.text_results:
        data = json.loads(args.text_results.read_text(encoding="utf-8"))
        systems["Text search (description)"] = {"ranked": data["ranked"], "latency": tuple(data.get("latency", (0.0, 0.0)))}
    results = evaluate(systems, queries)
    args.report.parent.mkdir(parents=True, exist_ok=True)
    write_report(args.report, results, queries, notes)
    args.report.with_suffix(".json").write_text(
        json.dumps({"results": results, "ranked": {k: v["ranked"] for k, v in systems.items()}}, indent=1), encoding="utf-8"
    )
    for name, r in results.items():
        t = r["test"]
        print(name, {k: round(v, 3) for k, v in t.items() if isinstance(v, float)}, "| TEST n", t.get("n", 0))
    print(f"wrote {args.report} (+ .json)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
