"""Colour harmony between two fabric colours, in CIE Lab (perceptual hue angle, lightness, chroma).

Classic colour-wheel relations, with neutrals treated separately because ivory, beige, grey and black
pair with almost anything. Each relation has a score and a phrase used verbatim in "why this matches".
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from image_search.imaging import rgb_to_lab


def hex_to_lab(hex_: str) -> np.ndarray:
    h = hex_.lstrip("#")
    rgb = np.array([int(h[i : i + 2], 16) for i in (0, 2, 4)], dtype=np.float32) / 255
    return rgb_to_lab(rgb)


@dataclass(frozen=True)
class Harmony:
    score: float  # 0..1
    relation: str  # complementary | analogous | tonal | contrast | neutral | same | clash
    phrase: str  # e.g. "opposite hues that make each other stand out"


NEUTRAL_CHROMA = 12.0

_PHRASES = {
    "complementary": "opposite hues that make each other stand out",
    "split": "a bold contrasting pair",
    "analogous": "neighbouring hues that blend smoothly",
    "tonal": "lighter and darker shades of one colour",
    "same": "the same shade",
    "neutral": "a neutral that lets the colour lead",
    "neutral-contrast": "a light-and-dark neutral contrast",
    "neutral-flat": "two similar neutrals",
    "clash": "hues that may compete",
}


def harmony(a_hex: str, b_hex: str) -> Harmony:
    a, b = hex_to_lab(a_hex), hex_to_lab(b_hex)
    ca, cb = float(np.hypot(a[1], a[2])), float(np.hypot(b[1], b[2]))
    dl = abs(float(a[0] - b[0]))
    if ca < NEUTRAL_CHROMA or cb < NEUTRAL_CHROMA:
        if ca < NEUTRAL_CHROMA and cb < NEUTRAL_CHROMA:
            return Harmony(0.7, "neutral-contrast", _PHRASES["neutral-contrast"]) if dl > 30 else Harmony(0.45, "neutral-flat", _PHRASES["neutral-flat"])
        return Harmony(0.8, "neutral", _PHRASES["neutral"])
    ha = float(np.degrees(np.arctan2(a[2], a[1])) % 360)
    hb = float(np.degrees(np.arctan2(b[2], b[1])) % 360)
    dh = min(abs(ha - hb), 360 - abs(ha - hb))
    if dh >= 135:  # Lab hue opposites sit ~135–180° apart (e.g. indigo and mustard)
        return Harmony(1.0, "complementary", _PHRASES["complementary"])
    if dh >= 95:
        return Harmony(0.75, "split", _PHRASES["split"])
    if dh <= 30:
        if dl >= 18:
            return Harmony(0.85, "tonal", _PHRASES["tonal"])
        if dl < 6 and abs(ca - cb) < 10:
            return Harmony(0.55, "same", _PHRASES["same"])
        return Harmony(0.7, "analogous", _PHRASES["analogous"])
    if dh <= 50:
        return Harmony(0.65, "analogous", _PHRASES["analogous"])
    return Harmony(0.3, "clash", _PHRASES["clash"])
