from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.auth import get_current_user_id
from app.core.db import get_db
from app.models.content.content_schemas import (
    ContentActivityRequest,
    ContentAnchor,
    ContentProgressRequest,
    ContentProgressResponse,
)
from app.services.content.core import content_progress_service


router = APIRouter()


def _to_progress_response(
    *,
    requested_source_type: str,
    requested_source_id: str,
    progress,
) -> ContentProgressResponse:
    if progress is None:
        return ContentProgressResponse(
            source_type=requested_source_type,
            source_id=requested_source_id,
            anchor=None,
            updated_at=None,
            is_completed=False,
            completed_at=None,
        )
    return ContentProgressResponse(
        source_type=progress.source_type,
        source_id=progress.source_id,
        anchor=ContentAnchor(kind=progress.anchor_kind, index=progress.anchor_index),
        updated_at=progress.updated_at,
        is_completed=bool(getattr(progress, "is_completed", False)),
        completed_at=getattr(progress, "completed_at", None),
    )


@router.get("/api/content/progress", response_model=ContentProgressResponse)
async def get_content_progress(
    source_type: str,
    source_id: str,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> ContentProgressResponse:
    metadata = await content_progress_service.resolve_content_unit_progress_metadata(
        db,
        user_id=user_id,
        source_type=source_type,
        source_id=source_id,
    )
    progress = await content_progress_service.get_content_progress(
        db,
        user_id=user_id,
        source_type=source_type,
        source_id=metadata.canonical_source_id,
    )
    return _to_progress_response(
        requested_source_type=source_type,
        requested_source_id=metadata.canonical_source_id,
        progress=progress,
    )


@router.put("/api/content/progress", response_model=ContentProgressResponse)
async def put_content_progress(
    req: ContentProgressRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> ContentProgressResponse:
    progress = await content_progress_service.save_content_progress(
        db,
        user_id=user_id,
        source_type=req.source_type,
        source_id=req.source_id,
        anchor=req.anchor,
    )
    return _to_progress_response(
        requested_source_type=req.source_type,
        requested_source_id=req.source_id,
        progress=progress,
    )


@router.post("/api/content/activity")
async def post_content_activity(
    req: ContentActivityRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> dict[str, str]:
    await content_progress_service.record_content_activity(
        db,
        user_id=user_id,
        source_type=req.source_type,
        source_id=req.source_id,
        mode=req.mode,
        local_date=req.local_date,
        active_seconds_delta=req.active_seconds_delta,
        anchor=req.anchor,
    )
    return {"status": "ok"}
