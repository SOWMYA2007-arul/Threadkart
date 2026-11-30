"""HTTP API for image search. Called only by the Node API (service token required).

The query photo is decoded in memory and discarded after the request: it is never written to disk,
logged, or stored.
"""

from __future__ import annotations

import time

import anyio
from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile, status

from core.security import require_service_token

from .colours import dominant_colours
from .imaging import BadImage, decode
from .store import group_by_product
from .text_edit import compose_query, parse_edit
from .text_query import LazyTextEncoder, clean_query, query_vector

router = APIRouter(prefix="/v1/image-search", tags=["image-search"], dependencies=[Depends(require_service_token)])

CANDIDATE_IMAGES = 200  # nearest images fetched before grouping by product
MAX_PRODUCTS = 60


@router.post("")
async def search(
    request: Request,
    file: UploadFile = File(...),
    limit: int = MAX_PRODUCTS,
    text: str | None = Form(None, max_length=200),
    text_weight: float | None = Form(None, ge=0, le=3),
) -> dict:
    """Photo search. Optional `text` (Option 2B) changes what the photo finds: "in blue", "with stripes".
    `text_weight` overrides IMAGE_TEXT_WEIGHT for one request (used by the 2B evaluation)."""
    state = request.app.state
    data = await file.read(state.settings.max_upload_bytes + 1)
    if len(data) > state.settings.max_upload_bytes:
        raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, detail="Image too large")
    started = time.perf_counter()
    try:
        img = decode(data)
    except BadImage as err:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, detail=str(err)) from err

    edit = parse_edit(clean_query(text or ""))
    weight = state.settings.image_text_weight if text_weight is None else text_weight

    def work():
        vec = photo_vec = state.embedder.embed([img])[0]
        applied = False
        if edit.embed_text and weight > 0:
            lazy = getattr(state, "text_encoder", None) or LazyTextEncoder(state.embedder, state.settings)
            enc = lazy.get()
            if enc is not None:  # no CLIP text side (fabric descriptor): the colour requirement still applies in Node
                vec = compose_query(vec, query_vector(enc, edit.embed_text), weight)
                applied = True
        hits = state.index.search(vec, CANDIDATE_IMAGES)
        # "Low confidence" is about how close the PHOTO's best match is. Words mixed into the query lower every
        # score (the query no longer points straight at any one image), so judge it on the photo alone.
        photo_hits = state.index.search(photo_vec, 1) if applied else hits
        photo_top = photo_hits[0].score if photo_hits else 0.0
        return hits, dominant_colours(img), applied, photo_top

    # Embedding is CPU-bound: run it off the event loop so health checks stay responsive.
    hits, colours, text_applied, photo_top = await anyio.to_thread.run_sync(work)
    products = group_by_product(hits, max(1, min(limit, MAX_PRODUCTS)))
    return {
        "model": state.embedder.name,
        "degraded": state.degraded_reason is not None,
        "lowConfidence": photo_top < state.embedder.min_confident_score,
        "results": [{"productId": h.product_id, "imageId": h.image_id, "score": round(h.score, 4)} for h in products],
        "queryColours": [c.as_dict() for c in colours],
        "text": {"applied": text_applied, "weight": weight if text_applied else 0.0, **edit.as_dict()} if text else None,
        "tookMs": round((time.perf_counter() - started) * 1000),
    }


@router.get("/status")
def search_status(request: Request) -> dict:
    s = request.app.state
    st = s.indexer.stats
    return {
        "model": s.embedder.name,
        "kind": s.embedder.kind,
        "degraded": s.degraded_reason is not None,
        "degradedReason": s.degraded_reason,
        "vectorStore": s.settings.vector_store,
        "indexedImages": s.index.count(),
        "indexer": {"indexed": st.indexed, "failed": st.failed, "lastRunAt": st.last_run_at, "lastError": st.last_error, "running": st.running},
    }


@router.post("/reindex", status_code=status.HTTP_202_ACCEPTED)
async def reindex(request: Request) -> dict:
    """Index pending images now (e.g. right after a listing is approved) instead of waiting for the next pass."""
    indexer = request.app.state.indexer
    done = await anyio.to_thread.run_sync(lambda: indexer.run_once(max_batches=4))
    return {"indexed": done}
