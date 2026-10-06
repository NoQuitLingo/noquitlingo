"""Opt-in PostgreSQL prepared learning and races in an owned temporary schema."""

import asyncio
import os
from contextlib import asynccontextmanager
from dataclasses import asdict, dataclass
from datetime import timedelta
from uuid import uuid4

import pytest
from fastapi import HTTPException
from sqlalchemy import event, func, inspect, select, text
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.orm import Session, joinedload

from app.config import settings
from app.core.datetime_utils import utc_now
from app.models.content.content_orm import ContentSource, SourceItem, SourceItemUnit
from app.models.content.library_entry_orm import LibraryEntry
from app.models.core.local_command_orm import LocalCommandReceipt
from app.models.learning.lexical_mastery_orm import UserMasteredLexicalItem
from app.models.learning.local_learning_schemas import LocalLearningCommand
from app.models.learning.reading_review_orm import (
    ReadingReviewEvidence,
    ReadingReviewItem,
    ReadingReviewSession,
    ReadingReviewSessionSignal,
)
from app.models.learning.review_orm import SentenceReviewItem
from app.models.learning.review_scheduling_orm import ReviewSchedule, ReviewTransition
from app.services.learning import local_learning_service as local
from app.services.learning import reading_review_service as reading
from app.services.learning import review_command_service as sentence
from app.services.learning.review_scheduling_service import (
    SCHEDULER_VERSION,
    apply_rating_to_state,
    build_initial_schedule_state,
    lock_schedule,
    schedule_fuzz_seed,
)

pytestmark = [pytest.mark.integration, pytest.mark.external]
USER_ID = "101"
UNIT_SOURCE_ID = "plain_text:text:0"
TASK_TIMEOUT = 3


@pytest.fixture(autouse=True)
def isolated_side_effects(monkeypatch):
    async def invalidate_cache(user_id):
        return None

    monkeypatch.setattr(local, "invalidate_vocab_review_content", invalidate_cache)
    monkeypatch.setattr(settings, "LUMORALINGO_LOCAL_DATABASE_PATH", "")


@asynccontextmanager
async def rehearsal():
    raw = os.environ.get("LUMORA_TEST_POSTGRES_URL", "").strip()
    if not raw:
        pytest.skip("LUMORA_TEST_POSTGRES_URL is not configured")
    url = make_url(raw)
    assert url.get_backend_name() == "postgresql"
    assert url.host in {"127.0.0.1", "localhost", "::1"}
    assert any(word in (url.database or "").lower() for word in ("test", "rehearsal"))
    url = url.set(drivername="postgresql+asyncpg")
    schema = "lumora_learning_local_" + uuid4().hex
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
                SentenceReviewItem,
                ReadingReviewItem,
                ReadingReviewEvidence,
                ReadingReviewSession,
                ReadingReviewSessionSignal,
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


@dataclass(frozen=True)
class Seed:
    item_id: int
    schedule_id: int
    evidence_id: int | None
    session_id: int | None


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
        detail_json={"source_format": "plain_text", "owner_user_id": USER_ID},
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


async def seed_reading(sessions, *, with_session):
    async with sessions() as db:
        await seed_source(db)
        enrolled = await reading.record_ordinary_reading_query(
            db=db,
            user_id=USER_ID,
            source_type="plain_text",
            unit_source_id=UNIT_SOURCE_ID,
            sentence_index=1,
            sentence_text="A difficult sentence.",
            query="difficult",
            observed_at=utc_now() - timedelta(days=3),
            commit=False,
        )
        assert enrolled is not None
        item_id = enrolled.item.id
        schedule_id = enrolled.schedule.id
        evidence_id = enrolled.evidence.id
        session_id = None
        if with_session:
            started = await reading.start_reading_review_session(
                db=db, user_id=USER_ID, item_id=item_id, commit=False
            )
            session_id = started.session.id
        result = Seed(item_id, schedule_id, evidence_id, session_id)
        await db.commit()
        return result


