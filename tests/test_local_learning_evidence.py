"""Offline evidence contracts. Execution is deferred by the implementation handoff."""

from datetime import timedelta
from uuid import uuid4

import pytest
from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import event, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import utc_now
from app.models.core.local_command_orm import LocalCommandReceipt
from app.models.learning.local_learning_schemas import LocalLearningCommand
from app.models.orm import (
    ContentSource,
    SourceItem,
    SourceItemUnit,
    SentenceLearningRecord,
    ReviewSchedule,
    ReviewTransition,
    ReadingReviewEvidence,
    ReadingReviewSession,
    ReadingReviewSessionSignal,
)
from app.services.learning import local_learning_service as learning
from app.services.learning import reading_review_service as reading
from app.services.learning import review_command_service as sentence
from app.services.learning.review_scheduling_service import SCHEDULER_VERSION


@pytest.fixture
async def db(db_session):
    # Service-level rollback (including an exact receipt retry) must only undo
    # that request, not the seeds and earlier commits in the outer test fixture.
    async with AsyncSession(
        bind=await db_session.connection(),
        expire_on_commit=False,
        autoflush=False,
        join_transaction_mode="create_savepoint",
    ) as session:
        yield session


async def source(db):
    row = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Reading",
        status="active",
    )
    db.add(row)
    await db.flush()
    item = SourceItem(
        source_db_id=row.id,
        item_id="text",
        title="Text",
        item_type="book",
        status="active",
        checksum="revision-1",
        detail_json={"source_format": "plain_text", "owner_user_id": "a"},
    )
    db.add(item)
    await db.flush()
    item_id = item.id
    db.add(
        SourceItemUnit(
            source_item_id=item_id,
            source_id="plain_text:text:0",
            source_type="plain_text",
            unit_index=0,
            title="Text",
            progress_unit="sentence",
            progress_total=3,
            status="active",
            indexed_generation=1,
        )
    )
    await db.commit()
    return item_id


def command(snapshot, value, *, after=None, operation_id=None):
    return LocalLearningCommand(
        protocol_version=1,
        operation_id=operation_id or uuid4(),
        domain=snapshot.domain,
        target=snapshot.target,
        content_revision=snapshot.content_revision,
        basis=f"after:{after}" if after else snapshot.basis,
        command=value,
    )


async def replay(db, request):
    return await learning.replay_learning(db, user_id="a", request=request)


@pytest.mark.asyncio
async def test_study_preparation_reads_metadata_without_source_bodies(db, db_engine):
    await source(db)
    selected_columns = set()

    def observe_columns(_conn, cursor, _statement, _parameters, _context, _many):
        selected_columns.update(column[0] for column in cursor.description or ())

    event.listen(db_engine.sync_engine, "after_cursor_execute", observe_columns)
    try:
        snapshot = await learning.prepare_learning(
            db, user_id="a", domain="study", target="plain_text:text:0"
        )
    finally:
        event.remove(db_engine.sync_engine, "after_cursor_execute", observe_columns)
    assert snapshot.content_revision == "revision-1"
    assert snapshot.data["sentence_total"] == 3
    assert {"detail_json", "detail_json_1", "resources_json"}.isdisjoint(
        selected_columns
    )


@pytest.mark.asyncio
async def test_study_retry_and_changed_content_preserve_exact_receipt(db):
    item_id = await source(db)
    snapshot = await learning.prepare_learning(
        db, user_id="a", domain="study", target="plain_text:text:0"
    )
    request = command(
        snapshot,
        {
            "type": "study.record",
            "value": {
                "source_id": snapshot.target,
                "source_type": "plain_text",
                "sentence_index": 1,
                "sentence_text": "A difficult sentence.",
                "initial_response": "clear",
            },
        },
    )
    first = await replay(db, request)
    assert await replay(db, request) == first
    assert (
        await db.scalar(select(func.count()).select_from(SentenceLearningRecord)) == 1
    )
    await db.execute(
        update(SourceItem).where(SourceItem.id == item_id).values(checksum="revision-2")
    )
    await db.commit()
    assert await replay(db, request) == first
    with pytest.raises(HTTPException) as failure:
        await replay(
            db,
            command(snapshot, request.command.model_dump(), after=request.operation_id),
        )
    assert failure.value.status_code == 409
    assert (
        await db.scalar(select(func.count()).select_from(SentenceLearningRecord)) == 1
    )
    assert await db.scalar(select(func.count()).select_from(LocalCommandReceipt)) == 1


