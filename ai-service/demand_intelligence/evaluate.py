"""Evaluates demand grouping and trend detection; writes docs/evaluation/demand-intelligence.md.

    python -m demand_intelligence.evaluate              # lexicon + character n-grams (no downloads)
    python -m demand_intelligence.evaluate --sentence   # also the multilingual sentence model (needs requirements-ml.txt)

Thresholds are chosen on the DEV split and reported on TEST, which was not looked at while writing rules.
"""

from __future__ import annotations

import argparse
import json
import math
import random
from collections import Counter, defaultdict
from datetime import date
from pathlib import Path

from .grouping import CharNgramEmbedder, SentenceEmbedderAdapter, bcubed, group_exact, group_hybrid, group_vectors
from .stats import trend

HERE = Path(__file__).resolve().parent
OUT = HERE.parents[1] / "docs" / "evaluation" / "demand-intelligence.md"


def load() -> list[dict]:
    return [json.loads(line) for line in (HERE / "eval" / "queries.jsonl").read_text(encoding="utf-8").splitlines() if line.strip()]


def score(method, rows) -> dict:
    gold = {r["q"]: r["gold"] for r in rows}
    g = method([(r["q"], 1.0) for r in rows])
    p, r, f = bcubed(g.assignment, gold)
    groups = len({v or f"_{q}" for q, v in g.assignment.items()})
    return {"p": p, "r": r, "f": f, "groups": groups, "gold_groups": len(set(gold.values())), "assignment": g.assignment, "name": g.method}


def tune(make, rows, grid) -> float:
    best = max(grid, key=lambda t: (round(score(lambda qs, t=t: make(qs, t), rows)["f"], 4), t))
    return best


def errors(res: dict, rows: list[dict], limit: int = 12) -> list[str]:
    """Gold groups split across predicted groups, and predicted groups that mix gold groups."""
    by_gold: dict[str, Counter] = defaultdict(Counter)
    by_pred: dict[str, set[str]] = defaultdict(set)
    for r in rows:
        k = res["assignment"].get(r["q"]) or f"(unclassified) {r['q']}"
        by_gold[r["gold"]][k] += 1
        by_pred[k].add(r["gold"])
    out = []
    for gname, preds in sorted(by_gold.items()):
        if len(preds) > 1:
            parts = [f"`{k or '∅'}` ×{n}" for k, n in preds.most_common()]
            out.append(f"split: **{gname}** → " + ", ".join(parts))
    for k, golds in sorted(by_pred.items()):
        if len(golds) > 1:
            out.append(f"merged: `{k}` ← " + ", ".join(sorted(golds)))
    return out[:limit]


def poisson(rng: random.Random, lam: float) -> int:
    k, p, lim = 0, 1.0, math.exp(-lam)
    while True:
        p *= rng.random()
        if p < lim:
            return k
        k += 1


