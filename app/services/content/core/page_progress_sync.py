"""Conditional page bookmarks. Caller holds the exact indexed document lock.

Ordinary PDF/Comic PUTs use that same lock, including for the missing-progress
case. No provider/network waits belong between the comparison and commit.
"""

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.content.content_schemas import (
    ContentProgressResponse,
    PageProgressSyncRequest,
)
from app.services.content.core import content_progress_service
from app.services.content.core.content_progress_projection import (
    project_content_progress,
)
from app.services.core.cache_service import cache_service
from app.services.core.observability import ApplicationError
from app.services.desktop_local_mutation_service import (
    record_desktop_local_mutation_if_enabled,
)


async def sync_page_progress(
    db: AsyncSession, *, user_id: str, request: PageProgressSyncRequest
) -> ContentProgressResponse:
    observed = await content_progress_service.get_content_progress(
        db,
        user_id=user_id,
        source_type=request.source_type,
        source_id=request.source_id,
        document_revision=request.document_revision,
    )
    if observed is not None:
        await db.refresh(observed)
    current = project_content_progress(
        requested_source_type=request.source_type,
        requested_source_id=request.source_id,
        document_revision=request.document_revision,
        progress=observed,
    )
    if current.progress_version != request.progress_version:
        # An acknowledgement can be lost. Equal effects are an idempotent ACK,
        # not another completion event or an update to the activity timestamp.
        if current.anchor == request.anchor and (
            not request.is_completed or current.is_completed
        ):
            await db.commit()
            return current
        raise ApplicationError(
            code="content.page.progress.conflict",
            status_code=409,
            safe_message="Another reading position is available.",
        )
    progress = await content_progress_service.save_content_progress(
        db,
        user_id=user_id,
        source_type=request.source_type,
        source_id=request.source_id,
        document_revision=request.document_revision,
        anchor=request.anchor,
        page_completed=request.is_completed,
        commit=False,
    )
    response = project_content_progress(
        requested_source_type=request.source_type,
        requested_source_id=request.source_id,
        document_revision=request.document_revision,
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
        commit=False,
    )
    await db.commit()
    await cache_service.bump_version("content", user_id)
    return response
