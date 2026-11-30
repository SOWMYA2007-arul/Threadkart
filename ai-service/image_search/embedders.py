"""Image embedders. Both produce L2-normalised 512-d vectors, so they share the VECTOR(512) column;
`model_name` keeps their vectors apart (they are never compared with each other).

* ClipEmbedder (primary): open_clip ViT-B/32 trained on LAION-2B. Semantic: it knows "paisley",
  "check", "embroidery" and is robust to lighting and framing. Needs torch + downloaded weights.
* FabricDescriptorEmbedder (baseline / fallback): a hand-engineered colour + texture descriptor
  (CIE-Lab colour histogram, colour layout, LBP texture, gradient orientations, Fourier spectrum).
  No neural network and no download. It is a classic content-based image retrieval baseline used
  (1) to measure what CLIP adds and (2) as a degraded mode when CLIP can't load.
"""

from __future__ import annotations

import logging
from typing import Protocol

import numpy as np
from PIL import Image

from .imaging import centre_square, rgb_to_lab, to_array

log = logging.getLogger("ai.image_search")
DIM = 512


class Embedder(Protocol):
    name: str  # stored in image_embeddings.model_name
    kind: str  # "clip" | "fabric"
    min_confident_score: float  # top-1 cosine below this -> "low confidence" in the UI

    def embed(self, images: list[Image.Image]) -> np.ndarray: ...


def _l2(v: np.ndarray) -> np.ndarray:
    n = np.linalg.norm(v, axis=-1, keepdims=True)
    return v / np.maximum(n, 1e-12)


# ======================================================================== CLIP


class ClipEmbedder:
    kind = "clip"
    # Image-to-image cosine for CLIP ViT-B/32: same fabric photographed differently is typically > 0.8,
    # unrelated photos ~0.4–0.6. Re-check this against docs/evaluation/image-search.md on your data.
    min_confident_score = 0.62

    def __init__(self, spec: str = "ViT-B-32/laion2b_s34b_b79k", threads: int | None = None):
        import open_clip  # noqa: PLC0415 (optional dependency, imported lazily)
        import torch  # noqa: PLC0415

        arch, _, pretrained = spec.partition("/")
        if threads:
            torch.set_num_threads(threads)
        self._torch = torch
        self.model, _, self.preprocess = open_clip.create_model_and_transforms(arch, pretrained=pretrained or None)
        self.model.eval()
        dim = self.model.visual.output_dim
        if dim != DIM:
            raise ValueError(f"{spec} produces {dim}-d vectors; the database column is VECTOR({DIM}). Add a migration first.")
        self.name = f"clip-{arch.lower()}-{pretrained.split('_')[0].lower()}"  # clip-vit-b-32-laion2b

    def embed(self, images: list[Image.Image]) -> np.ndarray:
        # Same framing for catalogue and query photos: centre crop removes hands/background at the edges.
        batch = self._torch.stack([self.preprocess(centre_square(im, 0.9)) for im in images])
        with self._torch.inference_mode():
            feats = self.model.encode_image(batch).float().cpu().numpy()
        return _l2(feats).astype(np.float32)


# ======================================================================== hand-engineered descriptor

# Block weights chosen by grid search on the TUNE split (python -m image_search.evaluate); the TEST split
# results are in docs/evaluation/image-search.md. HAND_SET_WEIGHTS were the starting point.
HAND_SET_WEIGHTS = {"colour": 1.0, "layout": 0.35, "lbp": 0.55, "orient": 0.45, "spectrum": 0.6, "stats": 0.25}
# Tuned by grid search on the TUNE split (python -m image_search.evaluate), never on TEST. Re-tuned
# after ready-made garments joined the catalogue: texture and print frequency now matter more than
# before, because many photos share a similar scene (dress form, hanger, backdrop).
_W = {"colour": 1.0, "layout": 0.9, "lbp": 1.1, "orient": 0.7, "spectrum": 1.3, "stats": 0.25}
_NEIGHBOURS = [(-1, -1), (-1, 0), (-1, 1), (0, 1), (1, 1), (1, 0), (1, -1), (0, -1)]


def _lab_histogram(lab: np.ndarray) -> np.ndarray:
    """4 (L) x 8 (a) x 8 (b) = 256 bins, Hellinger-normalised (sqrt) so dominant colours don't swamp the rest."""
    L = np.clip(lab[..., 0] / 100 * 4, 0, 3.999).astype(int)
    a = np.clip((lab[..., 1] + 80) / 160 * 8, 0, 7.999).astype(int)
    b = np.clip((lab[..., 2] + 80) / 160 * 8, 0, 7.999).astype(int)
    h = np.bincount((L * 64 + a * 8 + b).ravel(), minlength=256).astype(np.float32)
    return np.sqrt(h / h.sum())


def _layout(lab: np.ndarray) -> np.ndarray:
    """Mean Lab in a 4x4 grid = 48 values (where colours sit, e.g. a border)."""
    s = lab.shape[0] // 4
    cells = lab[: s * 4, : s * 4].reshape(4, s, 4, s, 3).mean(axis=(1, 3))
    return (cells / np.array([100, 128, 128], dtype=np.float32)).ravel()


def _lbp_riu2(gray: np.ndarray) -> np.ndarray:
    """Rotation-invariant uniform LBP (P=8, R=1): 10 bins."""
    c = gray[1:-1, 1:-1]
    code = np.zeros(c.shape, dtype=np.uint8)
    bits = []
    for i, (dy, dx) in enumerate(_NEIGHBOURS):
        nb = gray[1 + dy : gray.shape[0] - 1 + dy, 1 + dx : gray.shape[1] - 1 + dx]
        bit = (nb >= c + 0.01).astype(np.uint8)  # small threshold ignores sensor noise on flat fabric
        bits.append(bit)
        code |= bit << i
    bits_arr = np.stack(bits)
    transitions = (bits_arr != np.roll(bits_arr, 1, axis=0)).sum(0)
    ones = bits_arr.sum(0)
    labels = np.where(transitions <= 2, ones, 9)
    h = np.bincount(labels.ravel(), minlength=10).astype(np.float32)
    return h / h.sum()


