"""Evaluates query understanding (intent + filters) on the labelled set in eval/understanding.jsonl.

    python -m shopping_assistant.evaluate                  # rule-based extractor
    python -m shopping_assistant.evaluate --llm            # + Gemini (needs GEMINI_API_KEY and GEMINI_MODEL in .env)
    python -m shopping_assistant.evaluate --split dev      # the half used while writing the rules

Metrics
* intent accuracy
* filter micro precision / recall / F1 over (field, value) pairs (lists, numbers within 5%, booleans, sort)
* exact match: every field right
The set was written by the developer before the rule lexicon; the rules were tuned on the DEV half only.
"""

from __future__ import annotations

import argparse
import json
import re
import time
from datetime import date
from pathlib import Path

from .rules import understand
from .schema import Filters, UnderstandRequest

HERE = Path(__file__).parent
DATA = HERE / "eval" / "understanding.jsonl"
REPORT = HERE.parents[1] / "docs" / "evaluation" / "shopping-assistant.md"
LIST_FIELDS = ("materials", "patterns", "colours", "usage", "occasions", "keywords")
NUM_FIELDS = ("priceMin", "priceMax", "gsmMin", "gsmMax", "quantity")


def load(split: str) -> list[dict]:
    rows = [json.loads(line) for line in DATA.read_text(encoding="utf-8").splitlines() if line.strip()]
    return [r for r in rows if split == "all" or r["split"] == split]


def pairs(intent: str, f: dict) -> set[tuple[str, str]]:
    out: set[tuple[str, str]] = set()
    if intent != "search":
        return out
    for k in LIST_FIELDS:
        for v in f.get(k) or []:
            out.add((k, str(v).lower() if k == "keywords" else str(v)))
    for k in NUM_FIELDS:
        if f.get(k) is not None:
            out.add((k, f"{float(f[k]):.4g}"))
    if f.get("wholesale"):
        out.add(("wholesale", "true"))
    if f.get("sort"):
        out.add(("sort", f["sort"]))
    return out


def num_match(a: tuple[str, str], gold: set[tuple[str, str]]) -> bool:
    if a in gold:
        return True
    if a[0] in NUM_FIELDS:
        for g in gold:
            if g[0] == a[0] and abs(float(g[1]) - float(a[1])) <= 0.05 * max(1.0, float(g[1])):
                return True
    return False


