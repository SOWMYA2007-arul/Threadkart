"""Text-to-image search: a typed description is matched against the stored *image* embeddings.

CLIP models are trained so that a photo and a sentence describing it land close together in the same
512-d space. So "pink dress with small flowers" can be compared directly with the image vectors that
`index_cli` already stored: no new table, no new indexing, and nothing is written to the database.

The text side is added here, next to (not inside) embedders.py and fashion_clip.py, so the image
code that produced the stored vectors is untouched. Text vectors always come from the same model as
the image vectors they are compared with (OpenCLIP text vs OpenCLIP images, FashionCLIP vs FashionCLIP).

Prompt ensembling: CLIP was trained on captions, so a query is embedded inside a few caption-like
templates and the (normalised) results are averaged. This is the standard zero-shot CLIP technique and
makes short queries ("red saree") less sensitive to wording.

The encoder is built lazily on the first text search, so service start-up is unchanged.
"""

from __future__ import annotations

import logging
import re
import threading
from typing import Protocol

import numpy as np

from .embedders import _l2

log = logging.getLogger("ai.image_search")

TEMPLATES = ("a photo of {}.", "a product photo of {}.", "{}")
MAX_QUERY_CHARS = 200


def clean_query(q: str) -> str:
    """Collapse whitespace, drop control characters, cap the length. Empty if nothing usable remains."""
    q = re.sub(r"[\x00-\x1f\x7f]", " ", q or "")
    return " ".join(q.split())[:MAX_QUERY_CHARS]


def prompts(q: str) -> list[str]:
    return [t.format(q) for t in TEMPLATES]


class TextEncoder(Protocol):
    model_name: str  # must equal the image embedder's name (the stored rows' model_name)

    def encode(self, texts: list[str]) -> np.ndarray: ...


def query_vector(encoder: TextEncoder, q: str) -> np.ndarray:
    """One L2-normalised 512-d vector for a query: mean of its normalised template embeddings."""
    feats = _l2(np.asarray(encoder.encode(prompts(q)), dtype=np.float32))
    return _l2(feats.mean(axis=0, keepdims=True))[0].astype(np.float32)


class OpenClipText:
    """Text tower of the already-loaded OpenCLIP model. The ViT-B-32 tokenizer ships inside open_clip
    (no download)."""

    def __init__(self, embedder, spec: str):
        import open_clip  # noqa: PLC0415

        arch = spec.partition("/")[0]
        self.model = embedder.model
        self.torch = embedder._torch
        self.tokenizer = open_clip.get_tokenizer(arch)
        self.model_name = embedder.name

    def encode(self, texts: list[str]) -> np.ndarray:
        tokens = self.tokenizer(texts)
        with self.torch.inference_mode():
            return self.model.encode_text(tokens).float().cpu().numpy()


class FashionClipText:
    """Text tower of the already-loaded FashionCLIP model. The tokenizer comes from the same repo and
    revision as the weights; it is in the local Hugging Face cache already (CLIPProcessor loaded it)."""

    def __init__(self, embedder, tokenizer=None):
        self.model = embedder.model
        self.torch = embedder._torch
        if tokenizer is None:
            from transformers import CLIPTokenizer  # noqa: PLC0415

            tokenizer = CLIPTokenizer.from_pretrained(embedder.repo, revision=embedder.revision or None)
        self.tokenizer = tokenizer
        self.model_name = embedder.name

    def encode(self, texts: list[str]) -> np.ndarray:
        enc = self.tokenizer(texts, padding=True, truncation=True, max_length=77, return_tensors="pt")
        with self.torch.inference_mode():
            # Computed explicitly (as for images in fashion_clip.py) so the result does not depend on how
            # a transformers version wraps get_text_features().
            pooled = self.model.text_model(input_ids=enc["input_ids"], attention_mask=enc["attention_mask"]).pooler_output
            return self.model.text_projection(pooled).float().cpu().numpy()


def build_text_encoder(embedder, settings) -> tuple[TextEncoder | None, str | None]:
    """(encoder, reason it is unavailable). Only CLIP-family models have a text side."""
    try:
        if embedder.kind == "clip":
            return OpenClipText(embedder, settings.image_embed_model), None
        if embedder.kind == "fashion-clip":
            return FashionClipText(embedder), None
    except Exception as err:  # ImportError, missing tokenizer files
        reason = f"text search unavailable ({type(err).__name__}: {str(err)[:160]})"
        log.warning(reason)
        return None, reason
    return None, f"text search needs a CLIP model; the current image model is {embedder.kind!r}"


class LazyTextEncoder:
    """Builds the encoder once, on first use, thread-safely; remembers a failure instead of retrying."""

    def __init__(self, embedder, settings):
        self._embedder, self._settings = embedder, settings
        self._lock = threading.Lock()
        self._done = False
        self.encoder: TextEncoder | None = None
        self.reason: str | None = None

    def get(self) -> TextEncoder | None:
        with self._lock:
            if not self._done:
                self.encoder, self.reason = build_text_encoder(self._embedder, self._settings)
                if self.encoder is not None and self.encoder.model_name != self._embedder.name:
                    self.encoder, self.reason = None, "text encoder and image model disagree"
                self._done = True
            return self.encoder
