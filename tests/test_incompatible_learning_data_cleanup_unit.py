from datetime import date

import pytest
from sqlalchemy import func, select

from app.core.datetime_utils import utc_now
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
    ContentSource,
    ReadingSession,
    ReviewItem,
    ReviewLog,
    SentenceLearningRecord,
    SourceItem,
    SourceItemUnit,
    StudyBasketState,
    UserActionEvent,
    VocabLearningLog,
    VoiceSession,
)
from app.services.learning.incompatible_learning_data_cleanup import (
    CLEANUP_TARGETS,
    audit_incompatible_epub_data,
    remove_incompatible_epub_data,
)


ACTIVE_ID = "epub:book@u2:0"
STALE_ID = "epub:book:0"


async def _seed_active_epub_unit(db_session) -> None:
    source = ContentSource(
        source_id="builtin-reading",
        source_type="reading",
        title="Reading",
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    item = SourceItem(
        source_db_id=source.id,
        item_id="book",
        title="Book",
        item_type="book",
        status="active",
    )
    db_session.add(item)
    await db_session.flush()
    db_session.add(
        SourceItemUnit(
            source_item_id=item.id,
            source_id=ACTIVE_ID,
            source_type="epub",
            unit_index=0,
            title="Chapter One",
            progress_unit="sentence",
            status="active",
        )
    )
    await db_session.flush()


def _event(content_id: str, dedupe_key: str) -> UserActionEvent:
    return UserActionEvent(
        user_id="u1",
        event_name="reading_word_click",
        module="reading",
        action="click",
        source="web",
        source_type="epub",
        content_id=content_id,
        dedupe_key=dedupe_key,
        attributes={},
        occurred_at=utc_now(),
    )


@pytest.mark.asyncio
async def test_cleanup_requires_a_nonempty_active_epub_index(db_session):
    db_session.add(
        VocabLearningLog(
            user_id="u1",
            word="legacy",
            source_type="epub",
            source_id=STALE_ID,
            context_sentence="Legacy context.",
        )
    )
    await db_session.flush()

    with pytest.raises(RuntimeError, match="active EPUB index is empty"):
        await audit_incompatible_epub_data(db_session)


@pytest.mark.asyncio
async def test_cleanup_removes_only_epub_rows_absent_from_active_index(db_session):
    await _seed_active_epub_unit(db_session)
    now = utc_now()

    stale_review = ReviewItem(
        user_id="u1",
        source_id=STALE_ID,
        sentence_index=0,
        sentence_text="Legacy review.",
    )
    active_review = ReviewItem(
        user_id="u1",
        source_id=ACTIVE_ID,
        sentence_index=0,
        sentence_text="Current review.",
    )
    podcast_review = ReviewItem(
        user_id="u1",
        source_id="podcast:1:0",
        sentence_index=0,
        sentence_text="Podcast review.",
    )
    db_session.add_all([stale_review, active_review, podcast_review])
    await db_session.flush()
    db_session.add(
        ReviewLog(
            review_item_id=stale_review.id,
            quality=3,
            interval_at_review=1.0,
        )
    )

    stale_content_review = ContentReviewItem(
        user_id="u1",
        review_type="reading",
        source_type="epub",
        content_scope_id=STALE_ID,
        title="Legacy chapter",
        status="active",
        next_due_at=now,
    )
    db_session.add(stale_content_review)
    await db_session.flush()
    db_session.add_all(
        [
            ContentReviewSignal(
                review_item_id=stale_content_review.id,
                user_id="u1",
                signal_type="unclear",
                signal_key="legacy-signal",
                sentence_index=0,
                sentence_text="Legacy signal.",
            ),
            ContentReviewSession(
                review_item_id=stale_content_review.id,
                user_id="u1",
                review_type="reading",
                status="completed",
            ),
        ]
    )

    db_session.add_all(
        [
            VocabLearningLog(
                user_id="u1",
                word="legacy",
                source_type="epub",
                source_id=STALE_ID,
                context_sentence="Legacy context.",
            ),
            VocabLearningLog(
                user_id="u1",
                word="current",
                source_type="epub",
                source_id=ACTIVE_ID,
                context_sentence="Current context.",
            ),
            ContentActivityDaily(
                user_id="u1",
                source_type="epub",
                source_id=STALE_ID,
                mode="reading",
                local_date=date.today(),
                active_seconds=10,
            ),
            ContentProgress(
                user_id="u1",
                source_type="epub",
                source_id=STALE_ID,
                anchor_kind="sentence",
                anchor_index=0,
            ),
            ContentProgressCursor(
                user_id="u1",
                source_type="epub",
                content_id=STALE_ID,
            ),
            ReadingSession(
                user_id="u1",
                source_type="epub",
                source_id=STALE_ID,
            ),
            SentenceLearningRecord(
                user_id="u1",
                source_type="epub",
                source_id=STALE_ID,
                sentence_index=0,
                sentence_text="Legacy sentence.",
                initial_response="unclear",
            ),
            StudyBasketState(
                user_id="u1",
                source_type="epub",
                content_id=STALE_ID,
            ),
            _event(STALE_ID, "legacy-event"),
            _event(ACTIVE_ID, "current-event"),
            ContentAnnotation(
                user_id="u1",
                source_type="epub",
                source_id=STALE_ID,
                annotation_type="highlight",
                page_index=0,
                text="Legacy annotation.",
                rects=[],
                color="yellow",
            ),
            ContentOcrJob(
                user_id="u1",
                source_type="epub",
                source_id=STALE_ID,
                target_scope="item",
                trigger="manual",
                status="queued",
            ),
            ContentOcrResultRecord(
                user_id="u1",
                source_type="epub",
                source_id=STALE_ID,
                target_kind="page",
                target_id="0",
                status="ready",
                schema_version="1",
                engine_signature="test",
                normalization_signature="test",
                result_json={},
                generated_at=now,
            ),
            VoiceSession(
                user_id="u1",
                source_type="epub",
                source_id=STALE_ID,
            ),
        ]
    )
    await db_session.flush()

    before = await audit_incompatible_epub_data(db_session)
    assert before.stale_row_count == 14
    assert before.dependent_rows_by_table == {
        "review_logs": 1,
        "content_review_signals": 1,
        "content_review_sessions": 1,
    }
    assert set(before.rows_by_table) == {target.name for target in CLEANUP_TARGETS}

    deleted = await remove_incompatible_epub_data(db_session)
    assert deleted.stale_row_count == 14

    after = await audit_incompatible_epub_data(db_session)
    assert after.stale_row_count == 0
    assert after.dependent_row_count == 0
    assert await db_session.scalar(select(func.count(ReviewLog.id))) == 0
    assert await db_session.scalar(select(func.count(ContentReviewSignal.id))) == 0
    assert await db_session.scalar(select(func.count(ContentReviewSession.id))) == 0

    remaining_vocab_ids = set(
        (await db_session.scalars(select(VocabLearningLog.source_id))).all()
    )
    remaining_review_ids = set(
        (await db_session.scalars(select(ReviewItem.source_id))).all()
    )
    remaining_event_ids = set(
        (await db_session.scalars(select(UserActionEvent.content_id))).all()
    )
    assert remaining_vocab_ids == {ACTIVE_ID}
    assert remaining_review_ids == {ACTIVE_ID, "podcast:1:0"}
    assert remaining_event_ids == {ACTIVE_ID}
