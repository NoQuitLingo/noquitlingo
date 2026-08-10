from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.auth import get_current_user_id
from app.core.db import get_db
from app.models.content.source_subscription_schemas import (
    LearningMode,
    OpenItemRequest,
    OpenItemResponse,
)
from app.services.content.subscription import source_subscription_service


router = APIRouter()

READING_INDEX_IN_PROGRESS_STATUSES = {"discovered", "queued", "indexing"}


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
        capabilities = source_subscription_service.parse_mode_capabilities(
            item.capabilities_json
        )
        mode_state = capabilities.get(req.mode)
        if mode_state not in {
            source_subscription_service.ModeCapabilityState.NATIVE,
            source_subscription_service.ModeCapabilityState.DERIVABLE,
        }:
            raise ValueError("Unsupported mode")

        if item.item_type == "book" and req.mode in {
            LearningMode.READING,
            LearningMode.SENTENCE_STUDY,
        }:
            detail = item.detail_json if isinstance(item.detail_json, dict) else {}
            source_format = str(detail.get("source_format") or "").lower()
            if source_format != "plain_text":
                index_status = detail.get("index_status")
                if index_status in READING_INDEX_IN_PROGRESS_STATUSES:
                    raise ValueError("Book is still being indexed")
                if index_status == "failed":
                    raise ValueError("Book couldn't be indexed")
                if not isinstance(detail.get("local_book_id"), str):
                    raise ValueError("Local book source cannot be verified")
                if (
                    index_status == "too_many_units"
                    and req.mode == LearningMode.SENTENCE_STUDY
                ):
                    raise ValueError("Book is too large for Sentence Study indexing")

        return source_subscription_service.build_open_payload(item, req.mode)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
