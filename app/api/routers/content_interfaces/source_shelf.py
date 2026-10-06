from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.auth import get_current_user_id
from app.core.db import get_db
from app.models.content.source_subscription_schemas import (
    OpenItemRequest,
    OpenItemResponse,
)
from app.services.content.subscription import source_subscription_service


router = APIRouter()


@router.post("/api/shelf/items/{item_db_id}/open", response_model=OpenItemResponse)
async def open_item(
    item_db_id: int,
    req: OpenItemRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> OpenItemResponse:
    try:
        item = await source_subscription_service.get_source_item_for_user_or_raise(
            db, user_id, item_db_id
        )
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    try:
        return source_subscription_service.build_open_payload(item, req.mode)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
