"""FashionCLIP as an opt-in alternative: defaults, the switch, matching pin, startup indexing guard, index_cli.

No model weights are downloaded and no database is used. The FashionCLIP maths tests need torch and
are skipped where it isn't installed (they run in the Docker image).
"""

from types import SimpleNamespace

import numpy as np
import pytest
from PIL import Image

from core.config import Settings
from image_search import registry
from image_search.embedders import FabricDescriptorEmbedder

TOKEN = "t" * 40
OPENCLIP = "clip-vit-b-32-laion2b"


def make_settings(monkeypatch, **over) -> Settings:
    for k in ("IMAGE_EMBEDDER", "MATCHING_IMAGE_MODEL", "INDEX_ON_START", "FASHION_CLIP_MODEL", "FASHION_CLIP_REVISION", "IMAGE_EMBEDDER_FALLBACK"):
        monkeypatch.delenv(k, raising=False)
    return Settings(_env_file=None, DATABASE_URL="postgresql://unused/unused", AI_SERVICE_TOKEN=TOKEN, **over)


# ------------------------------------------------------------------ defaults keep today's behaviour


def test_defaults_keep_openclip_and_current_indexing(monkeypatch):
    s = make_settings(monkeypatch)
    assert s.image_embedder == "clip"
    assert s.image_embed_model == "ViT-B-32/laion2b_s34b_b79k"
    assert s.index_on_start is True
    assert s.matching_image_model == ""
    assert s.fashion_clip_model == "patrickjohncyh/fashion-clip"


def test_clip_model_name_matches_stored_openclip_rows():
    assert registry.clip_model_name("ViT-B-32/laion2b_s34b_b79k") == OPENCLIP


def test_non_fashion_choices_delegate_to_the_existing_loader(monkeypatch):
    calls = []
    monkeypatch.setattr(registry, "load_embedder", lambda *a: calls.append(a) or (FabricDescriptorEmbedder(), None))
    registry.build_embedder(make_settings(monkeypatch, IMAGE_EMBEDDER="clip"))
    registry.build_embedder(make_settings(monkeypatch, IMAGE_EMBEDDER="fabric"))
    assert [c[0] for c in calls] == ["clip", "fabric"]
    assert calls[0][1] == "ViT-B-32/laion2b_s34b_b79k"


# ------------------------------------------------------------------ the FashionCLIP switch


@pytest.mark.parametrize("fallback", [True, False])
def test_fashion_clip_failure_never_falls_back_to_fabric(monkeypatch, fallback):
    import image_search.fashion_clip as fc

    def boom(*a, **k):
        raise OSError("weights not downloaded")

    monkeypatch.setattr(fc, "FashionClipEmbedder", boom)
    with pytest.raises(RuntimeError, match="no fallback for FashionCLIP"):
        registry.build_embedder(make_settings(monkeypatch, IMAGE_EMBEDDER="fashion-clip", IMAGE_EMBEDDER_FALLBACK=fallback))


# ------------------------------------------------------------------ product matching stays on OpenCLIP


def test_matching_follows_search_model_by_default(monkeypatch):
    s = make_settings(monkeypatch)
    assert registry.matching_model(s, SimpleNamespace(kind="clip", name=OPENCLIP)) == OPENCLIP
    assert registry.matching_model(s, SimpleNamespace(kind="fabric", name="fabric-descriptor-v1")) == "fabric-descriptor-v1"


def test_fashion_clip_never_takes_over_matching_implicitly(monkeypatch):
    s = make_settings(monkeypatch, IMAGE_EMBEDDER="fashion-clip")
    assert registry.matching_model(s, SimpleNamespace(kind="fashion-clip", name="fashion-clip-v1")) == OPENCLIP


def test_matching_model_can_be_set_explicitly(monkeypatch):
    s = make_settings(monkeypatch, MATCHING_IMAGE_MODEL="fashion-clip-v1")
    assert registry.matching_model(s, SimpleNamespace(kind="clip", name=OPENCLIP)) == "fashion-clip-v1"


# ------------------------------------------------------------------ INDEX_ON_START=false starts nothing


@pytest.mark.parametrize("on_start", [True, False])
def test_index_on_start_controls_the_background_indexer(deps, on_start):
    from fastapi.testclient import TestClient

    from core.main import create_app

    deps.settings = deps.settings.model_copy(update={"index_on_start": on_start, "index_interval_seconds": 3600})
    with TestClient(create_app(deps, start_indexer=True)):
        started = deps.indexer._thread is not None
    assert started is on_start


