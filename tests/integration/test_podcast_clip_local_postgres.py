"""Opt-in PostgreSQL Clip replay/locking contracts; never use a shared database."""

import asyncio
from contextlib import asynccontextmanager
from datetime import timedelta
from uuid import uuid4

import pytest

from tests.helpers.postgres import postgres_test_url
from fastapi import HTTPException
from sqlalchemy import func, select, text, update
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core.datetime_utils import utc_now
from app.models.auth.user_orm import User
from app.models.content.podcast_orm import PodcastEpisode, PodcastFeed
from app.models.core.local_command_orm import LocalCommandReceipt
from app.models.core.managed_storage_orm import ManagedObject
from app.models.learning.learning_orm import StudyBasketState, UserActionEvent
from app.models.learning.podcast_review_orm import (
    PodcastClipPlan,
    PodcastReviewAnswer,
    PodcastReviewEvidence,
    PodcastReviewClip,
    PodcastReviewClipAsset,
    PodcastReviewItem,
    PodcastReviewSession,
    PodcastReviewSessionItem,
)
from app.models.learning.review_scheduling_orm import ReviewSchedule, ReviewTransition
from app.services.learning import podcast_clip_local_service as local
from app.services.learning import podcast_review_service as owner
from tests.helpers.podcast_clip_local import answer_request, clips, start_request

pytestmark = [pytest.mark.integration, pytest.mark.external, pytest.mark.postgres]
USER_ID = "101"
OTHER_USER_ID = "102"


@asynccontextmanager
async def rehearsal():
    raw = postgres_test_url()
    url = make_url(raw)
    assert url.get_backend_name() == "postgresql"
    assert url.host in {"127.0.0.1", "localhost", "::1"}
    assert any(word in (url.database or "").lower() for word in ("test", "rehearsal"))
    url = url.set(drivername="postgresql+asyncpg")
    schema = "noquitlingo_clip_local_" + uuid4().hex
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
            # Only this domain and its FK prerequisites belong to the rehearsal.
            for model in (
                ManagedObject,
                User,
                PodcastFeed,
                PodcastEpisode,
                StudyBasketState,
                UserActionEvent,
                PodcastClipPlan,
                PodcastReviewEvidence,
                PodcastReviewClipAsset,
                PodcastReviewClip,
                ReviewSchedule,
                ReviewTransition,
                PodcastReviewItem,
                PodcastReviewSession,
                PodcastReviewSessionItem,
                PodcastReviewAnswer,
                LocalCommandReceipt,
            ):
                await connection.run_sync(model.__table__.create)
        sessions = async_sessionmaker(engine, expire_on_commit=False, autoflush=False)
        async with sessions() as db:
            # Numeric, persisted auth identities exercise the real User-row lock.
            db.add_all(
                [
                    User(
                        id=int(user_id),
                        email=f"clip-{user_id}@example.test",
                        hashed_password="not-a-login-password",
                    )
                    for user_id in (USER_ID, OTHER_USER_ID)
                ]
            )
            await db.commit()
            await clips(db, user_id=USER_ID)
            await clips(db, user_id=OTHER_USER_ID)
        yield sessions
    finally:
        await engine.dispose()
        try:
            if created:
                async with admin.begin() as connection:
                    await connection.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))
        finally:
            await admin.dispose()


async def prepare(sessions, *, user_id=USER_ID, queue_kind="new"):
    async with sessions() as db:
        return await local.prepare_clips(db, user_id=user_id, queue_kind=queue_kind)


async def replay(sessions, request, *, user_id=USER_ID, barrier=None):
    async with sessions() as db:
        if barrier is not None:
            await barrier.wait()
        return await local.replay_clip(db, user_id=user_id, request=request)


async def wait_for_blocker(db, *, waiter_pid, blocker_pid):
    # Observe an actual PostgreSQL lock wait, not task scheduling or a fixed sleep.
    async with asyncio.timeout(3):
        while True:
            blockers = await db.scalar(
                text("SELECT pg_blocking_pids(:pid)"), {"pid": waiter_pid}
            )
            if blocker_pid in blockers:
                return
            await asyncio.sleep(0.01)


@pytest.mark.asyncio
async def test_parallel_exact_start_and_answer_retries_have_one_effect():
    async with rehearsal() as sessions:
        prepared = await prepare(sessions)
        start = start_request(prepared, [prepared.items[0]])
        barrier = asyncio.Barrier(2)
        started = await asyncio.wait_for(
            asyncio.gather(
                replay(sessions, start, barrier=barrier),
                replay(sessions, start, barrier=barrier),
                return_exceptions=True,
            ),
            timeout=15,
        )
        assert all(not isinstance(value, BaseException) for value in started), started
        assert started[0] == started[1]
        answer = answer_request(start, assistance={"transcript": True})
        barrier = asyncio.Barrier(2)
        answered = await asyncio.wait_for(
            asyncio.gather(
                replay(sessions, answer, barrier=barrier),
                replay(sessions, answer, barrier=barrier),
                return_exceptions=True,
            ),
            timeout=15,
        )
        assert all(not isinstance(value, BaseException) for value in answered), answered
        assert answered[0] == answered[1]
        assert answered[0].result["rating"] == "Hard"
        async with sessions() as db:
            for model in (
                PodcastReviewSession,
                PodcastReviewAnswer,
                PodcastReviewItem,
                ReviewSchedule,
                ReviewTransition,
            ):
                assert await db.scalar(select(func.count()).select_from(model)) == 1
            assert (
                await db.scalar(select(func.count()).select_from(LocalCommandReceipt))
                == 2
            )
            session = await owner.get_session(
                db, user_id=USER_ID, session_id=started[0].result["session_id"]
            )
            assert session.status == "completed"


