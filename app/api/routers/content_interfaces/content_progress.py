from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.auth import get_current_user_id
from app.core.db import AsyncSessionFactory, get_async_session_factory, get_db
from app.models.content.content_schemas import (
    ContentActivityRequest,
    ContentAnchor,
    ContentProgressRequest,
    ContentProgressResponse,
    PageProgressSyncRequest,
    ReadingChapterCompletionRequest,
    ReadingProgressReplayRequest,
    ReadingProgressResolutionResponse,
)
from app.services.content.core import content_progress_service
from app.services.content.core.page_progress_sync import sync_page_progress
from app.services.content.comic.comic_revision_service import (
    resolve_comic_progress_revision,
)
from app.services.content.index import content_index_query_service
from app.services.core.observability import ApplicationError
from app.services.core.cache_invalidation import invalidate_statistics
from app.services.learning.local_activity_service import (
    has_activity_receipt,
    claim_activity_receipt,
)
from app.services.core.source_id import parse_strict_source_id
from app.services.content.core.content_progress_projection import (
    project_content_progress as _to_progress_response,
)
from app.services.content.core.content_progress_resolution_service import (
    resolve_reading_progress as resolve_pending_reading_position,
    resolve_reading_progress_state,
)
from app.services.content.core.content_progress_replay_service import (
    replay_reading_progress as replay_pending_reading_position,
)
from app.services.content.core.reading_chapter_completion import (
    save_reading_chapter_completion,
)
from app.services.desktop_local_mutation_service import (
    record_desktop_local_mutation_if_enabled,
)


router = APIRouter()


async def _resolve_visual_progress_revision(
    db: AsyncSession,
    *,
    user_id: str,
    source_type: str,
    source_id: str,
    requested_revision: str | None,
    require_revision: bool,
    lock_for_write: bool = False,
) -> str | None:
    if source_type == "comic":
        return await resolve_comic_progress_revision(
            db,
            source_id=source_id,
            user_id=user_id,
            requested_revision=requested_revision,
            require_revision=require_revision,
            lock_for_write=lock_for_write,
        )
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


@router.get(
    "/api/content/progress/resolve", response_model=ReadingProgressResolutionResponse
)
async def resolve_reading_progress(
    source_id: str,
    anchor_kind: Literal["sentence", "page"],
    anchor_index: Annotated[int, Query(ge=0)],
    response: Response,
    source_type: Literal["epub", "plain_text"] = "epub",
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> ReadingProgressResolutionResponse:
    response.headers["Cache-Control"] = "no-store"
    return await resolve_pending_reading_position(
        db,
        user_id=user_id,
        source_type=source_type,
        source_id=source_id,
        anchor=ContentAnchor(kind=anchor_kind, index=anchor_index),
    )


@router.post("/api/content/progress/replay", response_model=ContentProgressResponse)
async def replay_reading_progress(
    req: ReadingProgressReplayRequest,
    response: Response,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> ContentProgressResponse:
    response.headers["Cache-Control"] = "no-store"
    return await replay_pending_reading_position(db, user_id=user_id, request=req)


@router.post("/api/content/progress/completion", response_model=ContentProgressResponse)
async def complete_reading_chapter(
    req: ReadingChapterCompletionRequest,
    response: Response,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> ContentProgressResponse:
    response.headers["Cache-Control"] = "no-store"
    return await save_reading_chapter_completion(db, user_id=user_id, request=req)


def _no_store_progress(response: Response) -> None:
    response.headers["Cache-Control"] = "no-store"


@router.get(
    "/api/content/progress",
    response_model=ContentProgressResponse,
    dependencies=[Depends(_no_store_progress)],
)
async def get_content_progress(
    source_type: str,
    source_id: str,
    document_revision: str | None = None,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
) -> ContentProgressResponse:
    prepared_epub = await content_progress_service.prepare_epub_progress_metadata(
        session_factory, user_id=user_id, source_type=source_type, source_id=source_id
    )
    metadata = await content_progress_service.resolve_content_unit_progress_metadata(
        db,
        user_id=user_id,
        source_type=source_type,
        source_id=source_id,
        **({"prepared_epub": prepared_epub} if prepared_epub is not None else {}),
    )
    active_document_revision = await _resolve_visual_progress_revision(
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
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
) -> ContentProgressResponse:
    prepared_epub = await content_progress_service.prepare_epub_progress_metadata(
        session_factory,
        user_id=user_id,
        source_type=req.source_type,
        source_id=req.source_id,
    )
    active_document_revision = await _resolve_visual_progress_revision(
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
    if prepared_epub is not None:
        progress_kwargs["prepared_epub"] = prepared_epub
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


@router.post("/api/content/progress/sync", response_model=ContentProgressResponse)
async def sync_content_page_progress(
    req: PageProgressSyncRequest,
    response: Response,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> ContentProgressResponse:
    response.headers["Cache-Control"] = "no-store"
    await _resolve_visual_progress_revision(
        db,
        user_id=user_id,
        source_type=req.source_type,
        source_id=req.source_id,
        requested_revision=req.document_revision,
        require_revision=True,
        lock_for_write=True,
    )
    return await sync_page_progress(db, user_id=user_id, request=req)


@router.post("/api/content/activity")
async def post_content_activity(
    req: ContentActivityRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
) -> dict[str, str]:
    if req.event_id is not None:
        if await has_activity_receipt(db, user_id, req):
            return {"status": "ok", "event_id": req.event_id}
        # No connection/transaction crosses EPUB preparation's file wait.
        await db.rollback()
    prepared_reading = None
    if req.update_resume is False and req.anchor is not None:
        if req.source_type not in {"epub", "plain_text"} or not req.document_revision:
            raise HTTPException(
                status_code=400, detail="Reading activity requires a document revision"
            )
        state = await resolve_reading_progress_state(
            db,
            user_id=user_id,
            source_type=req.source_type,
            source_id=req.source_id,
            anchor=req.anchor,
            lock_for_replay=True,
        )
        if state.response.document_revision != req.document_revision:
            raise HTTPException(status_code=409, detail="Reading document changed")
        prepared_reading = state.metadata
    prepared_epub = (
        None
        if prepared_reading is not None
        else await content_progress_service.prepare_epub_progress_metadata(
            session_factory,
            user_id=user_id,
            source_type=req.source_type,
            source_id=req.source_id,
        )
    )
    if not await claim_activity_receipt(db, user_id, req):
        return {"status": "ok", "event_id": req.event_id or ""}
    activity_kwargs = {
        "commit": False,
        "user_id": user_id,
        "source_type": req.source_type,
        "source_id": req.source_id,
        "mode": req.mode,
        "local_date": req.local_date,
        "active_seconds_delta": req.active_seconds_delta,
    }
    if req.anchor is not None:
        activity_kwargs["anchor"] = req.anchor
    if prepared_epub is not None:
        activity_kwargs["prepared_epub"] = prepared_epub
    if req.update_resume is False:
        activity_kwargs["update_resume"] = False
    if prepared_reading is not None:
        activity_kwargs["prepared_reading_metadata"] = prepared_reading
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
        commit=False,
        client_mutation_id=req.event_id,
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
            **({"event_id": req.event_id} if req.event_id else {}),
            "anchor": req.anchor.model_dump(mode="json") if req.anchor else None,
            **(
                {"update_resume": False, "document_revision": req.document_revision}
                if req.update_resume is False
                else {}
            ),
        },
    )
    await db.commit()
    await invalidate_statistics(user_id)
    return {"status": "ok", **({"event_id": req.event_id} if req.event_id else {})}
