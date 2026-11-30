"""Photo + text search (Option 2B): what the shopper's words change about their photo.

Two separate effects, both from the same short text ("in blue", "with stripes", "not black"):

1. The query VECTOR is moved toward the text (compose_query): q = normalise(image + w * text), where
   `text` is the CLIP text-tower vector of the words (same model as the stored image vectors). This
   is the simple, training-free "sum of image and text features" baseline for composed retrieval;
   StyleFindAI uses the same idea. w comes from IMAGE_TEXT_WEIGHT (tuned with the 2B evaluation).

2. Words that name a COLOUR become a requirement, not a hint (parse_edit): the Node API keeps only
   products that have a variant in that colour family, because a CLIP vector alone can't promise
   "blue". Pattern words are reported (and help the vector) but are not enforced, since catalogue
   pattern labels are not always accurate.

Negation: CLIP does not understand "not"/"without", so negated phrases ("not black", "without
stripes") are removed from the text before it is embedded, and reported as exclusions instead; the
Node API drops products that only come in an excluded colour or are labelled with an excluded pattern.

The colour and pattern vocabularies are the shopping assistant's (shopping_assistant.rules), so
"maroon" -> RED, "navy" -> BLUE, "gingham" -> CHECKS mean the same everywhere.
"""

from __future__ import annotations

import re
from dataclasses import asdict, dataclass, field

import numpy as np

from shopping_assistant.rules import COLOUR, PATTERN, _Scan, normalise

from .embedders import _l2

NEGATORS = r"(?:not|no|without|except|non|avoid)"

# Search only: shades that sit between two families match both, the way the catalogue files them (wine is PURPLE,
# coral PINK and teal BLUE there, while the assistant's vocabulary says RED / ORANGE / GREEN). Without this, a search
# for "teal" would filter out the teal products. The shopping assistant's own vocabulary is left unchanged.
SEARCH_COLOUR = {**COLOUR, "teal": ["GREEN", "BLUE"], "coral": ["ORANGE", "PINK"], "wine": ["RED", "PURPLE"]}

# Option 2C: what KIND of garment the words ask for. A separate, small lexicon (the assistant's USAGE tags describe
# what a fabric is good for, e.g. cambric -> DRESS, so they can't tell a dress from dress fabric). The Node API maps
# these to catalogue categories. Longest phrase wins ("dress material" is a salwar-suit fabric, not a dress).
GARMENT = {
    "kurti": ["KURTA"],
    "kurtis": ["KURTA"],
    "kurta": ["KURTA"],
    "kurtas": ["KURTA"],
    "kurthi": ["KURTA"],
    "dress": ["DRESS"],
    "dresses": ["DRESS"],
    "frock": ["DRESS"],
    "frocks": ["DRESS"],
    "gown": ["DRESS"],
    "maxi": ["DRESS"],
    "saree": ["SAREE"],
    "sarees": ["SAREE"],
    "sari": ["SAREE"],
    "saris": ["SAREE"],
    "lehenga": ["LEHENGA"],
    "lehengas": ["LEHENGA"],
    "lehnga": ["LEHENGA"],
    "ghagra": ["LEHENGA"],
    "chaniya choli": ["LEHENGA"],
    "blouse": ["BLOUSE"],
    "blouses": ["BLOUSE"],
    "top": ["TOP"],
    "tops": ["TOP"],
    "tunic": ["TOP"],
    "tee": ["TOP"],
    "t-shirt": ["TOP"],
    "tshirt": ["TOP"],
    "t shirt": ["TOP"],
    "shirt": ["SHIRT"],
    "shirts": ["SHIRT"],
    "salwar": ["SALWAR_SUIT"],
    "salwar suit": ["SALWAR_SUIT"],
    "anarkali": ["SALWAR_SUIT"],
    "churidar": ["SALWAR_SUIT"],
    "suit": ["SALWAR_SUIT"],
    "suits": ["SALWAR_SUIT"],
    "dress material": ["SALWAR_SUIT"],
    "dress materials": ["SALWAR_SUIT"],
    "dupatta": ["DUPATTA"],
    "dupattas": ["DUPATTA"],
    "chunni": ["DUPATTA"],
    "stole": ["DUPATTA"],
    "nighty": ["NIGHTWEAR"],
    "nightie": ["NIGHTWEAR"],
    "nighties": ["NIGHTWEAR"],
    "nightgown": ["NIGHTWEAR"],
    "night dress": ["NIGHTWEAR"],
    "night suit": ["NIGHTWEAR"],
    "pyjama": ["NIGHTWEAR"],
    "pajama": ["NIGHTWEAR"],
    "nightwear": ["NIGHTWEAR"],
}
# Words that ask for cloth rather than a ready-made garment ("blue floral fabric", "cotton for kurti").
FABRIC_WORDS = ("fabric", "fabrics", "cloth", "kapda", "kapada", "metre", "metres", "meter", "meters", "yardage", "by the metre", "material", "materials")