async def seed_sentence(sessions):
    async with sessions() as db:
        await seed_source(db)
        item = await sentence.enroll_sentence_review_item(
            db=db,
            user_id=USER_ID,
            source_id=UNIT_SOURCE_ID,
            sentence_index=1,
            sentence_text="A difficult sentence.",
            highlighted_items=["difficult"],
            difficulty_type="vocabulary",
            enrollment_reasons=["lookup"],
            enrolled_at=utc_now() - timedelta(days=3),
        )
        seed = Seed(item.id, item.schedule_id, None, None)
        await db.commit()
        return seed


@asynccontextmanager
async def joined_schedule_sessions(sessions, model):
    # Sentence uses joined loading in production. Exercise Reading with the
    # same real outer-join loader too, without mocking preparation or SQL.
    class JoinedScheduleSession(Session):
        pass

    def eager_schedule(state):
        if state.is_select and state.is_orm_statement:
            if any(
                column.get("expr") is model
                for column in state.statement.column_descriptions
            ):
                state.statement = state.statement.options(joinedload(model.schedule))

    event.listen(JoinedScheduleSession, "do_orm_execute", eager_schedule)
    try:
        yield async_sessionmaker(
            sessions.kw["bind"],
            expire_on_commit=False,
            autoflush=False,
            sync_session_class=JoinedScheduleSession,
        )
    finally:
        event.remove(JoinedScheduleSession, "do_orm_execute", eager_schedule)


def command(snapshot, value, *, after=None):
    return LocalLearningCommand(
        protocol_version=1,
        operation_id=uuid4(),
        domain=snapshot.domain,
        target=snapshot.target,
        content_revision=snapshot.content_revision,
        basis=f"after:{after}" if after else snapshot.basis,
        command=value,
    )


async def prepare(sessions, item_id, *, domain="reading", pid=None):
    async with sessions() as db:
        if pid is not None:
            pid.set_result(await db.scalar(text("SELECT pg_backend_pid()")))
        snapshot = await local.prepare_learning(
            db, user_id=USER_ID, domain=domain, target=str(item_id)
        )
        await db.commit()
        return snapshot


async def replay(sessions, request):
    async with sessions() as db:
        return await local.replay_learning(db, user_id=USER_ID, request=request)


async def wait_for_blocker(db, *, waiter_pid, blocker_pid):
    # Poll an actual lock dependency; the short sleep only yields between probes.
    async with asyncio.timeout(TASK_TIMEOUT):
        while True:
            blockers = await db.scalar(
                text("SELECT pg_blocking_pids(:pid)"), {"pid": waiter_pid}
            )
            if blocker_pid in blockers:
                return
            await asyncio.sleep(0.01)


async def cancel_and_join(task):
    if not task.done():
        task.cancel()
    await asyncio.gather(task, return_exceptions=True)


