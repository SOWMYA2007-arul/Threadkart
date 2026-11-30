"""Offline evaluation of image search: "I photographed a fabric that is in the catalogue. Is it found?"

Protocol
--------
* Gallery: every catalogue image (seed catalogue, one photo per colour variant).
* Queries: catalogue images passed through a *phone-photo simulator* (random crop and reframing,
  rotation, perspective, exposure, white balance, blur, sensor noise, JPEG re-compression; the "hard"
  set adds a strong colour cast and a partial occlusion). Several seeds per image.
* Split: products are split 50/50 by a hash of their key into TUNE and TEST. Descriptor weights and
  the low-confidence threshold are chosen on TUNE only; all headline numbers are on TEST.
* Metrics (product level, after grouping images by product): Recall@1/5/10, MRR; exact-variant
  Recall@1; attribute precision@10 (share of the top 10 with the same pattern AND colour family);
  latency per query embedding.
* Open-set check: the query's own product is removed from the gallery. A good threshold separates
  those top-1 scores ("no true match exists") from normal ones; we report AUC and the chosen cut.

Limitations: the seed images are procedurally generated swatches, not photographs. Numbers measure
robustness to photo distortions and the ranking pipeline; they are not a substitute for a labelled
set of real shopper photos (see docs/evaluation/image-search.md).

Usage (from ai-service/):
    python -m image_search.evaluate                       # fabric descriptor + baselines
    python -m image_search.evaluate --clip                # also CLIP (needs requirements-ml.txt + weights)
    python -m image_search.evaluate --clip --fashion-clip # also FashionCLIP (alternative model, same protocol)
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import time
from dataclasses import dataclass
from datetime import date
from itertools import product as grid
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageEnhance, ImageFilter

from .embedders import _W, HAND_SET_WEIGHTS, FabricDescriptorEmbedder, load_embedder
from .imaging import decode

ROOT = Path(__file__).resolve().parents[2]
SEEDS = ROOT / "database" / "seeds"
REPORT = ROOT / "docs" / "evaluation" / "image-search.md"


@dataclass(frozen=True)
class Item:
    image: str
    product: str
    variant: str
    pattern: str
    family: str
    split: str
    source: str = "images"  # folder under database/seeds the gallery image is read from


def load_catalogue(gallery: str = "illustrations") -> list[Item]:
    """gallery="illustrations": the generated swatches (the original protocol).
    gallery="catalogue": what is actually indexed for the sample catalogue - the real photo in
    database/seeds/photos when one exists, otherwise the illustration (same rule as the indexer)."""
    cat = json.loads((SEEDS / "catalogue.json").read_text(encoding="utf-8"))
    items = []
    for p in cat["products"]:
        split = "tune" if int(hashlib.sha256(p["key"].encode()).hexdigest(), 16) % 2 == 0 else "test"
        for v in p["variants"]:
            if v.get("image") and (SEEDS / "images" / v["image"]).exists():
                src = "photos" if gallery == "catalogue" and (SEEDS / "photos" / v["image"]).exists() else "images"
                items.append(Item(v["image"], p["key"], v["sku"], p["pattern"], v["colourFamily"], split, src))
    return items


# ---------------------------------------------------------------------------- phone-photo simulator


def simulate_photo(img: Image.Image, rng: np.random.Generator, hard: bool = False) -> Image.Image:
    w, h = img.size
    # reframe: crop 55-90% of the side, off-centre
    side = rng.uniform(0.55, 0.9)
    cw, ch = int(w * side * rng.uniform(0.9, 1.1)), int(h * side * rng.uniform(0.9, 1.1))
    cw, ch = min(cw, w), min(ch, h)
    x0, y0 = int(rng.uniform(0, w - cw + 1)), int(rng.uniform(0, h - ch + 1))
    out = img.crop((x0, y0, x0 + cw, y0 + ch))
    # perspective-ish shear + rotation (phone not parallel to the fabric)
    shear = rng.uniform(-0.08, 0.08)
    out = out.transform(out.size, Image.Transform.AFFINE, (1, shear, -shear * out.size[1] / 2, 0, 1, 0), resample=Image.Resampling.BICUBIC, fillcolor=(235, 230, 222))
    out = out.rotate(rng.uniform(-15, 15), resample=Image.Resampling.BICUBIC, fillcolor=(235, 230, 222))
    # exposure, contrast, white balance
    out = ImageEnhance.Brightness(out).enhance(rng.uniform(0.75, 1.3))
    out = ImageEnhance.Contrast(out).enhance(rng.uniform(0.8, 1.2))
    arr = np.asarray(out, dtype=np.float32)
    cast = rng.uniform(0.9, 1.1, size=3) if not hard else rng.uniform(0.78, 1.22, size=3)
    arr = arr * cast
    arr = arr + rng.normal(0, rng.uniform(1, 5), size=arr.shape)  # sensor noise
    out = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8))
    if hard:  # a finger / object covering part of the frame
        d = ImageDraw.Draw(out)
        ow, oh = out.size
        r = int(min(ow, oh) * rng.uniform(0.12, 0.22))
        cx, cy = int(rng.uniform(0, ow)), int(oh - rng.uniform(0, oh * 0.25))
        d.ellipse((cx - r, cy - r * 2, cx + r, cy + r * 2), fill=tuple(int(c) for c in rng.integers(150, 220, 3)))
    out = out.filter(ImageFilter.GaussianBlur(rng.uniform(0, 1.3)))
    scale = rng.uniform(320, 1200) / max(out.size)
    out = out.resize((max(32, int(out.size[0] * scale)), max(32, int(out.size[1] * scale))), Image.Resampling.BILINEAR)
    buf = io.BytesIO()
    out.save(buf, "JPEG", quality=int(rng.integers(50, 86)))
    return decode(buf.getvalue())


# ---------------------------------------------------------------------------- metrics


def rank_products(sims: np.ndarray, gallery: list[Item]) -> tuple[list[str], list[str], float]:
    """Products in rank order (best image per product), the image order, and the top-1 score."""
    order = np.argsort(-sims)
    seen, prods = set(), []
    for i in order:
        p = gallery[i].product
        if p not in seen:
            seen.add(p)
            prods.append(p)
    return prods, [gallery[i].variant for i in order[:1]], float(sims[order[0]])


def metrics(sim: np.ndarray, queries: list[Item], gallery: list[Item]) -> dict:
    r1 = r5 = r10 = mrr = ap_sum = exact = attr = 0.0
    by_product = {g.product: g for g in gallery}
    for qi, q in enumerate(queries):
        prods, top_img, _ = rank_products(sim[qi], gallery)
        rank = prods.index(q.product) + 1 if q.product in prods else 10**6
        r1 += rank <= 1
        r5 += rank <= 5
        r10 += rank <= 10
        mrr += 1 / rank
        ap_sum += (1 / rank) if rank <= len(prods) else 0.0  # AP with exactly one relevant product
        exact += top_img[0] == q.variant
        attr += float(np.mean([by_product[p].pattern == q.pattern and any(g.family == q.family for g in gallery if g.product == p) for p in prods[:10]]))
    n = len(queries)
    return {"recall@1": r1 / n, "recall@5": r5 / n, "recall@10": r10 / n, "mrr": mrr / n, "map": ap_sum / n, "exactVariant@1": exact / n, "attrPrecision@10": attr / n, "queries": n}


def query_latency(embed_one, gallery_vecs: np.ndarray, photos, n: int) -> tuple[float, float]:
    """p50 / p95 milliseconds for ONE query end to end: embed one photo, score the whole gallery, rank.
    Measured one query at a time (no batching), after one warm-up query."""
    n = min(n, len(photos))
    if n == 0:
        return 0.0, 0.0
    embed_one(photos[0])
    times = []
    for i in range(n):
        im = photos[i]
        t0 = time.perf_counter()
        v = embed_one(im)
        np.argsort(-(gallery_vecs @ v))
        times.append((time.perf_counter() - t0) * 1000)
    return float(np.percentile(times, 50)), float(np.percentile(times, 95))


def open_set(sim: np.ndarray, queries: list[Item], gallery: list[Item]) -> tuple[np.ndarray, np.ndarray]:
    """Top-1 scores with the true product present vs removed from the gallery."""
    pos, neg = [], []
    for qi, q in enumerate(queries):
        s = sim[qi]
        pos.append(s.max())
        mask = np.array([g.product != q.product for g in gallery])
        neg.append(s[mask].max())
    return np.array(pos), np.array(neg)


def auc(pos: np.ndarray, neg: np.ndarray) -> float:
    return float((pos[:, None] > neg[None]).mean() + 0.5 * (pos[:, None] == neg[None]).mean())


def pick_threshold(pos: np.ndarray, neg: np.ndarray) -> float:
    """Largest cut that still keeps 95% of true-match queries above it (few false 'low confidence' banners)."""
    return float(np.quantile(pos, 0.05))


# ---------------------------------------------------------------------------- runner


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--clip", action="store_true", help="also evaluate CLIP (needs torch, open_clip and the weights)")
    ap.add_argument("--clip-model", default="ViT-B-32/laion2b_s34b_b79k")
    ap.add_argument("--fashion-clip", action="store_true", help="also evaluate FashionCLIP (needs torch, transformers and the weights)")
    ap.add_argument("--fashion-clip-model", default="patrickjohncyh/fashion-clip")
    ap.add_argument("--seeds", type=int, default=2, help="simulated photos per catalogue image")
    ap.add_argument("--max-images", type=int, default=0, help="limit gallery size for a quick run (0 = all)")
    ap.add_argument("--no-report", action="store_true")
    ap.add_argument("--gallery", choices=["illustrations", "catalogue"], default="illustrations", help="catalogue = real photos where they exist (what is indexed)")
    ap.add_argument("--report-path", default=str(REPORT), help="where to write the Markdown report (default: docs/evaluation/image-search.md)")
    ap.add_argument("--latency-queries", type=int, default=50, help="TEST queries timed one at a time for p50/p95 latency")
    args = ap.parse_args()

    items = load_catalogue(args.gallery)
    if args.max_images:
        items = items[: args.max_images]
    imgs = {it.image: decode((SEEDS / it.source / it.image).read_bytes()) for it in items}
    n_photos = sum(it.source == "photos" for it in items)
    print(f"gallery ({args.gallery}): {len(items)} images ({n_photos} real photos, {len(items) - n_photos} illustrations), {len({i.product for i in items})} products")

    class QueryPhotos:
        """Simulated phone photos, made on demand (each is seeded, so always identical).

        Holding them all at once took ~8 GB with ~600 catalogue images; now only the descriptor
        blocks are kept, and photos are re-created if CLIP needs them.
        """

        def __init__(self, specs: list[tuple[Item, int, bool]]):
            self.specs = specs

        def __len__(self) -> int:
            return len(self.specs)

        def _make(self, spec: tuple[Item, int, bool]) -> Image.Image:
            it, s, hard = spec
            rng = np.random.default_rng(int(hashlib.md5(f"{it.image}|{s}|{hard}".encode()).hexdigest()[:8], 16))  # reproducible
            return simulate_photo(imgs[it.image], rng, hard)

        def __getitem__(self, i):
            if isinstance(i, slice):
                return [self._make(sp) for sp in self.specs[i]]
            return self._make(self.specs[i])

        def __iter__(self):
            return (self._make(sp) for sp in self.specs)

    def make_queries(split: str, hard: bool) -> tuple[list[Item], QueryPhotos]:
        specs = [(it, s, hard) for it in items if it.split == split for s in range(args.seeds)]
        return [sp[0] for sp in specs], QueryPhotos(specs)

    sets = {name: make_queries(split, hard) for name, split, hard in [("tune", "tune", False), ("test", "test", False), ("test-hard", "test", True)]}
    print({k: len(v[0]) for k, v in sets.items()}, "queries")

    # ---- fabric descriptor: compute blocks once, tune weights on TUNE
    fd = FabricDescriptorEmbedder()
    t0 = time.perf_counter()
    gal_blocks = [fd.blocks(imgs[it.image]) for it in items]
    per_img_ms = (time.perf_counter() - t0) / len(items) * 1000
    stack = lambda bl: {k: np.stack([b[k] for b in bl]) for k in _W}  # noqa: E731
    G = stack(gal_blocks)
    Q = {k: stack([fd.blocks(im) for im in v[1]]) for k, v in sets.items()}

    def descriptor_sim(set_name: str, weights: dict) -> np.ndarray:
        return fd.combine(Q[set_name], weights) @ fd.combine(G, weights).T

    candidates = []
    for sp, lb, orr, lay in grid([0.3, 0.6, 0.9, 1.3], [0.3, 0.55, 0.8, 1.1], [0.15, 0.25, 0.45, 0.7], [0.2, 0.35, 0.6, 0.9]):
        w = {**_W, "spectrum": sp, "lbp": lb, "orient": orr, "layout": lay}
        m = metrics(descriptor_sim("tune", w), sets["tune"][0], items)
        candidates.append((m["mrr"], w))
    best_w = max(candidates, key=lambda c: c[0])[1]
    print("best weights on TUNE:", best_w)

    systems: dict[str, dict] = {}

    def evaluate(name: str, sim_fn, ms: float, note: str, latency: tuple[float, float] = (0.0, 0.0)) -> None:
        res = {k: metrics(sim_fn(k), sets[k][0], items) for k in ("test", "test-hard")}
        pos, neg = open_set(sim_fn("tune"), sets["tune"][0], items)
        tpos, tneg = open_set(sim_fn("test"), sets["test"][0], items)
        thr = pick_threshold(pos, neg)
        res["openSet"] = {"aucTest": auc(tpos, tneg), "thresholdFromTune": thr, "testTrueMatchesAbove": float((tpos >= thr).mean()), "testNoMatchFlagged": float((tneg < thr).mean())}
        res["msPerImage"] = ms
        res["latencyP50"], res["latencyP95"] = latency
        res["note"] = note
        systems[name] = res
        print(name, {k: round(v, 3) for k, v in res["test"].items() if isinstance(v, float)}, "| hard R@1", round(res["test-hard"]["recall@1"], 3))

    rng = np.random.default_rng(0)
    evaluate("Random ranking", lambda k: rng.random((len(sets[k][0]), len(items))), 0.0, "chance level")
    colour_only = {k: (1.0 if k == "colour" else 0.0) for k in _W}
    evaluate("Colour histogram only", lambda k: descriptor_sim(k, colour_only), per_img_ms, "Lab histogram block alone")
    evaluate("Fabric descriptor (hand-set weights)", lambda k: descriptor_sim(k, HAND_SET_WEIGHTS), per_img_ms, "colour + layout + LBP + orientation + spectrum")
    fd_lat = query_latency(lambda im: fd.embed([im])[0], fd.combine(G, _W), sets["test"][1], args.latency_queries)
    evaluate("Fabric descriptor (shipped weights)", lambda k: descriptor_sim(k, _W), per_img_ms, "weights currently in embedders.py", fd_lat)
    evaluate("Fabric descriptor (grid search on TUNE, this run)", lambda k: descriptor_sim(k, best_w), per_img_ms, json.dumps({k: best_w[k] for k in ("spectrum", "lbp", "orient", "layout")}))

    if args.clip:
        clip, reason = load_embedder("clip", args.clip_model, allow_fallback=False)
        t0 = time.perf_counter()
        GC = np.concatenate([clip.embed([imgs[it.image] for it in items[i : i + 32]]) for i in range(0, len(items), 32)])
        ms = (time.perf_counter() - t0) / len(items) * 1000
        QC = {k: np.concatenate([clip.embed(v[1][i : i + 32]) for i in range(0, len(v[1]), 32)]) for k, v in sets.items()}
        lat = query_latency(lambda im: clip.embed([im])[0], GC, sets["test"][1], args.latency_queries)
        evaluate(f"CLIP {args.clip_model}", lambda k: QC[k] @ GC.T, ms, "open_clip, zero-shot (no fine-tuning)", lat)

    if args.fashion_clip:
        from .fashion_clip import FashionClipEmbedder  # noqa: PLC0415

        fc = FashionClipEmbedder(args.fashion_clip_model)
        t0 = time.perf_counter()
        GF = np.concatenate([fc.embed([imgs[it.image] for it in items[i : i + 32]]) for i in range(0, len(items), 32)])
        ms = (time.perf_counter() - t0) / len(items) * 1000
        QF = {k: np.concatenate([fc.embed(v[1][i : i + 32]) for i in range(0, len(v[1]), 32)]) for k, v in sets.items()}
        lat = query_latency(lambda im: fc.embed([im])[0], GF, sets["test"][1], args.latency_queries)
        evaluate(f"FashionCLIP {args.fashion_clip_model}", lambda k: QF[k] @ GF.T, ms, "transformers CLIPModel, fashion fine-tuned (no ThreadKart tuning)", lat)

    if not args.no_report:
        write_report(systems, items, sets, args)


def write_report(systems: dict, items: list[Item], sets: dict, args) -> None:
    report = Path(args.report_path)
    report.parent.mkdir(parents=True, exist_ok=True)
    pct = lambda x: f"{x * 100:.1f}%"  # noqa: E731
    rows = []
    for name, r in systems.items():
        t, h, o = r["test"], r["test-hard"], r["openSet"]
        lat = f"{r['latencyP50']:.0f} / {r['latencyP95']:.0f}" if r.get("latencyP95") else "–"
        rows.append(f"| {name} | {pct(t['recall@1'])} | {pct(t['recall@5'])} | {pct(t['recall@10'])} | {t['mrr']:.3f} | {t['map']:.3f} | {pct(t['exactVariant@1'])} | {pct(t['attrPrecision@10'])} | {pct(h['recall@1'])} | {o['aucTest']:.3f} | {r['msPerImage']:.1f} | {lat} |")
    thr_rows = [f"| {n} | {r['openSet']['thresholdFromTune']:.3f} | {pct(r['openSet']['testTrueMatchesAbove'])} | {pct(r['openSet']['testNoMatchFlagged'])} |" for n, r in systems.items() if not n.startswith("Random")]
    clip_line = "" if args.clip else "\n> **CLIP is not in this table yet.** It was not run here. Run `python -m image_search.evaluate --clip` on your machine after `pip install -r requirements-ml.txt`; the command rewrites this report with a CLIP row.\n"
    n_photos = sum(it.source == "photos" for it in items)
    gallery_line = (
        f"{n_photos} real photos (database/seeds/photos) and {len(items) - n_photos} generated illustrations: the same images the indexer stores for the sample catalogue"
        if args.gallery == "catalogue"
        else "generated illustrations (database/seeds/images)"
    )
    report.write_text(
        f"""# Image search evaluation

