"""Retained Clip evidence contracts; execution remains deferred by the user."""

from datetime import datetime, timedelta

import pytest
from fastapi import HTTPException
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.core.datetime_utils import ensure_utc_datetime, utc_now
from app.models.core.local_command_orm import LocalCommandReceipt
from app.models.core.local_sync_orm import DesktopLocalMutation
from app.models.learning.podcast_review_orm import (
    PodcastReviewAnswer,
    PodcastReviewClip,
    PodcastReviewItem,
    PodcastReviewSession,
    PodcastReviewSessionItem,
)
from app.models.learning.review_scheduling_orm import ReviewSchedule, ReviewTransition
from app.services.learning import podcast_clip_local_service as local
from app.services.learning import podcast_review_service as owner
from app.services.learning.review_scheduling_service import SCHEDULER_VERSION
from tests.helpers.podcast_clip_local import (
    answer_request,
    clips,
    command,
    start_request,
)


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


@pytest.fixture
def local_outbox(monkeypatch, tmp_path):
    monkeypatch.setattr(
        settings, "LUMORALINGO_LOCAL_DATABASE_PATH", str(tmp_path / "local.sqlite")
    )


async def due_selection(db):
    """Enroll through the real answer owner, then make its one schedule due."""
    await clips(db)
    prepared = await local.prepare_clips(db, user_id="a", queue_kind="new")
    start = start_request(prepared, [prepared.items[0]])
    await local.replay_clip(db, user_id="a", request=start)
    enrolled = await local.replay_clip(db, user_id="a", request=answer_request(start))
    item = await db.get(PodcastReviewItem, enrolled.result["review_item_id"])
    schedule_id = item.schedule_id
    await db.execute(
        update(ReviewSchedule)
        .where(ReviewSchedule.id == schedule_id)
        .values(due_at=utc_now() - timedelta(days=1))
    )
    await db.commit()
    due = await local.prepare_clips(db, user_id="a", queue_kind="due")
    assert [item.clip_id for item in due.items] == [start.command.selection[0].clip_id]
    return due, enrolled, schedule_id


@pytest.mark.asyncio
async def test_prepare_is_read_only_and_start_preserves_exact_offline_selection(db):
    ids = await clips(db)
    prepared = await local.prepare_clips(db, user_id="a", queue_kind="new")
    assert prepared.inventory.new_count == 2
    for model in (PodcastReviewSession, LocalCommandReceipt, ReviewSchedule):
        assert await db.scalar(select(func.count()).select_from(model)) == 0

    request = start_request(prepared, [prepared.items[1]])
    first = await local.replay_clip(db, user_id="a", request=request)
    session = await owner.get_session(
        db, user_id="a", session_id=first.result["session_id"]
    )
    assert [item.clip_id for item in session.items] == [ids[1]]
    assert await local.replay_clip(db, user_id="a", request=request) == first
    assert await db.scalar(select(func.count()).select_from(PodcastReviewSession)) == 1
    assert await db.scalar(select(func.count()).select_from(LocalCommandReceipt)) == 1


@pytest.mark.asyncio
async def test_answer_retry_is_exact_and_content_conflict_keeps_other_evidence(db):
    ids = await clips(db)
    prepared = await local.prepare_clips(db, user_id="a", queue_kind="new")
    start = start_request(prepared)
    await local.replay_clip(db, user_id="a", request=start)
    answer = answer_request(start, assistance={"transcript": True})
    saved = await local.replay_clip(db, user_id="a", request=answer)
    assert saved.result["rating"] == "Hard"
    assert await local.replay_clip(db, user_id="a", request=answer) == saved
    assert await db.scalar(select(func.count()).select_from(ReviewTransition)) == 1
    await db.execute(
        update(PodcastReviewClip)
        .where(PodcastReviewClip.id == ids[1])
        .values(transcript="Changed.")
    )
    await db.commit()
    conflict = answer_request(start, index=1, outcome="still_unclear")
    with pytest.raises(HTTPException) as failure:
        await local.replay_clip(db, user_id="a", request=conflict)
    assert failure.value.status_code == 409
    assert failure.value.detail == "podcast_clip_evidence_conflict"
    assert await db.scalar(select(func.count()).select_from(PodcastReviewAnswer)) == 1
    assert await db.get(LocalCommandReceipt, ("a", str(conflict.operation_id))) is None
    assert await local.replay_clip(db, user_id="a", request=answer) == saved