@pytest.mark.asyncio
@pytest.mark.parametrize("domain", ["sentence", "reading"])
async def test_due_review_joined_schedule_prepare_replay_and_exact_receipt(domain):
    model = SentenceReviewItem if domain == "sentence" else ReadingReviewItem
    async with rehearsal() as ordinary_sessions:
        seed = (
            await seed_sentence(ordinary_sessions)
            if domain == "sentence"
            else await seed_reading(ordinary_sessions, with_session=False)
        )
        async with joined_schedule_sessions(ordinary_sessions, model) as sessions:
            async with sessions() as db:
                item = await db.scalar(select(model).where(model.id == seed.item_id))
                assert "schedule" not in inspect(item).unloaded
                assert item.schedule.id == seed.schedule_id
                initial_state = build_initial_schedule_state(
                    enrolled_at=item.enrolled_at
                )
                assert local._schedule_state(item.schedule) == {
                    "id": seed.schedule_id,
                    "status": "active",
                    **asdict(initial_state),
                }
                snapshot = await local.prepare_learning(
                    db, user_id=USER_ID, domain=domain, target=str(seed.item_id)
                )
                assert snapshot.basis.startswith("sha256:")
                assert snapshot.content_revision == "revision-1"
                assert snapshot.data["eligible"]
                assert (
                    snapshot.data["item"]["due_at"] == initial_state.due_at.isoformat()
                )
                if domain == "sentence":
                    assert snapshot.data["item"]["is_first_review"]
                    assert snapshot.data["item"]["highlighted_items"] == ["difficult"]
                else:
                    assert snapshot.data["session_id"] is None
                    assert snapshot.data["signals"] == []
                    assert [
                        row["normalized_query"]
                        for row in snapshot.data["review_targets"]
                    ] == ["difficult"]
                await db.commit()
            assert await prepare(sessions, seed.item_id, domain=domain) == snapshot
            async with sessions() as db:
                schedule = await db.get(ReviewSchedule, seed.schedule_id)
                assert local._schedule_state(schedule) == {
                    "id": seed.schedule_id,
                    "status": "active",
                    **asdict(initial_state),
                }
                assert (
                    await db.scalar(select(func.count()).select_from(ReviewTransition))
                    == 0
                )
                assert (
                    await db.scalar(
                        select(func.count()).select_from(LocalCommandReceipt)
                    )
                    == 0
                )
                assert (
                    await db.scalar(
                        select(func.count()).select_from(ReadingReviewSession)
                    )
                    == 0
                )

            if domain == "sentence":
                request = command(
                    snapshot, {"type": "sentence.answer", "action": "remembered"}
                )
                receipt = await replay(sessions, request)
                expected_rating = "Good"
                expected_mapper = sentence.SENTENCE_RATING_MAPPER_VERSION
                receipt_count = 1
            else:
                start = command(snapshot, {"type": "reading.start"})
                started = await replay(sessions, start)
                assert await replay(sessions, start) == started
                signal = command(
                    snapshot,
                    {
                        "type": "reading.signal",
                        "session": str(start.operation_id),
                        "value": {
                            "unit_source_id": UNIT_SOURCE_ID,
                            "sentence_index": 1,
                            "sentence_text": "A difficult sentence.",
                            "query": "difficult",
                        },
                    },
                    after=start.operation_id,
                )
                saved_signal = await replay(sessions, signal)
                assert await replay(sessions, signal) == saved_signal
                async with sessions() as db:
                    schedule = await db.get(ReviewSchedule, seed.schedule_id)
                    assert local._schedule_state(schedule) == {
                        "id": seed.schedule_id,
                        "status": "active",
                        **asdict(initial_state),
                    }
                    assert (
                        await db.scalar(
                            select(func.count()).select_from(ReviewTransition)
                        )
                        == 0
                    )
                request = command(
                    snapshot,
                    {"type": "reading.complete", "session": str(start.operation_id)},
                    after=signal.operation_id,
                )
                receipt = await replay(sessions, request)
                expected_rating = "Hard"
                expected_mapper = reading.READING_RATING_MAPPER_VERSION
                receipt_count = 3

            assert receipt.result["rating"] == expected_rating
            assert await replay(sessions, request) == receipt
            updated = await prepare(sessions, seed.item_id, domain=domain)
            assert updated.basis == receipt.basis != snapshot.basis
            assert updated.content_revision == snapshot.content_revision
            assert not updated.data["eligible"]
            async with sessions() as db:
                assert await db.scalar(select(func.count()).select_from(model)) == 1
                assert (
                    await db.scalar(select(func.count()).select_from(ReviewSchedule))
                    == 1
                )
                assert (
                    await db.scalar(select(func.count()).select_from(ReviewTransition))
                    == 1
                )
                assert (
                    await db.scalar(
                        select(func.count()).select_from(LocalCommandReceipt)
                    )
                    == receipt_count
                )
                stored = await db.get(
                    LocalCommandReceipt, (USER_ID, str(request.operation_id))
                )
                assert stored.result == receipt.model_dump(mode="json")
                transition = await db.get(
                    ReviewTransition, receipt.result["transition_id"]
                )
                schedule = await db.get(ReviewSchedule, seed.schedule_id)
                assert transition.schedule_id == seed.schedule_id
                assert transition.rating == expected_rating
                assert transition.rating_mapper_version == expected_mapper
                assert transition.scheduler_version == SCHEDULER_VERSION
                expected_state = apply_rating_to_state(
                    state=initial_state,
                    rating=expected_rating,
                    answered_at=transition.answered_at,
                    fuzz_seed=schedule_fuzz_seed(seed.schedule_id) + 1,
                )
                assert local._schedule_state(schedule) == {
                    "id": seed.schedule_id,
                    "status": "active",
                    **asdict(expected_state),
                }
                assert (
                    receipt.result["answered_at"] == transition.answered_at.isoformat()
                )
                assert receipt.result["next_due_at"] == schedule.due_at.isoformat()
                if domain == "reading":
                    session = await db.get(
                        ReadingReviewSession, receipt.result["session_id"]
                    )
                    assert session.status == "completed"
                    assert session.transition_id == transition.id
                    assert session.rating == expected_rating
                    assert session.signal_count == receipt.result["signal_count"] == 1
                    assert session.rating_mapper_version == expected_mapper
                    assert (
                        await db.scalar(
                            select(func.count()).select_from(ReadingReviewSession)
                        )
                        == 1
                    )
                    assert (
                        await db.scalar(
                            select(func.count()).select_from(ReadingReviewEvidence)
                        )
                        == 1
                    )
                    assert (
                        await db.scalar(
                            select(func.count()).select_from(ReadingReviewSessionSignal)
                        )
                        == 1
                    )