_Generated by `python -m image_search.evaluate{' --clip' if args.clip else ''}{' --fashion-clip' if args.fashion_clip else ''}{' --gallery ' + args.gallery if args.gallery != 'illustrations' else ''}` on {date.today().isoformat()}. Do not edit by hand._
{clip_line}
## Question
A shopper photographs a fabric that **is** in the catalogue. Does photo search put that product first?

## Data and protocol
- **Gallery:** {len(items)} catalogue images ({len({i.product for i in items})} products, one photo per colour variant) from the seed catalogue: {gallery_line}.
- **Queries:** each catalogue image passed through a phone-photo simulator ({args.seeds} random photos per image): off-centre reframing (55–90%), rotation ±15°, shear, exposure ×0.75–1.3, contrast, white-balance cast ±10%, sensor noise, blur, resizing to 320–1200 px, JPEG quality 50–85. The **hard** set adds a ±22% colour cast and an object covering part of the frame.
- **Split:** products are split by a hash of their key into TUNE ({len(sets['tune'][0])} queries) and TEST ({len(sets['test'][0])} queries; {len(sets['test-hard'][0])} hard). Descriptor weights and thresholds are chosen on TUNE only; every number below is on TEST.
- **Metrics:** product-level Recall@k and MRR (images grouped by product, best photo wins); *exact variant@1* = the top image is the very colour photographed; *attribute P@10* = share of the top 10 products with the same pattern and colour family (a softer "looks similar" measure); *open-set AUC* = how well the top-1 score separates "true product present" from "true product removed from the gallery"; *mAP* = mean average precision over queries (each query has exactly one correct product, so AP = 1/rank and mAP equals MRR here; it will differ once a query can have several acceptable products); *p50 / p95 ms per query* = end-to-end time for one query (embed one photo, score the gallery, rank), measured one query at a time on {args.latency_queries} TEST queries after a warm-up.
- **Limits:** queries are simulated photos *of the catalogue images themselves*, so these numbers measure robustness to phone-photo distortions, not real shopper photos of different items. Treat them as an upper bound until a labelled set of real query photos is added.

