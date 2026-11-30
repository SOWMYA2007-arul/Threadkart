"""Product matching: "More like this" (alternatives) and "Pairs well with" (coordinates).

Both scores are weighted sums of interpretable components, and every reason shown to the shopper is
produced from a component that actually contributed to the score ("why this matches" can't drift from
the ranking). Weights are hand-set from textile practice and checked against labelled pairs
(python -m matching.evaluate); with enough admin labels they can be re-fitted.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field

import numpy as np

from .harmony import Harmony, harmony

PRINTED = {"FLORAL", "ETHNIC", "PAISLEY", "GEOMETRIC", "ABSTRACT", "STRIPES", "CHECKS", "POLKA", "EMBROIDERED"}
NATURAL = {"COTTON", "LINEN", "SILK", "WOOL"}
CRAFT_WORDS = ("dabu", "bagru", "sanganeri", "ajrakh", "kalamkari", "ikat", "bandhani", "leheriya", "chikankari", "khadi", "chanderi", "banarasi", "kanjivaram", "jamdani")

# What to make alongside a garment: anchor use -> {candidate use: role shown to the shopper}
COMPLEMENTS: dict[str, dict[str, str]] = {
    "KURTA": {"DUPATTA": "as a dupatta", "PALAZZO": "for palazzos", "TROUSER": "for pants"},
    "DRESS": {"DUPATTA": "as a dupatta or stole", "JACKET": "for a jacket", "LINING": "as lining"},
    "SALWAR_SUIT": {"DUPATTA": "as a dupatta"},
    "SAREE": {"SAREE_BLOUSE": "for the blouse", "BLOUSE": "for the blouse", "LINING": "as a petticoat or lining"},
    "SAREE_BLOUSE": {"SAREE": "as the saree"},
    "LEHENGA": {"DUPATTA": "as a dupatta", "SAREE_BLOUSE": "for the choli", "BLOUSE": "for the choli", "LINING": "as lining"},
    "DUPATTA": {"KURTA": "for the kurta", "SALWAR_SUIT": "for the suit", "LEHENGA": "for a lehenga", "DRESS": "for a dress"},
    "SHIRT": {"TROUSER": "for trousers", "BLAZER": "for a blazer", "SUIT": "for a suit"},
    "TROUSER": {"SHIRT": "for a shirt", "KURTA": "for a kurta", "TOP": "for a top"},
    "BLAZER": {"SHIRT": "for a shirt", "TROUSER": "for trousers"},
    "SUIT": {"SHIRT": "for a shirt"},
    "TOP": {"PALAZZO": "for palazzos", "TROUSER": "for pants"},
    "PALAZZO": {"KURTA": "for a kurta", "TOP": "for a top"},
    "JACKET": {"KURTA": "to wear under it", "DRESS": "to wear under it", "SHIRT": "to wear under it"},
    "CURTAIN": {"CUSHION": "for cushions", "SOFA": "for upholstery", "BEDSHEET": "for bedding"},
    "SOFA": {"CUSHION": "for cushions", "CURTAIN": "for curtains"},
    "CHAIR": {"CUSHION": "for cushions", "CURTAIN": "for curtains"},
    "CUSHION": {"SOFA": "for the sofa", "CURTAIN": "for curtains"},
    "BEDSHEET": {"PILLOW_COVER": "for pillow covers", "DUVET_COVER": "for a duvet cover", "CURTAIN": "for curtains"},
    "PILLOW_COVER": {"BEDSHEET": "for the bedsheet"},
    "DUVET_COVER": {"BEDSHEET": "for the bedsheet", "PILLOW_COVER": "for pillow covers"},
}
# Roles where the coordinate should be lighter (drapes) or at least as heavy (holds shape).
LIGHTER_ROLES = {"DUPATTA", "LINING", "SAREE_BLOUSE", "BLOUSE"}
HEAVIER_ROLES = {"TROUSER", "PALAZZO", "BLAZER", "JACKET", "SOFA", "CHAIR", "CUSHION", "CURTAIN"}


@dataclass
class Colour:
    name: str
    hex: str
    family: str


@dataclass
class Profile:
    id: str
    name: str
    category: str
    material: str
    pattern: str
    gsm: int | None
    usage: list[str]
    occasions: list[str]
    price: float
    price_unit: str
    seller: str
    colours: list[Colour]
    image_colours: list[str] = field(default_factory=list)  # dominant colours of the photo (prints)
    vector: np.ndarray | None = None

    @property
    def crafts(self) -> set[str]:
        n = self.name.lower()
        return {w for w in CRAFT_WORDS if w in n}

    @property
    def families(self) -> set[str]:
        return {c.family for c in self.colours}


@dataclass
class Reason:
    code: str
    text: str
    weight: float  # contribution to the score; reasons are shown strongest first

    def as_dict(self) -> dict:
        return {"code": self.code, "text": self.text}


@dataclass
class Match:
    product_id: str
    score: float
    reasons: list[Reason]
    role: str | None = None
    colour: str | None = None  # suggested colour of the candidate (complements)
    components: dict[str, float] = field(default_factory=dict)

    def as_dict(self) -> dict:
        top = sorted(self.reasons, key=lambda r: -r.weight)[:3]
        return {"productId": self.product_id, "score": round(self.score, 4), "role": self.role, "colour": self.colour,
                "reasons": [r.as_dict() for r in top], "components": {k: round(v, 3) for k, v in self.components.items()}}


def _jaccard(a: set, b: set) -> float:
    return len(a & b) / len(a | b) if a | b else 0.0


def _nice(s: str) -> str:
    return s.replace("_", " ").lower()


def _article(word: str) -> str:
    return "An" if word[:1] in "aeiou" else "A"


def _rupees(v: float) -> str:
    return f"₹{v:,.0f}"


# ============================================================================ similar ("More like this")

SIMILAR_W = {"visual": 0.25, "material": 0.15, "pattern": 0.12, "colour": 0.12, "gsm": 0.08, "price": 0.08, "usage": 0.10, "category": 0.10}


def similar(anchor: Profile, candidates: list[Profile], k: int = 8, per_seller: int = 2, weights: dict | None = None) -> list[Match]:
    w = weights or SIMILAR_W
    pool = [c for c in candidates if c.id != anchor.id]
    if not pool:
        return []
    # Visual similarity as a percentile within this candidate pool: comparable across embedding models.
    if anchor.vector is not None:
        raw = np.array([float(anchor.vector @ c.vector) if c.vector is not None else -1.0 for c in pool])
        srt = np.sort(raw)
        less, le = np.searchsorted(srt, raw, "left"), np.searchsorted(srt, raw, "right")
        vis = (less + (le - less - 1) / 2) / max(1, len(pool) - 1)  # ties share their average rank
        vis[raw <= -1] = 0
    else:
        vis = np.zeros(len(pool))
    out: list[Match] = []
    for c, v in zip(pool, vis, strict=True):
        comp = {
            "visual": float(v),
            "material": 1.0 if c.material == anchor.material else 0.0,
            "pattern": 1.0 if c.pattern == anchor.pattern else (0.4 if c.pattern in PRINTED and anchor.pattern in PRINTED else 0.0),
            "colour": _jaccard(anchor.families, c.families),
            "gsm": math.exp(-abs(c.gsm - anchor.gsm) / 40) if c.gsm and anchor.gsm else 0.3,
            "price": math.exp(-abs(math.log(max(c.price, 1) / max(anchor.price, 1))) / 0.5) if c.price_unit == anchor.price_unit else 0.0,
            "usage": _jaccard(set(anchor.usage), set(c.usage)),
            "category": 1.0 if c.category == anchor.category else 0.0,
        }
        score = sum(w[key] * comp[key] for key in w)
        reasons: list[Reason] = []
        if comp["visual"] >= 0.85:
            reasons.append(Reason("looks", "Looks alike in colour and texture", w["visual"] * comp["visual"]))
        if comp["material"] and comp["pattern"] == 1.0:
            reasons.append(Reason("same_type", f"Also {_nice(c.material)}, {_nice(c.pattern)}", w["material"] + w["pattern"]))
        elif comp["material"]:
            reasons.append(Reason("material", f"Same fibre: {_nice(c.material)}", w["material"]))
        elif comp["pattern"] == 1.0:
            reasons.append(Reason("pattern", f"Same pattern: {_nice(c.pattern)}", w["pattern"]))
        shared = sorted(anchor.families & c.families)
        if shared:
            reasons.append(Reason("colour", f"Shares {', '.join(_nice(s) for s in shared[:2])}", w["colour"] * comp["colour"]))
        if c.gsm and anchor.gsm and abs(c.gsm - anchor.gsm) <= 25:
            reasons.append(Reason("weight", f"Similar weight ({c.gsm} vs {anchor.gsm} GSM)", w["gsm"] * comp["gsm"]))
        if c.price_unit == anchor.price_unit and c.price < anchor.price * 0.9:
            reasons.append(Reason("cheaper", f"{_rupees(anchor.price - c.price)} cheaper per {_nice(c.price_unit)}", w["price"] * comp["price"] + 0.01))
        elif comp["price"] >= 0.8:
            reasons.append(Reason("price", "Similar price", w["price"] * comp["price"]))
        common = [u for u in anchor.usage if u in c.usage]
        if common:
            reasons.append(Reason("usage", f"Also suits {', '.join(_nice(u) for u in common[:2])}", w["usage"] * comp["usage"]))
        out.append(Match(c.id, score, reasons, components=comp))
    out.sort(key=lambda m: -m.score)
    return _diversify(out, {c.id: c.seller for c in pool}, k, per_seller)


# ============================================================================ complements ("Pairs well with")

COMPLEMENT_W = {"colour": 0.35, "pattern": 0.20, "weight": 0.15, "occasion": 0.15, "fibre": 0.10, "price": 0.05}


def _best_colour(anchor_colours: list[Colour], cand: Profile) -> tuple[Harmony, Colour | None, Colour | None]:
    """Best harmony between the shopper's colour and any colour the candidate comes in (we suggest that colour)."""
    best: tuple[Harmony, Colour | None, Colour | None] = (Harmony(0.5, "unknown", ""), None, None)
    for a in anchor_colours[:8]:
        for c in cand.colours[:8]:
            h = harmony(a.hex, c.hex)
            if h.score > best[0].score:
                best = (h, a, c)
    return best