# ------------------------------------------------------------------ index_cli safety rails


def cli_env(monkeypatch):
    monkeypatch.setenv("DATABASE_URL", "postgresql://unused/unused")
    monkeypatch.setenv("AI_SERVICE_TOKEN", TOKEN)
    monkeypatch.setenv("VECTOR_STORE", "pgvector")
    from core.config import get_settings

    get_settings.cache_clear()


def test_cli_run_requires_limit_or_all(monkeypatch):
    from image_search import index_cli

    cli_env(monkeypatch)
    with pytest.raises(SystemExit):
        index_cli.main(["run", "--model", "clip"])


@pytest.mark.parametrize("limit", ["0", "101"])
def test_cli_limit_is_bounded(monkeypatch, limit):
    from image_search import index_cli

    cli_env(monkeypatch)
    with pytest.raises(SystemExit):
        index_cli.main(["run", "--model", "clip", "--limit", limit])


def test_cli_run_without_yes_writes_nothing(monkeypatch):
    from image_search import index_cli

    cli_env(monkeypatch)
    monkeypatch.setattr("builtins.input", lambda _: "no")
    monkeypatch.setattr(index_cli, "load_model", lambda *a: pytest.fail("model must not load after 'no'"))
    monkeypatch.setattr(index_cli, "pool_for", lambda *a, **k: pytest.fail("database must not be opened after 'no'"))
    assert index_cli.main(["run", "--model", "fashion-clip", "--limit", "20"]) == 1


def test_cli_model_names(monkeypatch):
    from image_search import index_cli

    s = make_settings(monkeypatch)
    assert index_cli.model_name("clip", s) == OPENCLIP
    assert index_cli.model_name("fashion-clip", s) == "fashion-clip-v1"
    assert index_cli.model_name("fabric", s) == "fabric-descriptor-v1"


def test_cli_status_and_estimate_use_read_only_sessions(monkeypatch):
    from image_search import index_cli

    seen = []
    monkeypatch.setattr(index_cli, "ConnectionPool", lambda url, **k: seen.append(k["kwargs"].get("options")) or SimpleNamespace())
    s = make_settings(monkeypatch)
    index_cli.pool_for(s, read_only=True)
    index_cli.pool_for(s, read_only=False)
    assert seen == [index_cli.READ_ONLY, None]


# ------------------------------------------------------------------ FashionCLIP embedder maths (needs torch)


def fake_clip(proj_dim: int = 512):
    torch = pytest.importorskip("torch")

    class Vision(torch.nn.Module):
        def forward(self, pixel_values):
            return SimpleNamespace(pooler_output=pixel_values.mean(dim=(2, 3)))  # (B, 3)

    class Model(torch.nn.Module):
        def __init__(self):
            super().__init__()
            torch.manual_seed(0)
            self.vision_model = Vision()
            self.visual_projection = torch.nn.Linear(3, proj_dim, bias=False)
            self.config = SimpleNamespace(projection_dim=proj_dim, _commit_hash="abc123")

    def processor(images, return_tensors):
        arr = np.stack([np.asarray(im.resize((8, 8)), dtype=np.float32) / 255 for im in images])
        return {"pixel_values": torch.from_numpy(arr).permute(0, 3, 1, 2)}

    return Model(), processor


def test_fashion_clip_embeds_unit_512d_vectors():
    from image_search.fashion_clip import FashionClipEmbedder

    model, proc = fake_clip()
    emb = FashionClipEmbedder(model=model, processor=proc)
    imgs = [Image.new("RGB", (64, 48), c) for c in ("#8a2be2", "#228b22", "#8a2be2")]
    v = emb.embed(imgs)
    assert v.shape == (3, 512) and v.dtype == np.float32
    assert np.allclose(np.linalg.norm(v, axis=1), 1.0, atol=1e-5)
    assert np.allclose(v[0], v[2], atol=1e-6)  # same picture -> same vector
    assert emb.name == "fashion-clip-v1" and emb.kind == "fashion-clip" and emb.revision == "abc123"


def test_fashion_clip_rejects_wrong_dimension():
    from image_search.fashion_clip import FashionClipEmbedder

    model, proc = fake_clip(proj_dim=768)
    with pytest.raises(ValueError, match="VECTOR"):
        FashionClipEmbedder(model=model, processor=proc)


