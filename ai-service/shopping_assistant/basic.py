"""Rule-based replies, used when the LLM is off, over quota, or its answer failed the grounding check.

They are honest summaries built only from the supplied facts; the UI labels them "basic mode".
"""

from __future__ import annotations

from .kb import Guide
from .schema import Answer, AnswerRequest, Filters

_TITLE = lambda s: s.replace("_", " ").lower()  # noqa: E731


def describe(f: Filters) -> str:
    parts: list[str] = []
    if f.colours:
        parts.append("/".join(_TITLE(c) for c in f.colours))
    if f.patterns:
        parts.append("/".join(_TITLE(p) for p in f.patterns))
    fabric = "/".join(_TITLE(m) for m in f.materials) or " ".join(f.keywords) or "fabrics"
    if f.materials and f.keywords:
        fabric = f"{fabric} ({', '.join(f.keywords)})"
    parts.append(fabric)
    if f.usage:
        parts.append("for " + ", ".join(_TITLE(u) for u in f.usage))
    if f.occasions:
        parts.append("(" + ", ".join(_TITLE(o) for o in f.occasions) + ")")
    if f.priceMax is not None and f.priceMin is not None:
        parts.append(f"between ₹{f.priceMin:,g} and ₹{f.priceMax:,g}")
    elif f.priceMax is not None:
        parts.append(f"under ₹{f.priceMax:,g}")
    elif f.priceMin is not None:
        parts.append(f"above ₹{f.priceMin:,g}")
    if f.gsmMax is not None and f.gsmMax <= 130:
        parts.append("in a light weight")
    elif f.gsmMin is not None and f.gsmMin >= 200:
        parts.append("in a heavier weight")
    if f.wholesale:
        parts.append("with wholesale pricing")
    return " ".join(parts)


def _first_sentences(text: str, max_chars: int = 420) -> str:
    out = ""
    for line in text.splitlines():
        line = line.strip().replace("**", "")
        if not line:
            continue
        if len(out) + len(line) > max_chars:
            break
        out += ("\n" if out else "") + line
    return out


def basic_answer(req: AnswerRequest, guides: list[tuple[str, Guide]]) -> Answer:
    intent = req.understanding.intent
    f = req.understanding.filters
    if intent == "greeting":
        return Answer(
            text="Hello! Tell me what you're making and I'll find fabric for it, for example \"breathable cotton for summer kurtis under ₹300\".",
            followUps=["Fabric for a summer kurta", "Silk for a wedding saree", "What is GSM?"],
        )
    if intent == "off_topic":
        return Answer(text="I can only help with fabrics on ThreadKart: finding materials, how much to buy, care, shipping and returns.", followUps=["Show me floral cotton", "How much fabric for a kurta?"])
    if intent == "knowledge":
        if not guides:
            return Answer(text="I don't have a guide on that yet. Try asking about fabric types, GSM, care, quantities, shipping or returns.", followUps=["What is GSM?", "Return policy"])
        ref, g = guides[0]
        return Answer(text=f"From our guide “{g.title}” [{ref}]:\n{_first_sentences(g.text)}", followUps=[])

    # search
    if not req.products:
        return Answer(
            text=f"I couldn't find {describe(f)} right now. Try removing a filter, a wider price range, or a different colour.",
            followUps=["Show all colours", "Increase my budget"] if f.colours or f.priceMax else ["Show popular fabrics"],
        )
    lead = f"Here are {req.total} match{'es' if req.total != 1 else ''} for {describe(f)}." if req.total > 1 else f"I found one match for {describe(f)}."
    if req.relaxed:
        lead = f"Nothing matched every detail, so I loosened {', '.join(r.lower() for r in req.relaxed)}. " + lead
    lines = [lead, "Top picks:"]
    for p in req.products[:3]:
        bits = [p.material.lower()]
        if p.gsm:
            bits.append(f"{p.gsm} GSM")
        # The web app renders [P#] as the product's name, so the line doesn't repeat it.
        lines.append(f"• [{p.ref}] {', '.join(bits)}, from ₹{p.priceFrom:,g}/{p.priceUnit.lower()}{'' if p.inStock else ', out of stock'}")
    follow = []
    if f.priceMax is None:
        follow.append("Show cheaper options")
    if not f.colours:
        follow.append("Only in blue")
    follow.append("How much fabric do I need?")
    return Answer(text="\n".join(lines), recommended=[p.ref for p in req.products[:3]], followUps=follow[:3])