@dataclass
class TextEdit:
    colours: list[str] = field(default_factory=list)  # colour families the result must have
    patterns: list[str] = field(default_factory=list)  # pattern families asked for (not enforced)
    exclude_colours: list[str] = field(default_factory=list)
    exclude_patterns: list[str] = field(default_factory=list)
    embed_text: str = ""  # the words that are embedded (negated phrases removed)
    garments: list[str] = field(default_factory=list)  # GARMENT kinds asked for (2C re-ranking)
    fabric: bool = False  # the words ask for cloth, not a ready-made garment (2C re-ranking)

    def as_dict(self) -> dict:
        d = asdict(self)
        return {
            "colours": d["colours"],
            "patterns": d["patterns"],
            "excludeColours": d["exclude_colours"],
            "excludePatterns": d["exclude_patterns"],
            "garments": d["garments"],
            "fabric": d["fabric"],
        }


def _negated_spans(text: str, lexicon: dict[str, list[str]]) -> list[tuple[int, int, list[str]]]:
    """(start, end, values) for 'not <phrase>' / 'without <phrase>' where <phrase> is in the lexicon."""
    out = []
    for phrase in sorted(lexicon, key=len, reverse=True):
        pat = rf"(?<![\w-]){NEGATORS}\s+(?:any\s+|a\s+|in\s+|the\s+)?{re.escape(phrase)}(?![\w-])"
        for m in re.finditer(pat, text):
            out.append((m.start(), m.end(), lexicon[phrase]))
    return out


def parse_edit(text: str) -> TextEdit:
    t = normalise(text or "")
    if not t:
        return TextEdit()
    scan = _Scan(t)
    exclude: dict[str, list[str]] = {"colour": [], "pattern": []}
    spans: list[tuple[int, int]] = []
    for kind, lex in (("colour", SEARCH_COLOUR), ("pattern", PATTERN)):
        for a, b, vals in _negated_spans(t, lex):
            if scan._free(a, b):
                scan.mark(a, b)
                spans.append((a, b))
                exclude[kind] += [v for v in vals if v not in exclude[kind]]
    colours = [c for c in scan.take(SEARCH_COLOUR) if c not in exclude["colour"]]
    patterns = [p for p in scan.take(PATTERN) if p not in exclude["pattern"]]
    garments = scan.take(GARMENT)
    # "for kurti" / "kurta fabric": cloth to make the garment, so it is a fabric request, not a garment one.
    fabric = scan.has(FABRIC_WORDS) or bool(re.search(r"(?<![\w-])for\s+(?:a\s+|my\s+)?(?:kurti|kurta|blouse|dress|saree|suit|shirt)s?\b", t))
    if fabric and "SALWAR_SUIT" in garments and re.search(r"dress materials?", t):
        fabric = False  # "dress material" is its own category (unstitched suits)
    embed = t
    for a, b in sorted(spans, reverse=True):
        embed = embed[:a] + " " + embed[b:]
    embed = re.sub(r"\b(?:but|and|or)\s*$", "", " ".join(embed.split())).strip(" ,.;")
    return TextEdit(colours, patterns, exclude["colour"], exclude["pattern"], embed, [] if fabric else garments, fabric)


def compose_query(image_vec: np.ndarray, text_vec: np.ndarray, weight: float) -> np.ndarray:
    """normalise(image + weight * text); both inputs are L2-normalised vectors from the same model."""
    if weight <= 0:
        return image_vec
    return _l2((np.asarray(image_vec, dtype=np.float32) + weight * np.asarray(text_vec, dtype=np.float32))[None, :])[0].astype(np.float32)