@pytest.mark.asyncio
async def test_session_signal_new_evidence_unblocks_preparation_and_changes_basis():
    async with rehearsal() as sessions:
        seed = await seed_reading(sessions, with_session=True)
        original = await prepare(sessions, seed.item_id)
        assert original.data["session_id"] == seed.session_id
        assert original.data["signals"] == []
        assert [row["normalized_query"] for row in original.data["review_targets"]] == [
            "difficult"
        ]
        stale = command(
            original,
            {
                "type": "reading.progress",
                "session": seed.session_id,
                "sentence_index": 2,
            },
        )
        waiter_pid = asyncio.get_running_loop().create_future()
        async with sessions() as holder:
            await reading._session_for_user(
                holder, user_id=USER_ID, session_id=seed.session_id, lock=True
            )
            holder_pid = await holder.scalar(text("SELECT pg_backend_pid()"))
            pending = asyncio.create_task(
                prepare(sessions, seed.item_id, pid=waiter_pid)
            )
            try:
                await wait_for_blocker(
                    holder,
                    waiter_pid=await asyncio.wait_for(waiter_pid, timeout=TASK_TIMEOUT),
                    blocker_pid=holder_pid,
                )
                # The waiter already owns the Item lock and is waiting for this
                # Session. A brand-new Evidence row must pass its Item FK check.
                saved = await asyncio.wait_for(
                    reading.record_reading_session_signal(
                        db=holder,
                        user_id=USER_ID,
                        session_id=seed.session_id,
                        unit_source_id=UNIT_SOURCE_ID,
                        sentence_index=2,
                        sentence_text="A novel sentence.",
                        query="novel",
                        commit=False,
                    ),
                    timeout=TASK_TIMEOUT,
                )
                assert not saved.duplicate
                assert saved.evidence.id != seed.evidence_id
                new_evidence_id = saved.evidence.id
                new_signal_id = saved.signal.id
                new_signal_key = saved.signal.signal_key
                await holder.commit()
                prepared = await asyncio.wait_for(pending, timeout=TASK_TIMEOUT)
            finally:
                await cancel_and_join(pending)

        assert prepared.basis != original.basis
        assert prepared.content_revision == original.content_revision
        assert prepared.data["session_id"] == seed.session_id
        assert {
            (row["sentence_index"], row["normalized_query"])
            for row in prepared.data["review_targets"]
        } == {(1, "difficult"), (2, "novel")}
        new_target = next(
            row
            for row in prepared.data["review_targets"]
            if row["normalized_query"] == "novel"
        )
        assert new_target["sentence_index"] == 2
        assert new_target["normalized_query"] == "novel"
        assert len(prepared.data["signals"]) == 1
        signal = prepared.data["signals"][0]
        assert signal["signal_key"] == new_signal_key
        assert signal["sentence_index"] == 2
        assert signal["normalized_query"] == "novel"
        assert await prepare(sessions, seed.item_id) == prepared

        with pytest.raises(HTTPException) as failure:
            await asyncio.wait_for(replay(sessions, stale), timeout=TASK_TIMEOUT)
        assert failure.value.status_code == 409
        assert failure.value.detail == "learning_evidence_basis_conflict"
        async with sessions() as db:
            assert (
                await db.get(LocalCommandReceipt, (USER_ID, str(stale.operation_id)))
                is None
            )
            unchanged = await db.get(ReadingReviewSession, seed.session_id)
            assert unchanged.progress_state == original.data["progress"]
            persisted_signal = await db.get(ReadingReviewSessionSignal, new_signal_id)
            assert persisted_signal.evidence_id == new_evidence_id
            assert persisted_signal.signal_key == new_signal_key

        fresh = command(prepared, stale.command.model_dump())
        receipt = await asyncio.wait_for(replay(sessions, fresh), timeout=TASK_TIMEOUT)
        assert (
            await asyncio.wait_for(replay(sessions, fresh), timeout=TASK_TIMEOUT)
            == receipt
        )
        async with sessions() as db:
            updated = await db.get(ReadingReviewSession, seed.session_id)
            assert updated.progress_state == {"sentence_index": 2}
            assert (
                await db.scalar(select(func.count()).select_from(LocalCommandReceipt))
                == 1
            )
            assert (
                await db.scalar(select(func.count()).select_from(ReadingReviewEvidence))
                == 2
            )
            assert (
                await db.scalar(
                    select(func.count()).select_from(ReadingReviewSessionSignal)
                )
                == 1
            )
            assert (
                await db.scalar(select(func.count()).select_from(ReviewTransition)) == 0
            )


