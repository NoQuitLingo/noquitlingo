"""Opt-in PostgreSQL prepared learning and races in an owned temporary schema."""

import asyncio
from contextlib import asynccontextmanager
from dataclasses import asdict
from datetime import datetime, timedelta
from uuid import uuid4

import pytest
from fastapi import HTTPException
from sqlalchemy import func, select, text
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.config import settings
from app.core.datetime_utils import utc_now
from app.models.content.content_orm import ContentSource, SourceItem, SourceItemUnit
from app.models.content.library_entry_orm import LibraryEntry
from app.models.core.local_command_orm import LocalCommandReceipt
from app.models.learning.lexical_mastery_orm import UserMasteredLexicalItem
from app.models.learning.local_learning_schemas import LocalLearningCommand
from app.models.learning.reading_target_review_orm import (
    ReadingReviewTarget,
    ReadingReviewTargetAttempt,
    ReadingReviewTargetHelp,
)
from app.models.learning.review_scheduling_orm import ReviewSchedule, ReviewTransition
from app.services.learning import local_learning_service as local
from app.services.learning import reading_review_service as reading
from app.services.learning import review_command_service as sentence
from app.services.learning.reading_target_review_service import RATING_MAPPER_VERSION
from app.services.learning.review_scheduling_service import (
    SCHEDULER_VERSION,
    apply_rating_to_state,
    build_initial_schedule_state,
    schedule_fuzz_seed,
)
from tests.helpers.postgres import postgres_test_url

pytestmark = [pytest.mark.integration, pytest.mark.external, pytest.mark.postgres]
USER_ID = "101"
UNIT_SOURCE_ID = "plain_text:text:0"
TASK_TIMEOUT = 3


@pytest.fixture(autouse=True)
def isolated_side_effects(monkeypatch):
    async def invalidate_cache(user_id):
        return None

    monkeypatch.setattr(local, "invalidate_vocab_review_content", invalidate_cache)
    monkeypatch.setattr(settings, "NOQUITLINGO_LOCAL_DATABASE_PATH", "")


@asynccontextmanager
async def rehearsal():
    raw = postgres_test_url()
    url = make_url(raw)
    assert url.get_backend_name() == "postgresql"
    assert url.host in {"127.0.0.1", "localhost", "::1"}
    assert any(word in (url.database or "").lower() for word in ("test", "rehearsal"))
    url = url.set(drivername="postgresql+asyncpg")
    schema = "noquitlingo_learning_local_" + uuid4().hex
    admin = create_async_engine(url)
    engine = create_async_engine(
        url,
        pool_size=4,
        max_overflow=0,
        connect_args={
            "server_settings": {
                "search_path": schema,
                "statement_timeout": "10000",
                "lock_timeout": "5000",
            }
        },
    )
    created = False
    try:
        async with admin.begin() as connection:
            await connection.execute(text(f'CREATE SCHEMA "{schema}"'))
        created = True
        async with engine.begin() as connection:
            # Create only review domains, receipts and FK/query prerequisites. The
            # permission predicate references LibraryEntry even for plain text.
            # None of these user_id columns has an FK to the auth User table.
            for model in (
                ContentSource,
                SourceItem,
                SourceItemUnit,
                LibraryEntry,
                UserMasteredLexicalItem,
                ReviewSchedule,
                ReviewTransition,
                ReadingReviewTarget,
                ReadingReviewTargetAttempt,
                ReadingReviewTargetHelp,
                LocalCommandReceipt,
            ):
                await connection.run_sync(model.__table__.create)
        yield async_sessionmaker(engine, expire_on_commit=False, autoflush=False)
    finally:
        try:
            await engine.dispose()
        finally:
            try:
                if created:
                    async with admin.begin() as connection:
                        await connection.execute(
                            text(f'DROP SCHEMA "{schema}" CASCADE')
                        )
            finally:
                await admin.dispose()


async def seed_source(db):
    source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Reading",
        status="active",
    )
    db.add(source)
    await db.flush()
    item = SourceItem(
        source_db_id=source.id,
        item_id="text",
        title="Text",
        item_type="book",
        status="active",
        checksum="revision-1",
        detail_json={
            "source_format": "plain_text",
            "owner_user_id": USER_ID,
            "content_language": "en",
        },
    )
    db.add(item)
    await db.flush()
    db.add(
        SourceItemUnit(
            source_item_id=item.id,
            source_id=UNIT_SOURCE_ID,
            source_type="plain_text",
            unit_index=0,
            title="Text",
            progress_unit="sentence",
            progress_total=3,
            status="active",
            indexed_generation=1,
        )
    )
    await db.flush()


