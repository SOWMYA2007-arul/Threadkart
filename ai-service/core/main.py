"""ThreadKart AI service (FastAPI).

Run (from the ai-service folder):  python -m core.serve
(or: uvicorn core.main:create_app --factory --host 127.0.0.1 --port 8000)
"""

from __future__ import annotations

import logging
import os
from contextlib import asynccontextmanager
from dataclasses import dataclass
from pathlib import Path

from fastapi import FastAPI
from psycopg_pool import ConnectionPool

from demand_intelligence.grouping import CharNgramEmbedder, SentenceEmbedderAdapter
from demand_intelligence.job import DemandJob
from demand_intelligence.routes import router as demand_router
from demand_intelligence.summarise import Summariser
from forecasting.job import ForecastJob
from forecasting.routes import router as forecast_router
from image_search.embedders import Embedder
from image_search.fetch import ImageFetcher
from image_search.indexer import Indexer
from image_search.registry import build_embedder, matching_model
from image_search.routes import router as image_search_router
from image_search.store import MemoryIndex, PgVectorIndex, VectorIndex, list_images_from_db
from image_search.text_query import LazyTextEncoder
from image_search.text_routes import router as text_search_router
from matching.profiles import ProfileStore
from matching.routes import router as matching_router
from matching.service import Matcher
from shopping_assistant.kb import KnowledgeBase
from shopping_assistant.llm import build_llm
from shopping_assistant.routes import router as assistant_router
from shopping_assistant.semantic import ProductTextIndex, list_products_from_db, load_text_embedder
from shopping_assistant.service import Assistant

from .config import Settings, get_settings

log = logging.getLogger("ai")


@dataclass
class Deps:
    """Everything a request handler needs. Tests build this directly with fakes for the database."""

    settings: Settings
    embedder: Embedder
    index: VectorIndex
    indexer: Indexer
    degraded_reason: str | None = None
    pool: ConnectionPool | None = None
    assistant: Assistant | None = None
    matcher: Matcher | None = None
    demand: DemandJob | None = None
    forecast: ForecastJob | None = None


def seed_media_dirs(settings: Settings) -> list[Path]:
    if settings.seed_media_dirs.strip():
        return [Path(p.strip()) for p in settings.seed_media_dirs.split(os.pathsep) if p.strip()]
    seeds = Path(__file__).resolve().parents[2] / "database" / "seeds"
    return [seeds / "photos", seeds / "images"]


def build_deps(settings: Settings) -> Deps:
    pool = ConnectionPool(settings.database_url, min_size=1, max_size=4, open=True, kwargs={"application_name": "threadkart-ai", "client_encoding": "utf8"})
    embedder, degraded = build_embedder(settings)
    index: VectorIndex = (
        PgVectorIndex(pool, embedder.name) if settings.vector_store == "pgvector" else MemoryIndex(embedder.name, list_images_from_db(pool))
    )
    if isinstance(index, PgVectorIndex) and settings.index_on_start:
        try:
            if n := index.reset_failures():
                log.info("retrying %d image(s) that failed to index earlier", n)
        except Exception:  # noqa: BLE001 - never block startup on this
            log.exception("could not reset earlier indexing failures")
    dirs = seed_media_dirs(settings)
    log.info("sample images read from disk: %s", ", ".join(str(d) for d in dirs if d.is_dir()) or "none found (fetched over HTTP)")
    fetcher = ImageFetcher(settings.media_base_url, settings.allowed_hosts, seed_dirs=dirs)
    return Deps(settings, embedder, index, Indexer(index, embedder, fetcher, settings.index_batch_size), degraded, pool, build_assistant(settings, pool))


def build_assistant(settings: Settings, pool: ConnectionPool | None) -> Assistant:
    llm, llm_reason = build_llm(settings)
    text_embedder, sem_reason = load_text_embedder(settings.text_embedder, settings.text_embed_model)
    semantic = ProductTextIndex(text_embedder, list_products_from_db(pool), pool, settings.vector_store) if text_embedder and pool else None
    return Assistant(settings.assistant_extractor, llm, llm_reason, KnowledgeBase(), semantic, sem_reason)


