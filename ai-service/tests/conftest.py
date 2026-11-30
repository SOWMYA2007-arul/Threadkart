import io
from pathlib import Path

import numpy as np
import pytest
from PIL import Image

from core.config import Settings
from core.main import Deps, create_app
from image_search.embedders import FabricDescriptorEmbedder
from image_search.fetch import FetchError
from image_search.indexer import Indexer
from image_search.store import ImageRow, MemoryIndex

SEED = Path(__file__).resolve().parents[2] / "database" / "seeds" / "images"
TOKEN = "t" * 40


def jpeg(img: Image.Image, quality: int = 90) -> bytes:
    buf = io.BytesIO()
    img.save(buf, "JPEG", quality=quality)
    return buf.getvalue()


def solid(hex_: str, size: int = 200) -> Image.Image:
    return Image.new("RGB", (size, size), hex_)


@pytest.fixture(scope="session")
def seed_files() -> list[Path]:
    files = sorted(SEED.glob("*.jpg"))
    assert len(files) > 50, "run database/seeds/generate_catalogue.py first"
    return files[:60]


class FileFetcher:
    """Serves /media/seed/<name> from the seed folder (no HTTP), and fails for anything else."""

    def get(self, url: str) -> bytes:
        name = url.rsplit("/", 1)[-1]
        p = SEED / name
        if not url.startswith("/media/seed/") or not p.exists():
            raise FetchError(f"missing {url}")
        return p.read_bytes()


@pytest.fixture()
def catalogue(seed_files):
    # Two images per "product": treat each pair of consecutive seed files as one product (ids are strings).
    return [ImageRow(f"img-{i}", f"prod-{i // 2}", f"/media/seed/{p.name}") for i, p in enumerate(seed_files)]


@pytest.fixture()
def settings() -> Settings:
    return Settings(DATABASE_URL="postgresql://unused/unused", AI_SERVICE_TOKEN=TOKEN, IMAGE_EMBEDDER="fabric", VECTOR_STORE="memory", INDEX_INTERVAL_SECONDS=0)


@pytest.fixture()
def deps(settings, catalogue):
    emb = FabricDescriptorEmbedder()
    index = MemoryIndex(emb.name, lambda: list(catalogue))
    indexer = Indexer(index, emb, FileFetcher(), batch_size=16)  # type: ignore[arg-type]
    indexer.run_once()
    return Deps(settings, emb, index, indexer, None, None)


@pytest.fixture()
def client(deps):
    from fastapi.testclient import TestClient

    with TestClient(create_app(deps, start_indexer=False)) as c:
        yield c


@pytest.fixture()
def rng():
    return np.random.default_rng(0)