def score(rows: list[dict], predict) -> dict:
    tp = fp = fn = 0
    intent_ok = exact = 0
    errors = []
    lat = []
    for r in rows:
        t0 = time.perf_counter()
        intent, filters = predict(r)
        lat.append((time.perf_counter() - t0) * 1000)
        exp = r["expected"]
        gold = pairs(exp["intent"], exp)
        pred = pairs(intent, filters)
        hit = {p for p in pred if num_match(p, gold)}
        tp += len(hit)
        fp += len(pred - hit)
        missed = {g for g in gold if not num_match(g, pred)}
        fn += len(missed)
        ok_i = intent == exp["intent"]
        intent_ok += ok_i
        if ok_i and not (pred - hit) and not missed:
            exact += 1
        else:
            errors.append({"id": r["id"], "message": r["message"], "intent": intent, "expectedIntent": exp["intent"], "extra": sorted(pred - hit), "missing": sorted(missed)})
    p = tp / (tp + fp) if tp + fp else 1.0
    rc = tp / (tp + fn) if tp + fn else 1.0
    return {
        "n": len(rows), "intentAccuracy": intent_ok / len(rows), "precision": p, "recall": rc, "f1": 2 * p * rc / (p + rc) if p + rc else 0.0,
        "exactMatch": exact / len(rows), "msMedian": sorted(lat)[len(lat) // 2], "errors": errors,
    }


def rules_predict(r: dict):
    prev = Filters(**r["previous"]) if r.get("previous") else None
    u, _ = understand(r["message"], prev, r.get("previousPrices"))
    return u.intent, u.filters.model_dump()


def llm_predict_factory():
    from core.config import get_settings  # noqa: PLC0415

    from .llm import build_llm  # noqa: PLC0415

    llm, reason = build_llm(get_settings())
    if llm is None:
        raise SystemExit(f"LLM not available: {reason}")

    def predict(r: dict):
        req = UnderstandRequest(message=r["message"], previous=Filters(**r["previous"]) if r.get("previous") else None, previousPrices=r.get("previousPrices", []))
        u = llm.understand(req)
        time.sleep(4.5)  # stay inside free-tier requests-per-minute limits
        return u.intent, u.filters.model_dump()

    return predict, llm.model


def catalogue_facts(f: dict, limit: int = 6) -> list:
    """Products from the seed catalogue that satisfy the gold filters (a stand-in for the API's retrieval)."""
    from .schema import ProductFact  # noqa: PLC0415

    cat = json.loads((HERE.parents[1] / "database" / "seeds" / "catalogue.json").read_text(encoding="utf-8"))
    out = []
    for p in cat["products"]:
        vs = p["variants"]
        price = min(v["basePrice"] for v in vs)
        if f.get("materials") and p["material"] not in f["materials"]:
            continue
        if f.get("patterns") and p["pattern"] not in f["patterns"]:
            continue
        if f.get("colours") and not any(v["colourFamily"] in f["colours"] for v in vs):
            continue
        if f.get("priceMax") and price > f["priceMax"]:
            continue
        out.append(ProductFact(ref=f"P{len(out) + 1}", name=p["name"], material=p["material"], pattern=p["pattern"], colours=[v["colourName"] for v in vs][:6],
                               gsm=p.get("gsm"), priceFrom=price, priceUnit=p.get("priceUnit", "METRE"), inStock=True, seller=p.get("seller", "Seller"),
                               bestFor=p.get("usageTags", [])[:6], description=p.get("description", "")[:300]))
        if len(out) >= limit:
            break
    return out


def answer_eval(rows: list[dict]) -> dict:
    """Grounding of LLM answers: how often the reply passes the checks used in production."""
    from core.config import get_settings  # noqa: PLC0415

    from .grounding import check, is_safe  # noqa: PLC0415
    from .kb import KnowledgeBase  # noqa: PLC0415
    from .llm import LLMUnavailable, build_llm  # noqa: PLC0415
    from .schema import AnswerRequest, Understanding  # noqa: PLC0415

    llm, reason = build_llm(get_settings())
    if llm is None:
        raise SystemExit(f"LLM not available: {reason}")
    kb = KnowledgeBase()
    n = safe = cited = unknown_cite = errors = 0
    words = []
    for r in rows:
        exp = r["expected"]
        if exp["intent"] not in ("search", "knowledge"):
            continue
        products = catalogue_facts(exp) if exp["intent"] == "search" else []
        guides = [(f"K{i + 1}", g) for i, (g, _) in enumerate(kb.search(r["message"], 3))] if exp["intent"] == "knowledge" else []
        req = AnswerRequest(message=r["message"], understanding=Understanding(intent=exp["intent"], filters={k: v for k, v in exp.items() if k != "intent"}), products=products, total=len(products))
        try:
            raw = llm.answer(req, [{"ref": ref, "title": g.title, "text": g.text} for ref, g in guides])
        except LLMUnavailable:
            errors += 1
            continue
        finally:
            time.sleep(4.5)
        ans, v = check(raw, req, {ref for ref, _ in guides})
        n += 1
        safe += is_safe(v)
        unknown_cite += any(x.startswith("unknown citation") for x in v)
        cited += bool(re.search(r"\[[PK]\d", ans.text)) if (products or guides) else 1
        words.append(len(ans.text.split()))
    return {"answers": n, "groundingPass": safe / max(n, 1), "unknownCitationRate": unknown_cite / max(n, 1), "citesSources": cited / max(n, 1),
            "medianWords": sorted(words)[len(words) // 2] if words else 0, "apiErrors": errors}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--llm", action="store_true")
    ap.add_argument("--split", default="test", choices=["dev", "test", "all"])
    ap.add_argument("--no-report", action="store_true")
    ap.add_argument("--show-errors", action="store_true")
    ap.add_argument("--answers", action="store_true", help="with --llm: also measure grounding of generated answers")
    args = ap.parse_args()
    rows = load(args.split)
    results = {"Rule-based extractor": score(rows, rules_predict)}
    if args.llm:
        predict, model = llm_predict_factory()
        results[f"Gemini ({model})"] = score(rows, predict)
    for name, r in results.items():
        print(f"{name}: intent {r['intentAccuracy']:.1%}  P {r['precision']:.1%}  R {r['recall']:.1%}  F1 {r['f1']:.1%}  exact {r['exactMatch']:.1%}  (n={r['n']})")
        if args.show_errors:
            for e in r["errors"]:
                print("   ", e)
    answers = answer_eval(rows) if args.llm and args.answers else None
    if answers:
        print("Answer grounding:", answers)
    if not args.no_report and args.split == "test":
        write_report(results, args, answers)


def write_report(results: dict, args, answers: dict | None = None) -> None:
    REPORT.parent.mkdir(parents=True, exist_ok=True)
    pct = lambda x: f"{x * 100:.1f}%"  # noqa: E731
    rows = "\n".join(f"| {n} | {r['n']} | {pct(r['intentAccuracy'])} | {pct(r['precision'])} | {pct(r['recall'])} | {pct(r['f1'])} | {pct(r['exactMatch'])} | {r['msMedian']:.1f} |" for n, r in results.items())
    errs = "\n".join(
        f"| {n} | {e['message']} | {e['intent']} (expected {e['expectedIntent']}) | {', '.join(f'{a}={b}' for a, b in e['extra']) or '–'} | {', '.join(f'{a}={b}' for a, b in e['missing']) or '–'} |"
        for n, r in results.items() for e in r["errors"]
    )
    llm_note = "" if args.llm else "\n> **Gemini is not in this table yet.** It needs your API key. Run `python -m shopping_assistant.evaluate --llm` to add its row (~3 minutes; it pauses between calls to respect free-tier limits).\n"
    REPORT.write_text(
        f"""# Shopping assistant evaluation: query understanding

_Generated by `python -m shopping_assistant.evaluate{' --llm' if args.llm else ''}{' --answers' if args.answers else ''}` on {date.today().isoformat()}. Do not edit by hand._
{llm_note}
## Task
Turn a shopper's message (English or Hinglish, sometimes a follow-up to an earlier search) into an intent
(`search`, `knowledge`, `greeting`, `off_topic`) and catalogue filters (materials, patterns, colours, uses, occasions,
price, GSM, quantity, wholesale, sort, fabric/craft keywords).

## Data
`shopping_assistant/eval/understanding.jsonl`: 64 messages written by the developer **before** the rule lexicon,
split alternately into DEV (32, used while writing the rules) and TEST (32, not used for tuning). It includes typos-free
everyday requests, Hinglish (`lal rang ka cotton kurta kapda`), price ranges, quantities, knowledge questions, greetings,
off-topic and prompt-injection messages, and 8 follow-ups that must be merged with the previous search.

## Results (TEST split)

| Extractor | n | Intent accuracy | Filter precision | Filter recall | Filter F1 | Exact match | Median ms |
|---|---|---|---|---|---|---|---|
{rows}

*Precision/recall are micro-averaged over (field, value) pairs; numbers count as correct within 5%.*

## Errors on TEST

| Extractor | Message | Intent | Extra (wrong) | Missing |
|---|---|---|---|---|
{errs or '| – | – | – | – | – |'}

## Answer grounding (Gemini)
{answer_section(answers)}

## Limitations
- One author wrote both the labels and the rules, so the rule-based numbers are optimistic even on TEST. Labels such as "wedding → bridal + festive" are judgement calls.
- 32 test messages give wide confidence intervals (±10–15 points). Treat differences under ~10 points as noise.
- The rules don't correct typos ("cottn") or understand words outside their lexicon; in the default hybrid mode such messages go to Gemini.
- Real shopper messages (typos, mixed scripts, long stories) are harder. Log-based evaluation becomes possible once the assistant has users (filters only are logged, never message text).
""",
        encoding="utf-8",
    )
    print(f"wrote {REPORT}")


def answer_section(a: dict | None) -> str:
    if not a:
        return ("Not measured yet: needs the LLM. Run `python -m shopping_assistant.evaluate --llm --answers`. For every search/knowledge message in TEST it "
                "asks Gemini for a reply over matching seed products or guides and applies the production grounding checks "
                "(no invented prices, only supplied citations). Rule-based (basic) replies are built from the facts and pass by construction.")
    return (f"| Answers | Grounding pass | Unknown citations | Cites a source | Median words | API errors |\n|---|---|---|---|---|---|\n"
            f"| {a['answers']} | {a['groundingPass']:.0%} | {a['unknownCitationRate']:.0%} | {a['citesSources']:.0%} | {a['medianWords']} | {a['apiErrors']} |\n\n"
            "Answers that fail the price check are never shown: the API returns the basic reply instead.")


if __name__ == "__main__":
    main()