@pytest.mark.asyncio
async def test_new_selection_conflicts_with_another_device_session(db):
    await clips(db)
    prepared = await local.prepare_clips(db, user_id="a", queue_kind="new")
    await owner.start_session(db, user_id="a", queue_kind="new", limit=1)
    await db.commit()
    with pytest.raises(HTTPException) as failure:
        await local.replay_clip(db, user_id="a", request=start_request(prepared))
    assert failure.value.status_code == 409
    assert await db.scalar(select(func.count()).select_from(PodcastReviewSession)) == 1
    assert await db.scalar(select(func.count()).select_from(LocalCommandReceipt)) == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("selection_kind", ["reversed", "partial"])
async def test_resume_requires_every_pending_clip_in_original_order(db, selection_kind):
    ids = await clips(db)
    session = await owner.start_session(db, user_id="a", queue_kind="new", limit=2)
    session_id = session.id
    await db.commit()
    prepared = await local.prepare_clips(db, user_id="a", queue_kind="new")
    assert prepared.session_id == session_id
    invalid = (
        list(reversed(prepared.items))
        if selection_kind == "reversed"
        else prepared.items[:1]
    )
    with pytest.raises(owner.PodcastReviewConflictError):
        await local.replay_clip(
            db, user_id="a", request=start_request(prepared, invalid)
        )
    assert await db.scalar(select(func.count()).select_from(LocalCommandReceipt)) == 0
    resumed = await local.replay_clip(db, user_id="a", request=start_request(prepared))
    assert resumed.result["session_id"] == session_id
    assert [item["clip_id"] for item in resumed.result["selection"]] == ids
    assert await db.scalar(select(func.count()).select_from(PodcastReviewSession)) == 1


@pytest.mark.asyncio
async def test_resume_projects_only_the_remaining_pending_selection(db):
    ids = await clips(db)
    session = await owner.start_session(db, user_id="a", queue_kind="new", limit=2)
    session_id = session.id
    await owner.answer_session_item(
        db,
        user_id="a",
        session_id=session_id,
        session_item_id=session.items[0].id,
        outcome="understood",
        assistance={},
    )
    await db.commit()
    prepared = await local.prepare_clips(db, user_id="a", queue_kind="new")
    assert prepared.session_id == session_id
    assert [item.clip_id for item in prepared.items] == [ids[1]]
    start = start_request(prepared)
    resumed = await local.replay_clip(db, user_id="a", request=start)
    assert [item["clip_id"] for item in resumed.result["selection"]] == [ids[1]]
    await local.replay_clip(db, user_id="a", request=answer_request(start))
    completed = await owner.get_session(db, user_id="a", session_id=session_id)
    assert completed.status == "completed"
    assert [item.status for item in completed.items] == ["answered", "answered"]
    assert await db.scalar(select(func.count()).select_from(ReviewTransition)) == 2


@pytest.mark.asyncio
async def test_start_receipt_cannot_be_reused_for_a_different_selection(db):
    await clips(db)
    prepared = await local.prepare_clips(db, user_id="a", queue_kind="new")
    request = start_request(prepared, [prepared.items[0]])
    saved = await local.replay_clip(db, user_id="a", request=request)
    changed = start_request(prepared, [prepared.items[1]]).model_copy(
        update={"operation_id": request.operation_id}
    )
    with pytest.raises(HTTPException) as failure:
        await local.replay_clip(db, user_id="a", request=changed)
    assert failure.value.status_code == 409
    assert failure.value.detail == "local_command_identity_conflict"
    assert await db.scalar(select(func.count()).select_from(PodcastReviewSession)) == 1
    assert await local.replay_clip(db, user_id="a", request=request) == saved


