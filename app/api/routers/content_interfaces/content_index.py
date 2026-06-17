from fastapi import APIRouter, Depends, HTTPException, Query

from app.api.deps.auth import get_current_user_id
from app.models.content.source_subscription_schemas import (
    ContentIndexRefreshResponse,
    ContentIndexStatusResponse,
)
from app.services.content.index.content_index_service import (
    get_content_index_status,
    refresh_content_index,
)


router = APIRouter(prefix="/api/content/index", tags=["content-index"])


@router.get("/status", response_model=ContentIndexStatusResponse)
async def get_index_status(
    scope: str = Query("reading"),
    user_id: str = Depends(get_current_user_id),
) -> ContentIndexStatusResponse:
    _ = user_id
    try:
        return await get_content_index_status(scope=scope)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/refresh", response_model=ContentIndexRefreshResponse)
async def refresh_index(
    scope: str = Query("all"),
    wait: bool = Query(False),
    user_id: str = Depends(get_current_user_id),
) -> ContentIndexRefreshResponse:
    _ = user_id
    try:
        return await refresh_content_index(scope=scope, wait=wait, reason="manual")
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