@pytest.mark.asyncio
@pytest.mark.parametrize("online_action", ["ordinary-query", "session-start"])
async def test_schedule_holder_can_insert_item_children_while_preparation_waits(
    online_action,
):
    async with rehearsal() as sessions:
        seed = await seed_reading(sessions, with_session=False)
        original = await prepare(sessions, seed.item_id)
        assert original.data["session_id"] is None
        waiter_pid = asyncio.get_running_loop().create_future()
        async with sessions() as holder:
            await lock_schedule(holder, seed.schedule_id)
            holder_pid = await holder.scalar(text("SELECT pg_backend_pid()"))
            pending = asyncio.create_task(
                prepare(sessions, seed.item_id, pid=waiter_pid)
            )
            try:
                await wait_for_blocker(
                    holder,
                    waiter_pid=await asyncio.wait_for(waiter_pid, timeout=TASK_TIMEOUT),
                    blocker_pid=holder_pid,
                )
                # prepare_learning acquires Item before Schedule. The observed
                # Schedule wait proves the Item lock is still held when the
                # online owner inserts its Evidence or Session child below.
                if online_action == "ordinary-query":
                    saved = await asyncio.wait_for(
                        reading.record_ordinary_reading_query(
                            db=holder,
                            user_id=USER_ID,
                            source_type="plain_text",
                            unit_source_id=UNIT_SOURCE_ID,
                            sentence_index=2,
                            sentence_text="A novel sentence.",
                            query="novel",
                            commit=False,
                        ),
                        timeout=TASK_TIMEOUT,
                    )
                    assert saved is not None
                    assert not saved.created
                    child_id = saved.evidence.id
                    assert child_id != seed.evidence_id
                else:
                    saved = await asyncio.wait_for(
                        reading.start_reading_review_session(
                            db=holder,
                            user_id=USER_ID,
                            item_id=seed.item_id,
                            commit=False,
                        ),
                        timeout=TASK_TIMEOUT,
                    )
                    assert not saved.resumed
                    child_id = saved.session.id
                await holder.commit()
                prepared = await asyncio.wait_for(pending, timeout=TASK_TIMEOUT)
            finally:
                await cancel_and_join(pending)

        assert prepared.basis != original.basis
        assert prepared.data["eligible"]
        assert prepared.data["item"]["due_at"] == original.data["item"]["due_at"]
        assert await prepare(sessions, seed.item_id) == prepared
        if online_action == "ordinary-query":
            assert prepared.data["session_id"] is None
            assert {
                (row["sentence_index"], row["normalized_query"])
                for row in prepared.data["review_targets"]
            } == {(1, "difficult"), (2, "novel")}
            target = next(
                row
                for row in prepared.data["review_targets"]
                if row["normalized_query"] == "novel"
            )
            assert target["normalized_query"] == "novel"
            assert target["sentence_index"] == 2
        else:
            assert prepared.data["session_id"] == child_id
            assert prepared.data["progress"] == {"sentence_index": 1}
            assert [
                row["normalized_query"] for row in prepared.data["review_targets"]
            ] == ["difficult"]
        async with sessions() as db:
            if online_action == "ordinary-query":
                evidence = await db.get(ReadingReviewEvidence, child_id)
                assert evidence.review_item_id == seed.item_id
                assert evidence.normalized_query == "novel"
                assert (
                    await db.scalar(
                        select(func.count()).select_from(ReadingReviewEvidence)
                    )
                    == 2
                )
                assert (
                    await db.scalar(
                        select(func.count()).select_from(ReadingReviewSession)
                    )
                    == 0
                )
            else:
                session = await db.get(ReadingReviewSession, child_id)
                assert session.review_item_id == seed.item_id
                assert session.status == "unfinished"
                assert (
                    await db.scalar(
                        select(func.count()).select_from(ReadingReviewSession)
                    )
                    == 1
                )
                assert (
                    await db.scalar(
                        select(func.count()).select_from(ReadingReviewEvidence)
                    )
                    == 1
                )
            assert (
                await db.scalar(select(func.count()).select_from(LocalCommandReceipt))
                == 0
            )
            assert (
                await db.scalar(select(func.count()).select_from(ReviewTransition)) == 0
            )
            assert (
                await db.scalar(select(func.count()).select_from(ReviewSchedule)) == 1
            )