@pytest.mark.asyncio
@pytest.mark.parametrize("same_uuid", [False, True])
async def test_competing_selections_keep_only_the_winning_receipt(same_uuid):
    async with rehearsal() as sessions:
        prepared = await prepare(sessions)
        requests = [start_request(prepared, [item]) for item in prepared.items]
        if same_uuid:
            requests[1] = requests[1].model_copy(
                update={"operation_id": requests[0].operation_id}
            )
        barrier = asyncio.Barrier(2)
        outcomes = await asyncio.wait_for(
            asyncio.gather(
                *(replay(sessions, request, barrier=barrier) for request in requests),
                return_exceptions=True,
            ),
            timeout=15,
        )
        failures = [value for value in outcomes if isinstance(value, BaseException)]
        assert len(failures) == 1
        winner_index = next(
            index
            for index, value in enumerate(outcomes)
            if not isinstance(value, BaseException)
        )
        winner = outcomes[winner_index]
        failure = failures[0]
        if same_uuid:
            assert isinstance(failure, HTTPException)
            assert failure.status_code == 409
        else:
            assert isinstance(failure, owner.PodcastReviewConflictError)
            assert failure.detail["code"] == "podcast_review.scope_conflict"
            assert failure.detail["params"]["session_id"] == winner.result["session_id"]
        assert await replay(sessions, requests[winner_index]) == winner
        async with sessions() as db:
            assert (
                await db.scalar(select(func.count()).select_from(PodcastReviewSession))
                == 1
            )
            assert (
                await db.scalar(select(func.count()).select_from(LocalCommandReceipt))
                == 1
            )
            session = await owner.get_session(
                db, user_id=USER_ID, session_id=winner.result["session_id"]
            )
            assert [item.clip_id for item in session.items] == [
                requests[winner_index].command.selection[0].clip_id
            ]


@pytest.mark.asyncio
async def test_draft_plan_allows_concurrent_evidence_write_and_counts_it_once():
    async with rehearsal() as sessions:
        async with sessions() as db:
            episode_id = await db.scalar(
                select(PodcastClipPlan.episode_id).where(
                    PodcastClipPlan.user_id == USER_ID
                )
            )
            await db.execute(
                update(PodcastEpisode)
                .where(PodcastEpisode.id == episode_id)
                .values(
                    duration_seconds=60,
                    transcript_status="completed",
                    transcript_segments=[
                        {
                            "index": 0,
                            "start_time": 40.0,
                            "end_time": 50.0,
                            "text": "The listener returned to this sentence.",
                        }
                    ],
                )
            )
            await db.commit()

        session_key = f"podcast-episode:{episode_id}"
        evidence = {
            "session_key": session_key,
            "evidence_key": "returns:0",
            "kind": "repeated_replay",
            "position_seconds": 40.0,
            "sentence_index": 0,
            "occurrence_count": 3,
        }
        plan_args = dict(
            user_id=USER_ID,
            episode_id=episode_id,
            session_key=session_key,
            coverage=1,
        )
        async with sessions() as planning:
            initial = await owner.build_plan(planning, **plan_args)
            assert initial.candidate_snapshot == []
            async with sessions() as writer, asyncio.timeout(10):
                saved = await owner.upsert_evidence(
                    writer, user_id=USER_ID, episode_id=episode_id, evidence=evidence
                )
                await writer.commit()
            refreshed = await owner.build_plan(
                planning, **plan_args, observations=[evidence]
            )
            await planning.commit()

        assert len(refreshed.candidate_snapshot) == 1
        assert refreshed.candidate_snapshot[0]["score"] == 7.0
        async with sessions() as reader:
            rows = await owner.list_evidence(
                reader, user_id=USER_ID, episode_id=episode_id, session_key=session_key
            )
            assert [row.id for row in rows] == [saved.id]


