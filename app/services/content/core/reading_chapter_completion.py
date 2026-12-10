from typing import NoReturn

from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import utc_now
from app.models.content.content_schemas import (
    ContentProgressResponse,
    ReadingChapterCompletionRequest,
)
from app.models.orm import ContentProgress
from app.services.content.core.content_progress_projection import (
    project_content_progress,
)
from app.services.content.core.content_progress_resolution_service import (
    resolve_reading_progress_state,
)
from app.services.core.cache_service import cache_service
from app.services.core.observability import ApplicationError
from app.services.desktop_local_mutation_service import (
    record_desktop_local_mutation_if_enabled,
)


def _completion_changed() -> NoReturn:
    raise ApplicationError(
        code="reading.chapter_completion_changed",
        status_code=409,
        safe_message="The chapter's reading status changed. Reopen the contents and try again.",
    )


async def save_reading_chapter_completion(
    db: AsyncSession, *, user_id: str, request: ReadingChapterCompletionRequest
) -> ContentProgressResponse:
    state = await resolve_reading_progress_state(
        db,
        user_id=user_id,
        source_type="epub",
        source_id=request.source_id,
        anchor=request.anchor,
        lock_for_replay=True,
    )
    resolved = state.response
    if (
        resolved.source_id != request.source_id
        or resolved.anchor != request.anchor
        or resolved.document_revision != request.document_revision
        or state.progress is None
    ):
        _completion_changed()

    now = utc_now()
    marking = request.undo_completed_at is None
    statement = update(ContentProgress).where(ContentProgress.id == state.progress.id)
    if marking:
        statement = statement.where(
            ContentProgress.is_completed.is_(False),
            ContentProgress.anchor_index + 1 < resolved.total,
        )
    else:
        statement = statement.where(
            ContentProgress.is_completed.is_(True),
            ContentProgress.completed_at == request.undo_completed_at,
        )

    # An ordinary reader save can race with this action. Only write the finished
    # flag; neither the bookmark nor the last-read time belongs to this action.
    progress = await db.scalar(
        statement.values(
            is_completed=marking,
            completed_at=now if marking else None,
            updated_at=now,
        )
        .returning(ContentProgress)
        .execution_options(populate_existing=True, synchronize_session=False)
    )
    if progress is None:
        _completion_changed()
    response = project_content_progress(
        requested_source_type="epub",
        requested_source_id=resolved.source_id,
        document_revision=request.document_revision,
        progress=progress,
    ).model_copy(update={"updated_at": now, "completed_at": now if marking else None})
    await record_desktop_local_mutation_if_enabled(
        db,
        user_id=user_id,
        mutation_class="current_position_state",
        domain="content",
        entity_type="content_progress",
        entity_id=f"epub:{resolved.source_id}",
        operation="put",
        payload=response.model_dump(mode="json"),
        commit=False,
    )
    await db.commit()
    await cache_service.bump_version("content", user_id)
    return response