def _orientations(gray: np.ndarray, bins: int = 16) -> np.ndarray:
    gy, gx = np.gradient(gray)
    mag = np.hypot(gx, gy)
    ang = (np.arctan2(gy, gx) % np.pi) / np.pi * bins
    h = np.bincount(np.minimum(ang.astype(int), bins - 1).ravel(), weights=mag.ravel(), minlength=bins).astype(np.float32)
    return h / max(h.sum(), 1e-6)


def _spectrum(gray: np.ndarray, radial: int = 8, angular: int = 12) -> np.ndarray:
    """Log power spectrum pooled into radial x angular bands = 96 values. Captures stripes, checks and weave period."""
    n = gray.shape[0]
    win = np.outer(np.hanning(n), np.hanning(n))
    p = np.abs(np.fft.fftshift(np.fft.fft2((gray - gray.mean()) * win))) ** 2
    yy, xx = np.mgrid[-n // 2 : n // 2, -n // 2 : n // 2]
    r = np.hypot(yy, xx)
    theta = (np.arctan2(yy, xx) % np.pi) / np.pi * angular
    edges = np.geomspace(2, n / 2, radial + 1)
    rb = np.digitize(r, edges) - 1
    mask = (rb >= 0) & (rb < radial)
    idx = rb[mask] * angular + np.minimum(theta[mask].astype(int), angular - 1)
    h = np.bincount(idx, weights=np.log1p(p[mask]), minlength=radial * angular)
    cnt = np.bincount(idx, minlength=radial * angular)
    h = h / np.maximum(cnt, 1)
    return (h - h.mean()).astype(np.float32)


def _stats(lab: np.ndarray, gray: np.ndarray) -> np.ndarray:
    a, b = lab[..., 1], lab[..., 2]
    gy, gx = np.gradient(gray)
    return np.array(
        [lab[..., 0].mean() / 100, lab[..., 0].std() / 50, a.mean() / 64, b.mean() / 64, a.std() / 32, b.std() / 32,
         float((np.hypot(gx, gy) > 0.04).mean()), float(np.hypot(a, b).mean() / 64)],
        dtype=np.float32,
    )


class FabricDescriptorEmbedder:
    kind = "fabric"
    name = "fabric-descriptor-v1"
    # 95% of genuine matches score above this on the TUNE split (docs/evaluation/image-search.md). The descriptor
    # separates "match exists" from "no match" poorly (open-set AUC ~0.56), so this flag catches only clear misses.
    min_confident_score = 0.70

    def __init__(self, weights: dict[str, float] | None = None):
        self.weights = {**_W, **(weights or {})}

    @staticmethod
    def blocks(img: Image.Image) -> dict[str, np.ndarray]:
        """The six feature blocks, each L2-normalised. Exposed so the evaluation can tune block weights cheaply."""
        rgb = to_array(centre_square(img, 0.85), 256)
        lab = rgb_to_lab(rgb)
        gray = lab[..., 0] / 100
        lbp, orient = [], []
        g = gray
        for _ in range(4):  # 256, 128, 64, 32 px: fine weave to large motifs
            lbp.append(_lbp_riu2(g))
            orient.append(_orientations(g))
            g = g[: g.shape[0] // 2 * 2, : g.shape[1] // 2 * 2].reshape(g.shape[0] // 2, 2, g.shape[1] // 2, 2).mean((1, 3))
        raw = {
            "colour": _lab_histogram(lab),  # 256
            "layout": _layout(lab),  # 48
            "lbp": np.concatenate(lbp),  # 40
            "orient": np.concatenate(orient),  # 64
            "spectrum": _spectrum(gray),  # 96
            "stats": _stats(lab, gray),  # 8
        }
        return {k: _l2(v.astype(np.float32)) for k, v in raw.items()}

    @staticmethod
    def combine(blocks: dict[str, np.ndarray], weights: dict[str, float]) -> np.ndarray:
        """blocks: name -> (n, d) or (d,) arrays. Returns L2-normalised weighted concatenation (n, 512)."""
        parts = [np.atleast_2d(blocks[k]) * weights[k] for k in _W]
        vec = np.concatenate(parts, axis=1)
        assert vec.shape[1] == DIM, vec.shape
        return _l2(vec).astype(np.float32)

    def embed(self, images: list[Image.Image]) -> np.ndarray:
        per = [self.blocks(im) for im in images]
        stacked = {k: np.stack([b[k] for b in per]) for k in _W}
        return self.combine(stacked, self.weights)


# ======================================================================== factory


def load_embedder(kind: str, clip_spec: str, allow_fallback: bool) -> tuple[Embedder, str | None]:
    """Returns (embedder, degraded_reason). degraded_reason is set when CLIP was requested but unavailable."""
    if kind == "fabric":
        return FabricDescriptorEmbedder(), None
    try:
        return ClipEmbedder(clip_spec), None
    except Exception as err:  # ImportError (no torch) or download failure (no weights)
        reason = f"CLIP unavailable ({type(err).__name__}: {str(err)[:160]})"
        if not allow_fallback:
            raise
        log.error("%s; falling back to the fabric descriptor. Image search quality is reduced.", reason)
        return FabricDescriptorEmbedder(), reason