@pytest.mark.asyncio
async def test_owner_lock_blocks_same_account_but_allows_other_accounts_and_key_share():
    async with rehearsal() as sessions:
        waiter_pid = asyncio.get_running_loop().create_future()

        async def waiting_preparation():
            async with sessions() as db:
                waiter_pid.set_result(await db.scalar(text("SELECT pg_backend_pid()")))
                return await local.prepare_clips(db, user_id=USER_ID, queue_kind="new")

        async with sessions() as holder:
            await owner.lock_session_owner(holder, USER_ID)
            holder_pid = await holder.scalar(text("SELECT pg_backend_pid()"))
            pending = asyncio.create_task(waiting_preparation())
            try:
                await wait_for_blocker(
                    holder,
                    waiter_pid=await asyncio.wait_for(waiter_pid, timeout=3),
                    blocker_pid=holder_pid,
                )
                async with sessions() as other:
                    other_session = await asyncio.wait_for(
                        owner.start_session(
                            other, user_id=OTHER_USER_ID, queue_kind="new", limit=1
                        ),
                        timeout=3,
                    )
                    assert other_session.user_id == OTHER_USER_ID
                    # FK checks use KEY SHARE. The owner lock must serialize
                    # writers with NO KEY UPDATE without blocking these reads.
                    assert await other.scalar(
                        select(User.id)
                        .where(User.id == int(USER_ID))
                        .with_for_update(read=True, key_share=True, nowait=True)
                    ) == int(USER_ID)
                    await other.commit()
                await holder.commit()
                prepared = await asyncio.wait_for(pending, timeout=3)
                assert prepared.session_id is None
                assert len(prepared.items) == 2
            finally:
                if not pending.done():
                    pending.cancel()
                await asyncio.gather(pending, return_exceptions=True)


@pytest.mark.asyncio
@pytest.mark.parametrize("queue_kind", ["new", "due"])
@pytest.mark.parametrize("first_writer", ["online", "local"])
async def test_online_and_local_answers_share_lock_order_and_one_transition(
    queue_kind, first_writer
):
    async with rehearsal() as sessions:
        prepared = await prepare(sessions)
        start = start_request(prepared, [prepared.items[0]])
        started = await replay(sessions, start)
        prior_transitions = 0
        if queue_kind == "due":
            enrolled = await replay(sessions, answer_request(start))
            async with sessions() as db:
                item = await db.get(
                    PodcastReviewItem, enrolled.result["review_item_id"]
                )
                await db.execute(
                    update(ReviewSchedule)
                    .where(ReviewSchedule.id == item.schedule_id)
                    .values(due_at=utc_now() - timedelta(days=1))
                )
                await db.commit()
            prepared = await prepare(sessions, queue_kind="due")
            start = start_request(prepared)
            started = await replay(sessions, start)
            prior_transitions = 1
        answer = answer_request(start, outcome="still_unclear")
        session_id = started.result["session_id"]
        item_id = started.result["session_items"][
            str(start.command.selection[0].clip_id)
        ]
        waiter_pid = asyncio.get_running_loop().create_future()

        async def apply(db, mode):
            if mode == "local":
                receipt = await local.replay_clip(db, user_id=USER_ID, request=answer)
                return receipt.result["transition_id"]
            saved, _, _ = await owner.answer_session_item(
                db,
                user_id=USER_ID,
                session_id=session_id,
                session_item_id=item_id,
                outcome="understood",
                assistance={},
            )
            transition_id = saved.transition_id
            await db.commit()
            return transition_id

        async def waiting_answer():
            async with sessions() as db:
                waiter_pid.set_result(await db.scalar(text("SELECT pg_backend_pid()")))
                return await apply(
                    db, "local" if first_writer == "online" else "online"
                )

        async with sessions() as first:
            await owner.lock_session_owner(first, USER_ID)
            holder_pid = await first.scalar(text("SELECT pg_backend_pid()"))
            pending = asyncio.create_task(waiting_answer())
            try:
                await wait_for_blocker(
                    first,
                    waiter_pid=await asyncio.wait_for(waiter_pid, timeout=3),
                    blocker_pid=holder_pid,
                )
                transition_id = await apply(first, first_writer)
                if first_writer == "online":
                    with pytest.raises(HTTPException) as failure:
                        await asyncio.wait_for(pending, timeout=3)
                    assert failure.value.status_code == 409
                    assert failure.value.detail == "podcast_clip_evidence_conflict"
                else:
                    assert await asyncio.wait_for(pending, timeout=3) == transition_id
                    retry = await replay(sessions, answer)
                    assert retry.result["transition_id"] == transition_id
            finally:
                if not pending.done():
                    pending.cancel()
                await asyncio.gather(pending, return_exceptions=True)

        async with sessions() as db:
            assert (
                await db.scalar(select(func.count()).select_from(ReviewTransition))
                == prior_transitions + 1
            )
            assert (
                await db.scalar(select(func.count()).select_from(PodcastReviewAnswer))
                == prior_transitions + 1
            )
            assert (
                await db.scalar(select(func.count()).select_from(ReviewSchedule)) == 1
            )
            receipt = await db.get(
                LocalCommandReceipt, (USER_ID, str(answer.operation_id))
            )
            assert (receipt is not None) == (first_writer == "local")
            session = await owner.get_session(
                db, user_id=USER_ID, session_id=session_id
            )
            assert session.status == "completed"
            saved_answer = session.items[0].answer
            assert saved_answer.rating == (
                "Good" if first_writer == "online" else "Again"
            )
            assert saved_answer.transition_id == transition_id