@pytest.mark.asyncio
async def test_repeated_study_uses_latest_response_and_retains_historical_lookups(db):
    await source(db)
    snapshot = await learning.prepare_learning(
        db, user_id="a", domain="study", target="plain_text:text:0"
    )
    first = command(
        snapshot,
        {
            "type": "study.record",
            "value": {
                "source_id": snapshot.target,
                "source_type": "plain_text",
                "sentence_index": 1,
                "sentence_text": "A difficult sentence.",
                "initial_response": "unclear",
                "unclear_choice": "meaning",
                "word_clicks": ["difficult"],
                "interaction_events": [{"action": "simplify_stage", "stage": 2}],
            },
        },
    )
    await replay(db, first)
    second = command(
        snapshot,
        {
            "type": "study.record",
            "value": {
                "source_id": snapshot.target,
                "source_type": "plain_text",
                "sentence_index": 1,
                "sentence_text": "A difficult sentence.",
                "initial_response": "clear",
                "phrase_clicks": ["difficult sentence"],
            },
        },
        after=first.operation_id,
    )
    saved = await replay(db, second)
    assert saved.result["progress"] == {
        "source_id": snapshot.target,
        "studied_count": 1,
        "clear_count": 1,
        "unclear_count": 0,
        "current_index": 2,
    }
    assert saved.result["highlights"]["unclear_sentences"] == []
    assert saved.result["highlights"]["word_clicks"] == ["difficult"]
    assert saved.result["highlights"]["phrase_clicks"] == ["difficult sentence"]
    assert await replay(db, second) == saved
    assert (
        await db.scalar(select(func.count()).select_from(SentenceLearningRecord)) == 2
    )
    from app.api.routers.learning.sentence_study import (
        get_study_progress,
        get_study_highlights,
    )

    progress = await get_study_progress(snapshot.target, user_id="a", db=db)
    highlights = await get_study_highlights(
        snapshot.target, total_sentences=3, user_id="a", db=db
    )
    assert progress.model_dump() == saved.result["progress"]
    assert highlights.studied_count == 1 and not highlights.is_complete
    assert highlights.unclear_sentences == []
    from app.services.content.core.content_bundle_overlay_service import (
        study_overlay_statements,
        project_study_overlay,
    )

    rows = [
        (await db.execute(statement)).all()
        for statement in study_overlay_statements(
            "a", snapshot.target, {snapshot.target}
        )
    ]
    overlay = project_study_overlay(*rows)
    assert overlay["unclear_sentences"] == []
    assert set(overlay["study_highlights"]) == {"difficult", "difficult sentence"}
    from app.services.learning.sentence_study_projection import (
        latest_study_observation_clause,
    )

    latest_count = await db.scalar(
        select(func.count(SentenceLearningRecord.id)).where(
            SentenceLearningRecord.source_id == snapshot.target,
            latest_study_observation_clause(),
        )
    )
    assert latest_count == 1


@pytest.mark.asyncio
async def test_identity_payload_and_account_cannot_be_rebound(db):
    await source(db)
    snapshot = await learning.prepare_learning(
        db, user_id="a", domain="study", target="plain_text:text:0"
    )
    request = command(
        snapshot,
        {
            "type": "reading.lookup",
            "value": {
                "word": "difficult",
                "source_type": "plain_text",
                "source_id": snapshot.target,
                "sentence_index": 1,
                "context_sentence": "A difficult sentence.",
            },
        },
    )
    await replay(db, request)
    changed = request.model_copy(update={"content_revision": "different"})
    with pytest.raises(HTTPException) as failure:
        await replay(db, changed)
    assert failure.value.status_code == 409
    with pytest.raises(HTTPException) as failure:
        await learning.replay_learning(db, user_id="b", request=request)
    assert failure.value.status_code == 404
    assert await db.scalar(select(func.count()).select_from(LocalCommandReceipt)) == 1


