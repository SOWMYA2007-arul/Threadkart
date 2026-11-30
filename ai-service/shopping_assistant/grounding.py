"""Checks an LLM answer against the facts it was given before anyone sees it.

* Citations [P#]/[K#] must refer to products/guides that were actually supplied (unknown ones are removed).
* Every rupee amount must be a supplied price, a filter value the shopper gave, or a platform policy amount.
  An unsupported amount is a hallucination: the caller discards the LLM answer and uses the rule-based one.
* Links, e-mail addresses and phone numbers are removed (the assistant never sends shoppers off-site).
"""

from __future__ import annotations

import re

from .schema import POLICY, Answer, AnswerRequest

MONEY = re.compile(r"(?:₹|\brs\.?|\binr)\s*([\d,]+(?:\.\d+)?)", re.IGNORECASE)
CITE = re.compile(r"\[([PK])(\d{1,2})\]")
LINK = re.compile(r"(https?://\S+|www\.\S+|\b[\w.+-]+@[\w-]+\.[\w.]+\b|(?<!\d)(?:\+91[\s-]?)?[6-9]\d{9}(?!\d))", re.IGNORECASE)
MAX_CHARS = 1200


def allowed_amounts(req: AnswerRequest) -> set[float]:
    amounts = {float(v) for v in POLICY.values()}
    amounts |= {round(p.priceFrom, 2) for p in req.products}
    f = req.understanding.filters
    amounts |= {float(v) for v in (f.priceMin, f.priceMax) if v is not None}
    return amounts


def check(ans: Answer, req: AnswerRequest, guide_refs: set[str]) -> tuple[Answer, list[str]]:
    """Returns the cleaned answer and a list of violations. Any 'unsupported price' violation means: don't use it."""
    violations: list[str] = []
    product_refs = {p.ref for p in req.products}
    ok_refs = product_refs | guide_refs

    def fix_cite(m: re.Match) -> str:
        ref = f"{m.group(1)}{m.group(2)}"
        if ref in ok_refs:
            return m.group(0)
        violations.append(f"unknown citation {ref}")
        return ""

    text = CITE.sub(fix_cite, ans.text)
    if LINK.search(text):
        violations.append("removed link/contact")
        text = LINK.sub("", text)
    allowed = allowed_amounts(req)
    for m in MONEY.finditer(text):
        v = float(m.group(1).replace(",", ""))
        if not any(abs(v - a) < 0.51 for a in allowed):
            violations.append(f"unsupported price ₹{m.group(1)}")
    text = re.sub(r"[ \t]{2,}", " ", text).strip()[:MAX_CHARS]
    recommended = [r for r in dict.fromkeys(ans.recommended) if r in product_refs][:3]
    follow = [f.strip()[:80] for f in ans.followUps if f.strip() and not LINK.search(f)][:3]
    return Answer(text=text, recommended=recommended, followUps=follow), violations


def is_safe(violations: list[str]) -> bool:
    return not any(v.startswith("unsupported price") for v in violations)