async def seed_target(sessions, *, kind="word"):
    async with sessions.begin() as db:
        await seed_source(db)
        enrolled_at = utc_now() - timedelta(days=3)
        if kind == "sentence":
            enrollment = await sentence.enroll_sentence_review_item(
                db=db,
                user_id=USER_ID,
                learning_language="en",
                source_id=UNIT_SOURCE_ID,
                sentence_index=1,
                sentence_text="A difficult sentence.",
                highlighted_items=[],
                difficulty_type="comprehension",
                enrollment_reasons=["explicit_sentence"],
                enrolled_at=enrolled_at,
            )
            (target,) = enrollment.targets
        else:
            target = await reading.record_ordinary_reading_query(
                db=db,
                user_id=USER_ID,
                learning_language="en",
                source_type="plain_text",
                unit_source_id=UNIT_SOURCE_ID,
                sentence_index=1,
                sentence_text="A difficult sentence.",
                query="difficult",
                observed_at=enrolled_at,
                commit=False,
            )
        assert target is not None and target.kind == kind
        return target


def command(snapshot, value, *, after=None):
    return LocalLearningCommand(
        protocol_version=snapshot.protocol_version,
        learning_language=snapshot.learning_language,
        operation_id=uuid4(),
        domain=snapshot.domain,
        target=snapshot.target,
        content_revision=snapshot.content_revision,
        basis=f"after:{after}" if after else snapshot.basis,
        command=value,
    )


def start(snapshot):
    return command(snapshot, {"type": "target.start", "attempt_id": str(uuid4())})


def help_event(attempt_id, kind):
    return {
        "type": "target.help",
        "attempt_id": attempt_id,
        "event_id": str(uuid4()),
        "kind": kind,
    }


def completion(attempt_id, evidence_count):
    return {
        "type": "target.complete",
        "attempt_id": attempt_id,
        "evidence_count": evidence_count,
    }


async def prepare_target(db, target_id):
    return await local.prepare_learning(
        db, user_id=USER_ID, domain="reading-target", target=target_id
    )


async def prepare(sessions, target_id):
    async with sessions.begin() as db:
        return await prepare_target(db, target_id)


async def replay(sessions, request):
    async with sessions() as db:
        return await local.replay_learning(db, user_id=USER_ID, request=request)


async def count(db, model):
    return await db.scalar(select(func.count()).select_from(model))


def assert_schedule(schedule, expected):
    assert schedule.status == "active"
    for field, value in asdict(expected).items():
        assert getattr(schedule, field) == value, field


async def assert_completion(db, target, result, *, attempt_id, rating, help_count):
    assert await count(db, ReadingReviewTarget) == 1
    assert await count(db, ReadingReviewTargetAttempt) == 1
    assert await count(db, ReadingReviewTargetHelp) == help_count
    assert await count(db, ReviewSchedule) == 1
    assert await count(db, ReviewTransition) == 1
    attempt = await db.get(ReadingReviewTargetAttempt, attempt_id)
    transition = await db.get(ReviewTransition, result["transition_id"])
    schedule = await db.get(ReviewSchedule, target.schedule_id)
    assert attempt.id == result["attempt_id"]
    assert attempt.target_id == result["target_id"] == target.id
    assert attempt.status == "completed"
    assert attempt.evidence_count == help_count
    assert attempt.strongest_help == ("hint" if help_count else "none")
    assert attempt.completed_response == result
    assert attempt.transition_id == transition.id
    assert transition.schedule_id == target.schedule_id
    assert transition.rating == result["rating"] == rating
    assert (
        attempt.rating_mapper_version
        == transition.rating_mapper_version
        == RATING_MAPPER_VERSION
    )
    assert transition.scheduler_version == SCHEDULER_VERSION
    assert (
        attempt.completed_at
        == transition.answered_at
        == datetime.fromisoformat(result["answered_at"])
    )
    assert schedule.due_at == datetime.fromisoformat(result["next_due_at"])
    assert schedule.due_at > transition.answered_at
    assert_schedule(
        schedule,
        apply_rating_to_state(
            state=build_initial_schedule_state(enrolled_at=target.enrolled_at),
            rating=rating,
            answered_at=transition.answered_at,
            fuzz_seed=schedule_fuzz_seed(target.schedule_id) + 1,
        ),
    )


