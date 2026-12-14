"""Offline evidence contracts. Execution is deferred by the implementation handoff."""

from datetime import datetime, timedelta
from uuid import uuid4

import pytest
from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import event, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import utc_now
from app.models.core.local_command_orm import LocalCommandReceipt
from app.models.learning.local_learning_schemas import LocalLearningCommand
from app.models.learning.reading_target_review_orm import (
    ReadingReviewTarget,
    ReadingReviewTargetAttempt,
    ReadingReviewTargetHelp,
)
from app.models.orm import (
    ContentSource,
    SourceItem,
    SourceItemUnit,
    SentenceLearningRecord,
    SentenceReviewItem,
    ReviewSchedule,
    ReviewTransition,
    ReadingReviewEvidence,
    ReadingReviewItem,
    ReadingReviewSession,
    ReadingReviewSessionSignal,
    VocabLearningLog,
)
from app.services.learning.lexical_mastery_service import (
    is_lexical_item_mastered,
    set_lexical_mastery,
)
from app.services.learning import local_learning_service as learning
from app.services.learning import reading_review_service as reading
from app.services.learning import reading_target_review_service as reading_target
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
        protocol_version=snapshot.protocol_version,
        learning_language=snapshot.learning_language,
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
                "learning_language": "en",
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
                "learning_language": "en",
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
                "learning_language": "en",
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
        "learning_language": "en",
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
                "learning_language": "en",
                "item_type": "word",
                "word": "difficult",
                "source_type": "plain_text",
                "source_id": snapshot.target,
                "sentence_index": 1,
                "context_sentence": "A difficult sentence.",
            },
        },
    )
    result = await replay(db, request)
    assert result.protocol_version == 3
    assert result.learning_language == result.result["learning_language"] == "en"
    assert result.result["canonical_text"] == "difficult"
    assert result.result["item_type"] == "word"
    duplicate_owner = request.model_dump(mode="json")
    duplicate_owner["command"]["value"]["operation_id"] = str(uuid4())
    with pytest.raises(ValidationError):
        LocalLearningCommand.model_validate(duplicate_owner)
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
    enrolled = await sentence.enroll_sentence_review_item(
        db=db,
        learning_language="en",
        user_id="a",
        source_id="plain_text:text:0",
        sentence_index=1,
        sentence_text="A difficult sentence.",
        highlighted_items=[],
        difficulty_type="comprehension",
        enrollment_reasons=["explicit_sentence"],
        enrolled_at=utc_now() - timedelta(days=3),
    )
    (target,) = enrolled.targets
    target_id, schedule_id = target.id, target.schedule_id
    first_due = target.enrolled_at + timedelta(hours=24)
    await db.commit()
    snapshot = await learning.prepare_learning(
        db, user_id="a", domain="reading-target", target=target_id
    )
    assert snapshot.protocol_version == 3
    assert snapshot.learning_language == "en"
    assert snapshot.data["eligible"]
    assert snapshot.data["target"]["kind"] == "sentence"
    assert snapshot.data["cycle"] == 0
    assert snapshot.data["attempt"] is None
    schedule = await db.get(ReviewSchedule, schedule_id)
    assert schedule.last_review_at is None
    assert schedule.due_at == first_due
    assert (
        await learning.prepare_learning(
            db, user_id="a", domain="reading-target", target=target_id
        )
        == snapshot
    )
    assert await db.scalar(select(func.count()).select_from(ReviewTransition)) == 0
    attempt_id = str(uuid4())
    start = command(snapshot, {"type": "target.start", "attempt_id": attempt_id})
    started = await replay(db, start)
    assert started.result == {
        "attempt_id": attempt_id,
        "evidence_count": 0,
        "strongest_help": "none",
    }
    assert await replay(db, start) == started
    assert (
        await db.scalar(
            select(ReviewSchedule.due_at).where(ReviewSchedule.id == schedule_id)
        )
        == first_due
    )
    assert await db.scalar(select(func.count()).select_from(ReviewTransition)) == 0
    complete = command(
        snapshot,
        {"type": "target.complete", "attempt_id": attempt_id, "evidence_count": 0},
        after=start.operation_id,
    )
    first = await replay(db, complete)
    assert first.result["rating"] == "Good"
    assert await replay(db, complete) == first
    transition_id = first.result["transition_id"]
    transition = await db.get(ReviewTransition, transition_id)
    assert transition.scheduler_version == SCHEDULER_VERSION
    assert transition.rating_mapper_version == reading_target.RATING_MAPPER_VERSION
    # A new receipt may repeat completion, but cannot correct the accepted answer.
    repeat = command(
        snapshot, complete.command.model_dump(), after=complete.operation_id
    )
    second = await replay(db, repeat)
    assert second.result == first.result
    assert await replay(db, complete) == first
    with pytest.raises(HTTPException) as failure:
        await replay(
            db,
            command(
                snapshot,
                {
                    "type": "target.help",
                    "attempt_id": attempt_id,
                    "event_id": str(uuid4()),
                    "kind": "full_meaning",
                },
                after=repeat.operation_id,
            ),
        )
    assert failure.value.status_code == 409
    assert await db.scalar(select(func.count()).select_from(ReviewTransition)) == 1
    assert (await db.get(ReviewTransition, transition_id)).rating == "Good"
    assert await db.scalar(
        select(ReviewSchedule.due_at).where(ReviewSchedule.id == schedule_id)
    ) == datetime.fromisoformat(first.result["next_due_at"])

    # Conflict must concern an OPEN attempt, not the immutable-completion guard.
    await db.execute(
        update(ReviewSchedule)
        .where(ReviewSchedule.id == schedule_id)
        .values(due_at=utc_now() - timedelta(seconds=1))
    )
    await db.commit()
    next_snapshot = await learning.prepare_learning(
        db, user_id="a", domain="reading-target", target=target_id
    )
    assert next_snapshot.data["eligible"]
    assert next_snapshot.data["cycle"] == transition_id
    assert next_snapshot.data["attempt"] is None
    next_attempt_id = str(uuid4())
    next_start = command(
        next_snapshot, {"type": "target.start", "attempt_id": next_attempt_id}
    )
    await replay(db, next_start)
    assert (await db.get(ReadingReviewTargetAttempt, next_attempt_id)).status == "open"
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
                next_snapshot,
                {
                    "type": "target.complete",
                    "attempt_id": next_attempt_id,
                    "evidence_count": 0,
                },
                after=next_start.operation_id,
            ),
        )
    assert failure.value.status_code == 409
    assert (await db.get(ReadingReviewTargetAttempt, next_attempt_id)).status == "open"
    assert await db.scalar(select(func.count()).select_from(ReviewTransition)) == 1
    assert (
        await db.scalar(select(func.count()).select_from(ReadingReviewTargetAttempt))
        == 2
    )
    assert (
        await db.scalar(select(func.count()).select_from(ReadingReviewTargetHelp)) == 0
    )
    assert await db.scalar(select(func.count()).select_from(SentenceReviewItem)) == 0
    assert await db.scalar(select(func.count()).select_from(LocalCommandReceipt)) == 4