@pytest.mark.asyncio
async def test_answer_uuid_cannot_change_its_outcome_or_assistance(db):
    await clips(db)
    prepared = await local.prepare_clips(db, user_id="a", queue_kind="new")
    start = start_request(prepared, [prepared.items[0]])
    await local.replay_clip(db, user_id="a", request=start)
    answer = answer_request(start)
    saved = await local.replay_clip(db, user_id="a", request=answer)
    for changed_answer in (
        answer_request(start, outcome="still_unclear"),
        answer_request(start, assistance={"transcript": True}),
    ):
        changed = changed_answer.model_copy(
            update={"operation_id": answer.operation_id}
        )
        with pytest.raises(HTTPException) as failure:
            await local.replay_clip(db, user_id="a", request=changed)
        assert failure.value.status_code == 409
        assert failure.value.detail == "local_command_identity_conflict"
    assert await local.replay_clip(db, user_id="a", request=answer) == saved
    assert await db.scalar(select(func.count()).select_from(ReviewTransition)) == 1
    assert await db.scalar(select(func.count()).select_from(PodcastReviewAnswer)) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("outcome", "assistance", "rating"),
    [
        ("understood", {}, "Good"),
        ("understood", {"transcript": True}, "Hard"),
        ("still_unclear", {}, "Again"),
    ],
)
async def test_due_answer_preserves_fsrs_and_exact_retry(
    db, outcome, assistance, rating
):
    due, enrolled, schedule_id = await due_selection(db)
    start = start_request(due)
    started = await local.replay_clip(db, user_id="a", request=start)
    answer = answer_request(start, outcome=outcome, assistance=assistance)
    saved = await local.replay_clip(db, user_id="a", request=answer)
    assert saved.result["rating"] == rating
    assert saved.result["review_item_id"] == enrolled.result["review_item_id"]
    assert saved.result["transition_id"] != enrolled.result["transition_id"]
    transition = await db.get(ReviewTransition, saved.result["transition_id"])
    assert transition.schedule_id == schedule_id
    assert transition.rating_mapper_version == owner.RATING_MAPPER_VERSION
    assert transition.scheduler_version == SCHEDULER_VERSION
    assert transition.rating == rating
    schedule = await db.get(ReviewSchedule, schedule_id)
    assert ensure_utc_datetime(schedule.due_at) == datetime.fromisoformat(
        saved.result["next_due_at"]
    )
    assert ensure_utc_datetime(schedule.last_review_at) == datetime.fromisoformat(
        saved.result["answered_at"]
    )
    assert schedule.fsrs_stability is not None
    assert schedule.fsrs_difficulty is not None
    completed = await owner.get_session(
        db, user_id="a", session_id=started.result["session_id"]
    )
    assert completed.status == "completed"
    assert await local.replay_clip(db, user_id="a", request=answer) == saved
    # The first (new) and subsequent (due) answers share one Item and Schedule.
    assert await db.scalar(select(func.count()).select_from(PodcastReviewItem)) == 1
    assert await db.scalar(select(func.count()).select_from(ReviewSchedule)) == 1
    assert await db.scalar(select(func.count()).select_from(ReviewTransition)) == 2
    assert await db.scalar(select(func.count()).select_from(PodcastReviewAnswer)) == 2


