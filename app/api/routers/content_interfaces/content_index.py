from fastapi import APIRouter, Depends, HTTPException, Query

from app.api.deps.auth import get_current_user_id
from app.api.deps.content_runtime import get_content_index_service
from app.models.content.source_subscription_schemas import (
    ContentIndexRefreshResponse,
    ContentIndexStatusResponse,
)
from app.services.content.index.content_index_service import ContentIndexService


router = APIRouter(prefix="/api/content/index", tags=["content-index"])
_UNAVAILABLE = "Content index is unavailable. Please try again later."
_INVALID_SCOPE = "Unsupported content index scope."


@router.get("/status", response_model=ContentIndexStatusResponse)
async def get_index_status(
    scope: str = Query("reading"),
    user_id: str = Depends(get_current_user_id),
    service: ContentIndexService | None = Depends(get_content_index_service),
) -> ContentIndexStatusResponse:
    if service is None:
        raise HTTPException(status_code=503, detail=_UNAVAILABLE)
    try:
        return await service.status(scope=scope, user_id=user_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=_INVALID_SCOPE) from exc
    except Exception as exc:
        raise HTTPException(status_code=503, detail=_UNAVAILABLE) from exc


@router.post("/refresh", response_model=ContentIndexRefreshResponse)
async def refresh_index(
    scope: str = Query("all"),
    wait: bool = Query(False),
    user_id: str = Depends(get_current_user_id),
    service: ContentIndexService | None = Depends(get_content_index_service),
) -> ContentIndexRefreshResponse:
    if service is None:
        raise HTTPException(status_code=503, detail=_UNAVAILABLE)
    try:
        return await service.refresh(
            scope=scope, wait=wait, reason="manual", user_id=user_id
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=_INVALID_SCOPE) from exc
    except Exception as exc:
        raise HTTPException(status_code=503, detail=_UNAVAILABLE) from exc
