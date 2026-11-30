"""FashionCLIP image embedder: an *alternative* to the OpenCLIP baseline, never on by default.

FashionCLIP (patrickjohncyh/fashion-clip) is CLIP ViT-B/32 fine-tuned on ~800k fashion product
image/caption pairs. The loading approach is adapted from StyleFindAI's encoder registry.

* Selected only with IMAGE_EMBEDDER=fashion-clip (default stays `clip` = OpenCLIP).
* Produces L2-normalised 512-d vectors, so it shares the VECTOR(512) column. Its rows carry
  model_name "fashion-clip-v1" and are never compared with OpenCLIP rows.
* Same framing as ClipEmbedder (centre square, 90%), so a comparison measures the model, not the crop.
* A different FashionCLIP version must get a new name (fashion-clip-v2) rather than reuse this one.
"""

from __future__ import annotations

import logging
from pathlib import Path

import numpy as np
from PIL import Image

from .embedders import DIM, _l2
from .imaging import centre_square

log = logging.getLogger("ai.image_search")

MODEL_NAME = "fashion-clip-v1"
DEFAULT_REPO = "patrickjohncyh/fashion-clip"


class FashionClipEmbedder:
    kind = "fashion-clip"
    name = MODEL_NAME
    # PROVISIONAL: copied from the OpenCLIP value until it is tuned on ThreadKart's TUNE split (Stage E).
    min_confident_score = 0.62

    def __init__(self, repo: str = DEFAULT_REPO, revision: str | None = None, threads: int | None = None, model=None, processor=None):
        """`model` / `processor` let tests inject small fakes; normally they are loaded from Hugging Face."""
        import torch  # noqa: PLC0415 (optional dependency, imported lazily)

        if threads:
            torch.set_num_threads(threads)
        self._torch = torch
        self.repo = repo
        if model is None or processor is None:
            from transformers import CLIPModel, CLIPProcessor  # noqa: PLC0415

            log.info("loading FashionCLIP %s%s", repo, f" @ {revision}" if revision else "")
            model = CLIPModel.from_pretrained(repo, revision=revision or None)
            processor = CLIPProcessor.from_pretrained(repo, revision=revision or None)
        self.model = model.eval()
        self.processor = getattr(processor, "image_processor", processor)
        dim = int(getattr(self.model.config, "projection_dim", 0) or 0)
        if dim != DIM:
            raise ValueError(f"{repo} produces {dim}-d vectors; the database column is VECTOR({DIM}).")
        # The exact weights commit, so a later run can detect that the weights changed. transformers 5
        # no longer fills config._commit_hash, so fall back to the local Hugging Face cache (offline).
        self.revision = getattr(self.model.config, "_commit_hash", None) or local_revision(repo, revision) or revision

    def embed(self, images: list[Image.Image]) -> np.ndarray:
        framed = [centre_square(im, 0.9).convert("RGB") for im in images]
        pixels = self.processor(images=framed, return_tensors="pt")["pixel_values"]
        with self._torch.inference_mode():
            # CLIP image features = projection of the vision tower's pooled output. Computed explicitly
            # so the result is the same whichever transformers version wraps get_image_features().
            pooled = self.model.vision_model(pixel_values=pixels).pooler_output
            feats = self.model.visual_projection(pooled).float().cpu().numpy()
        return _l2(feats).astype(np.float32)


def local_revision(repo: str, revision: str | None = None) -> str | None:
    """Commit id of the weights in the local Hugging Face cache (no download, no network); None if unknown."""
    try:
        from huggingface_hub import snapshot_download  # noqa: PLC0415

        return Path(snapshot_download(repo, revision=revision or None, local_files_only=True)).name
    except Exception:  # noqa: BLE001 - not cached / hub not installed: the version is simply unknown
        return None
