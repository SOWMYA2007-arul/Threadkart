"""Chooses the image embedder from settings, and which stored vectors product matching reads.

Kept separate from embedders.py so the OpenCLIP code there stays exactly as it was:
* IMAGE_EMBEDDER=clip | fabric  -> delegated unchanged to embedders.load_embedder (today's behaviour).
* IMAGE_EMBEDDER=fashion-clip   -> FashionClipEmbedder (opt-in alternative). It has NO fallback: if it
  cannot load, the service refuses to start with a clear error, whatever IMAGE_EMBEDDER_FALLBACK says.
  A comparison model that silently became the fabric descriptor would make its results meaningless.
"""

from __future__ import annotations

import logging

from .embedders import Embedder, load_embedder

log = logging.getLogger("ai.image_search")


def clip_model_name(spec: str) -> str:
    """model_name OpenCLIP rows are stored under, e.g. ViT-B-32/laion2b_s34b_b79k -> clip-vit-b-32-laion2b.
    Mirrors ClipEmbedder.name without loading the model."""
    arch, _, pretrained = spec.partition("/")
    return f"clip-{arch.lower()}-{pretrained.split('_')[0].lower()}"


def build_embedder(settings) -> tuple[Embedder, str | None]:
    """(embedder, degraded_reason) for the configured IMAGE_EMBEDDER."""
    if settings.image_embedder != "fashion-clip":
        return load_embedder(settings.image_embedder, settings.image_embed_model, settings.image_embedder_fallback)
    from .fashion_clip import FashionClipEmbedder  # noqa: PLC0415

    try:
        return FashionClipEmbedder(settings.fashion_clip_model, settings.fashion_clip_revision or None), None
    except Exception as err:  # ImportError (no torch/transformers) or download failure
        msg = (
            f"IMAGE_EMBEDDER=fashion-clip but FashionCLIP could not load ({type(err).__name__}: {str(err)[:200]}). "
            "There is no fallback for FashionCLIP: fix the cause, or set IMAGE_EMBEDDER=clip to use the OpenCLIP baseline."
        )
        log.error(msg)
        raise RuntimeError(msg) from err


def matching_model(settings, embedder: Embedder) -> str:
    """Which model's stored vectors product matching uses.

    MATCHING_IMAGE_MODEL set -> that model. Unset -> the search model (today's behaviour), except
    that FashionCLIP never takes over matching implicitly: it stays on the OpenCLIP baseline.
    """
    if settings.matching_image_model.strip():
        return settings.matching_image_model.strip()
    if embedder.kind == "fashion-clip":
        return clip_model_name(settings.image_embed_model)
    return embedder.name