async def wait_for_blocker(db, task, *, waiter_pid, blocker_pid):
    # Poll an actual lock dependency; the short sleep only yields between probes.
    async with asyncio.timeout(TASK_TIMEOUT):
        while True:
            if task.done():
                await task
                pytest.fail("Operation finished without waiting for its blocker")
            blockers = await db.scalar(
                text("SELECT pg_blocking_pids(:pid)"), {"pid": waiter_pid}
            )
            if blocker_pid in blockers:
                return
            await asyncio.sleep(0.01)


@asynccontextmanager
async def ordered_operations(sessions, row, first, second):
    # Gate only the schedule or attempt. The first real operation holds the
    # upstream publication lock while waiting, so the second queues behind it.
    # Never make a writer acquire source/target locks in reverse order.
    async with sessions() as gate, sessions() as ahead, sessions() as behind:
        assert await gate.scalar(row.with_for_update()) is not None
        gate_pid, ahead_pid, behind_pid = [
            await db.scalar(text("SELECT pg_backend_pid()"))
            for db in (gate, ahead, behind)
        ]

        async def run(db, action):
            result = await action(db)
            if db.in_transaction():
                await db.commit()
            return result

        tasks = []
        try:
            first_task = asyncio.create_task(run(ahead, first))
            tasks.append(first_task)
            await wait_for_blocker(
                gate, first_task, waiter_pid=ahead_pid, blocker_pid=gate_pid
            )
            second_task = asyncio.create_task(run(behind, second))
            tasks.append(second_task)
            await wait_for_blocker(
                gate, second_task, waiter_pid=behind_pid, blocker_pid=ahead_pid
            )
            await gate.commit()
            async with asyncio.timeout(TASK_TIMEOUT):
                yield await first_task, second_task
        finally:
            for task in tasks:
                if not task.done():
                    task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", ["sentence", "word"])
async def test_due_review_joined_schedule_prepare_replay_and_exact_receipt(kind):
    async with rehearsal() as sessions:
        target = await seed_target(sessions, kind=kind)
        initial = build_initial_schedule_state(enrolled_at=target.enrolled_at)
        async with sessions() as db:
            # Targets own a schedule FK, not a joined ORM relationship. Load
            # both sides of the outer join in the session used for preparation.
            item, schedule = (
                await db.execute(
                    select(ReadingReviewTarget, ReviewSchedule)
                    .outerjoin(ReviewSchedule)
                    .where(ReadingReviewTarget.id == target.id)
                )
            ).one()
            assert item.schedule_id == schedule.id == target.schedule_id
            assert_schedule(schedule, initial)
            snapshot = await prepare_target(db, target.id)
            assert snapshot.protocol_version == 3
            assert snapshot.learning_language == "en"
            assert snapshot.basis.startswith("sha256:")
            assert snapshot.content_revision == "revision-1"
            assert snapshot.data == {
                "eligible": True,
                "cycle": 0,
                "attempt": None,
                "target": {
                    "id": target.id,
                    "learning_language": "en",
                    "source_type": "plain_text",
                    "source_id": UNIT_SOURCE_ID,
                    "sentence_index": 1,
                    "sentence_text": "A difficult sentence.",
                    "kind": kind,
                    "text": "A difficult sentence."
                    if kind == "sentence"
                    else "difficult",
                },
            }
            await db.commit()
            assert await prepare(sessions, target.id) == snapshot
            assert await count(db, ReadingReviewTargetAttempt) == 0
            assert await count(db, ReviewTransition) == 0
            assert await count(db, LocalCommandReceipt) == 0
            request = start(snapshot)
            attempt_id = request.command.attempt_id
            started = await local.replay_learning(db, user_id=USER_ID, request=request)
            assert started.result == {
                "attempt_id": attempt_id,
                "evidence_count": 0,
                "strongest_help": "none",
            }
            assert await replay(sessions, request) == started

        predecessor = request.operation_id
        if kind == "word":
            hint = command(snapshot, help_event(attempt_id, "hint"), after=predecessor)
            helped = await replay(sessions, hint)
            assert helped.result == {
                "attempt_id": attempt_id,
                "evidence_count": 1,
                "strongest_help": "hint",
            }
            assert await replay(sessions, hint) == helped
            predecessor = hint.operation_id

        async with sessions() as db:
            assert_schedule(await db.get(ReviewSchedule, target.schedule_id), initial)
            assert await count(db, ReviewTransition) == 0

        help_count = 1 if kind == "word" else 0
        complete = command(
            snapshot, completion(attempt_id, help_count), after=predecessor
        )
        receipt = await replay(sessions, complete)
        assert receipt.protocol_version == 3
        assert receipt.learning_language == "en"
        assert await replay(sessions, complete) == receipt
        updated = await prepare(sessions, target.id)
        assert updated.basis == receipt.basis != snapshot.basis
        assert updated.content_revision == snapshot.content_revision
        assert updated.data["cycle"] == receipt.result["transition_id"]
        assert updated.data["attempt"] is None
        assert not updated.data["eligible"]
        async with sessions() as db:
            assert await count(db, LocalCommandReceipt) == 2 + help_count
            stored = await db.get(
                LocalCommandReceipt, (USER_ID, str(complete.operation_id))
            )
            assert stored.result == receipt.model_dump(mode="json")
            await assert_completion(
                db,
                target,
                receipt.result,
                attempt_id=attempt_id,
                rating="Hard" if kind == "word" else "Good",
                help_count=help_count,
            )