def build_demand(d: Deps) -> DemandJob:
    """Reuses the assistant's sentence model when it loaded; otherwise character n-grams (spelling only)."""
    semantic = d.assistant.semantic if d.assistant else None
    embedder = SentenceEmbedderAdapter(semantic.embedder) if semantic else CharNgramEmbedder()
    llm = d.assistant.llm if d.assistant else None
    s = d.settings
    return DemandJob(d.pool, s.demand_min_users, s.demand_window_weeks, s.demand_timezone, embedder, Summariser(llm) if llm else None)


def create_app(deps: Deps | None = None, start_indexer: bool = True) -> FastAPI:
    @asynccontextmanager
    async def lifespan(app: FastAPI):
        d = deps or build_deps(get_settings())
        for k, v in vars(d).items():
            setattr(app.state, k, v)
        app.state.text_encoder = LazyTextEncoder(d.embedder, d.settings)  # text-to-image search: built on first use
        log.info("image search ready: model=%s store=%s%s", d.embedder.name, d.settings.vector_store, f" (DEGRADED: {d.degraded_reason})" if d.degraded_reason else "")
        if d.matcher is None and d.pool is not None:
            match_model = matching_model(d.settings, d.embedder)
            vectors = d.index.product_vectors
            if match_model != d.embedder.name and isinstance(d.index, PgVectorIndex):
                vectors = PgVectorIndex(d.pool, match_model).product_vectors  # e.g. FashionCLIP search, OpenCLIP matching
            log.info("product matching uses %s vectors", match_model)
            d.matcher = app.state.matcher = Matcher(ProfileStore(d.pool, vectors))
        if d.assistant is None:
            d.assistant = app.state.assistant = build_assistant(d.settings, d.pool)
        if d.demand is None and d.pool is not None:
            d.demand = app.state.demand = build_demand(d)
        if d.demand is not None:
            log.info("demand intelligence ready: %s", d.demand.method)
        if d.forecast is None and d.pool is not None:
            s = d.settings
            d.forecast = ForecastJob(d.pool, s.forecast_horizon_weeks, s.forecast_data, s.forecast_min_real_weeks, model=s.forecast_model)
        app.state.forecast = d.forecast
        log.info(
            "assistant ready: llm=%s semantic=%s",
            getattr(d.assistant.llm, "model", None) or f"off ({d.assistant.llm_reason})",
            "on" if d.assistant.semantic else f"off ({d.assistant.semantic_reason})",
        )
        stop_text_sync = d.assistant.start_semantic_sync(60.0 if start_indexer else 0)
        if start_indexer:
            if d.settings.index_on_start:
                d.indexer.start(d.settings.index_interval_seconds)
            else:
                log.info("INDEX_ON_START=false: background image indexing is off (use python -m image_search.index_cli)")
            if d.demand is not None:
                d.demand.start(d.settings.demand_interval_minutes)
            if d.forecast is not None:
                d.forecast.start(d.settings.forecast_interval_hours)
        yield
        if d.forecast is not None:
            d.forecast.stop()
        if d.demand is not None:
            d.demand.stop()
        stop_text_sync.set()
        d.indexer.stop()
        if d.pool:
            d.pool.close()

    settings = deps.settings if deps else get_settings()
    app = FastAPI(
        title="ThreadKart AI service",
        version="0.9.0",
        lifespan=lifespan,
        docs_url=None if settings.is_prod else "/docs",
        redoc_url=None,
        openapi_url=None if settings.is_prod else "/openapi.json",
    )

    @app.get("/health")
    def health() -> dict:
        return {"status": "ok"}

    app.include_router(image_search_router)
    app.include_router(text_search_router)
    app.include_router(assistant_router)
    app.include_router(matching_router)
    app.include_router(demand_router)
    app.include_router(forecast_router)
    return app


