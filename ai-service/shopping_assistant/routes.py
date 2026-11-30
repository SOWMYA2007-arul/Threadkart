"""HTTP API for the shopping assistant (service token required; called only by the Node API)."""

from __future__ import annotations

import anyio
from fastapi import APIRouter, Depends, Request

from core.security import require_service_token

from .schema import AnswerRequest, UnderstandRequest

router = APIRouter(prefix="/v1/assistant", tags=["assistant"], dependencies=[Depends(require_service_token)])


@router.post("/understand")
async def understand(req: UnderstandRequest, request: Request) -> dict:
    return await anyio.to_thread.run_sync(request.app.state.assistant.understand, req)


@router.post("/answer")
async def answer(req: AnswerRequest, request: Request) -> dict:
    return await anyio.to_thread.run_sync(request.app.state.assistant.answer, req)


@router.get("/status")
def status(request: Request) -> dict:
    a = request.app.state.assistant
    return {
        "llm": {"enabled": a.llm is not None, "model": getattr(a.llm, "model", None), "reason": a.llm_reason},
        "extractor": a.extractor,
        "semantic": {"enabled": a.semantic is not None, "model": getattr(a.semantic.embedder, "name", None) if a.semantic else None, "indexedProducts": a.semantic.count() if a.semantic else 0, "reason": a.semantic_reason},
        "guides": len(a.kb.guides),
        "stats": vars(a.stats),
    }