@pytest.mark.asyncio
async def test_attempt_help_unblocks_preparation_and_changes_basis():
    async with rehearsal() as sessions:
        target = await seed_target(sessions)
        snapshot = await prepare(sessions, target.id)
        started = await replay(sessions, start(snapshot))
        attempt_id = started.result["attempt_id"]
        original = await prepare(sessions, target.id)
        assert original.data["attempt"] == {
            "id": attempt_id,
            "evidence_count": 0,
            "strongest_help": "none",
        }
        stale = command(original, help_event(attempt_id, "full_meaning"))
        hint = command(original, help_event(attempt_id, "hint"))
        async with ordered_operations(
            sessions,
            select(ReadingReviewTargetAttempt.id).where(
                ReadingReviewTargetAttempt.id == attempt_id
            ),
            lambda db: local.replay_learning(db, user_id=USER_ID, request=hint),
            lambda db: prepare_target(db, target.id),
        ) as (saved, pending):
            prepared = await pending

        assert prepared.basis == saved.basis != original.basis
        assert prepared.content_revision == original.content_revision
        assert prepared.data["target"] == original.data["target"]
        assert prepared.data["attempt"] == {
            "id": attempt_id,
            "evidence_count": 1,
            "strongest_help": "hint",
        }
        assert await prepare(sessions, target.id) == prepared
        # A valid event with the old basis and a completion with the current
        # basis but a missing disclosure must each fail without a receipt.
        incomplete = command(prepared, completion(attempt_id, 0))
        for rejected in (stale, incomplete):
            with pytest.raises(HTTPException) as failure:
                await asyncio.wait_for(replay(sessions, rejected), timeout=TASK_TIMEOUT)
            assert failure.value.status_code == 409
            assert failure.value.detail == "learning_evidence_basis_conflict"
        async with sessions() as db:
            assert await count(db, LocalCommandReceipt) == 2  # start and hint only
            assert await count(db, ReadingReviewTargetHelp) == 1
            event = await db.scalar(select(ReadingReviewTargetHelp))
            assert event.attempt_id == attempt_id
            assert event.event_id == hint.command.event_id
            assert event.sequence == 1
            assert event.kind == "hint"

        fresh = command(prepared, help_event(attempt_id, "full_meaning"))
        receipt = await replay(sessions, fresh)
        assert await replay(sessions, fresh) == receipt
        assert receipt.result == {
            "attempt_id": attempt_id,
            "evidence_count": 2,
            "strongest_help": "full_meaning",
        }
        async with sessions() as db:
            attempt = await db.get(ReadingReviewTargetAttempt, attempt_id)
            assert attempt.status == "open"
            assert attempt.evidence_count == 2
            assert attempt.strongest_help == "full_meaning"
            assert await count(db, LocalCommandReceipt) == 3
            assert await count(db, ReadingReviewTargetHelp) == 2
            assert await count(db, ReviewTransition) == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("action", ["ordinary-query", "target-start"])
