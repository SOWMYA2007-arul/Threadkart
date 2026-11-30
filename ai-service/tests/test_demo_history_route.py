"""The dev-only route that writes labelled synthetic sales history must never run in production."""

from fastapi.testclient import TestClient

from core.config import Settings
from core.main import create_app

from .conftest import TOKEN


class _Job:
    pool = object()

    def start(self, *_):
        pass

    def stop(self):
        pass


def _client(deps, node_env: str) -> TestClient:
    deps.settings = Settings(DATABASE_URL="postgresql://unused/unused", AI_SERVICE_TOKEN=TOKEN, IMAGE_EMBEDDER="fabric", VECTOR_STORE="memory", INDEX_INTERVAL_SECONDS=0, NODE_ENV=node_env)
    deps.forecast = _Job()
    return TestClient(create_app(deps, start_indexer=False))


def test_refused_in_production(deps):
    with _client(deps, "production") as c:
        r = c.post("/v1/forecasting/demo-history", headers={"X-Service-Token": TOKEN})
        assert r.status_code == 403


def test_needs_the_service_token(deps):
    with _client(deps, "development") as c:
        assert c.post("/v1/forecasting/demo-history").status_code in (401, 403)


def test_writes_history_in_development(deps, monkeypatch):
    import forecasting.synth as synth

    monkeypatch.setattr(synth, "generate", lambda pool: {"rows": 10, "products": 2, "deleted": 0})
    with _client(deps, "development") as c:
        r = c.post("/v1/forecasting/demo-history", headers={"X-Service-Token": TOKEN})
        assert r.status_code == 200 and r.json()["rows"] == 10
