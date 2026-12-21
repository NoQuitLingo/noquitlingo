from __future__ import annotations

import asyncio
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from sqlalchemy import delete, func, select
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.models.learning.review_schemas import CreateReviewRequest
from app.models.learning.reading_target_review_orm import ReadingReviewTarget
from app.models.orm import LibraryEntry, ReviewSchedule, ReviewTransition, SourceItem
from app.services.learning.review_command_service import (
    complete_sentence_review_command,
    correct_sentence_review_command,
    create_sentence_review_item_command,
    enroll_sentence_review_item,
)
from app.services.learning.review_scheduling_service import ScheduleNotDueError
from tests.helpers.postgres import postgres_test_url
from tests.review_test_factory import readable_review_source, sentence_review_item


pytestmark = [pytest.mark.integration, pytest.mark.postgres]


def _rehearsal_database_url() -> str:
    value = postgres_test_url()
    url = make_url(value)
    if not url.drivername.startswith("postgresql"):
        raise RuntimeError("Sentence Review lock tests require PostgreSQL")
    if url.host not in {"127.0.0.1", "localhost"}:
        raise RuntimeError("Sentence Review lock tests require a loopback database")
    if "rehearsal" not in (url.database or ""):
        raise RuntimeError("Sentence Review lock tests require a rehearsal database")
    return value


@pytest.mark.asyncio
async def test_concurrent_answers_and_latest_correction_are_single_applied():
    engine = create_async_engine(_rehearsal_database_url())
    sessions = async_sessionmaker(engine, expire_on_commit=False, autoflush=False)
    user_id = f"sentence-review-pg-{uuid4()}"
    enrolled_at = datetime.now(UTC) - timedelta(hours=25)
    schedule_id: int | None = None

    try:
        async with sessions() as db:
            # Complete/correct operate on retained SentenceReviewItem schedules,
            # not on new, separately scheduled reading targets.
            item = sentence_review_item(
                user_id=user_id,
                source_id=f"rehearsal:{uuid4()}:0",
                sentence_index=0,
                sentence_text="PostgreSQL must serialize this review.",
                highlighted_items=["serialize"],
                difficulty_type="vocabulary",
                enrollment_reasons=["explicit_sentence"],
                enrolled_at=enrolled_at,
            )
            db.add(item)
            await db.commit()
            item_id = item.id
            schedule_id = item.schedule_id

        answered_at = datetime.now(UTC)

        async def answer_once() -> tuple[str, int | None]:
            async with sessions() as db:
                try:
                    result = await complete_sentence_review_command(
                        db=db,
                        user_id=user_id,
                        item_id=item_id,
                        action="remembered",
                        answered_at=answered_at,
                    )
                    return "accepted", result.transition.id
                except ScheduleNotDueError:
                    await db.rollback()
                    return "not_due", None

        outcomes = await asyncio.gather(answer_once(), answer_once())
        assert sorted(outcome for outcome, _transition_id in outcomes) == [
            "accepted",
            "not_due",
        ]
        transition_id = next(
            transition_id
            for outcome, transition_id in outcomes
            if outcome == "accepted"
        )
        assert transition_id is not None

        async with sessions() as db:
            transition_count = await db.scalar(
                select(func.count())
                .select_from(ReviewTransition)
                .where(ReviewTransition.schedule_id == schedule_id)
            )
            assert transition_count == 1

        corrected_at = answered_at + timedelta(seconds=5)
        async with sessions() as db:
            corrected = await correct_sentence_review_command(
                db=db,
                user_id=user_id,
                item_id=item_id,
                transition_id=transition_id,
                action="easy",
                corrected_at=corrected_at,
            )
            corrected_due_at = corrected.schedule.due_at

        async with sessions() as db:
            repeated = await correct_sentence_review_command(
                db=db,
                user_id=user_id,
                item_id=item_id,
                transition_id=transition_id,
                action="easy",
                corrected_at=corrected_at + timedelta(seconds=5),
            )
            assert repeated.transition.id == transition_id
            assert repeated.transition.corrected_at == corrected_at
            assert repeated.schedule.due_at == corrected_due_at
    finally:
        if schedule_id is not None:
            async with sessions() as db:
                await db.execute(
                    delete(ReviewSchedule).where(ReviewSchedule.id == schedule_id)
                )
                await db.commit()
        await engine.dispose()


@pytest.mark.asyncio
async def test_concurrent_sentence_evidence_preserves_distinct_lexical_schedules():
    engine = create_async_engine(_rehearsal_database_url())
    sessions = async_sessionmaker(engine, expire_on_commit=False, autoflush=False)
    user_id = f"sentence-evidence-pg-{uuid4()}"
    source_id = f"rehearsal:{uuid4()}:0"
    target_scope = (
        ReadingReviewTarget.user_id == user_id,
        ReadingReviewTarget.source_id == source_id,
    )
    try:
        async with sessions() as db:
            await readable_review_source(db, user_id=user_id, source_id=source_id)
            enrollment = await enroll_sentence_review_item(
                learning_language="en",
                db=db,
                user_id=user_id,
                source_id=source_id,
                sentence_index=0,
                sentence_text="Concurrent lookups must all be retained.",
                highlighted_items=["base"],
                difficulty_type="vocabulary",
                enrollment_reasons=["lookup"],
                enrolled_at=datetime.now(UTC),
            )
            await db.commit()
            original_schedule = enrollment.schedule.id

        async def add_evidence(word: str) -> None:
            async with sessions() as db:
                await create_sentence_review_item_command(
                    db=db,
                    user_id=user_id,
                    req=CreateReviewRequest(
                        learning_language="en",
                        source_id=source_id,
                        sentence_index=0,
                        sentence_text="Concurrent lookups must all be retained.",
                        highlighted_items=[word],
                        difficulty_type="vocabulary",
                        enrollment_reason="lookup",
                    ),
                    enrolled_at=datetime.now(UTC),
                )

        await asyncio.gather(
            add_evidence("alpha"), add_evidence("beta"), add_evidence("alpha")
        )

        async with sessions() as db:
            targets = (
                await db.scalars(select(ReadingReviewTarget).where(*target_scope))
            ).all()
            assert sorted((t.learning_language, t.lexical_key) for t in targets) == [
                ("en", "alpha"),
                ("en", "base"),
                ("en", "beta"),
            ]
            assert len({t.schedule_id for t in targets}) == 3
            assert (
                next(t.schedule_id for t in targets if t.lexical_key == "base")
                == original_schedule
            )
    finally:
        async with sessions() as db:
            await db.execute(
                delete(ReviewSchedule).where(
                    ReviewSchedule.id.in_(
                        select(ReadingReviewTarget.schedule_id).where(*target_scope)
                    )
                )
            )
            await db.execute(
                delete(LibraryEntry).where(LibraryEntry.user_id == user_id)
            )
            await db.execute(delete(SourceItem).where(SourceItem.item_id == source_id))
            await db.commit()
        await engine.dispose()
