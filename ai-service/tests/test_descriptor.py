import numpy as np
from PIL import Image, ImageEnhance

from image_search.embedders import DIM, FabricDescriptorEmbedder, load_embedder
from image_search.imaging import decode


def test_vectors_are_512d_unit_and_deterministic(seed_files):
    e = FabricDescriptorEmbedder()
    imgs = [decode(p.read_bytes()) for p in seed_files[:4]]
    a, b = e.embed(imgs), e.embed(imgs)
    assert a.shape == (4, DIM)
    assert np.allclose(np.linalg.norm(a, axis=1), 1, atol=1e-5)
    assert np.array_equal(a, b)


def test_a_re_photographed_fabric_is_closer_to_itself_than_to_other_fabrics(seed_files):
    e = FabricDescriptorEmbedder()
    imgs = [decode(p.read_bytes()) for p in seed_files[:30]]
    cat = e.embed(imgs)
    wins = 0
    for i in range(0, 30, 3):
        im = imgs[i]
        w, h = im.size
        q = im.crop((int(w * 0.1), int(h * 0.12), int(w * 0.85), int(h * 0.9))).rotate(7, resample=Image.Resampling.BICUBIC, expand=False)
        q = ImageEnhance.Brightness(q).enhance(1.15)
        sims = cat @ e.embed([q])[0]
        wins += int(np.argmax(sims) == i)
    assert wins >= 8  # 10 queries; the descriptor is a baseline, not perfect


def test_clip_falls_back_to_the_descriptor_when_it_cannot_load():
    emb, reason = load_embedder("clip", "No-Such-Arch/none", allow_fallback=True)
    assert emb.kind == "fabric"
    assert reason and reason.startswith("CLIP unavailable")
