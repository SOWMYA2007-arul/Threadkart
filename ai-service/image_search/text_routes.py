"""HTTP API for text-to-image search (Option 2A). Called only by the Node API (service token required).

POST /v1/text-search {"q": "pink dress with small flowers", "limit": 24}
  -> products whose catalogue images best match the description, best first.

Read-only: it searches the stored image embeddings of the running image model and writes nothing.
The query text is not logged here (the Node API records searches in search_events as before).
"""

from __future__ import annotations

import time

import anyio
from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel, Field

from core.security import require_service_token

from .store import group_by_product
from .text_edit import parse_edit
from .text_query import LazyTextEncoder, clean_query, query_vector

router = APIRouter(prefix="/v1/text-search", tags=["text-search"], dependencies=[Depends(require_service_token)])

CANDIDATE_IMAGES = 200  # nearest images fetched before keeping the best image per product
MAX_PRODUCTS = 60


class TextSearchBody(BaseModel):
    q: str = Field(..., min_length=1, max_length=500)
    limit: int = Field(24, ge=1, le=MAX_PRODUCTS)


def text_encoder(request: Request) -> LazyTextEncoder:
    state = request.app.state
    lazy = getattr(state, "text_encoder", None)
    if lazy is None:
        lazy = state.text_encoder = LazyTextEncoder(state.embedder, state.settings)
    return lazy


@router.post("")
async def text_search(body: TextSearchBody, request: Request) -> dict:
    q = clean_query(body.q)
    if not q:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, detail="Empty query")
    state = request.app.state
    lazy = text_encoder(request)
    started = time.perf_counter()

    def work():
        enc = lazy.get()
        if enc is None:
            return None
        return state.index.search(query_vector(enc, q), CANDIDATE_IMAGES)

    # Tokenising + the text tower are CPU-bound: keep them off the event loop.
    hits = await anyio.to_thread.run_sync(work)
    if hits is None:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail=lazy.reason or "text search unavailable")
    products = group_by_product(hits, body.limit)
    return {
        "model": state.embedder.name,
        "results": [{"productId": h.product_id, "imageId": h.image_id, "score": round(h.score, 4)} for h in products],
        # Option 2C: what the words ask for (colour / pattern / kind of garment / cloth), for re-ranking in Node.
        "understood": parse_edit(q).as_dict(),
        "tookMs": round((time.perf_counter() - started) * 1000),
    }


@router.get("/status")
def text_search_status(request: Request) -> dict:
    lazy = text_encoder(request)
    return {
        "model": request.app.state.embedder.name,
        "kind": request.app.state.embedder.kind,
        "loaded": lazy._done and lazy.encoder is not None,
        "reason": lazy.reason,
    }
