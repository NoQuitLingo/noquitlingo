from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import InstrumentedAttribute

from app.models.orm import (
    ContentActivityDaily,
    ContentAnnotation,
    ContentOcrJob,
    ContentOcrResultRecord,
    ContentProgress,
    ContentProgressCursor,
    ContentReviewItem,
    ContentReviewSession,
    ContentReviewSignal,
    ReadingSession,
    ReviewItem,
    ReviewLog,
    SentenceLearningRecord,
    SourceItemUnit,
    StudyBasketState,
    UserActionEvent,
    VocabLearningLog,
    VoiceSession,
)


@dataclass(frozen=True)
class CleanupTarget:
    name: str
    model: type[Any]
    source_id_column: InstrumentedAttribute[Any]
    source_type_column: InstrumentedAttribute[Any] | None


@dataclass(frozen=True)
class IncompatibleEpubAudit:
    active_unit_count: int
    rows_by_table: dict[str, int]
    dependent_rows_by_table: dict[str, int]

    @property
    def stale_row_count(self) -> int:
        return sum(self.rows_by_table.values())

    @property
    def dependent_row_count(self) -> int:
        return sum(self.dependent_rows_by_table.values())

    def as_dict(self) -> dict[str, Any]:
        return {
            "active_unit_count": self.active_unit_count,
            "stale_row_count": self.stale_row_count,
            "dependent_row_count": self.dependent_row_count,
            "rows_by_table": self.rows_by_table,
            "dependent_rows_by_table": self.dependent_rows_by_table,
        }


# These columns all identify one content unit. Provider-level source ids such as
# content_sources.source_id are deliberately excluded.
CLEANUP_TARGETS: tuple[CleanupTarget, ...] = (
    CleanupTarget(
        "content_activity_daily",
        ContentActivityDaily,
        ContentActivityDaily.source_id,
        ContentActivityDaily.source_type,
    ),
    CleanupTarget(
        "content_annotations",
        ContentAnnotation,
        ContentAnnotation.source_id,
        ContentAnnotation.source_type,
    ),
    CleanupTarget(
        "content_ocr_jobs",
        ContentOcrJob,
        ContentOcrJob.source_id,
        ContentOcrJob.source_type,
    ),
    CleanupTarget(
        "content_ocr_results",
        ContentOcrResultRecord,
        ContentOcrResultRecord.source_id,
        ContentOcrResultRecord.source_type,
    ),
    CleanupTarget(
        "content_progress",
        ContentProgress,
        ContentProgress.source_id,
        ContentProgress.source_type,
    ),
    CleanupTarget(
        "content_progress_cursors",
        ContentProgressCursor,
        ContentProgressCursor.content_id,
        ContentProgressCursor.source_type,
    ),
    CleanupTarget(
        "content_review_items",
        ContentReviewItem,
        ContentReviewItem.content_scope_id,
        ContentReviewItem.source_type,
    ),
    CleanupTarget(
        "reading_sessions",
        ReadingSession,
        ReadingSession.source_id,
        ReadingSession.source_type,
    ),
    # review_items predates source_type; the epub prefix is its type marker.
    CleanupTarget("review_items", ReviewItem, ReviewItem.source_id, None),
    CleanupTarget(
        "sentence_learning_records",
        SentenceLearningRecord,
        SentenceLearningRecord.source_id,
        SentenceLearningRecord.source_type,
    ),
    CleanupTarget(
        "study_basket_states",
        StudyBasketState,
        StudyBasketState.content_id,
        StudyBasketState.source_type,
    ),
    CleanupTarget(
        "user_action_events",
        UserActionEvent,
        UserActionEvent.content_id,
        UserActionEvent.source_type,
    ),
    CleanupTarget(
        "vocab_learning_logs",
        VocabLearningLog,
        VocabLearningLog.source_id,
        VocabLearningLog.source_type,
    ),
    CleanupTarget(
        "voice_sessions",
        VoiceSession,
        VoiceSession.source_id,
        VoiceSession.source_type,
    ),
)