def trend_table(trials: int = 4000) -> list[tuple]:
    """How often the 'rising' flag fires for steady demand (false positives) and for real increases (power)."""
    rng = random.Random(2026)
    rows = []
    for lam in (5, 10, 20, 50):
        for m in (1, 4):
            fp = sum(trend(poisson(rng, lam), [poisson(rng, lam) for _ in range(m)], 5).status == "rising" for _ in range(trials)) / trials
            p50 = sum(trend(poisson(rng, lam * 1.5), [poisson(rng, lam) for _ in range(m)], 5).status == "rising" for _ in range(trials)) / trials
            p100 = sum(trend(poisson(rng, lam * 2), [poisson(rng, lam) for _ in range(m)], 5).status == "rising" for _ in range(trials)) / trials
            rows.append((lam, m, fp, p50, p100))
    return rows


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--sentence", action="store_true", help="also evaluate the multilingual sentence-transformer")
    args = ap.parse_args()
    rows = load()
    dev = [r for r in rows if r["split"] == "DEV"]
    test = [r for r in rows if r["split"] == "TEST"]
    char = CharNgramEmbedder()

    methods: list[tuple[str, str, callable]] = []
    methods.append(("Exact text (baseline)", "—", lambda qs: group_exact(qs)))
    tv = tune(lambda qs, t: group_vectors(qs, char, t), dev, [0.2, 0.25, 0.3, 0.35, 0.4, 0.5])
    methods.append(("Embeddings only: char n-grams + agglomerative (baseline)", f"τ={tv}", lambda qs: group_vectors(qs, char, tv)))
    methods.append(("Textile lexicon only", "—", lambda qs: group_hybrid(qs)))
    th = tune(lambda qs, t: group_hybrid(qs, char, t), dev, [0.4, 0.5, 0.55, 0.6, 0.7, 0.8])
    methods.append(("**Hybrid: lexicon + char n-grams (production default)**", f"τ={th}", lambda qs: group_hybrid(qs, char, th)))
    sentence_note = "Not run here: add `--sentence` after installing requirements-ml.txt."
    if args.sentence:
        from shopping_assistant.semantic import SentenceTransformerEmbedder  # noqa: PLC0415

        sent = SentenceEmbedderAdapter(SentenceTransformerEmbedder("sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2"))
        ts = tune(lambda qs, t: group_vectors(qs, sent, t), dev, [0.5, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85])
        methods.append(("Embeddings only: multilingual sentence model + agglomerative", f"τ={ts}", lambda qs: group_vectors(qs, sent, ts)))
        th2 = tune(lambda qs, t: group_hybrid(qs, sent, t), dev, [0.5, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85])
        methods.append(("**Hybrid: lexicon + sentence model**", f"τ={th2}", lambda qs: group_hybrid(qs, sent, th2)))
        sentence_note = "Run with the multilingual sentence model."

    results = [(name, param, score(fn, dev), score(fn, test)) for name, param, fn in methods]
    hybrid_test = next(t for n, _, _, t in results if n.startswith("**Hybrid: lexicon + char"))

    lines = [
        "# Demand intelligence evaluation",
        "",
        f"_Generated by `python -m demand_intelligence.evaluate` on {date.today().isoformat()}. Do not edit by hand._",
        "",
        "## 1. Grouping similar searches",
        "",
        "**Question:** do searches that a sourcing manager would treat as the same demand end up in the same group, and only those?",
        "",
        f"**Data:** {len(rows)} search queries in {len({r['gold'] for r in rows})} gold groups (`demand_intelligence/eval/gold_raw.txt`), covering "
        "synonyms, Hinglish, typos, word order, crafts, and fabrics the catalogue doesn't sell (bamboo, tencel, hemp). "
        "Split within each group into DEV (thresholds and rule fixes) and TEST (reported only).",
        "",
        "**Policy used for the gold labels:** one group = fabric identity (craft or fabric name, else fibre/blend) + design + special property; "
        "colour, garment, occasion and price are facets, not groups. The labels and the rules were written by the same developer "
        "(an AI coding assistant) — the labels first, before any grouping code — so read the lexicon numbers as optimistic.",
        "",
        "**Metric:** B-cubed precision (does each query's group contain only its kind?), recall (are all of its kind together?) and F1.",
        "",
        "| Method | Threshold (chosen on DEV) | DEV F1 | TEST precision | TEST recall | **TEST F1** | TEST groups (gold) |",
        "|---|---|---|---|---|---|---|",
    ]
    for name, param, d, t in results:
        lines.append(f"| {name} | {param} | {d['f']:.3f} | {t['p']:.3f} | {t['r']:.3f} | **{t['f']:.3f}** | {t['groups']} ({t['gold_groups']}) |")
    lines += [
        "",
        f"_{sentence_note}_",
        "",
        "### Remaining TEST errors (production default)",
        "",
        *[f"- {e}" for e in errors(hybrid_test, test)],
        "",
        "Typical causes: extra descriptive words the lexicon doesn't know (\"fibre\", \"handspun\", \"gots\", place names), synonyms the "
        "character model cannot know (\"sustainable\" for organic, tencel = lyocell) and misspellings that change the first letter "
        "(\"kotton\"). Synonyms are what the sentence model is for. The lexicon never merges conflicting fibres or patterns, so "
        "precision stays high either way. (These TEST errors were not used to change the rules.)",
        "",
        "## 2. Trend detection",
        "",
        "A group is flagged **rising** when this period's distinct searchers are significantly higher than the previous period(s) "
        "(one-sided conditional binomial test, p < 0.05) *and* at least 25% higher, with at least k = 5 people. "
        "Monte Carlo with Poisson demand (4,000 trials per row):",
        "",
        "| Searchers per period | Baseline periods | False 'rising' (steady demand) | Detected at +50% | Detected at +100% |",
        "|---|---|---|---|---|",
    ]
    for lam, m, fp, p50, p100 in trend_table():
        lines.append(f"| {lam} | {m} | {fp:.1%} | {p50:.1%} | {p100:.1%} |")
    lines += [
        "",
        "The dashboard compares a window with the previous window of the same length (1 baseline period). Small groups need large "
        "changes to be flagged — by design: a 'rising' badge on 6 vs 4 searchers would be noise. Distinct-searcher counts are only "
        "approximately Poisson, so treat p-values as a guide.",
        "",
        "## 3. Limitations",
        "",
        "- The query set is small and written by the developer; replace or extend `gold_raw.txt` with real (anonymised) queries once the site has traffic.",
        "- The dashboard can be explored with `npm run demand:simulate`, which writes flagged synthetic events. The simulator's planted trends "
        "(rising velvet, wool, bamboo and cotton-linen; a Banarasi peak before Diwali; unmet ajrakh/kalamkari/tencel/bamboo) are recovered by the job, "
        "but that only shows the pipeline works end to end — it is not evidence about real shoppers.",
        "- Sourcing scores use hand-set weights (35% demand, 30% unmet, 20% growth, 15% supply gap); there is no outcome data yet to fit them.",
    ]
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text("\n".join(lines) + "\n", encoding="utf-8")
    for name, param, d, t in results:
        print(f"{name:70} {param:8} DEV F1 {d['f']:.3f}  TEST P {t['p']:.3f} R {t['r']:.3f} F1 {t['f']:.3f}  groups {t['groups']}/{t['gold_groups']}")
    print(f"wrote {OUT}")


if __name__ == "__main__":
    main()
