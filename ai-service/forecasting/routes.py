"""HTTP API for the forecasting job (service token required; called only by the Node API's admin routes)."""

from __future__ import annotations

import anyio
from fastapi import APIRouter, Depends, HTTPException, Request

from core.security import require_service_token

router = APIRouter(prefix="/v1/forecasting", tags=["forecasting"], dependencies=[Depends(require_service_token)])


def _job(request: Request):
    job = getattr(request.app.state, "forecast", None)
    if job is None:
        raise HTTPException(503, detail="Forecasting needs the database")
    return job


@router.get("/status")
def status(request: Request) -> dict:
    job = _job(request)
    return {"available": True, "horizonWeeks": job.horizon, "mode": job.mode, "last": job.last}


@router.post("/run")
async def run(request: Request) -> dict:
    job = _job(request)
    try:
        out = await anyio.to_thread.run_sync(job.run)
    except Exception as err:
        raise HTTPException(500, detail=f"Forecast run failed: {str(err)[:200]}") from err
    if out.get("status") == "BUSY":
        raise HTTPException(409, detail="A run is already in progress")
    return out


@router.post("/demo-history")
async def demo_history(request: Request) -> dict:
    """Development only: write labelled SYNTHETIC sales history so forecasting can be demonstrated."""
    job = _job(request)
    if request.app.state.settings.node_env == "production":
        raise HTTPException(403, detail="Synthetic sales history is never written in production.")
    from .synth import generate  # noqa: PLC0415

    return await anyio.to_thread.run_sync(lambda: generate(job.pool))