@pytest.mark.asyncio
async def test_due_answer_rejects_a_changed_schedule_without_an_effect(db):
    due, _, schedule_id = await due_selection(db)
    start = start_request(due)
    await local.replay_clip(db, user_id="a", request=start)
    answer = answer_request(start, outcome="still_unclear")
    changed_due = utc_now() + timedelta(days=1)
    await db.execute(
        update(ReviewSchedule)
        .where(ReviewSchedule.id == schedule_id)
        .values(due_at=changed_due)
    )
    await db.commit()
    with pytest.raises(HTTPException) as failure:
        await local.replay_clip(db, user_id="a", request=answer)
    assert failure.value.status_code == 409
    assert await db.scalar(select(func.count()).select_from(ReviewTransition)) == 1
    assert await db.scalar(select(func.count()).select_from(PodcastReviewAnswer)) == 1
    assert await db.get(LocalCommandReceipt, ("a", str(answer.operation_id))) is None
    schedule = await db.get(ReviewSchedule, schedule_id)
    assert ensure_utc_datetime(schedule.due_at) == changed_due


@pytest.mark.asyncio
async def test_another_account_cannot_use_selection_or_start_receipt(db):
    ids = await clips(db)
    other_ids = await clips(db, user_id="b")
    prepared = await local.prepare_clips(db, user_id="a", queue_kind="new")
    other_prepared = await local.prepare_clips(db, user_id="b", queue_kind="new")
    assert [item.clip_id for item in prepared.items] == ids
    assert [item.clip_id for item in other_prepared.items] == other_ids
    start = start_request(prepared, [prepared.items[0]])
    started = await local.replay_clip(db, user_id="a", request=start)
    with pytest.raises(HTTPException) as failure:
        await local.replay_clip(db, user_id="b", request=start)
    assert failure.value.status_code == 404
    assert await db.get(LocalCommandReceipt, ("b", str(start.operation_id))) is None
    foreign_answer = answer_request(start)
    with pytest.raises(HTTPException) as failure:
        await local.replay_clip(db, user_id="b", request=foreign_answer)
    assert failure.value.status_code == 409
    assert (
        await db.get(LocalCommandReceipt, ("b", str(foreign_answer.operation_id)))
        is None
    )

    # UUID namespaces are scoped to the account. An unrelated valid command
    # with the same UUID must have its own receipt and must not rebind A's.
    other_start = start_request(other_prepared, [other_prepared.items[0]]).model_copy(
        update={"operation_id": start.operation_id}
    )
    other_started = await local.replay_clip(db, user_id="b", request=other_start)
    assert other_started.result["session_id"] != started.result["session_id"]
    with pytest.raises(HTTPException) as failure:
        await local.replay_clip(db, user_id="b", request=foreign_answer)
    assert failure.value.status_code == 409
    assert await db.scalar(select(func.count()).select_from(PodcastReviewAnswer)) == 0
    assert await db.scalar(select(func.count()).select_from(LocalCommandReceipt)) == 2
    assert await local.replay_clip(db, user_id="a", request=start) == started


@pytest.mark.asyncio
async def test_answer_cannot_borrow_an_unselected_clip(db):
    await clips(db)
    prepared = await local.prepare_clips(db, user_id="a", queue_kind="new")
    start = start_request(prepared, [prepared.items[0]])
    await local.replay_clip(db, user_id="a", request=start)
    unselected = start_request(prepared, [prepared.items[1]]).command.selection[0]
    answer = command(
        {
            "type": "clip.answer",
            "session": start.operation_id,
            "subject": unselected.model_dump(),
            "outcome": "understood",
            "assistance": {},
        }
    )
    with pytest.raises(HTTPException) as failure:
        await local.replay_clip(db, user_id="a", request=answer)
    assert failure.value.status_code == 409
    assert await db.scalar(select(func.count()).select_from(PodcastReviewAnswer)) == 0
    assert await db.scalar(select(func.count()).select_from(LocalCommandReceipt)) == 1


