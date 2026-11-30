"""Turns a search query (or an assistant request's filters) into textile attributes and a demand-group key.

The key says *what a sourcing manager would source*:

    identity  - a craft or fabric name (banarasi, ajrakh, georgette, denim) or, if there is none, the fibre(s)
    design    - pattern words (floral, stripes, ...), unless the craft already implies them
    property  - special properties (organic, blackout, slub, ...)
    residual  - content words the lexicon doesn't know ("bamboo", "tencel"): unmet demand often hides here

Colour, garment, occasion, price and weight are kept as *facets* of the group, not separate groups.
A craft name absorbs the fibre ("chanderi silk" and "chanderi cotton" are both Chanderi); the fibre mix
is still visible as a facet.

The lexicon is the assistant's (shopping_assistant.rules), so both modules understand the same words.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from functools import lru_cache

from shopping_assistant import rules

# Craft / fabric-type names: they identify the product, so they absorb the fibre in the key.
FABRIC_NAMES = {
    "khadi", "mulmul", "muslin", "cambric", "poplin", "voile", "lawn", "denim", "banarasi", "kanjivaram", "tussar",
    "chanderi", "georgette", "chiffon", "crepe", "satin", "velvet", "organza", "net", "tissue", "brocade", "jacquard",
    "ikat", "ajrakh", "dabu", "bagru", "sanganeri", "kalamkari", "bandhani", "leheriya", "chikankari", "jamdani",
    "patola", "maheshwari", "kota", "corduroy", "flannel", "twill",
}
# Properties narrow a fibre rather than replacing it ("organic cotton" vs "organic linen").
PROPERTIES = {"organic", "slub", "blackout", "zari"}

# Spelling variants (same list as the Node search synonyms, backend/src/modules/catalogue/search-text.ts).
SPELLING = {
    "banarsi": "banarasi", "benarasi": "banarasi", "benarsi": "banarasi", "banaras": "banarasi", "varanasi": "banarasi",
    "kanjeevaram": "kanjivaram", "kanchipuram": "kanjivaram", "kanchi": "kanjivaram",
    "chikan": "chikankari", "chicken": "chikankari", "chickenkari": "chikankari", "chikenkari": "chikankari", "lucknowi": "chikankari",
    "malmal": "mulmul", "tusser": "tussar", "tussore": "tussar", "tasar": "tussar",
    "georgett": "georgette", "jorjet": "georgette", "shiffon": "chiffon", "chifon": "chiffon",
    "lenin": "linen", "linan": "linen", "khaadi": "khadi", "bandhej": "bandhani", "lehariya": "leheriya",
    "upholstry": "upholstery", "blockprint": "block print", "handblock": "hand block",
}

# Words that carry no demand meaning in a shopping query.
GENERIC = {
    "buy", "online", "best", "cheap", "cheapest", "price", "prices", "good", "quality", "new", "latest", "design", "designs",
    "women", "womens", "ladies", "men", "mens", "sale", "shop", "store", "near", "pure", "soft", "type", "types", "work",
    "percent", "piece", "pieces", "stitching", "unstitched", "stitched", "india", "indian", "fabrics", "available",
    "colour", "color", "colours", "colors", "kapda", "kapde", "cloth", "cloths", "clothes", "wear", "use", "making", "make",
    "certified", "real", "original", "premium", "branded", "handmade", "handloom", "fine", "thin", "thick", "nice",
    "blend", "blended", "mix", "mixed", "combination", "hand",  # two fibres already make a blend; "hand block"
}
# Garments and household uses the assistant lexicon doesn't list: facets, not demand groups.
USE_WORDS = {
    "towel", "coat", "nightwear", "nightsuit", "pyjama", "pajama", "jeans", "bag", "apron", "napkin", "tablecloth",
    "table", "runner", "quilt", "mattress", "lingerie", "innerwear", "sportswear", "gym", "yoga", "costume", "dance",
    "mask", "baby", "babies", "infant", "newborn", "nighty", "skirt", "shorts", "jumpsuit", "co", "ord", "set",
}
# Phrases written as two words.
PHRASES = {"black out": "blackout", "polka dot": "polka", "chikan kari": "chikankari", "chicken kari": "chikankari"}

PATTERN_NAME = {
    "FLORAL": "floral", "STRIPES": "striped", "CHECKS": "checked", "POLKA": "polka dot", "PAISLEY": "paisley",
    "GEOMETRIC": "geometric", "ABSTRACT": "abstract", "EMBROIDERED": "embroidered", "ETHNIC": "ethnic print",
    "SOLID": "plain", "PRINTED": "printed",
}
MATERIAL_NAME = {"COTTON": "cotton", "SILK": "silk", "LINEN": "linen", "POLYESTER": "polyester", "VISCOSE": "rayon/viscose", "WOOL": "wool"}
PRINT_WORDS = {"print", "printed", "prints"}


def _single_words() -> set[str]:
    words: set[str] = set()
    for lex in (rules.MATERIAL, rules.PATTERN, rules.COLOUR, rules.USAGE, rules.OCCASION):
        words |= {w for w in lex if " " not in w}
    for lex in (rules.MATERIAL, rules.PATTERN, rules.COLOUR, rules.USAGE, rules.OCCASION, SPELLING):
        words |= {w for phrase in lex for w in phrase.split()}  # words inside phrases ("block" in "block print")
    words |= rules.KEYWORDS | set(rules.KEYWORD_ALIAS) | rules.STOP | GENERIC | USE_WORDS | set(SPELLING) | PRINT_WORDS
    words |= {w for s in (rules.LIGHT_WORDS, rules.SHEER_WORDS, rules.HEAVY_WORDS, rules.WHOLESALE_WORDS) for w in s if " " not in w}
    return words


VOCAB = _single_words()
# Typos are only corrected towards words that carry meaning, never towards stop words.
_TYPO_TARGETS = sorted(
    {w for w in VOCAB if len(w) >= 4 and w not in rules.STOP and w not in GENERIC and w not in USE_WORDS}
    | {v for v in SPELLING.values() if " " not in v}
)


def damerau(a: str, b: str, limit: int = 3) -> int:
    """Optimal-string-alignment distance (adjacent swaps count once), stopping early above `limit`."""
    if abs(len(a) - len(b)) > limit:
        return limit + 1
    prev2: list[int] = []
    prev = list(range(len(b) + 1))
    for i in range(1, len(a) + 1):
        cur = [i] + [0] * len(b)
        for j in range(1, len(b) + 1):
            cost = 0 if a[i - 1] == b[j - 1] else 1
            cur[j] = min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost)
            if i > 1 and j > 1 and a[i - 1] == b[j - 2] and a[i - 2] == b[j - 1]:
                cur[j] = min(cur[j], prev2[j - 2] + 1)
        if min(cur) > limit:
            return limit + 1
        prev2, prev = prev, cur
    return prev[-1]


@lru_cache(maxsize=20_000)
def correct(word: str) -> str:
    """Fix a likely typo of a known textile word: same first letter, 1 edit (2 for long words), unique best."""
    if word in VOCAB or len(word) < 4 or not word.isalpha():
        return word
    limit = 1 if len(word) < 7 else 2
    best: list[tuple[int, str]] = []
    for t in _TYPO_TARGETS:
        if t[0] != word[0] or abs(len(t) - len(word)) > limit:
            continue
        d = damerau(word, t, limit)
        if d <= limit:
            best.append((d, t))
    if not best:
        return word
    best.sort()
    top = {SPELLING.get(t, t) for d, t in best if d == best[0][0]}
    if len(top) > 1:
        return word  # ambiguous
    return top.pop()


def singular(w: str) -> str:
    return w[:-1] if len(w) > 4 and w.endswith("s") and not w.endswith("ss") else w


@dataclass(frozen=True)
class Parsed:
    identity: tuple[str, ...] = ()   # fabric/craft names, else materials
    materials: tuple[str, ...] = ()
    patterns: tuple[str, ...] = ()   # not implied by a craft
    properties: tuple[str, ...] = ()
    residual: tuple[str, ...] = ()
    colours: tuple[str, ...] = ()
    usage: tuple[str, ...] = ()
    occasions: tuple[str, ...] = ()
    names: tuple[str, ...] = field(default=())  # fabric/craft names found (subset of identity)

    @property
    def key(self) -> str:
        parts = (
            [f"n:{n}" for n in self.names]
            + ([f"m:{m}" for m in self.materials] if not self.names else [])
            + [f"p:{p}" for p in self.patterns]
            + [f"x:{p}" for p in self.properties]
            + [f"r:{r}" for r in self.residual]
        )
        if parts:
            return "|".join(sorted(parts))
        if self.usage:
            return "|".join(sorted(f"u:{u}" for u in self.usage))
        if self.colours:
            return "|".join(sorted(f"c:{c}" for c in self.colours))
        return ""

    @property
    def attributes(self) -> dict:
        """For "most searched" statistics: patterns include those implied by a craft (ajrakh -> ethnic print)."""
        return {
            "names": list(self.names), "materials": list(self.materials),
            "patterns": sorted(set(self.patterns) | _implied_patterns(self.names)),
            "properties": list(self.properties), "residual": list(self.residual), "colours": list(self.colours),
            "usage": list(self.usage), "occasions": list(self.occasions),
        }


def _implied_patterns(names: tuple[str, ...]) -> set[str]:
    return {p for n in names for p in rules.PATTERN.get(n, [])}


def _implied_materials(names: tuple[str, ...]) -> set[str]:
    return {m for n in names for m in rules.MATERIAL.get(n, [])}


def parse_query(text: str) -> Parsed:
    """Parse a normalised search query."""
    raw = rules.normalise(text)
    for phrase, joined in PHRASES.items():
        raw = raw.replace(phrase, joined)
    words = re.findall(r"[a-z]+|\d+", raw)
    fixed: list[str] = []
    for w in words:
        if w.isdigit():
            continue
        w = SPELLING.get(w, w)
        if " " not in w:
            w = SPELLING.get(correct(w), correct(w))
        fixed.append(w)
    sentence = " ".join(fixed)
    u, leftovers = rules.understand(sentence)
    f = u.filters
    printed = any(w in PRINT_WORDS for w in fixed)
    return _build(
        keywords=[rules.KEYWORD_ALIAS.get(w, w) for w in fixed if w in rules.KEYWORDS or w in rules.KEYWORD_ALIAS],
        materials=f.materials, patterns=f.patterns, colours=f.colours, usage=f.usage, occasions=f.occasions,
        leftovers=leftovers, printed=printed,
    )


def parse_filters(filters: dict) -> Parsed:
    """Parse the structured filters the assistant logged for a request (no free text is stored)."""
    kws = [SPELLING.get(str(k).lower(), str(k).lower()) for k in filters.get("keywords") or []]
    known = [rules.KEYWORD_ALIAS.get(k, k) for k in kws if k in rules.KEYWORDS or k in rules.KEYWORD_ALIAS]
    unknown = [k for k in kws if k not in known and k not in rules.KEYWORD_ALIAS]
    return _build(
        keywords=known, materials=filters.get("materials") or [], patterns=filters.get("patterns") or [],
        colours=filters.get("colours") or [], usage=filters.get("usage") or [], occasions=filters.get("occasions") or [],
        leftovers=[w for k in unknown for w in re.findall(r"[a-z]+", k)], printed=False,
    )


def _build(keywords, materials, patterns, colours, usage, occasions, leftovers, printed) -> Parsed:
    names = tuple(sorted({k for k in keywords if k in FABRIC_NAMES}))
    props = tuple(sorted({k for k in keywords if k in PROPERTIES}))
    mats = tuple(sorted(set(materials) | _implied_materials(names)))
    pats = set(patterns) - _implied_patterns(names)
    if printed and not pats and not _implied_patterns(names):
        pats = {"PRINTED"}
    skip = rules.KEYWORDS | set(rules.KEYWORD_ALIAS) | GENERIC | USE_WORDS | PRINT_WORDS | set(rules.LIGHT_WORDS) | set(rules.HEAVY_WORDS) | set(rules.SHEER_WORDS) | set(rules.WHOLESALE_WORDS)
    residual = tuple(sorted({singular(w) for w in leftovers if w not in skip and singular(w) not in skip and len(w) > 2}))
    return Parsed(
        identity=names or mats, materials=mats, patterns=tuple(sorted(pats)), properties=props, residual=residual,
        colours=tuple(sorted(set(colours))), usage=tuple(sorted(set(usage))), occasions=tuple(sorted(set(occasions))), names=names,
    )


def label_for(p: Parsed) -> str:
    """Readable group name, e.g. "Floral cotton", "Organic cotton", "Ajrakh", "Kurta fabric (any)"."""
    words: list[str] = [PATTERN_NAME.get(x, x.lower()) for x in p.patterns]
    words += list(p.properties)
    if p.names:
        words += list(p.names)
    else:
        words += [MATERIAL_NAME.get(m, m.lower()) for m in p.materials]
    words += list(p.residual)
    if words:
        if not p.names and not p.materials and not p.residual:
            words.append("(any fabric)")
        if len(p.materials) == 2 and not p.names:
            words.append("blend")
        text = " ".join(words)
    elif p.usage:
        text = " / ".join(u.replace("_", " ").lower() for u in p.usage) + " fabric (any)"
    elif p.colours:
        text = " / ".join(c.lower() for c in p.colours) + " fabric (any)"
    else:
        text = "unclassified"
    return text[:1].upper() + text[1:]