def _incompatible_epub_predicate(target: CleanupTarget):
    source_id_column = target.source_id_column
    typed_as_epub = (
        target.source_type_column == "epub"
        if target.source_type_column is not None
        else source_id_column.like("epub:%")
    )
    indexed_unit_exists = (
        select(SourceItemUnit.id)
        .where(
            SourceItemUnit.source_type == "epub",
            SourceItemUnit.status == "active",
            SourceItemUnit.source_id == source_id_column,
        )
        .correlate(target.model)
        .exists()
    )
    return (
        typed_as_epub
        & source_id_column.is_not(None)
        & ~indexed_unit_exists
    )


def _target(name: str) -> CleanupTarget:
    return next(target for target in CLEANUP_TARGETS if target.name == name)


async def audit_incompatible_epub_data(
    db: AsyncSession,
) -> IncompatibleEpubAudit:
    active_unit_count = int(
        await db.scalar(
            select(func.count(SourceItemUnit.id)).where(
                SourceItemUnit.source_type == "epub",
                SourceItemUnit.status == "active",
            )
        )
        or 0
    )
    if active_unit_count <= 0:
        raise RuntimeError(
            "Refusing incompatible EPUB cleanup because the active EPUB index is empty"
        )

    rows_by_table: dict[str, int] = {}
    for target in CLEANUP_TARGETS:
        rows_by_table[target.name] = int(
            await db.scalar(
                select(func.count()).select_from(target.model).where(
                    _incompatible_epub_predicate(target)
                )
            )
            or 0
        )

    review_target = _target("review_items")
    content_review_target = _target("content_review_items")
    dependent_rows_by_table = {
        "review_logs": int(
            await db.scalar(
                select(func.count(ReviewLog.id))
                .join(ReviewItem, ReviewItem.id == ReviewLog.review_item_id)
                .where(_incompatible_epub_predicate(review_target))
            )
            or 0
        ),
        "content_review_signals": int(
            await db.scalar(
                select(func.count(ContentReviewSignal.id))
                .join(
                    ContentReviewItem,
                    ContentReviewItem.id == ContentReviewSignal.review_item_id,
                )
                .where(_incompatible_epub_predicate(content_review_target))
            )
            or 0
        ),
        "content_review_sessions": int(
            await db.scalar(
                select(func.count(ContentReviewSession.id))
                .join(
                    ContentReviewItem,
                    ContentReviewItem.id == ContentReviewSession.review_item_id,
                )
                .where(_incompatible_epub_predicate(content_review_target))
            )
            or 0
        ),
    }
    return IncompatibleEpubAudit(
        active_unit_count=active_unit_count,
        rows_by_table=rows_by_table,
        dependent_rows_by_table=dependent_rows_by_table,
    )


async def remove_incompatible_epub_data(db: AsyncSession) -> IncompatibleEpubAudit:
    """Delete stale EPUB unit references without committing the transaction."""

    audit = await audit_incompatible_epub_data(db)
    review_target = _target("review_items")
    stale_review_ids = select(ReviewItem.id).where(
        _incompatible_epub_predicate(review_target)
    )
    await db.execute(
        delete(ReviewLog).where(ReviewLog.review_item_id.in_(stale_review_ids))
    )

    content_review_target = _target("content_review_items")
    stale_content_review_ids = select(ContentReviewItem.id).where(
        _incompatible_epub_predicate(content_review_target)
    )
    await db.execute(
        delete(ContentReviewSignal).where(
            ContentReviewSignal.review_item_id.in_(stale_content_review_ids)
        )
    )
    await db.execute(
        delete(ContentReviewSession).where(
            ContentReviewSession.review_item_id.in_(stale_content_review_ids)
        )
    )

    for target in CLEANUP_TARGETS:
        await db.execute(
            delete(target.model).where(_incompatible_epub_predicate(target))
        )

    return audit
