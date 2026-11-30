"""HTTP API for the demand job (service token required; called only by the Node API's admin routes)."""

from __future__ import annotations

import anyio
from fastapi import APIRouter, Depends, HTTPException, Request

from core.security import require_service_token

router = APIRouter(prefix="/v1/demand", tags=["demand"], dependencies=[Depends(require_service_token)])


def _job(request: Request):
    job = getattr(request.app.state, "demand", None)
    if job is None:
        raise HTTPException(503, detail="Demand intelligence needs the database")
    return job


@router.get("/status")
def status(request: Request) -> dict:
    job = _job(request)
    return {"available": True, "method": job.method, "last": job.last}


@router.post("/run")
async def run(request: Request) -> dict:
    job = _job(request)
    try:
        out = await anyio.to_thread.run_sync(job.run)
    except Exception as err:
        raise HTTPException(500, detail=f"Demand run failed: {str(err)[:200]}") from err
    if out.get("status") == "BUSY":
        raise HTTPException(409, detail="A run is already in progress")
    return out