@pytest.mark.asyncio
async def test_sentence_answer_chain_and_cross_device_schedule_conflict(db):
    await source(db)
    item = await sentence.enroll_sentence_review_item(
        db=db,
        user_id="a",
        source_id="plain_text:text:0",
        sentence_index=1,
        sentence_text="A difficult sentence.",
        highlighted_items=["difficult"],
        difficulty_type="vocabulary",
        enrollment_reasons=["lookup"],
        enrolled_at=utc_now() - timedelta(days=3),
    )
    item_id, schedule_id = item.id, item.schedule_id
    first_due = item.enrolled_at + timedelta(hours=24)
    await db.commit()
    snapshot = await learning.prepare_learning(
        db, user_id="a", domain="sentence", target=str(item_id)
    )
    assert snapshot.data["eligible"]
    assert snapshot.data["item"]["is_first_review"]
    assert snapshot.data["item"]["due_at"] == first_due.isoformat()
    assert (
        await learning.prepare_learning(
            db, user_id="a", domain="sentence", target=str(item_id)
        )
        == snapshot
    )
    assert await db.scalar(select(func.count()).select_from(ReviewTransition)) == 0
    answer = command(snapshot, {"type": "sentence.answer", "action": "easy"})
    first = await replay(db, answer)
    assert first.result["rating"] == "Easy"
    assert await replay(db, answer) == first
    transition = await db.get(ReviewTransition, first.result["transition_id"])
    assert transition.scheduler_version == SCHEDULER_VERSION
    assert transition.rating_mapper_version == sentence.SENTENCE_RATING_MAPPER_VERSION
    correction = command(
        snapshot,
        {
            "type": "sentence.correct",
            "action": "remembered",
            "answer": str(answer.operation_id),
        },
        after=answer.operation_id,
    )
    second = await replay(db, correction)
    assert second.result["transition_id"] == first.result["transition_id"]
    assert await replay(db, answer) == first
    assert await db.scalar(select(func.count()).select_from(ReviewTransition)) == 1
    # An unrelated device/mastery mutation invalidates even an exact predecessor chain.
    await db.execute(
        update(ReviewSchedule)
        .where(ReviewSchedule.id == schedule_id)
        .values(status="paused")
    )
    await db.commit()
    with pytest.raises(HTTPException) as failure:
        await replay(
            db,
            command(
                snapshot,
                {
                    "type": "sentence.correct",
                    "action": "forgot",
                    "answer": str(answer.operation_id),
                },
                after=correction.operation_id,
            ),
        )
    assert failure.value.status_code == 409
    assert await db.scalar(select(func.count()).select_from(ReviewTransition)) == 1


