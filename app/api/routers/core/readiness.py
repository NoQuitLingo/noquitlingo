from datetime import datetime, timezone
from typing import Literal

from fastapi import APIRouter, Response
from pydantic import BaseModel

from app.core.db import get_db_health

router = APIRouter(tags=["readiness"])


class ReadinessResponse(BaseModel):
    status: Literal["ready"]
    timestamp: str
    db_connected: bool


@router.get("/readyz", response_model=ReadinessResponse)
async def get_readyz(response: Response) -> ReadinessResponse:
    response.headers["Cache-Control"] = "no-store"
    return ReadinessResponse(
        status="ready",
        timestamp=datetime.now(timezone.utc).isoformat(),
        db_connected=await get_db_health(),
    )