@pytest.mark.asyncio
async def test_receipt_session_and_outbox_roll_back_after_mutation_flush(
    db, local_outbox, monkeypatch
):
    await clips(db)
    prepared = await local.prepare_clips(db, user_id="a", queue_kind="new")
    request = start_request(prepared)
    record = local.record_desktop_local_mutation_if_enabled

    async def fail_after_flush(*args, **kwargs):
        await record(*args, **kwargs)
        assert (
            await db.scalar(select(func.count()).select_from(DesktopLocalMutation)) == 1
        )
        raise RuntimeError("injected failure after outbox flush")

    with monkeypatch.context() as patch:
        patch.setattr(
            local, "record_desktop_local_mutation_if_enabled", fail_after_flush
        )
        with pytest.raises(RuntimeError, match="after outbox flush"):
            await local.replay_clip(db, user_id="a", request=request)
    for model in (
        PodcastReviewSession,
        PodcastReviewSessionItem,
        LocalCommandReceipt,
        DesktopLocalMutation,
    ):
        assert await db.scalar(select(func.count()).select_from(model)) == 0
    assert await db.scalar(select(func.count()).select_from(PodcastReviewClip)) == 2
    saved = await local.replay_clip(db, user_id="a", request=request)
    assert await local.replay_clip(db, user_id="a", request=request) == saved
    assert await db.scalar(select(func.count()).select_from(DesktopLocalMutation)) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("queue_kind", ["new", "due"])
async def test_answer_effect_receipt_and_outbox_are_one_transaction(
    db, local_outbox, monkeypatch, queue_kind
):
    if queue_kind == "due":
        prepared, _, _ = await due_selection(db)
    else:
        await clips(db)
        prepared = await local.prepare_clips(db, user_id="a", queue_kind="new")
    start = start_request(prepared, [prepared.items[0]])
    started = await local.replay_clip(db, user_id="a", request=start)
    answer = answer_request(start, outcome="still_unclear")
    models = (
        PodcastReviewAnswer,
        PodcastReviewItem,
        ReviewSchedule,
        ReviewTransition,
        LocalCommandReceipt,
        DesktopLocalMutation,
    )
    before = [
        await db.scalar(select(func.count()).select_from(model)) for model in models
    ]
    schedules_before = (await db.execute(select(ReviewSchedule.__table__))).all()
    record = local.record_desktop_local_mutation_if_enabled

    async def fail_after_flush(*args, **kwargs):
        await record(*args, **kwargs)
        assert (
            await db.scalar(select(func.count()).select_from(PodcastReviewAnswer))
            == before[0] + 1
        )
        assert (
            await db.scalar(select(func.count()).select_from(DesktopLocalMutation))
            == before[-1] + 1
        )
        raise RuntimeError("injected failure after answer and outbox flush")

    with monkeypatch.context() as patch:
        patch.setattr(
            local, "record_desktop_local_mutation_if_enabled", fail_after_flush
        )
        with pytest.raises(RuntimeError, match="after answer and outbox flush"):
            await local.replay_clip(db, user_id="a", request=answer)
    assert [
        await db.scalar(select(func.count()).select_from(model)) for model in models
    ] == before
    assert (
        await db.execute(select(ReviewSchedule.__table__))
    ).all() == schedules_before
    assert await db.get(LocalCommandReceipt, ("a", str(answer.operation_id))) is None
    session = await owner.get_session(
        db, user_id="a", session_id=started.result["session_id"]
    )
    assert session.status == "active"
    assert session.completed_at is None
    assert session.items[0].status == "pending"
    clip = await db.get(PodcastReviewClip, start.command.selection[0].clip_id)
    assert clip.status == ("scheduled" if queue_kind == "due" else "ready_new")

    saved = await local.replay_clip(db, user_id="a", request=answer)
    assert await local.replay_clip(db, user_id="a", request=answer) == saved
    assert (
        await db.scalar(select(func.count()).select_from(ReviewTransition))
        == before[3] + 1
    )
    mutations = list(
        (
            await db.scalars(
                select(DesktopLocalMutation).where(
                    DesktopLocalMutation.entity_id == str(answer.operation_id)
                )
            )
        ).all()
    )
    assert len(mutations) == 1
    assert mutations[0].operation == "clip.answer"
    assert mutations[0].payload_json["response"] == saved.model_dump(mode="json")