@pytest.mark.asyncio
async def test_reading_start_signal_complete_replay_uses_one_session(db):
    await source(db)
    enrolled = await reading.record_ordinary_reading_query(
        db=db,
        user_id="a",
        source_type="plain_text",
        unit_source_id="plain_text:text:0",
        sentence_index=1,
        sentence_text="A difficult sentence.",
        query="difficult",
        observed_at=utc_now() - timedelta(days=3),
        commit=False,
    )
    item_id, schedule_id = enrolled.item.id, enrolled.schedule.id
    first_due = enrolled.item.enrolled_at + timedelta(hours=24)
    await db.commit()
    snapshot = await learning.prepare_learning(
        db, user_id="a", domain="reading", target=str(item_id)
    )
    assert snapshot.data["eligible"]
    assert snapshot.data["session_id"] is None
    assert snapshot.data["item"]["last_review_at"] is None
    assert snapshot.data["item"]["due_at"] == first_due.isoformat()
    assert (
        await learning.prepare_learning(
            db, user_id="a", domain="reading", target=str(item_id)
        )
        == snapshot
    )
    assert await db.scalar(select(func.count()).select_from(ReviewTransition)) == 0
    start = command(snapshot, {"type": "reading.start"})
    started = await replay(db, start)
    assert await replay(db, start) == started
    signal = command(
        snapshot,
        {
            "type": "reading.signal",
            "session": str(start.operation_id),
            "value": {
                "unit_source_id": "plain_text:text:0",
                "sentence_index": 1,
                "sentence_text": "A difficult sentence.",
                "query": "difficult",
            },
        },
        after=start.operation_id,
    )
    signaled = await replay(db, signal)
    assert await replay(db, signal) == signaled
    assert (
        await db.scalar(
            select(ReviewSchedule.due_at).where(ReviewSchedule.id == schedule_id)
        )
        == first_due
    )
    assert await db.scalar(select(func.count()).select_from(ReviewTransition)) == 0
    complete = command(
        snapshot,
        {"type": "reading.complete", "session": str(start.operation_id)},
        after=signal.operation_id,
    )
    completed = await replay(db, complete)
    assert completed.result["rating"] == "Hard"
    assert await replay(db, complete) == completed
    assert await db.scalar(select(func.count()).select_from(ReadingReviewSession)) == 1
    assert await db.scalar(select(func.count()).select_from(ReadingReviewEvidence)) == 1
    assert (
        await db.scalar(select(func.count()).select_from(ReadingReviewSessionSignal))
        == 1
    )
    assert await db.scalar(select(func.count()).select_from(ReviewTransition)) == 1
    assert await db.scalar(select(func.count()).select_from(LocalCommandReceipt)) == 3
    stored = await db.get(LocalCommandReceipt, ("a", str(complete.operation_id)))
    assert stored.result == completed.model_dump(mode="json")
    transition = await db.get(ReviewTransition, completed.result["transition_id"])
    schedule = await db.get(ReviewSchedule, schedule_id)
    assert transition.scheduler_version == SCHEDULER_VERSION
    assert transition.rating_mapper_version == reading.READING_RATING_MAPPER_VERSION
    assert schedule.last_review_at == transition.answered_at
    assert schedule.due_at.isoformat() == completed.result["next_due_at"]
    assert schedule.due_at > transition.answered_at


@pytest.mark.asyncio
async def test_effect_and_receipt_roll_back_together(db, monkeypatch):
    item_id = await source(db)
    snapshot = await learning.prepare_learning(
        db, user_id="a", domain="study", target="plain_text:text:0"
    )

    async def fail(*args, **kwargs):
        raise RuntimeError("injected failure")

    request = command(
        snapshot,
        {
            "type": "study.record",
            "value": {
                "source_id": snapshot.target,
                "source_type": "plain_text",
                "sentence_index": 0,
                "sentence_text": "First sentence.",
                "initial_response": "clear",
            },
        },
    )
    with monkeypatch.context() as patch:
        patch.setattr(learning, "record_desktop_local_mutation_if_enabled", fail)
        with pytest.raises(RuntimeError):
            await replay(db, request)
        assert await db.get(SourceItem, item_id) is not None
        assert (
            await db.scalar(
                select(SourceItemUnit).where(
                    SourceItemUnit.source_item_id == item_id,
                    SourceItemUnit.source_id == snapshot.target,
                )
            )
            is not None
        )
        assert (
            await db.scalar(select(func.count()).select_from(SentenceLearningRecord))
            == 0
        )
        assert (
            await db.scalar(select(func.count()).select_from(LocalCommandReceipt)) == 0
        )

    saved = await replay(db, request)
    assert await replay(db, request) == saved
    assert (
        await db.scalar(select(func.count()).select_from(SentenceLearningRecord)) == 1
    )
    assert await db.scalar(select(func.count()).select_from(LocalCommandReceipt)) == 1


@pytest.mark.parametrize(
    "patch",
    [
        {"protocol_version": 2},
        {"content_revision": ""},
        {"domain": "reading"},
        {"command": {"type": "sentence.answer", "action": "easy", "rating": "Easy"}},
        {"command": {"type": "sentence.correct", "action": "forgot"}},
        {"basis": "after:" + "-" * 36},
    ],
)
def test_wire_rejects_unsupported_or_incomplete_evidence(patch):
    payload = {
        "protocol_version": 1,
        "operation_id": str(uuid4()),
        "domain": "sentence",
        "target": "1",
        "content_revision": "revision-1",
        "basis": "sha256:" + "a" * 64,
        "command": {"type": "sentence.answer", "action": "easy"},
    }
    with pytest.raises(ValidationError):
        LocalLearningCommand.model_validate({**payload, **patch})