@pytest.mark.asyncio
async def test_reading_start_help_complete_replay_uses_one_attempt(db, monkeypatch):
    await source(db)
    target = await reading.record_ordinary_reading_query(
        db=db,
        learning_language="en",
        user_id="a",
        source_type="plain_text",
        unit_source_id="plain_text:text:0",
        sentence_index=1,
        sentence_text="A difficult sentence.",
        query="difficult",
        observed_at=utc_now() - timedelta(days=3),
        commit=False,
    )
    target_id, schedule_id = target.id, target.schedule_id
    first_due = target.enrolled_at + timedelta(hours=24)
    await db.commit()
    snapshot = await learning.prepare_learning(
        db, user_id="a", domain="reading-target", target=target_id
    )
    assert snapshot.protocol_version == 3
    assert snapshot.learning_language == "en"
    assert snapshot.data["eligible"]
    assert snapshot.data["target"]["kind"] == "word"
    assert snapshot.data["cycle"] == 0
    assert snapshot.data["attempt"] is None
    schedule = await db.get(ReviewSchedule, schedule_id)
    assert schedule.last_review_at is None
    assert schedule.due_at == first_due
    assert (
        await learning.prepare_learning(
            db, user_id="a", domain="reading-target", target=target_id
        )
        == snapshot
    )
    assert await db.scalar(select(func.count()).select_from(ReviewTransition)) == 0
    attempt_id = str(uuid4())
    start = command(snapshot, {"type": "target.start", "attempt_id": attempt_id})
    started = await replay(db, start)
    assert await replay(db, start) == started
    help_command = command(
        snapshot,
        {
            "type": "target.help",
            "attempt_id": attempt_id,
            "event_id": str(uuid4()),
            "kind": "full_meaning",
        },
        after=start.operation_id,
    )
    helped = await replay(db, help_command)
    assert helped.result == {
        "attempt_id": attempt_id,
        "evidence_count": 1,
        "strongest_help": "full_meaning",
    }
    assert await replay(db, help_command) == helped
    assert (
        await db.scalar(
            select(ReviewSchedule.due_at).where(ReviewSchedule.id == schedule_id)
        )
        == first_due
    )
    assert await db.scalar(select(func.count()).select_from(ReviewTransition)) == 0
    with pytest.raises(HTTPException) as failure:
        await replay(
            db,
            command(
                snapshot,
                {
                    "type": "target.complete",
                    "attempt_id": attempt_id,
                    "evidence_count": 0,
                },
                after=help_command.operation_id,
            ),
        )
    assert failure.value.status_code == 409
    assert await db.scalar(select(func.count()).select_from(ReviewTransition)) == 0
    complete = command(
        snapshot,
        {"type": "target.complete", "attempt_id": attempt_id, "evidence_count": 1},
        after=help_command.operation_id,
    )
    completed = await replay(db, complete)
    assert completed.result["rating"] == "Again"
    assert await replay(db, complete) == completed
    assert await db.scalar(select(func.count()).select_from(ReadingReviewTarget)) == 1
    assert (
        await db.scalar(select(func.count()).select_from(ReadingReviewTargetAttempt))
        == 1
    )
    assert (
        await db.scalar(select(func.count()).select_from(ReadingReviewTargetHelp)) == 1
    )
    for legacy_model in (
        SentenceReviewItem,
        ReadingReviewItem,
        ReadingReviewEvidence,
        ReadingReviewSession,
        ReadingReviewSessionSignal,
    ):
        assert await db.scalar(select(func.count()).select_from(legacy_model)) == 0
    assert await db.scalar(select(func.count()).select_from(ReviewTransition)) == 1
    assert await db.scalar(select(func.count()).select_from(LocalCommandReceipt)) == 3
    stored = await db.get(LocalCommandReceipt, ("a", str(complete.operation_id)))
    assert stored.result == completed.model_dump(mode="json")
    transition = await db.get(ReviewTransition, completed.result["transition_id"])
    schedule = await db.get(ReviewSchedule, schedule_id)
    assert transition.scheduler_version == SCHEDULER_VERSION
    assert transition.rating_mapper_version == reading_target.RATING_MAPPER_VERSION
    assert schedule.last_review_at == transition.answered_at
    assert schedule.due_at == datetime.fromisoformat(completed.result["next_due_at"])
    assert schedule.due_at > transition.answered_at

    # A status change while source locks are acquired must be caught by the
    # locked target read, not just the initial metadata probe.
    original_source = reading_target._source

    async def change_material_during_prepare(*args):
        result = await original_source(*args)
        await db.execute(
            update(ReadingReviewTarget)
            .where(ReadingReviewTarget.id == target_id)
            .values(material_status="unresolved")
        )
        return result

    with monkeypatch.context() as patch:
        patch.setattr(reading_target, "_source", change_material_during_prepare)
        with pytest.raises(HTTPException) as failure:
            await reading_target.prepare_target(db, user_id="a", target_id=target_id)
        assert failure.value.status_code == 409
    await db.rollback()
    await db.execute(
        update(ReadingReviewTarget)
        .where(ReadingReviewTarget.id == target_id)
        .values(material_status="unresolved")
    )
    await db.commit()
    retained_target = dict(
        (
            await db.execute(
                select(ReadingReviewTarget.__table__).where(
                    ReadingReviewTarget.id == target_id
                )
            )
        )
        .mappings()
        .one()
    )
    retained_schedule = dict(
        (
            await db.execute(
                select(ReviewSchedule.__table__).where(ReviewSchedule.id == schedule_id)
            )
        )
        .mappings()
        .one()
    )
    identity = await set_lexical_mastery(
        db=db,
        user_id="a",
        learning_language="en",
        item_type="word",
        text="difficult",
        mastered=True,
        invalidate=False,
    )
    assert await is_lexical_item_mastered(db, "a", identity)

    async def reject_source_lookup(*args):
        raise AssertionError("Historical target coordinates must not resolve a source")

    with monkeypatch.context() as patch:
        patch.setattr(reading_target, "_source", reject_source_lookup)
        with pytest.raises(HTTPException) as failure:
            await reading_target.prepare_target(db, user_id="a", target_id=target_id)
        assert failure.value.status_code == 409
        assert await replay(db, complete) == completed  # Stored receipt, no new write.
        for value in (
            {"type": "target.start", "attempt_id": str(uuid4())},
            {
                "type": "target.help",
                "attempt_id": attempt_id,
                "event_id": str(uuid4()),
                "kind": "hint",
            },
            complete.command.model_dump(),
        ):
            request = command(snapshot, value, after=complete.operation_id)
            with pytest.raises(HTTPException) as failure:
                await replay(db, request)
            assert failure.value.status_code == 409
            # The domain write owner also refuses a stale/malicious snapshot.
            with pytest.raises(HTTPException) as failure:
                await reading_target.apply_target(
                    db, user_id="a", request=request, snapshot=snapshot
                )
            assert failure.value.status_code == 409
        assert (
            await db.scalar(select(func.count()).select_from(LocalCommandReceipt)) == 3
        )

        # An ordinary query still records its current context, without resolving,
        # replacing or pausing the historical target at the same identity.
        study_snapshot = await learning.prepare_learning(
            db, user_id="a", domain="study", target="plain_text:text:0"
        )
        lookup = command(
            study_snapshot,
            {
                "type": "reading.lookup",
                "value": {
                    "learning_language": "en",
                    "item_type": "word",
                    "word": "difficult",
                    "source_type": "plain_text",
                    "source_id": "plain_text:text:0",
                    "sentence_index": 1,
                    "context_sentence": "A different difficult sentence.",
                },
            },
        )
        await replay(db, lookup)
    assert await db.scalar(select(func.count()).select_from(VocabLearningLog)) == 1
    assert (
        dict(
            (
                await db.execute(
                    select(ReadingReviewTarget.__table__).where(
                        ReadingReviewTarget.id == target_id
                    )
                )
            )
            .mappings()
            .one()
        )
        == retained_target
    )
    assert (
        dict(
            (
                await db.execute(
                    select(ReviewSchedule.__table__).where(
                        ReviewSchedule.id == schedule_id
                    )
                )
            )
            .mappings()
            .one()
        )
        == retained_schedule
    )
    assert await db.scalar(select(func.count()).select_from(ReviewTransition)) == 1
    assert (
        await db.scalar(select(func.count()).select_from(ReadingReviewTargetAttempt))
        == 1
    )
    assert (
        await db.scalar(select(func.count()).select_from(ReadingReviewTargetHelp)) == 1
    )

    # The other approved schedule state is equally immutable: an effective query
    # cannot reactivate an unresolved paused target after Keep Learning.
    await db.execute(
        update(ReviewSchedule)
        .where(ReviewSchedule.id == schedule_id)
        .values(status="paused")
    )
    await set_lexical_mastery(
        db=db,
        user_id="a",
        learning_language="en",
        item_type="word",
        text="difficult",
        mastered=False,
        invalidate=False,
    )
    paused_schedule = dict(
        (
            await db.execute(
                select(ReviewSchedule.__table__).where(ReviewSchedule.id == schedule_id)
            )
        )
        .mappings()
        .one()
    )
    unchanged = await reading.record_ordinary_reading_query(
        db=db,
        learning_language="en",
        user_id="a",
        source_type="plain_text",
        unit_source_id="plain_text:text:0",
        sentence_index=1,
        sentence_text="New difficult context.",
        query="difficult",
    )
    assert unchanged.id == target_id
    assert unchanged.sentence_text == "A difficult sentence."
    assert unchanged.material_status == "unresolved"
    assert (
        dict(
            (
                await db.execute(
                    select(ReviewSchedule.__table__).where(
                        ReviewSchedule.id == schedule_id
                    )
                )
            )
            .mappings()
            .one()
        )
        == paused_schedule
    )
    assert await db.scalar(select(func.count()).select_from(ReadingReviewTarget)) == 1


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
                "learning_language": "en",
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
        {"learning_language": "und"},
        {"content_revision": ""},
        {"domain": "reading"},
        {"command": {"type": "sentence.answer", "action": "easy", "rating": "Easy"}},
        {"command": {"type": "sentence.correct", "action": "forgot"}},
        {"basis": "after:" + "-" * 36},
    ],
)
def test_wire_rejects_unsupported_or_incomplete_evidence(patch):
    payload = {
        "protocol_version": 3,
        "learning_language": "en",
        "operation_id": str(uuid4()),
        "domain": "podcast",
        "target": "1",
        "content_revision": "revision-1",
        "basis": "sha256:" + "a" * 64,
        "command": {"type": "podcast.start"},
    }
    LocalLearningCommand.model_validate(payload)
    with pytest.raises(ValidationError):
        LocalLearningCommand.model_validate({**payload, **patch})