def _best_lining(anchor_colours: list[Colour], cand: Profile) -> tuple[Harmony, Colour | None, Colour | None]:
    best: tuple[Harmony, Colour | None, Colour | None] = (Harmony(0.3, "clash", ""), None, None)
    for a in anchor_colours[:8]:
        for c in cand.colours[:8]:
            h = harmony(a.hex, c.hex)
            score = {"same": 1.0, "analogous": 0.85, "neutral-flat": 0.8, "tonal": 0.7, "neutral": 0.6}.get(h.relation, 0.2)
            if score > best[0].score:
                best = (Harmony(score, "lining", "close enough not to show through" if score >= 0.7 else "may show through"), a, c)
    return best


def complements(anchor: Profile, candidates: list[Profile], k: int = 8, per_seller: int = 2, weights: dict | None = None, colour: Colour | None = None) -> list[Match]:
    """`colour` is the variant the shopper is looking at; by default the listing's first colour."""
    w = weights or COMPLEMENT_W
    anchor_colours = [colour] if colour else anchor.colours[:1]
    roles: dict[str, str] = {}
    for u in anchor.usage:
        for target, label in COMPLEMENTS.get(u, {}).items():
            roles.setdefault(target, label)
    if not roles:
        return []
    out: list[Match] = []
    for c in candidates:
        if c.id == anchor.id:
            continue
        role_use = next((u for u in c.usage if u in roles), None)
        if role_use is None:
            continue
        h, ac, cc = _best_colour(anchor_colours, c)
        if role_use == "LINING":
            # Lining should disappear: same or neutral colours win, contrasts lose (they show through).
            h, ac, cc = _best_lining(anchor_colours, c)
        a_print, c_print = anchor.pattern in PRINTED, c.pattern in PRINTED
        if a_print and not c_print:
            pat, pat_txt = 1.0, "A solid that balances the print"
        elif not a_print and c_print:
            pat, pat_txt = 0.9, "Embroidery that lifts the plain fabric" if c.pattern == "EMBROIDERED" else f"{_article(_nice(c.pattern))} {_nice(c.pattern)} print that lifts the plain fabric"
        elif not a_print and not c_print:
            pat, pat_txt = 0.6, "Two solids for a clean, simple look"
        elif anchor.crafts & c.crafts or anchor.pattern == c.pattern:
            craft = sorted(anchor.crafts & c.crafts)
            pat, pat_txt = 0.75, f"Same {craft[0]} craft, so the prints belong together" if craft else f"Matching {_nice(c.pattern)} prints"
        else:
            pat, pat_txt = 0.3, ""
        if anchor.gsm and c.gsm:
            if role_use in LIGHTER_ROLES:
                wt = 1.0 if c.gsm <= anchor.gsm + 10 else math.exp(-(c.gsm - anchor.gsm) / 60)
                wt_txt = f"Lighter ({c.gsm} GSM) so it drapes well" if c.gsm < anchor.gsm else f"Similar weight ({c.gsm} GSM)"
            elif role_use in HEAVIER_ROLES:
                wt = 1.0 if c.gsm >= anchor.gsm - 10 else math.exp(-(anchor.gsm - c.gsm) / 60)
                wt_txt = f"Weight ({c.gsm} GSM) that holds its shape"
            else:
                wt = math.exp(-abs(c.gsm - anchor.gsm) / 60)
                wt_txt = f"Similar weight ({c.gsm} vs {anchor.gsm} GSM)"
        else:
            wt, wt_txt = 0.5, ""
        shared_occ = sorted(set(anchor.occasions) & set(c.occasions))
        occ = 1.0 if shared_occ else (0.6 if not anchor.occasions or not c.occasions else 0.2)
        if c.material == anchor.material:
            fib, fib_txt = 0.8, f"Same fibre ({_nice(c.material)}), so they wash and age alike"
        elif c.material in NATURAL and anchor.material in NATURAL:
            fib, fib_txt = 0.7, ""
        else:
            fib, fib_txt = 0.5, ""
        ratio = max(c.price, 1) / max(anchor.price, 1) if c.price_unit == anchor.price_unit else 1.0
        pr = math.exp(-abs(math.log(ratio)) / 0.9)
        comp = {"colour": h.score, "pattern": pat, "weight": wt, "occasion": occ, "fibre": fib, "price": pr}
        score = sum(w[key] * comp[key] for key in w)
        same_seller = c.seller == anchor.seller
        if same_seller:
            score += 0.04  # one parcel, one shipping fee
        reasons = []
        if ac and cc and h.score >= 0.65:
            reasons.append(Reason(f"colour_{h.relation}", f"{cc.name} with your {ac.name}: {h.phrase}", w["colour"] * h.score))
        if pat_txt and pat >= 0.6:
            reasons.append(Reason("pattern", pat_txt, w["pattern"] * pat))
        if wt_txt and wt >= 0.8:
            reasons.append(Reason("weight", wt_txt, w["weight"] * wt))
        if shared_occ:
            reasons.append(Reason("occasion", f"Both suit {', '.join(_nice(o) for o in shared_occ[:2])} wear", w["occasion"]))
        if fib_txt:
            reasons.append(Reason("fibre", fib_txt, w["fibre"] * fib))
        if same_seller:
            reasons.append(Reason("same_seller", "Same seller: ships in one parcel", 0.04))
        out.append(Match(c.id, score, reasons, role=roles[role_use], colour=cc.name if cc else None, components=comp))
    out.sort(key=lambda m: -m.score)
    return _diversify(out, {c.id: c.seller for c in candidates}, k, per_seller)


def _diversify(ranked: list[Match], seller_of: dict[str, str], k: int, per_seller: int) -> list[Match]:
    """At most `per_seller` results per seller, so one big shop can't fill the row."""
    counts: dict[str, int] = {}
    out = []
    for m in ranked:
        s = seller_of.get(m.product_id, "")
        if counts.get(s, 0) >= per_seller:
            continue
        counts[s] = counts.get(s, 0) + 1
        out.append(m)
        if len(out) >= k:
            break
    return out
