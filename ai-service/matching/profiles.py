"""Builds matching profiles from the live database (service) or from the seed catalogue (offline evaluation)."""

from __future__ import annotations

import json
import logging
import threading
import time
from pathlib import Path

import numpy as np

from .scoring import Colour, Profile

log = logging.getLogger("ai.matching")

PROFILE_SQL = """
SELECT p.id::text, p.name, c.slug, p.material, p.pattern, p.gsm, p.usage_tags, p.occasion_tags, p.price_unit::text, p.seller_id::text,
       min(v.base_price)::float8 AS price,
       coalesce(json_agg(json_build_object('name', v.colour_name, 'hex', v.colour_hex, 'family', v.colour_family) ORDER BY v.sku)
                FILTER (WHERE v.colour_hex IS NOT NULL), '[]') AS colours
  FROM products p
  JOIN categories c ON c.id = p.category_id
  JOIN sellers s ON s.id = p.seller_id
  JOIN product_variants v ON v.product_id = p.id AND v.is_active
 WHERE p.status = 'ACTIVE' AND s.status = 'APPROVED'
 GROUP BY p.id, c.slug"""


def profile_from_row(r: tuple) -> Profile:
    pid, name, cat, material, pattern, gsm, usage, occ, unit, seller, price, colours = r
    cols = colours if isinstance(colours, list) else json.loads(colours)
    return Profile(pid, name, cat, material, pattern, gsm, list(usage or []), list(occ or []), float(price), unit, seller,
                   [Colour(c["name"] or c["family"].title(), c["hex"], c["family"]) for c in cols if c.get("hex")])


class ProfileStore:
    """All ACTIVE products' profiles, refreshed at most every `ttl` seconds, with visual vectors attached.
    Catalogue-scale design: scoring every product per request is ~ms for thousands of products; beyond
    ~50k, pre-filter with the vector index and the usage-tag GIN index (see ARCHITECTURE §13)."""

    def __init__(self, pool, vectors_fn, ttl: float = 60.0):
        self.pool = pool
        self.vectors_fn = vectors_fn  # () -> dict[product_id, unit vector]
        self.ttl = ttl
        self._at = 0.0
        self._profiles: dict[str, Profile] = {}
        self._lock = threading.Lock()

    def all(self) -> dict[str, Profile]:
        with self._lock:
            if time.monotonic() - self._at > self.ttl:
                with self.pool.connection() as conn:
                    rows = conn.execute(PROFILE_SQL).fetchall()
                profiles = {p.id: p for p in map(profile_from_row, rows)}
                try:
                    vecs = self.vectors_fn()
                except Exception as err:  # vision is optional; attributes still work
                    log.warning("no visual vectors for matching: %s", err)
                    vecs = {}
                for pid, p in profiles.items():
                    p.vector = vecs.get(pid)
                self._profiles, self._at = profiles, time.monotonic()
            return self._profiles

    def invalidate(self) -> None:
        self._at = 0.0


# ---------------------------------------------------------------------------- offline (seed catalogue)

SEEDS = Path(__file__).resolve().parents[2] / "database" / "seeds"


def catalogue_profiles(with_vectors: bool = True) -> tuple[dict[str, Profile], dict[str, dict]]:
    """Profiles keyed by seed product key, plus the raw product records (for images and names)."""
    cat = json.loads((SEEDS / "catalogue.json").read_text(encoding="utf-8"))
    profiles: dict[str, Profile] = {}
    raw: dict[str, dict] = {}
    embedder = None
    if with_vectors:
        from image_search.embedders import FabricDescriptorEmbedder  # noqa: PLC0415
        from image_search.imaging import decode  # noqa: PLC0415

        embedder = FabricDescriptorEmbedder()
    for p in cat["products"]:
        vs = p["variants"]
        prof = Profile(p["key"], p["name"], p["category"], p["material"], p["pattern"], p.get("gsm"), p.get("usageTags", []), p.get("occasionTags", []),
                       float(min(v["basePrice"] for v in vs)), p.get("priceUnit", "METRE"), p["seller"],
                       [Colour(v["colourName"], v["colourHex"], v["colourFamily"]) for v in vs if v.get("colourHex")])
        if embedder is not None:
            imgs = [decode((SEEDS / "images" / v["image"]).read_bytes()) for v in vs if v.get("image")]
            if imgs:
                vec = embedder.embed(imgs).mean(0)
                prof.vector = vec / np.linalg.norm(vec)
        profiles[p["key"]] = prof
        raw[p["key"]] = p
    return profiles, raw
