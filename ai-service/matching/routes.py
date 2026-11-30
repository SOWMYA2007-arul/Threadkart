"""HTTP API for product matching (service token required; called only by the Node API)."""

from __future__ import annotations

import anyio
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from core.security import require_service_token

from .service import ProductNotFound

router = APIRouter(prefix="/v1/matching", tags=["matching"], dependencies=[Depends(require_service_token)])


class MatchRequest(BaseModel):
    productId: str = Field(pattern=r"^[0-9a-fA-F-]{36}$")
    k: int = Field(8, ge=1, le=24)
    colourHex: str | None = Field(None, pattern=r"^#[0-9a-fA-F]{6}$")


async def _run(request: Request, fn, *args):
    try:
        return await anyio.to_thread.run_sync(fn, *args)
    except ProductNotFound as err:
        raise HTTPException(404, detail="Product not found or not live") from err


@router.post("/similar")
async def similar(req: MatchRequest, request: Request) -> dict:
    return await _run(request, request.app.state.matcher.similar, req.productId, req.k)


@router.post("/complements")
async def complements(req: MatchRequest, request: Request) -> dict:
    return await _run(request, request.app.state.matcher.complements, req.productId, req.k, req.colourHex)
