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
from app.services.learning.progress_activity import progress_activity_at
from app.services.desktop_local_mutation_service import (
    record_desktop_local_mutation_if_enabled,
)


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
        updated_at=progress_activity_at(progress),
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
    response = _to_progress_response(
        requested_source_type=req.source_type,
        requested_source_id=req.source_id,
        progress=progress,
    )
    await record_desktop_local_mutation_if_enabled(
        db,
        user_id=user_id,
        mutation_class="current_position_state",
        domain="content",
        entity_type="content_progress",
        entity_id=f"{response.source_type}:{response.source_id}",
        operation="put",
        payload=response.model_dump(mode="json"),
    )
    return response


@router.post("/api/content/activity")
async def post_content_activity(
    req: ContentActivityRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> dict[str, str]:
    activity_kwargs = {
        "user_id": user_id,
        "source_type": req.source_type,
        "source_id": req.source_id,
        "mode": req.mode,
        "local_date": req.local_date,
        "active_seconds_delta": req.active_seconds_delta,
    }
    if req.anchor is not None:
        activity_kwargs["anchor"] = req.anchor
    activity = await content_progress_service.record_content_activity(
        db,
        **activity_kwargs,
    )
    activity_source_type = getattr(activity, "source_type", req.source_type)
    activity_source_id = getattr(activity, "source_id", req.source_id)
    activity_mode = getattr(activity, "mode", req.mode)
    activity_local_date = getattr(activity, "local_date", req.local_date)
    activity_local_date_text = (
        activity_local_date.isoformat()
        if hasattr(activity_local_date, "isoformat")
        else str(activity_local_date)
    )
    await record_desktop_local_mutation_if_enabled(
        db,
        user_id=user_id,
        mutation_class="append_only_event",
        domain="content",
        entity_type="content_activity",
        entity_id=(
            f"{activity_source_type}:{activity_source_id}:"
            f"{activity_mode}:{activity_local_date_text}"
        ),
        operation="record",
        payload={
            "source_type": activity_source_type,
            "source_id": activity_source_id,
            "mode": activity_mode,
            "local_date": activity_local_date_text,
            "active_seconds_delta": req.active_seconds_delta,
            "anchor": req.anchor.model_dump(mode="json") if req.anchor else None,
        },
    )
    return {"status": "ok"}
