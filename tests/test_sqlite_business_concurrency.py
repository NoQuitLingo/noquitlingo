"""Domain invariants behind the local replacement for PostgreSQL row locks."""

import asyncio
from datetime import UTC, date, datetime, timedelta
from uuid import uuid4

import pytest
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core.db import Base
from app.db.pragmas import build_engine_pool_options, install_sqlite_pragmas
from app.models.content.podcast_orm import (
    PodcastEpisode,
    PodcastFeed,
    PodcastListeningSession,
)
from app.models.learning.learning_orm import (
    ContentActivityDaily,
    PracticeDay,
    PracticeSession,
    PracticeStep,
)
from app.models.learning.practice_schemas import PracticeStepCreate
from app.models.orm import ReviewTransition
from app.services.content.podcast.podcast_service import podcast_service
from app.services.learning.practice_service import PracticeService
from app.services.learning.review_command_service import (
    complete_sentence_review_command,
)
from app.services.learning.review_scheduling_service import ScheduleNotDueError
from tests.review_test_factory import readable_review_source, sentence_review_item


@pytest.fixture(params=[1, 2], ids=["one-business-owner", "two-file-connections"])
async def competing_databases(tmp_path, request):
    url = f"sqlite+aiosqlite:///{(tmp_path / 'business.sqlite').as_posix()}"
    engines = []
    factories = []
    try:
        for _ in range(request.param):
            engine = create_async_engine(url, **build_engine_pool_options(url))
            install_sqlite_pragmas(engine, database_url=url)
            engines.append(engine)
            factories.append(
                async_sessionmaker(engine, expire_on_commit=False, autoflush=False)
            )
            # Prime each physical connection before racing actual commands so
            # this verifies the writer fence, not a journal-configuration race.
            async with engine.begin() as connection:
                await connection.execute(text("SELECT 1"))
        async with engines[0].begin() as connection:
            await connection.run_sync(Base.metadata.create_all)
        yield factories
        async with engines[0].connect() as connection:
            assert await connection.scalar(text("PRAGMA quick_check")) == "ok"
            assert (
                await connection.execute(text("PRAGMA foreign_key_check"))
            ).first() is None
    finally:
        for engine in engines:
            await engine.dispose()


async def _compete(factories, work, count=4):
    barrier = asyncio.Barrier(count)

    async def run(index):
        await barrier.wait()
        async with factories[index % len(factories)]() as session:
            return await work(session, index)

    return await asyncio.wait_for(
        asyncio.gather(*(run(index) for index in range(count))), timeout=20
    )


@pytest.mark.asyncio
async def test_first_library_reads_initialize_collections_once(
    competing_databases, monkeypatch
):
    from app.models.orm import (
        ContentSource,
        LibraryCollectionGenerationState,
        UserLibraryCollection,
    )
    from app.services.content.subscription import library_collection_service as service

    factories = competing_databases
    async with factories[0]() as db:
        db.add(
            ContentSource(
                source_id="builtin:reading:local",
                source_type="reading",
                title="Library",
                status="active",
            )
        )
        await db.commit()
    monkeypatch.setattr(service.llm_service, "get_async_client", lambda: object())
    scheduled = []

    async def visit(db, _index):
        source = await db.scalar(select(ContentSource))
        return await service.ensure_source_library_collections(
            db,
            user_id="owner",
            source=source,
            items=[],
            folder_counts={"Series/Book One": 1, "Series/Book Two": 1},
            item_folder_keys={"one": "Series/Book One", "two": "Series/Book Two"},
            schedule_generation=lambda *args: scheduled.append(args),
        )

    results = await _compete(factories, visit)
    assert len(scheduled) == 1
    assert len(results[0]) == 1
    expected = [row.model_dump() for row in results[0]]
    assert expected[0]["item_count"] == 2
    assert all([row.model_dump() for row in result] == expected for result in results)
    async with factories[0]() as db:
        assert (
            await db.scalar(select(func.count()).select_from(UserLibraryCollection))
            == 1
        )
        assert (
            await db.scalar(
                select(func.count()).select_from(LibraryCollectionGenerationState)
            )
            == 1
        )


