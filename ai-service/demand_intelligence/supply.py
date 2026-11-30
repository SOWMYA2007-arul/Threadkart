"""How much of a demand group the catalogue can serve right now (active listings of approved sellers)."""

from __future__ import annotations

import re
from dataclasses import dataclass

from shopping_assistant import rules

from .opportunities import Supply
from .parse import FABRIC_NAMES, parse_query, singular

PRINTED = {"FLORAL", "PAISLEY", "GEOMETRIC", "ABSTRACT", "POLKA", "ETHNIC", "STRIPES", "CHECKS", "PRINTED"}

SUPPLY_SQL = """
SELECT p.id::text, p.seller_id::text, p.name, p.material, p.pattern, coalesce(p.weave_type, ''), coalesce(p.texture, ''),
       left(p.description, 400), p.usage_tags,
       coalesce((SELECT array_agg(f.fibre) FROM product_fibres f WHERE f.product_id = p.id), '{}'),
       coalesce((SELECT array_agg(DISTINCT v.colour_family) FROM product_variants v WHERE v.product_id = p.id AND v.is_active AND v.colour_family IS NOT NULL), '{}'),
       coalesce((SELECT sum(i.quantity_on_hand - i.quantity_reserved) FROM product_variants v JOIN inventory i ON i.variant_id = v.id
                  WHERE v.product_id = p.id AND v.is_active), 0)::float8,
       coalesce((SELECT bool_or(i.quantity_on_hand - i.quantity_reserved <= i.low_stock_threshold) FROM product_variants v JOIN inventory i ON i.variant_id = v.id
                  WHERE v.product_id = p.id AND v.is_active), false)
  FROM products p JOIN sellers s ON s.id = p.seller_id AND s.status = 'APPROVED'
 WHERE p.status = 'ACTIVE'"""


@dataclass(frozen=True)
class ProductTokens:
    product_id: str
    seller_id: str
    names: frozenset[str]
    materials: frozenset[str]
    patterns: frozenset[str]
    words: frozenset[str]
    usage: frozenset[str]
    colours: frozenset[str]
    available: float
    low: bool


def _materials_of(texts: list[str]) -> set[str]:
    out: set[str] = set()
    for t in texts:
        u, _ = rules.understand(t.lower())
        out |= set(u.filters.materials)
    return out


def product_tokens(row: tuple) -> ProductTokens:
    pid, seller, name, material, pattern, weave, texture, description, usage, fibres, colours, available, low = row
    title = f"{name} {weave} {texture}"
    parsed = parse_query(title)
    words = {singular(w) for w in re.findall(r"[a-z]+", f"{title} {description}".lower())}
    mats = {material} | _materials_of(list(fibres)) | set(parsed.materials)
    pats = {pattern} | set(parsed.patterns)
    if pats & PRINTED:
        pats.add("PRINTED")
    names = set(parsed.names) | (words & FABRIC_NAMES)
    return ProductTokens(pid, seller, frozenset(names), frozenset(mats), frozenset(pats), frozenset(words), frozenset(usage or []),
                         frozenset(colours or []), float(available or 0), bool(low))


def matches(key: str, p: ProductTokens) -> bool:
    if not key:
        return False
    for part in key.split("|"):
        kind, _, val = part.partition(":")
        ok = {
            "n": val in p.names,
            "m": val in p.materials,
            "p": val in p.patterns,
            "x": val in p.words,
            "r": singular(val) in p.words,
            "u": val in p.usage,
            "c": val in p.colours,
        }.get(kind, False)
        if not ok:
            return False
    return True


def supply_for(keys: dict[int, str], products: list[ProductTokens]) -> dict[int, Supply]:
    out: dict[int, Supply] = {}
    for cid, key in keys.items():
        hit = [p for p in products if matches(key, p)]
        out[cid] = Supply(
            listings=len(hit),
            in_stock=sum(1 for p in hit if p.available > 0),
            low_stock=sum(1 for p in hit if p.low and p.available > 0),
            sellers=len({p.seller_id for p in hit}),
        )
    return out