@pytest.mark.asyncio
@pytest.mark.parametrize("first_writer", ["online", "local"])
async def test_online_and_local_complete_serialize_to_one_transition(first_writer):
    async with rehearsal() as sessions:
        seed = await seed_reading(sessions, with_session=True)
        async with sessions() as db:
            # One durable signal makes the expected server rating Hard rather
            # than relying only on the zero-signal default.
            await reading.record_reading_session_signal(
                db=db,
                user_id=USER_ID,
                session_id=seed.session_id,
                unit_source_id=UNIT_SOURCE_ID,
                sentence_index=1,
                sentence_text="A difficult sentence.",
                query="difficult",
                commit=False,
            )
            await db.commit()
        original = await prepare(sessions, seed.item_id)
        request = command(
            original, {"type": "reading.complete", "session": seed.session_id}
        )
        waiter_pid = asyncio.get_running_loop().create_future()

        async def apply(db, writer):
            if writer == "local":
                return await local.replay_learning(db, user_id=USER_ID, request=request)
            result = await reading.complete_reading_review_session(
                db=db, user_id=USER_ID, session_id=seed.session_id, commit=False
            )
            await db.commit()
            return result

        async def waiting_completion():
            async with sessions() as db:
                waiter_pid.set_result(await db.scalar(text("SELECT pg_backend_pid()")))
                return await apply(
                    db, "local" if first_writer == "online" else "online"
                )

        async with sessions() as first:
            await lock_schedule(first, seed.schedule_id)
            holder_pid = await first.scalar(text("SELECT pg_backend_pid()"))
            pending = asyncio.create_task(waiting_completion())
            try:
                await wait_for_blocker(
                    first,
                    waiter_pid=await asyncio.wait_for(waiter_pid, timeout=TASK_TIMEOUT),
                    blocker_pid=holder_pid,
                )
                first_result = await asyncio.wait_for(
                    apply(first, first_writer), timeout=TASK_TIMEOUT
                )
                if first_writer == "online":
                    transition_id = first_result.transition_id
                    with pytest.raises(HTTPException) as failure:
                        await asyncio.wait_for(pending, timeout=TASK_TIMEOUT)
                    assert failure.value.status_code == 409
                    assert failure.value.detail == "learning_evidence_basis_conflict"
                else:
                    transition_id = first_result.result["transition_id"]
                    online_result = await asyncio.wait_for(
                        pending, timeout=TASK_TIMEOUT
                    )
                    assert online_result.transition_id == transition_id
                    assert online_result.rating == first_result.result["rating"]
                    assert (
                        online_result.signal_count
                        == first_result.result["signal_count"]
                    )
                    assert (
                        online_result.answered_at.isoformat()
                        == first_result.result["answered_at"]
                    )
                    assert (
                        online_result.next_due_at.isoformat()
                        == first_result.result["next_due_at"]
                    )
                    assert (
                        await asyncio.wait_for(
                            replay(sessions, request), timeout=TASK_TIMEOUT
                        )
                        == first_result
                    )
            finally:
                await cancel_and_join(pending)

        async with sessions() as db:
            assert (
                await db.scalar(select(func.count()).select_from(ReviewTransition)) == 1
            )
            assert (
                await db.scalar(select(func.count()).select_from(ReviewSchedule)) == 1
            )
            assert (
                await db.scalar(select(func.count()).select_from(ReadingReviewSession))
                == 1
            )
            assert (
                await db.scalar(
                    select(func.count()).select_from(ReadingReviewSessionSignal)
                )
                == 1
            )
            assert await db.scalar(
                select(func.count()).select_from(LocalCommandReceipt)
            ) == (1 if first_writer == "local" else 0)
            receipt = await db.get(
                LocalCommandReceipt, (USER_ID, str(request.operation_id))
            )
            assert (receipt is not None) == (first_writer == "local")
            session = await db.get(ReadingReviewSession, seed.session_id)
            transition = await db.get(ReviewTransition, transition_id)
            schedule = await db.get(ReviewSchedule, seed.schedule_id)
            assert session.status == "completed"
            assert session.transition_id == transition.id
            assert transition.schedule_id == seed.schedule_id
            assert session.signal_count == 1
            assert session.rating == transition.rating == "Hard"
            assert (
                session.rating_mapper_version == reading.READING_RATING_MAPPER_VERSION
            )
            assert (
                transition.rating_mapper_version
                == reading.READING_RATING_MAPPER_VERSION
            )
            assert transition.scheduler_version == SCHEDULER_VERSION
            assert schedule.last_review_at == transition.answered_at
            assert schedule.due_at > transition.answered_at
            assert session.completed_response["transition_id"] == transition_id
            assert session.completed_response["rating"] == "Hard"
            assert session.completed_response["signal_count"] == 1
            # An online retry returns the whole stored completion, including its
            # original timestamps, whether online or local committed it first.
            repeated = await asyncio.wait_for(
                reading.complete_reading_review_session(
                    db=db, user_id=USER_ID, session_id=seed.session_id, commit=False
                ),
                timeout=TASK_TIMEOUT,
            )
            expected = first_result if first_writer == "online" else online_result
            assert repeated == expected
            await db.commit()
            assert (
                await db.scalar(select(func.count()).select_from(ReviewTransition)) == 1
            )
