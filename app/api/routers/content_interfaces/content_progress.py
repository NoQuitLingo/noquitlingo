from fastapi import APIRouter, Depends, HTTPException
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
from app.services.content.index import content_index_query_service
from app.services.core.observability import ApplicationError
from app.services.core.source_id import parse_strict_source_id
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
    document_revision: str | None = None,
) -> ContentProgressResponse:
    if progress is None:
        return ContentProgressResponse(
            source_type=requested_source_type,
            source_id=requested_source_id,
            document_revision=document_revision,
            anchor=None,
            updated_at=None,
            is_completed=False,
            completed_at=None,
        )
    return ContentProgressResponse(
        source_type=progress.source_type,
        source_id=progress.source_id,
        document_revision=document_revision,
        anchor=ContentAnchor(kind=progress.anchor_kind, index=progress.anchor_index),
        updated_at=progress_activity_at(progress),
        is_completed=bool(getattr(progress, "is_completed", False)),
        completed_at=getattr(progress, "completed_at", None),
    )


async def _resolve_pdf_progress_revision(
    db: AsyncSession,
    *,
    user_id: str,
    source_type: str,
    source_id: str,
    requested_revision: str | None,
    require_revision: bool,
    lock_for_write: bool = False,
) -> str | None:
    if source_type != "pdf":
        return None
    parsed = parse_strict_source_id(source_id)
    if parsed is None or parsed.source_type != "pdf" or parsed.unit_index != 0:
        raise HTTPException(status_code=400, detail="Invalid PDF source_id.")
    resource = await content_index_query_service.resolve_indexed_pdf_resource(
        db,
        user_id=user_id,
        item_reference=parsed.item_id,
    )
    if resource is None:
        raise HTTPException(status_code=404, detail="PDF source not found.")
    if require_revision and requested_revision is None:
        raise ApplicationError(
            code="pdf.revision_required",
            status_code=422,
            safe_message="A PDF document revision is required.",
        )
    content_index_query_service.require_pdf_document_revision(
        resource,
        requested_revision,
    )
    if lock_for_write:
        resource = await content_index_query_service.lock_indexed_pdf_revision(
            db,
            user_id=user_id,
            item_reference=parsed.item_id,
            expected_revision=resource.document_revision,
        )
    return resource.document_revision


@router.get("/api/content/progress", response_model=ContentProgressResponse)
async def get_content_progress(
    source_type: str,
    source_id: str,
    document_revision: str | None = None,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> ContentProgressResponse:
    metadata = await content_progress_service.resolve_content_unit_progress_metadata(
        db,
        user_id=user_id,
        source_type=source_type,
        source_id=source_id,
    )
    active_document_revision = await _resolve_pdf_progress_revision(
        db,
        user_id=user_id,
        source_type=source_type,
        source_id=metadata.canonical_source_id,
        requested_revision=document_revision,
        require_revision=False,
    )
    progress_kwargs = {
        "user_id": user_id,
        "source_type": source_type,
        "source_id": metadata.canonical_source_id,
    }
    if active_document_revision is not None:
        progress_kwargs["document_revision"] = active_document_revision
    progress = await content_progress_service.get_content_progress(
        db,
        **progress_kwargs,
    )
    return _to_progress_response(
        requested_source_type=source_type,
        requested_source_id=metadata.canonical_source_id,
        progress=progress,
        document_revision=active_document_revision,
    )


@router.put("/api/content/progress", response_model=ContentProgressResponse)
async def put_content_progress(
    req: ContentProgressRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> ContentProgressResponse:
    active_document_revision = await _resolve_pdf_progress_revision(
        db,
        user_id=user_id,
        source_type=req.source_type,
        source_id=req.source_id,
        requested_revision=req.document_revision,
        require_revision=True,
        lock_for_write=True,
    )
    progress_kwargs = {
        "user_id": user_id,
        "source_type": req.source_type,
        "source_id": req.source_id,
        "anchor": req.anchor,
    }
    if active_document_revision is not None:
        progress_kwargs["document_revision"] = active_document_revision
    progress = await content_progress_service.save_content_progress(
        db,
        **progress_kwargs,
    )
    response = _to_progress_response(
        requested_source_type=req.source_type,
        requested_source_id=req.source_id,
        progress=progress,
        document_revision=active_document_revision,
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
