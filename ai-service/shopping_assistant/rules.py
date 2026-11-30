"""Deterministic query understanding: a hand-built textile lexicon (English, common Hinglish and Indian
fabric names) plus patterns for prices, quantities and weights.

It is the assistant's fast path and its fallback when the LLM is unavailable, and it is evaluated against
the same labelled set as the LLM (`python -m shopping_assistant.evaluate`).
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from statistics import median

from .schema import Filters, Understanding

# ---------------------------------------------------------------------------- lexicon
# Multi-word phrases are matched before single words; longest first.

MATERIAL = {
    "cotton": ["COTTON"], "cottons": ["COTTON"], "sooti": ["COTTON"], "suti": ["COTTON"], "khadi": ["COTTON"], "mulmul": ["COTTON"],
    "muslin": ["COTTON"], "cambric": ["COTTON"], "poplin": ["COTTON"], "voile": ["COTTON"], "lawn": ["COTTON"], "denim": ["COTTON"],
    "silk": ["SILK"], "silks": ["SILK"], "resham": ["SILK"], "banarasi": ["SILK"], "banarsi": ["SILK"], "kanjivaram": ["SILK"],
    "kanjeevaram": ["SILK"], "tussar": ["SILK"], "tasar": ["SILK"], "mulberry silk": ["SILK"],
    "linen": ["LINEN"], "flax": ["LINEN"],
    "polyester": ["POLYESTER"], "poly": ["POLYESTER"],
    "rayon": ["VISCOSE"], "viscose": ["VISCOSE"], "modal": ["VISCOSE"],
    "wool": ["WOOL"], "woollen": ["WOOL"], "woolen": ["WOOL"], "pashmina": ["WOOL"], "tweed": ["WOOL"],
}
# Fabric/craft names that are searched as text (they don't map 1:1 to a fibre, or narrow it further).
KEYWORDS = {
    "khadi", "mulmul", "muslin", "cambric", "poplin", "voile", "lawn", "denim", "banarasi", "kanjivaram", "tussar",
    "chanderi", "georgette", "chiffon", "crepe", "satin", "velvet", "organza", "net", "tissue", "brocade", "jacquard",
    "ikat", "ajrakh", "dabu", "bagru", "sanganeri", "kalamkari", "bandhani", "bandhej", "leheriya", "chikankari",
    "jamdani", "patola", "maheshwari", "kota", "corduroy", "flannel", "twill", "blackout", "organic", "slub", "zari",
}
KEYWORD_ALIAS = {"banarsi": "banarasi", "kanjeevaram": "kanjivaram", "tasar": "tussar", "bandhej": "bandhani", "chikan": "chikankari", "lehariya": "leheriya"}

PATTERN = {
    "floral": ["FLORAL"], "flower": ["FLORAL"], "flowers": ["FLORAL"], "flowery": ["FLORAL"], "phool": ["FLORAL"],
    "solid": ["SOLID"], "plain": ["SOLID"],
    "stripe": ["STRIPES"], "stripes": ["STRIPES"], "striped": ["STRIPES"], "pinstripe": ["STRIPES"],
    "check": ["CHECKS"], "checks": ["CHECKS"], "checked": ["CHECKS"], "checkered": ["CHECKS"], "chequered": ["CHECKS"], "gingham": ["CHECKS"], "plaid": ["CHECKS"], "tartan": ["CHECKS"],
    "polka": ["POLKA"], "polka dot": ["POLKA"], "polka dots": ["POLKA"], "dots": ["POLKA"], "dotted": ["POLKA"],
    "paisley": ["PAISLEY"], "keri": ["PAISLEY"], "ambi": ["PAISLEY"],
    "geometric": ["GEOMETRIC"], "geo": ["GEOMETRIC"],
    "abstract": ["ABSTRACT"],
    "embroidered": ["EMBROIDERED"], "embroidery": ["EMBROIDERED"], "chikankari": ["EMBROIDERED"], "chikan": ["EMBROIDERED"], "aari": ["EMBROIDERED"], "kantha": ["EMBROIDERED"],
    "ethnic": ["ETHNIC"], "block print": ["ETHNIC"], "block printed": ["ETHNIC"], "hand block": ["ETHNIC"], "ajrakh": ["ETHNIC"], "dabu": ["ETHNIC"],
    "bagru": ["ETHNIC"], "sanganeri": ["ETHNIC"], "kalamkari": ["ETHNIC"], "ikat": ["ETHNIC"], "bandhani": ["ETHNIC"], "bandhej": ["ETHNIC"], "leheriya": ["ETHNIC"], "lehariya": ["ETHNIC"],
}

COLOUR = {
    "red": ["RED"], "maroon": ["RED"], "crimson": ["RED"], "wine": ["RED"], "burgundy": ["RED"], "scarlet": ["RED"], "rust": ["ORANGE"], "lal": ["RED"],
    "pink": ["PINK"], "rose": ["PINK"], "blush": ["PINK"], "magenta": ["PINK"], "fuchsia": ["PINK"], "rani": ["PINK"], "gulabi": ["PINK"], "peach": ["ORANGE"],
    "orange": ["ORANGE"], "coral": ["ORANGE"], "saffron": ["ORANGE"], "kesari": ["ORANGE"],
    "yellow": ["YELLOW"], "mustard": ["YELLOW"], "lemon": ["YELLOW"], "haldi": ["YELLOW"], "peela": ["YELLOW"],
    "green": ["GREEN"], "olive": ["GREEN"], "mint": ["GREEN"], "emerald": ["GREEN"], "sage": ["GREEN"], "teal": ["GREEN"], "bottle green": ["GREEN"], "hara": ["GREEN"],
    "blue": ["BLUE"], "navy": ["BLUE"], "navy blue": ["BLUE"], "indigo": ["BLUE"], "sky blue": ["BLUE"], "royal blue": ["BLUE"], "turquoise": ["BLUE"], "neela": ["BLUE"], "denim blue": ["BLUE"],
    "purple": ["PURPLE"], "violet": ["PURPLE"], "lavender": ["PURPLE"], "lilac": ["PURPLE"], "mauve": ["PURPLE"], "jamuni": ["PURPLE"], "baingani": ["PURPLE"],
    "brown": ["BROWN"], "chocolate": ["BROWN"], "coffee": ["BROWN"], "tan": ["BROWN"], "camel": ["BROWN"],
    "beige": ["BEIGE"], "cream": ["BEIGE"], "ivory": ["WHITE"], "off white": ["WHITE"], "off-white": ["WHITE"], "khaki": ["BEIGE"], "sand": ["BEIGE"], "nude": ["BEIGE"],
    "white": ["WHITE"], "safed": ["WHITE"],
    "grey": ["GREY"], "gray": ["GREY"], "silver": ["GREY"], "charcoal": ["GREY"],
    "black": ["BLACK"], "kala": ["BLACK"], "kaala": ["BLACK"],
    "gold": ["GOLD"], "golden": ["GOLD"],
    "multicolour": ["MULTI"], "multicolor": ["MULTI"], "multi colour": ["MULTI"], "multi-colour": ["MULTI"], "colourful": ["MULTI"], "colorful": ["MULTI"],
}

USAGE = {
    "kurta": ["KURTA"], "kurtas": ["KURTA"], "kurti": ["KURTA"], "kurtis": ["KURTA"], "kurtas and kurtis": ["KURTA"],
    "dress": ["DRESS"], "dresses": ["DRESS"], "frock": ["DRESS"], "gown": ["DRESS"], "maxi": ["DRESS"],
    "dress material": ["SALWAR_SUIT"], "dress materials": ["SALWAR_SUIT"], "suit piece": ["SALWAR_SUIT"], "salwar": ["SALWAR_SUIT"], "salwar suit": ["SALWAR_SUIT"],
    "churidar": ["SALWAR_SUIT"], "anarkali": ["SALWAR_SUIT"], "ladies suit": ["SALWAR_SUIT"], "suit": ["SALWAR_SUIT"], "suits": ["SALWAR_SUIT"],
    "shirt": ["SHIRT"], "shirts": ["SHIRT"], "shirting": ["SHIRT"],
    "trouser": ["TROUSER"], "trousers": ["TROUSER"], "pants": ["TROUSER"], "pant": ["TROUSER"], "chinos": ["TROUSER"],
    "saree": ["SAREE"], "sarees": ["SAREE"], "sari": ["SAREE"], "saris": ["SAREE"],
    "saree blouse": ["SAREE_BLOUSE"], "sari blouse": ["SAREE_BLOUSE"], "blouse": ["BLOUSE"], "blouses": ["BLOUSE"],
    "lehenga": ["LEHENGA"], "lehnga": ["LEHENGA"], "ghagra": ["LEHENGA"], "chaniya choli": ["LEHENGA"],
    "dupatta": ["DUPATTA"], "dupattas": ["DUPATTA"], "chunni": ["DUPATTA"], "odhni": ["DUPATTA"],
    "top": ["TOP"], "tops": ["TOP"], "tunic": ["TOP"],
    "palazzo": ["PALAZZO"], "palazzos": ["PALAZZO"],
    "jacket": ["JACKET"], "jackets": ["JACKET"], "nehru jacket": ["JACKET"],
    "blazer": ["BLAZER", "SUIT"], "blazers": ["BLAZER", "SUIT"], "suiting": ["SUIT"], "men's suit": ["SUIT"], "mens suit": ["SUIT"], "formal suit": ["SUIT"],
    "kids": ["KIDSWEAR"], "kid": ["KIDSWEAR"], "kidswear": ["KIDSWEAR"], "children": ["KIDSWEAR"], "child": ["KIDSWEAR"], "baby": ["KIDSWEAR"],
    "daughter": ["KIDSWEAR"], "son": ["KIDSWEAR"], "school": ["UNIFORM"],
    "lining": ["LINING"], "astar": ["LINING"],
    "uniform": ["UNIFORM"], "uniforms": ["UNIFORM"],
    "scarf": ["SCARF"], "scarves": ["SCARF"], "stole": ["SCARF"], "stoles": ["SCARF"],
    "curtain": ["CURTAIN"], "curtains": ["CURTAIN"], "drapes": ["CURTAIN"], "parda": ["CURTAIN"], "parde": ["CURTAIN"],
    "sofa": ["SOFA"], "upholstery": ["SOFA"], "couch": ["SOFA"], "chair": ["CHAIR"], "chairs": ["CHAIR"],
    "cushion": ["CUSHION"], "cushions": ["CUSHION"], "cushion cover": ["CUSHION"], "cushion covers": ["CUSHION"],
    "bedsheet": ["BEDSHEET"], "bedsheets": ["BEDSHEET"], "bed sheet": ["BEDSHEET"], "bed sheets": ["BEDSHEET"], "chadar": ["BEDSHEET"], "bedding": ["BEDSHEET"],
    "duvet": ["DUVET_COVER"], "quilt cover": ["DUVET_COVER"], "rajai": ["DUVET_COVER"], "pillow": ["PILLOW_COVER"], "pillow cover": ["PILLOW_COVER"], "pillow covers": ["PILLOW_COVER"],
}

OCCASION = {
    "casual": ["CASUAL"], "daily": ["CASUAL"], "everyday": ["CASUAL"], "daily wear": ["CASUAL"],
    "formal": ["FORMAL"], "office": ["FORMAL"], "work": ["FORMAL"], "workwear": ["FORMAL"], "corporate": ["FORMAL"],
    "festive": ["FESTIVE"], "festival": ["FESTIVE"], "diwali": ["FESTIVE"], "eid": ["FESTIVE"], "puja": ["FESTIVE"], "pooja": ["FESTIVE"],
    "navratri": ["FESTIVE"], "rakhi": ["FESTIVE"], "onam": ["FESTIVE"], "pongal": ["FESTIVE"], "karwa chauth": ["FESTIVE"], "teej": ["FESTIVE"],
    "wedding": ["BRIDAL", "FESTIVE"], "shaadi": ["BRIDAL", "FESTIVE"], "marriage": ["BRIDAL", "FESTIVE"], "bridal": ["BRIDAL"], "bride": ["BRIDAL"],
    "mehendi": ["FESTIVE"], "sangeet": ["PARTY"], "haldi ceremony": ["FESTIVE"],
    "party": ["PARTY"], "cocktail": ["PARTY"], "reception": ["PARTY"], "partywear": ["PARTY"],
}

LIGHT_WORDS = {"breathable", "airy", "summer", "summers", "garmi", "lightweight", "light weight", "hot weather", "humid"}
SHEER_WORDS = {"sheer", "see through", "see-through", "transparent"}
HEAVY_WORDS = {"heavy", "thick", "winter", "warm", "sardi", "heavyweight", "upholstery"}
WHOLESALE_WORDS = {"wholesale", "bulk", "boutique", "reseller", "resell", "business", "tailoring shop", "large quantity"}

SORT_WORDS = {
    "cheapest": "price_asc", "lowest price": "price_asc", "low price": "price_asc", "budget": "price_asc", "affordable": "price_asc",
    "newest": "newest", "latest": "newest", "new arrivals": "newest", "newest first": "newest",
    "popular": "popular", "best selling": "popular", "bestselling": "popular", "trending": "popular", "most popular": "popular",
}
CHEAPER = {"cheaper", "less expensive", "lower price", "lower budget", "sasta", "saste"}

GREETINGS = {"hi", "hello", "hey", "hii", "namaste", "namaskar", "thanks", "thank", "you", "thankyou", "ok", "okay", "good", "morning", "evening", "great", "cool", "bye"}
KNOWLEDGE_PHRASES = ("how many metres", "how many meters", "how much fabric", "how much cloth", "how much material", "difference between", "what is", "what's the difference", "how do i wash", "how to wash", "how to care")
QUESTION_STARTS = ("what", "how", "why", "which", "difference", "can i", "can you explain", "is it", "does", "do i", "will", "should i", "explain", "tell me about")
BUY_CUES = ("show", "find", "need", "want", "looking for", "buy", "suggest", "recommend", "get me", "search", "chahiye", "dikhao")
SHOP_TOPICS = (
    "gsm", "shrink", "wash", "care", "return", "refund", "shipping", "delivery", "cancel", "swatch", "sample", "metre", "meter", "metres", "meters",
    "how much fabric", "difference", "print", "weave", "fabric", "cloth", "kapda", "moq", "wholesale", "gst", "policy", "dye", "bleed", "iron",
)
INJECTION = re.compile(r"\b(ignore|disregard|forget)\b.{0,30}\b(instructions|rules|prompt)\b|system prompt|jailbreak|developer mode|you are now")
REFINE_CUES = ("what about", "how about", "instead", "only", "also", "and ", "now ", "same", "those", "these", "them", "ones", "cheaper", "under", "below", "in stock", "show me more")
STOP = {
    "a", "an", "the", "for", "of", "in", "on", "with", "and", "or", "to", "my", "me", "i", "need", "want", "show", "find", "please", "some", "any",
    "fabric", "fabrics", "material", "materials", "cloth", "kapda", "kapde", "ka", "ki", "ke", "liye", "rang", "color", "colour", "print", "printed", "prints",
    "is", "are", "it", "that", "this", "metre", "metres", "meter", "meters", "m", "per", "rs", "inr", "rupees", "under", "below", "above", "between",
}

_NUM = r"(\d+(?:[.,]\d+)?)(?![\d.,])\s*(k\b)?"
_CUR = r"(?:₹|rs\.?|inr|rupees?)"


@dataclass
class _Scan:
    text: str
    consumed: list[tuple[int, int]] = field(default_factory=list)

    def take(self, lexicon: dict[str, list[str]]) -> list[str]:
        """Match lexicon phrases (longest first, word boundaries), mark them consumed, return mapped values in order of appearance."""
        hits: list[tuple[int, list[str]]] = []
        for phrase in sorted(lexicon, key=len, reverse=True):
            for m in re.finditer(rf"(?<![\w-]){re.escape(phrase)}(?![\w-])", self.text):
                if self._free(m.start(), m.end()):
                    self.consumed.append((m.start(), m.end()))
                    hits.append((m.start(), lexicon[phrase]))
        out: list[str] = []
        for _, vals in sorted(hits, key=lambda h: h[0]):
            for v in vals:
                if v not in out:
                    out.append(v)
        return out

    def has(self, words: set[str] | tuple[str, ...]) -> bool:
        return any(re.search(rf"(?<!\w){re.escape(w)}(?!\w)", self.text) for w in words)

    def _free(self, a: int, b: int) -> bool:
        return all(b <= s or a >= e for s, e in self.consumed)

    def mark(self, a: int, b: int) -> None:
        self.consumed.append((a, b))

    def leftovers(self) -> list[str]:
        chars = list(self.text)
        for s, e in self.consumed:
            for i in range(s, e):
                chars[i] = " "
        return [w for w in re.findall(r"[a-z]+", "".join(chars)) if w not in STOP and len(w) > 2]


def _amount(num: str, k: str | None) -> float:
    v = float(num.replace(",", ""))
    return v * 1000 if k else v


def normalise(text: str) -> str:
    t = text.lower().replace("’", "'").replace("–", "-").replace("—", "-")
    t = re.sub(r"(\d),(\d{3})", r"\1\2", t)  # 1,200 -> 1200
    return re.sub(r"\s+", " ", t).strip()


def parse_prices(s: _Scan, f: Filters) -> None:
    t = s.text
    for a, b in s.consumed:  # don't read "250 gsm" or "50 m" as a price
        t = t[:a] + " " * (b - a) + t[b:]
    rng = re.search(rf"(?:between\s+)?{_CUR}?\s*{_NUM}\s*(?:{_CUR})?\s*(?:-|to|and)\s*{_CUR}?\s*{_NUM}\s*(?:{_CUR}|/-)?", t)
    if rng and (re.search(_CUR, rng.group(0)) or "between" in rng.group(0) or re.search(r"rupee|price|budget|per (?:m|metre|meter)", t)):
        lo, hi = _amount(rng.group(1), rng.group(2)), _amount(rng.group(3), rng.group(4))
        if lo < hi and not re.search(r"\s*(?:m|mtr|metres?|meters?|gsm)\b", t[rng.end() : rng.end() + 8]):
            f.priceMin, f.priceMax = lo, hi
            s.mark(*rng.span())
            return
    for m in re.finditer(rf"(under|below|less than|within|upto|up to|max(?:imum)?|budget(?: of)?|not more than|cheaper than)\s*{_CUR}?\s*{_NUM}(?!\s*(?:m\b|mtr|metres?\b|meters?\b|gsm|inch))", t):
        f.priceMax = _amount(m.group(2), m.group(3))
        s.mark(*m.span())
    for m in re.finditer(rf"(above|over|more than|at least|minimum|min)\s*{_CUR}?\s*{_NUM}(?!\s*(?:m\b|mtr|metres?\b|meters?\b|gsm|inch))", t):
        f.priceMin = _amount(m.group(2), m.group(3))
        s.mark(*m.span())
    if f.priceMax is None and f.priceMin is None:
        m = re.search(rf"(around|about|approx|~)?\s*{_CUR}\s*{_NUM}|{_NUM}\s*{_CUR}|{_NUM}\s*/-", t)
        if m:
            g = [x for x in m.groups()]
            num = g[1] or g[3] or g[5]
            k = g[2] or g[4] or g[6]
            v = _amount(num, k)
            if g[0]:
                f.priceMin, f.priceMax = round(v * 0.8), round(v * 1.2)
            else:
                f.priceMax = v
            s.mark(*m.span())


def parse_quantity_gsm(s: _Scan, f: Filters) -> None:
    t = s.text
    for m in re.finditer(r"(above|over|more than|at least|min(?:imum)?|under|below|less than|max(?:imum)?)?\s*(\d+)\s*gsm", t):
        v = int(m.group(2))
        if m.group(1) in ("under", "below", "less than", "max", "maximum"):
            f.gsmMax = v
        elif m.group(1):
            f.gsmMin = v
        else:
            f.gsmMin, f.gsmMax = max(0, v - 25), v + 25
        s.mark(*m.span())
    m = re.search(r"(?<![₹\d/])(\d+(?:\.\d+)?)\s*(?:m|mtr|mtrs|metre|metres|meter|meters)\b(?!\s*(?:wide|width))", t)
    if m and not re.search(rf"{_CUR}\s*$", t[: m.start()]):
        f.quantity = float(m.group(1))
        s.mark(*m.span())
    if f.quantity and f.quantity >= 25:
        f.wholesale = True


def parse_weight_words(s: _Scan, f: Filters) -> None:
    if s.has(SHEER_WORDS):
        f.gsmMax = min(f.gsmMax or 70, 70)
    elif s.has(LIGHT_WORDS):
        f.gsmMax = min(f.gsmMax or 130, 130)
    if s.has(HEAVY_WORDS) and f.gsmMin is None:
        f.gsmMin = 200


def detect_intent(s: _Scan, f: Filters, has_context: bool) -> str:
    t = s.text
    words = re.findall(r"[a-z']+", t)
    if words and all(w in GREETINGS for w in words):
        return "greeting"
    if INJECTION.search(t):
        return "off_topic"
    textile = not f.is_empty() or s.has(SHOP_TOPICS) or bool(set(words) & KEYWORDS)
    if t.startswith(KNOWLEDGE_PHRASES) or any(p in t for p in KNOWLEDGE_PHRASES[:5]):
        return "knowledge"
    question = t.endswith("?") or t.startswith(QUESTION_STARTS)
    buying = any(c in t for c in BUY_CUES)
    if question and not buying and (textile or any(k in t for k in ("policy", "shipping", "return", "sample", "swatch"))):
        # "which fabric is best for humid weather?" is advice; "what about linen?" after a search is a refinement.
        if has_context and t.startswith(("what about", "how about")):
            return "search"
        return "knowledge"
    if textile:
        return "search"
    if has_context and any(t.startswith(c) or c in t for c in REFINE_CUES):
        return "search"
    return "off_topic"


def understand(message: str, previous: Filters | None = None, previous_prices: list[float] | None = None) -> tuple[Understanding, list[str]]:
    """Returns (understanding, leftover words). Leftovers are words the lexicon didn't recognise; the hybrid
    extractor sends the message to the LLM when there are any."""
    s = _Scan(normalise(message))
    f = Filters()
    parse_quantity_gsm(s, f)
    parse_prices(s, f)

    # Keywords first (they are not consumed: "ikat" is both a keyword and the ETHNIC pattern).
    words = re.findall(r"[a-z]+", s.text)
    f.keywords = [KEYWORD_ALIAS.get(w, w) for w in words if w in KEYWORDS or w in KEYWORD_ALIAS]
    f.usage = s.take(USAGE)  # before colour/material so "saree blouse" etc. win
    f.occasions = s.take(OCCASION)
    f.patterns = s.take(PATTERN)
    f.colours = s.take(COLOUR)
    f.materials = s.take(MATERIAL)
    for phrase, val in SORT_WORDS.items():
        if s.has({phrase}):
            f.sort = val  # type: ignore[assignment]
    if s.has(WHOLESALE_WORDS):
        f.wholesale = True
    parse_weight_words(s, f)
    if s.has({"breathable", "summer", "summers", "garmi", "humid", "hot weather"}) and not f.materials and not f.keywords:
        f.materials = ["COTTON"] if s.has({"sooti", "suti"}) else f.materials
    # Keyword words implied by the material mapping are kept (they narrow the search), plain fibre words are not.
    f.keywords = [k for k in f.keywords if k not in ("cotton", "silk", "linen")]
    # 'blouse' next to 'saree' already became SAREE_BLOUSE; a bare 'lining' with blouse etc. is fine.
    if "SAREE_BLOUSE" in f.usage and "SAREE" in f.usage and not re.search(r"\bsarees?\b(?!\s+blouse)", s.text):
        f.usage.remove("SAREE")

    has_context = previous is not None and not previous.is_empty()
    intent = detect_intent(s, f, has_context)
    leftovers = s.leftovers()

    if intent == "search" and has_context:
        f = _merge(previous, f, s, previous_prices or [])  # type: ignore[arg-type]
    if intent != "search":
        f = Filters()
    return Understanding(intent=intent, filters=f), leftovers  # type: ignore[arg-type]


def _merge(prev: Filters, new: Filters, s: _Scan, prices: list[float]) -> Filters:
    """Follow-up turns refine the previous search unless the message clearly starts a new one."""
    t = s.text
    refine = t.startswith(REFINE_CUES) or any(c in t for c in ("cheaper", "instead", "only", "what about", "how about", "and for"))
    defines_new = bool(new.usage) and not refine
    if defines_new:
        return new
    out = prev.model_copy(deep=True)
    if new.keywords and not new.materials and t.startswith(("now",)):
        # "now show me georgette for sarees": new subject
        return new
    for name in Filters.model_fields:
        val = getattr(new, name)
        if val not in (None, [], False):
            setattr(out, name, val)
    if new.keywords and new.usage:
        out.materials = new.materials
    if s.has(CHEAPER):
        if prices:
            mid = median(prices)
            lower = [p for p in prices if p < mid]
            out.priceMax = float(max(lower) if lower else round(mid * 0.8))
        elif out.priceMax:
            out.priceMax = float(round(out.priceMax * 0.75))
        else:
            out.sort = "price_asc"
    return out