async def test_schedule_wait_serializes_preparation_and_target_writes(action):
    async with rehearsal() as sessions:
        target = await seed_target(sessions)
        original = await prepare(sessions, target.id)
        assert original.data["attempt"] is None

        async def write(db):
            if action == "ordinary-query":
                return await reading.record_ordinary_reading_query(
                    db=db,
                    user_id=USER_ID,
                    learning_language="en",
                    source_type="plain_text",
                    unit_source_id=UNIT_SOURCE_ID,
                    sentence_index=2,
                    sentence_text="A novel sentence.",
                    query="novel",
                    commit=False,
                )
            return await local.replay_learning(
                db, user_id=USER_ID, request=start(original)
            )

        async with ordered_operations(
            sessions,
            select(ReviewSchedule.id).where(ReviewSchedule.id == target.schedule_id),
            lambda db: prepare_target(db, target.id),
            write,
        ) as (prepared, pending):
            assert prepared == original
            saved = await pending

        updated = await prepare(sessions, target.id)
        assert updated.data["eligible"]
        async with sessions() as db:
            assert_schedule(
                await db.get(ReviewSchedule, target.schedule_id),
                build_initial_schedule_state(enrolled_at=target.enrolled_at),
            )
            assert await count(db, ReviewTransition) == 0
            if action == "ordinary-query":
                # A different occurrence owns a new target and schedule, not
                # help evidence or a basis change on the original target.
                assert updated == original
                assert saved.id != target.id
                assert saved.schedule_id != target.schedule_id
                other = await prepare_target(db, saved.id)
                assert other.data["target"]["sentence_index"] == 2
                assert other.data["target"]["text"] == "novel"
                assert not other.data["eligible"]
                assert await count(db, ReadingReviewTarget) == 2
                assert await count(db, ReviewSchedule) == 2
                assert await count(db, ReadingReviewTargetAttempt) == 0
                assert await count(db, LocalCommandReceipt) == 0
            else:
                assert updated.basis == saved.basis != original.basis
                assert updated.data["attempt"] == {
                    "id": saved.result["attempt_id"],
                    "evidence_count": 0,
                    "strongest_help": "none",
                }
                attempt = await db.get(
                    ReadingReviewTargetAttempt, saved.result["attempt_id"]
                )
                assert attempt.target_id == target.id
                assert attempt.status == "open"
                assert await count(db, ReadingReviewTarget) == 1
                assert await count(db, ReviewSchedule) == 1
                assert await count(db, ReadingReviewTargetAttempt) == 1
                assert await count(db, LocalCommandReceipt) == 1
            assert await count(db, ReadingReviewTargetHelp) == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("first_writer", ["online", "local"])
async def test_online_and_local_complete_serialize_to_one_transition(first_writer):
    async with rehearsal() as sessions:
        target = await seed_target(sessions)
        snapshot = await prepare(sessions, target.id)
        started = await replay(sessions, start(snapshot))
        attempt_id = started.result["attempt_id"]
        hint = command(
            snapshot, help_event(attempt_id, "hint"), after=started.operation_id
        )
        await replay(sessions, hint)
        original = await prepare(sessions, target.id)
        assert original.data["attempt"]["evidence_count"] == 1
        value = completion(attempt_id, 1)
        queued = command(original, value)

        async def apply(db, writer):
            # Both devices submit v3 evidence. Only the queued operation already
            # has a frozen basis; the online request prepares at admission time.
            request = (
                queued
                if writer == "local"
                else command(await prepare_target(db, target.id), value)
            )
            return await local.replay_learning(db, user_id=USER_ID, request=request)

        second_writer = "local" if first_writer == "online" else "online"
        async with ordered_operations(
            sessions,
            select(ReviewSchedule.id).where(ReviewSchedule.id == target.schedule_id),
            lambda db: apply(db, first_writer),
            lambda db: apply(db, second_writer),
        ) as (accepted, pending):
            if first_writer == "online":
                with pytest.raises(HTTPException) as failure:
                    await pending
                assert failure.value.status_code == 409
                assert failure.value.detail == "learning_evidence_basis_conflict"
            else:
                repeated = await pending
                assert repeated.operation_id != accepted.operation_id
                assert repeated.result == accepted.result
                assert await replay(sessions, queued) == accepted

        async with sessions() as db:
            receipt = await db.get(
                LocalCommandReceipt, (USER_ID, str(queued.operation_id))
            )
            assert (receipt is not None) == (first_writer == "local")
            assert await count(db, LocalCommandReceipt) == (
                4 if first_writer == "local" else 3
            )
            await assert_completion(
                db,
                target,
                accepted.result,
                attempt_id=attempt_id,
                rating="Hard",
                help_count=1,
            )

        # A fresh request for the same completed attempt still returns the
        # immutable response, including both original timestamps.
        retry = command(await prepare(sessions, target.id), value)
        assert (await replay(sessions, retry)).result == accepted.result
        async with sessions() as db:
            assert await count(db, ReviewTransition) == 1