def test_local_revision_reads_the_cached_commit(monkeypatch):
    huggingface_hub = pytest.importorskip("huggingface_hub")

    from image_search.fashion_clip import local_revision

    commit = "7e3ba62ce16b379a1ab479346b66f192e76f51b7"
    seen = {}

    def fake(repo, revision=None, local_files_only=False):
        seen.update(repo=repo, local_files_only=local_files_only)
        return f"/models/huggingface/hub/models--patrickjohncyh--fashion-clip/snapshots/{commit}"

    monkeypatch.setattr(huggingface_hub, "snapshot_download", fake)
    assert local_revision("patrickjohncyh/fashion-clip") == commit
    assert seen == {"repo": "patrickjohncyh/fashion-clip", "local_files_only": True}  # never downloads


def test_local_revision_is_none_when_not_cached(monkeypatch):
    huggingface_hub = pytest.importorskip("huggingface_hub")

    from image_search.fashion_clip import local_revision

    def missing(*a, **k):
        raise OSError("not in cache")

    monkeypatch.setattr(huggingface_hub, "snapshot_download", missing)
    assert local_revision("patrickjohncyh/fashion-clip") is None


def test_revision_falls_back_to_cache_when_config_has_none(monkeypatch):
    import image_search.fashion_clip as fc

    model, proc = fake_clip()
    model.config._commit_hash = None  # what transformers 5 does
    monkeypatch.setattr(fc, "local_revision", lambda repo, rev=None: "cafe" * 10)
    assert fc.FashionClipEmbedder(model=model, processor=proc).revision == "cafe" * 10


# ------------------------------------------------------------------ --keep-failure-records never writes failures


class RecordingPool:
    """Fake connection pool that records every SQL statement instead of running it."""

    def __init__(self):
        self.sql: list[str] = []
        pool = self

        class Conn:
            def execute(self, sql, params=None):
                pool.sql.append(" ".join(sql.split()))
                return SimpleNamespace(fetchall=lambda: [], fetchone=lambda: (0,), rowcount=0)

            def transaction(self):
                return _Ctx(None)

        self._conn = Conn()

    def connection(self):
        return _Ctx(self._conn)


class _Ctx:
    def __init__(self, value):
        self.value = value

    def __enter__(self):
        return self.value

    def __exit__(self, *exc):
        return False


def _rows():
    from image_search.store import ImageRow

    vec = np.full(512, 1 / np.sqrt(512), dtype=np.float32)
    return [(ImageRow(f"img-{i}", f"prod-{i}", f"/media/seed/x{i}.jpg"), vec, []) for i in range(3)]


def test_keep_failures_upsert_only_inserts_embeddings():
    from image_search.index_cli import KeepFailuresIndex

    pool = RecordingPool()
    KeepFailuresIndex(pool, OPENCLIP).upsert(_rows())
    assert len(pool.sql) == 3
    assert all(s.startswith("INSERT INTO image_embeddings ") for s in pool.sql)
    assert not any("image_embedding_failures" in s for s in pool.sql)


def test_keep_failures_insert_is_identical_to_the_normal_one():
    """Same embedding INSERT as PgVectorIndex.upsert; the only difference is the missing failure DELETE."""
    from image_search.index_cli import KeepFailuresIndex
    from image_search.store import PgVectorIndex

    normal, keep = RecordingPool(), RecordingPool()
    PgVectorIndex(normal, OPENCLIP).upsert(_rows()[:1])
    KeepFailuresIndex(keep, OPENCLIP).upsert(_rows()[:1])
    assert normal.sql[0] == keep.sql[0]
    assert any(s.startswith("DELETE FROM image_embedding_failures") for s in normal.sql)  # what the flag avoids
    assert len(keep.sql) == 1


def test_keep_failures_mark_failed_touches_no_database():
    from image_search.index_cli import KeepFailuresIndex

    pool = RecordingPool()
    idx = KeepFailuresIndex(pool, OPENCLIP)
    idx.mark_failed("img-9", "HTTP 404 for x")
    assert pool.sql == []
    assert idx.failed == [("img-9", "HTTP 404 for x")]


def test_keep_failures_flag_reaches_run(monkeypatch):
    from image_search import index_cli

    cli_env(monkeypatch)
    seen = {}
    monkeypatch.setattr(index_cli, "cmd_run", lambda s, m, limit, yes, keep=False: seen.update(model=m, limit=limit, keep=keep) or 0)
    index_cli.main(["run", "--model", "clip", "--limit", "20", "--keep-failure-records"])
    assert seen == {"model": "clip", "limit": 20, "keep": True}
    index_cli.main(["run", "--model", "clip", "--limit", "20"])
    assert seen["keep"] is False  # default behaviour unchanged