@pytest.mark.asyncio
async def test_duplicate_podcast_sequences_add_activity_only_once(competing_databases):
    factories = competing_databases
    async with factories[0]() as session:
        feed = PodcastFeed(
            rss_url="https://example.com/concurrency.xml", title="Fixture"
        )
        episode = PodcastEpisode(
            feed=feed,
            guid="concurrency",
            title="Fixture",
            audio_url="https://example.com/audio.mp3",
            transcript_status="none",
            duration_seconds=120,
        )
        session.add_all([feed, episode])
        await session.commit()
        episode_id = episode.id
        listening, token = await podcast_service.start_listening_session_v2(
            session,
            user_id="fixture-user",
            episode_id=episode_id,
            listening_mode="normal",
        )
        listening.last_seq = 1
        listening.last_client_ts_ms = 1_000
        listening.last_server_ts = datetime.now(UTC) - timedelta(seconds=10)
        listening.last_position_seconds = 10
        listening.last_is_playing = True
        listening.last_playback_rate = 1
        await session.commit()
        session_id = listening.id

    async def ingest(session, _index):
        return await podcast_service.ingest_listening_snapshot_v2(
            session,
            session_id=session_id,
            session_token=token,
            seq=2,
            client_ts_ms=6_000,
            position_seconds=15,
            playback_rate=1,
            is_playing=True,
            reason="heartbeat",
            user_id="fixture-user",
        )

    results = await _compete(factories, ingest)
    assert sum(result["accepted"] for result in results) == 1
    assert sum(result["applied_delta_seconds"] for result in results) == 5
    async with factories[0]() as session:
        listening = await session.get(PodcastListeningSession, session_id)
        assert listening.last_seq == 2
        assert listening.total_active_seconds == 5
        total = await session.scalar(
            select(func.sum(ContentActivityDaily.active_seconds)).where(
                ContentActivityDaily.user_id == "fixture-user",
                ContentActivityDaily.source_type == "podcast",
                ContentActivityDaily.source_id == str(episode_id),
            )
        )
        assert total == 5


@pytest.mark.asyncio
async def test_duplicate_review_answers_produce_one_transition(competing_databases):
    factories = competing_databases
    enrolled_at = datetime.now(UTC) - timedelta(hours=25)
    async with factories[0]() as session:
        item = sentence_review_item(
            user_id="fixture-user",
            source_id="epub:fixture:0",
            sentence_index=0,
            sentence_text="Concurrent review fixture.",
            enrolled_at=enrolled_at,
        )
        session.add(item)
        await session.commit()
        item_id, schedule_id = item.id, item.schedule_id
    answered_at = datetime.now(UTC)

    async def answer(session, _index):
        try:
            result = await complete_sentence_review_command(
                db=session,
                user_id="fixture-user",
                item_id=item_id,
                action="remembered",
                answered_at=answered_at,
            )
            return result.transition.id
        except ScheduleNotDueError:
            await session.rollback()
            return None

    results = await _compete(factories, answer)
    assert len([result for result in results if result is not None]) == 1
    async with factories[0]() as session:
        assert (
            await session.scalar(
                select(func.count())
                .select_from(ReviewTransition)
                .where(ReviewTransition.schedule_id == schedule_id)
            )
            == 1
        )


@pytest.mark.asyncio
async def test_distinct_practice_steps_preserve_order_and_every_payload(
    competing_databases,
):
    factories = competing_databases
    async with factories[0]() as session:
        day = PracticeDay(
            user_id="fixture-user", local_date=date(2030, 9, 8), timezone="UTC"
        )
        session.add(day)
        await session.flush()
        practice = PracticeSession(user_id="fixture-user", day_id=day.id)
        session.add(practice)
        await session.commit()
        session_id = practice.id
    service = PracticeService()

    async def append(session, index):
        result = await service.append_step(
            session,
            user_id="fixture-user",
            session_id=session_id,
            payload=PracticeStepCreate(
                step_type="user_output", user_input=f"Fixture message {index}"
            ),
        )
        return result.step_order

    orders = await _compete(factories, append)
    assert sorted(orders) == [1, 2, 3, 4]
    async with factories[0]() as session:
        steps = (
            await session.scalars(
                select(PracticeStep)
                .where(PracticeStep.session_id == session_id)
                .order_by(PracticeStep.step_order)
            )
        ).all()
        assert [step.step_order for step in steps] == [1, 2, 3, 4]
        assert {step.user_input for step in steps} == {
            f"Fixture message {index}" for index in range(4)
        }


