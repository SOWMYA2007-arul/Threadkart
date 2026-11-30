"""Matching service: looks up the anchor's profile and scores the live catalogue."""

from __future__ import annotations

from .harmony import hex_to_lab
from .profiles import ProfileStore
from .scoring import Colour, complements, similar


class ProductNotFound(Exception):
    pass


class Matcher:
    def __init__(self, store: ProfileStore):
        self.store = store
        self.requests = 0

    def _anchor(self, product_id: str):
        profiles = self.store.all()
        anchor = profiles.get(product_id)
        if anchor is None:  # maybe approved a moment ago
            self.store.invalidate()
            profiles = self.store.all()
            anchor = profiles.get(product_id)
        if anchor is None:
            raise ProductNotFound(product_id)
        return anchor, list(profiles.values())

    def similar(self, product_id: str, k: int = 8) -> dict:
        self.requests += 1
        anchor, pool = self._anchor(product_id)
        return {"results": [m.as_dict() for m in similar(anchor, pool, k)], "visual": anchor.vector is not None}

    def complements(self, product_id: str, k: int = 8, colour_hex: str | None = None) -> dict:
        self.requests += 1
        anchor, pool = self._anchor(product_id)
        colour = None
        if colour_hex:
            colour = next((c for c in anchor.colours if c.hex.lower() == colour_hex.lower()), None)
            if colour is None:
                hex_to_lab(colour_hex)  # validates the hex
                colour = Colour("your colour", colour_hex, "")
        return {"results": [m.as_dict() for m in complements(anchor, pool, k, colour=colour)], "anchorColour": (colour or (anchor.colours[0] if anchor.colours else None)).name if (colour or anchor.colours) else None}
