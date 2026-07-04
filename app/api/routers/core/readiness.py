from datetime import datetime, timezone
from typing import Literal

from fastapi import APIRouter
from pydantic import BaseModel

from app.core.db import get_db_health

router = APIRouter(tags=["readiness"])


class ReadinessResponse(BaseModel):
    status: Literal["ready"]
    timestamp: str
    db_connected: bool


@router.get("/readyz", response_model=ReadinessResponse)
async def get_readyz() -> ReadinessResponse:
    return ReadinessResponse(
        status="ready",
        timestamp=datetime.now(timezone.utc).isoformat(),
        db_connected=await get_db_health(),
    )
