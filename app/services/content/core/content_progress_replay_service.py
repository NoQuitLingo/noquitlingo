"""Conditional current-position replay; no learning events or schedule mutations."""

from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import utc_now
from app.db.upsert import insert_for_session, on_conflict_do_nothing_for_session
from app.models.content.content_schemas import (
    ContentProgressResponse,
    ReadingProgressReplayRequest,
)
from app.models.orm import ContentProgress
from app.services.content.core import content_progress_service
from app.services.content.core.content_progress_projection import (
    project_content_progress,
)
from app.services.content.core.content_progress_resolution_service import (
    resolve_reading_progress_state,
    reading_progress_version,
)
from app.services.core.cache_service import cache_service
from app.services.core.observability import ApplicationError
from app.services.desktop_local_mutation_service import (
    record_desktop_local_mutation_if_enabled,
)


def _conflict() -> None:
    raise ApplicationError(
        code="reading.progress_replay_conflict",
        status_code=409,
        safe_message="The reading position changed. Review the pending position before retrying.",
    )


async def replay_reading_progress(
    db: AsyncSession, *, user_id: str, request: ReadingProgressReplayRequest
) -> ContentProgressResponse:
    state = await resolve_reading_progress_state(
        db,
        user_id=user_id,
        source_type=request.source_type,
        source_id=request.source_id,
        anchor=request.anchor,
        lock_for_replay=True,
    )
    resolved, observed = state.response, state.progress
    if resolved.content_version != request.content_version or (
        request.document_revision is not None
        and resolved.document_revision != request.document_revision
    ):
        _conflict()
    if resolved.progress_version != request.progress_version:
        # Lost acknowledgement: the requested current-position effect is already
        # true in the same content revision. Do not rewrite timestamps or events.
        if (
            observed is not None
            and resolved.progress.anchor == resolved.anchor
            and (not request.is_completed or observed.is_completed)
        ):
            await db.commit()
            return resolved.progress
        _conflict()

    now = utc_now()
    values = dict(
        anchor_kind=resolved.anchor.kind,
        anchor_index=resolved.anchor.index,
        last_activity_at=now,
        updated_at=now,
    )
    if request.is_completed:
        values.update(
            is_completed=True,
            completed_at=observed.completed_at
            if observed and observed.completed_at
            else now,
        )
    if observed is None:
        # A concurrent ordinary writer may insert after the read. Never turn a
        # missing-row comparison into an unconditional conflict-update.
        statement = on_conflict_do_nothing_for_session(
            insert_for_session(db, ContentProgress).values(
                user_id=user_id,
                source_type=request.source_type,
                source_id=resolved.source_id,
                created_at=now,
                **{"is_completed": False, **values},
            ),
            db,
            constraint="uq_content_progress_user_source",
            index_elements=["user_id", "source_type", "source_id"],
        )
    else:
        # Capture all fields represented by progress_version. The SQL predicate
        # is checked after any competing row lock, not just at the earlier read.
        statement = update(ContentProgress).where(ContentProgress.id == observed.id)
        for field in (
            "user_id",
            "source_type",
            "source_id",
            "anchor_kind",
            "anchor_index",
            "updated_at",
            "last_activity_at",
            "is_completed",
            "completed_at",
        ):
            statement = statement.where(
                getattr(ContentProgress, field).is_not_distinct_from(
                    getattr(observed, field)
                )
            )
        statement = statement.values(**values)
    progress = await db.scalar(
        statement.returning(ContentProgress).execution_options(
            populate_existing=True, synchronize_session=False
        )
    )
    if progress is None:
        _conflict()
    await content_progress_service._sync_sentence_progress_cursor(
        db,
        user_id=user_id,
        progress=progress,
        metadata=state.metadata,
        keep_max_position=request.document_revision is None,
    )
    response = project_content_progress(
        requested_source_type=request.source_type,
        requested_source_id=resolved.source_id,
        progress=progress,
    )
    response.progress_version = reading_progress_version(
        user_id, request.source_type, resolved.source_id, progress
    )
    # Preserve the Local-Only business outbox owner in the same transaction.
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