## Results (TEST split)

| System | R@1 | R@5 | R@10 | MRR | mAP | Exact variant@1 | Attribute P@10 | Hard R@1 | Open-set AUC | ms / image (CPU) | p50 / p95 ms per query |
|---|---|---|---|---|---|---|---|---|---|---|---|
{chr(10).join(rows)}

## Low-confidence threshold
The UI warns "no close match" when the top-1 similarity is below a threshold. It is set on TUNE so that 95% of genuine matches stay above it.

| System | Threshold | TEST genuine matches above | TEST "no match" correctly flagged |
|---|---|---|---|
{chr(10).join(thr_rows)}

## Reading the results
- The **fabric descriptor** is a classical baseline (no neural network): colour histogram, colour layout, LBP texture, gradient orientations and Fourier spectrum. It is robust to reframing and mild lighting changes but has no notion of *what* a motif is, and strong colour casts hurt it (see Hard R@1).
- **Colour only** shows how much the texture blocks add on top of colour. Tuning the block weights on TUNE is what moved the descriptor from the hand-set to the shipped weights.
- **Open-set AUC near 0.5 is a real weakness of the descriptor:** its top-1 score barely changes when the true product is missing, so the "no close match" banner catches only obvious misses. Don't rely on it with the descriptor.
- **CLIP** is the production model. It is expected to be much stronger on real photos, which contain backgrounds, folds and lighting the simulator does not model.

## Limitations
1. Seed images are procedurally generated swatches, not photographs; the simulator approximates phone photos. These numbers validate robustness and the ranking pipeline, **not** real-world quality.
2. Ground truth is "the same product". It ignores near-duplicates in the catalogue (e.g. two sellers' plain navy cotton), which lowers Recall@1 for solid colours even when results look right; attribute P@10 captures that softer notion.
3. Next step before launch: collect 100–200 real shopper photos with labels (consented) and re-run this script with them as queries.

## Raw numbers
```json
{json.dumps(systems, indent=2)}
```
""",
        encoding="utf-8",
    )
    print(f"wrote {report}")


if __name__ == "__main__":
    main()