@pytest.mark.asyncio
async def test_duplicate_vocabulary_lookups_increment_once_per_window(
    competing_databases,
):
    from app.models.orm import VocabLearningLog
    from app.services.learning.vocabulary_lookup_service import record_vocabulary_lookup

    factories = competing_databases
    first_at = datetime.now(UTC) - timedelta(minutes=2)

    async def lookup(session, _index, *, now=first_at):
        return await record_vocabulary_lookup(
            db=session,
            user_id="fixture-user",
            word="concurrent",
            learning_language="en",
            item_type="word",
            source_type="epub",
            source_id="epub:fixture:0",
            context_sentence="A concurrent lookup is counted once.",
            now=now,
        )

    first = await _compete(factories, lookup)
    assert sum(result.status == "logged" for result in first) == 1

    async def repeat(session, index):
        return await lookup(session, index, now=first_at + timedelta(minutes=1))

    repeated = await _compete(factories, repeat)
    assert sum(result.status == "repeat_recorded" for result in repeated) == 1
    assert {result.record_id for result in first + repeated} == {first[0].record_id}
    async with factories[0]() as session:
        row = await session.scalar(select(VocabLearningLog))
        assert row.lookup_count == 2
        assert row.first_looked_up_at == first_at
        assert row.last_looked_up_at == first_at + timedelta(minutes=1)


@pytest.mark.asyncio
async def test_reading_target_enrollment_and_evidence_retries_converge(
    competing_databases,
):
    from app.models.learning.local_learning_schemas import LocalLearningCommand
    from app.models.learning.reading_target_review_orm import (
        ReadingReviewTarget,
        ReadingReviewTargetAttempt,
        ReadingReviewTargetHelp,
    )
    from app.services.learning.local_learning_service import (
        prepare_learning,
        replay_learning,
    )
    from app.services.learning.reading_review_service import (
        record_ordinary_reading_query,
    )

    factories = competing_databases
    user_id = "fixture-user"
    source_id = "epub:fixture:0"
    enrolled_at = datetime.now(UTC) - timedelta(days=2)
    async with factories[0]() as session:
        await readable_review_source(session, source_id=source_id, user_id=user_id)
        await session.commit()

    async def enroll(session, _index):
        return await record_ordinary_reading_query(
            learning_language="en",
            db=session,
            user_id=user_id,
            source_type="epub",
            unit_source_id=source_id,
            sentence_index=1,
            sentence_text="A difficult sentence.",
            query="difficult",
            observed_at=enrolled_at,
        )

    enrolled = await _compete(factories, enroll)
    (target_id,) = {target.id for target in enrolled}
    assert len({target.schedule_id for target in enrolled}) == 1
    async with factories[0]() as session:
        snapshot = await prepare_learning(
            session,
            user_id=user_id,
            domain="reading-target",
            target=target_id,
        )

    async def replay_concurrently(basis, command):
        request = LocalLearningCommand.model_validate(
            {
                "protocol_version": 3,
                "learning_language": "en",
                "domain": "reading-target",
                "target": target_id,
                "operation_id": str(uuid4()),
                "basis": basis,
                "content_revision": snapshot.content_revision,
                "command": command,
            }
        )

        async def replay(session, _index):
            return await replay_learning(session, user_id=user_id, request=request)

        receipts = await _compete(factories, replay)
        assert all(receipt == receipts[0] for receipt in receipts)
        return receipts[0]

    attempt_id = str(uuid4())
    started = await replay_concurrently(
        snapshot.basis,
        {"type": "target.start", "attempt_id": attempt_id},
    )
    helped = await replay_concurrently(
        f"after:{started.operation_id}",
        {
            "type": "target.help",
            "attempt_id": attempt_id,
            "event_id": str(uuid4()),
            "kind": "hint",
        },
    )
    assert helped.result["evidence_count"] == 1
    completed = await replay_concurrently(
        f"after:{helped.operation_id}",
        {"type": "target.complete", "attempt_id": attempt_id, "evidence_count": 1},
    )
    assert completed.result["rating"] == "Hard"
    async with factories[0]() as session:
        for model in (
            ReadingReviewTarget,
            ReadingReviewTargetAttempt,
            ReadingReviewTargetHelp,
            ReviewTransition,
        ):
            assert await session.scalar(select(func.count()).select_from(model)) == 1
