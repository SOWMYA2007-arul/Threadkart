"""Dominant colours of a fabric photo (k-means in CIE Lab) and mapping to ThreadKart colour families.

Used to show "detected colours" for an image search, to let shoppers jump to a colour filter,
and (Phase 7) as an input to colour-harmony matching.
"""

from dataclasses import dataclass

import numpy as np
from PIL import Image

from .imaging import centre_square, lab_to_hex, rgb_to_lab, to_array

# Mirrors COLOUR_FAMILY_HEX in shared/src/catalogue.ts (MULTI is assigned by rule, not by distance).
FAMILY_HEX: dict[str, str] = {
    "RED": "#B0182B", "PINK": "#D1246E", "ORANGE": "#F08A24", "YELLOW": "#E0A526", "GREEN": "#2F7A4B",
    "BLUE": "#2E3A87", "PURPLE": "#5E2E86", "BROWN": "#6F4E37", "BEIGE": "#D8C7A6", "WHITE": "#FAFAF7",
    "GREY": "#A3A6A8", "BLACK": "#151515", "GOLD": "#B8913B",
}


def _hex_to_lab(h: str) -> np.ndarray:
    rgb = np.array([int(h[i : i + 2], 16) for i in (1, 3, 5)], dtype=np.float32) / 255
    return rgb_to_lab(rgb)


_FAMILY_LAB = {k: _hex_to_lab(v) for k, v in FAMILY_HEX.items()}


@dataclass(frozen=True)
class Colour:
    hex: str
    share: float
    family: str
    lab: tuple[float, float, float]

    def as_dict(self) -> dict:
        return {"hex": self.hex, "share": round(self.share, 3), "family": self.family, "lab": [round(x, 1) for x in self.lab]}


def colour_family(lab: np.ndarray) -> str:
    """Name a colour by CIE-Lab lightness, chroma and hue angle (more stable than nearest-reference distance).

    Hue angles: red ~20-45°, orange ~45-70°, yellow/gold ~70-105°, green ~105-215°, blue ~215-305°,
    purple ~305-335°, pink/magenta ~335-20°.
    """
    L, a, b = (float(x) for x in lab)
    chroma = (a * a + b * b) ** 0.5
    hue = float(np.degrees(np.arctan2(b, a)) % 360)
    if chroma < 9:
        return "WHITE" if L > 88 else "BLACK" if L < 22 else "GREY"
    if chroma < 24 and 30 <= hue < 115:  # muted warm tones (beige, khaki, taupe, brown)
        return "BEIGE" if L > 60 else "BROWN"
    if hue >= 335 or hue < 20:
        return "PINK" if L > 40 else "RED"
    if hue < 45:
        return "RED" if L < 60 else "ORANGE" if hue >= 32 else "PINK"
    if hue < 70:
        return "BROWN" if L < 45 else "ORANGE"
    if hue < 105:
        return "YELLOW" if L > 68 else "GOLD" if L > 45 else "BROWN"
    if hue < 215:
        return "GREEN"
    if hue < 305:
        return "BLUE"
    return "PURPLE"


def _kmeans(x: np.ndarray, k: int, rng: np.random.Generator, iters: int = 20) -> tuple[np.ndarray, np.ndarray]:
    # k-means++ initialisation
    centres = [x[rng.integers(len(x))]]
    for _ in range(1, k):
        d2 = np.min(((x[:, None, :] - np.array(centres)[None]) ** 2).sum(-1), axis=1)
        if d2.sum() == 0:
            break
        centres.append(x[rng.choice(len(x), p=d2 / d2.sum())])
    c = np.array(centres)
    for _ in range(iters):
        labels = np.argmin(((x[:, None, :] - c[None]) ** 2).sum(-1), axis=1)
        new = np.array([x[labels == i].mean(0) if np.any(labels == i) else c[i] for i in range(len(c))])
        if np.allclose(new, c, atol=0.05):
            break
        c = new
    labels = np.argmin(((x[:, None, :] - c[None]) ** 2).sum(-1), axis=1)
    return c, labels


def dominant_colours(img: Image.Image, k: int = 5, max_colours: int = 3, min_share: float = 0.06) -> list[Colour]:
    """Deterministic (seeded) k-means on a 64x64 centre crop; merges clusters closer than ΔE 12."""
    lab = rgb_to_lab(to_array(centre_square(img, 0.8), 64)).reshape(-1, 3)
    centres, labels = _kmeans(lab, k, np.random.default_rng(7))
    shares = np.bincount(labels, minlength=len(centres)) / len(labels)
    order = np.argsort(-shares)
    merged: list[list] = []  # [lab_sum_weighted, share]
    for i in order:
        c, s = centres[i], shares[i]
        for m in merged:
            if np.linalg.norm(m[0] / m[1] - c) < 12:
                m[0] = m[0] + c * s
                m[1] += s
                break
        else:
            merged.append([c * s, s])
    out = [Colour(lab_to_hex(m[0] / m[1]), float(m[1]), colour_family(m[0] / m[1]), tuple(float(v) for v in m[0] / m[1])) for m in merged]
    out = [c for c in sorted(out, key=lambda c: -c.share) if c.share >= min_share]
    return out[:max_colours]
