import asyncio
from datetime import timedelta
from types import SimpleNamespace
from io import BytesIO
from pathlib import Path

import pytest

from app.asr_config import parse_asr_profiles
from app.services.asr import resolve_asr_route
from app.services.content.podcast import (
    podcast_transcription_service as transcription_service,
)
from app.services.content.podcast.episode_reads import get_episode_content
from app.services.transcription.job_limiter import BoundedJobLimiter
from app.models.content.podcast_orm import (
    PodcastEpisode,
    PodcastFeed,
    PodcastFeedSubscription,
    PodcastTranscriptionJob,
)


def _route(provider="local"):
    values = {
        "ASR_JOBS_PROVIDER": provider,
        "ASR_JOBS_FEATURES": "podcast_transcription",
    }
    if provider != "local":
        values["ASR_JOBS_API_KEY"] = "synthetic"
    if provider == "aliyun":
        values["ASR_JOBS_WORKSPACE_HOST"] = "fixture.cn-beijing.maas.aliyuncs.com"
    if provider == "worker":
        values["ASR_JOBS_ENDPOINT"] = "https://worker.invalid/api/transcribe"
    config = SimpleNamespace(
        ASR_PROFILES=parse_asr_profiles(values), TRANSCRIPTION_LOCAL_ENGINE="sensevoice"
    )
    return resolve_asr_route(config, "podcast_transcription")


@pytest.fixture(autouse=True)
def _fresh_transcription_limiter(monkeypatch):
    monkeypatch.setattr("app.services.asr.find_spec", lambda _: object())
    monkeypatch.setattr(
        transcription_service,
        "transcription_job_limiter",
        BoundedJobLimiter(max_concurrent=100, max_queued=100),
    )


class _FakeDB:
    def __init__(self, episode, dialect_name: str = "postgresql"):
        self._episode = episode
        self.commits = 0
        self.get_calls = []
        self.bind = SimpleNamespace(dialect=SimpleNamespace(name=dialect_name))

    async def get(self, model, episode_id, **kwargs):
        _ = model
        self.get_calls.append({"episode_id": episode_id, "kwargs": kwargs})
        if self._episode is None or episode_id != self._episode.id:
            return None
        return self._episode

    async def commit(self):
        self.commits += 1


class _CancellingCommitDB(_FakeDB):
    async def commit(self):
        self.commits += 1
        raise asyncio.CancelledError()


@pytest.mark.asyncio
async def test_queue_transcription_sets_pending_and_starts_background_task():
    created_tasks = []

    def fake_create_task(coro):
        created_tasks.append(coro)
        coro.close()
        return SimpleNamespace()

    episode = SimpleNamespace(
        id=11, transcript_status="none", audio_url="https://audio"
    )
    db = _FakeDB(episode)

    status = await transcription_service.queue_episode_transcription(
        db=db,
        route=_route(),
        episode_id=11,
        create_task_fn=fake_create_task,
    )

    assert status == "pending"
    assert episode.transcript_status == "pending"
    assert db.commits == 1
    assert len(created_tasks) == 1
    assert db.get_calls[0]["kwargs"].get("with_for_update") is True


@pytest.mark.asyncio
async def test_queue_transcription_skips_for_update_for_sqlite_sessions():
    created_tasks = []

    def fake_create_task(coro):
        created_tasks.append(coro)
        coro.close()
        return SimpleNamespace()

    episode = SimpleNamespace(
        id=11, transcript_status="none", audio_url="https://audio"
    )
    db = _FakeDB(episode, dialect_name="sqlite")

    status = await transcription_service.queue_episode_transcription(
        db=db,
        route=_route(),
        episode_id=11,
        create_task_fn=fake_create_task,
    )

    assert status == "pending"
    assert "with_for_update" not in db.get_calls[0]["kwargs"]


async def _create_subscribed_episode(db_session, *, user_id="u1", episode_id=None):
    feed = PodcastFeed(
        rss_url=f"https://feeds.example.com/{user_id}.xml",
        title="Test Feed",
    )
    db_session.add(feed)
    await db_session.flush()
    episode = PodcastEpisode(
        id=episode_id,
        feed_id=feed.id,
        guid=f"guid-{user_id}-{episode_id or 'auto'}",
        title="Episode",
        audio_url="https://audio.example.com/episode.mp3",
        transcript_status="none",
    )
    db_session.add(episode)
    db_session.add(PodcastFeedSubscription(user_id=user_id, feed_id=feed.id))
    await db_session.commit()
    return episode


@pytest.mark.asyncio
async def test_create_or_reuse_transcription_job_reuses_active_job(db_session):
    episode = await _create_subscribed_episode(db_session)

    first = await transcription_service.create_or_reuse_transcription_job(
        db=db_session,
        user_id="u1",
        episode_id=episode.id,
        trigger="web",
        force=False,
    )
    second = await transcription_service.create_or_reuse_transcription_job(
        db=db_session,
        user_id="u1",
        episode_id=episode.id,
        trigger="favorites",
        force=False,
    )

    assert first.id == second.id
    assert second.status == "queued"

    result = await db_session.execute(
        transcription_service.select_current_transcription_job(
            user_id="u1",
            episode_id=episode.id,
        )
    )
    assert result.scalar_one().id == first.id


@pytest.mark.asyncio
async def test_stale_job_reconciliation_honors_account_filter(db_session):
    episode = await _create_subscribed_episode(db_session)
    episode.transcript_status = "processing"
    stale_at = transcription_service.utc_now() - timedelta(hours=7)
    stale_target = PodcastTranscriptionJob(
        id="stale-target",
        user_id="u1",
        episode_id=episode.id,
        status="queued",
        updated_at=stale_at,
    )
    stale_other_account = PodcastTranscriptionJob(
        id="stale-other-account",
        user_id="u2",
        episode_id=episode.id,
        status="queued",
        updated_at=stale_at,
    )
    db_session.add_all([stale_target, stale_other_account])
    await db_session.commit()

    count = await transcription_service.mark_stale_transcription_jobs_interrupted(
        db=db_session,
        user_id="u1",
        episode_ids=[episode.id],
    )
    await db_session.refresh(stale_target)
    await db_session.refresh(stale_other_account)
    await db_session.refresh(episode)

    assert count == 1
    assert stale_target.status == "interrupted"
    assert stale_target.error_code == "stale"
    assert stale_target.completed_at is not None
    assert stale_other_account.status == "queued"
    assert episode.transcript_status == "pending"


@pytest.mark.asyncio
async def test_current_job_lookup_interrupts_stale_job_and_repairs_episode_status(
    db_session,
):
    episode = await _create_subscribed_episode(db_session)
    episode.transcript_status = "pending"
    stale_job = PodcastTranscriptionJob(
        id="stale-current-job",
        user_id="u1",
        episode_id=episode.id,
        status="queued",
        updated_at=transcription_service.utc_now() - timedelta(hours=7),
    )
    db_session.add(stale_job)
    await db_session.commit()

    current = await transcription_service.get_current_transcription_job(
        db=db_session,
        user_id="u1",
        episode_id=episode.id,
    )
    await db_session.refresh(stale_job)
    await db_session.refresh(episode)

    assert current is None
    assert stale_job.status == "interrupted"
    assert stale_job.error_code == "stale"
    assert episode.transcript_status == "failed"


@pytest.mark.asyncio
async def test_current_job_batch_omits_stale_jobs_and_keeps_fresh_jobs(db_session):
    stale_episode = await _create_subscribed_episode(db_session)
    fresh_episode = PodcastEpisode(
        feed_id=stale_episode.feed_id,
        guid="fresh-batch-episode",
        title="Fresh Batch Episode",
        audio_url="https://audio.example.com/fresh-batch.mp3",
        transcript_status="pending",
    )
    stale_episode.transcript_status = "pending"
    db_session.add(fresh_episode)
    await db_session.flush()
    stale_job = PodcastTranscriptionJob(
        id="stale-batch-job",
        user_id="u1",
        episode_id=stale_episode.id,
        status="running",
        updated_at=transcription_service.utc_now() - timedelta(hours=7),
    )
    fresh_job = PodcastTranscriptionJob(
        id="fresh-batch-job",
        user_id="u1",
        episode_id=fresh_episode.id,
        status="queued",
        updated_at=transcription_service.utc_now(),
    )
    db_session.add_all([stale_job, fresh_job])
    await db_session.commit()

    jobs = await transcription_service.list_current_transcription_jobs(
        db=db_session,
        user_id="u1",
        episode_ids=[stale_episode.id, fresh_episode.id],
    )
    await db_session.refresh(stale_episode)
    await db_session.refresh(fresh_episode)

    assert [job.id for job in jobs] == [fresh_job.id]
    assert stale_episode.transcript_status == "failed"
    assert fresh_episode.transcript_status == "pending"


@pytest.mark.asyncio
async def test_stale_job_reconciliation_restores_existing_completed_transcript(
    db_session,
):
    episode = await _create_subscribed_episode(db_session)
    episode.transcript_status = "processing"
    episode.transcript_text = "existing transcript"
    episode.transcript_segments = [
        {"start_time": 0.0, "end_time": 1.0, "text": "existing"}
    ]
    stale_job = PodcastTranscriptionJob(
        id="stale-retranscription-job",
        user_id="u1",
        episode_id=episode.id,
        status="running",
        updated_at=transcription_service.utc_now() - timedelta(hours=7),
    )
    db_session.add(stale_job)
    await db_session.commit()

    count = await transcription_service.mark_stale_transcription_jobs_interrupted(
        db=db_session,
        episode_ids=[episode.id],
    )
    await db_session.refresh(episode)

    assert count == 1
    assert episode.transcript_status == "completed"


@pytest.mark.asyncio
async def test_queue_replaces_stale_job_instead_of_returning_it(db_session):
    episode = await _create_subscribed_episode(db_session)
    episode.transcript_status = "pending"
    stale_job = PodcastTranscriptionJob(
        id="stale-queued-job",
        user_id="u1",
        episode_id=episode.id,
        status="queued",
        updated_at=transcription_service.utc_now() - timedelta(hours=7),
    )
    db_session.add(stale_job)
    await db_session.commit()
    scheduled = []

    def create_task(coro):
        scheduled.append(coro)
        coro.close()
        return SimpleNamespace()

    status = await transcription_service.queue_episode_transcription(
        db=db_session,
        route=_route(),
        user_id="u1",
        episode_id=episode.id,
        trigger="web",
        create_task_fn=create_task,
    )
    active_result = await db_session.execute(
        transcription_service.select_current_transcription_job(
            user_id="u1",
            episode_id=episode.id,
        )
    )
    active_job = active_result.scalar_one()
    await db_session.refresh(stale_job)
    await db_session.refresh(episode)

    assert status == "pending"
    assert len(scheduled) == 1
    assert active_job.id != stale_job.id
    assert active_job.status == "queued"
    assert stale_job.status == "interrupted"
    assert episode.transcript_status == "pending"


@pytest.mark.asyncio
@pytest.mark.parametrize("public_https", [True, False])
async def test_operator_publisher_job_uses_only_validated_enclosure(
    db_engine, monkeypatch, tmp_path, public_https
):
    from sqlalchemy.ext.asyncio import async_sessionmaker

    from app.config import settings
    from app.models.content.transcript_timing import TranscriptTimedSpan
    from app.services.transcription.schemas import (
        TranscriptionResult,
        TranscriptionSegment,
    )
    from app.services.usage import publisher_transcription

    sessions = async_sessionmaker(db_engine, expire_on_commit=False)
    source_url = f"{'https' if public_https else 'http'}://1.1.1.1/episode.mp3"
    owner = f"operator-publisher-{public_https}"
    coroutines = []
    submitted = []

    def transcribe(_engine, audio):
        submitted.append(audio.source_url)
        return TranscriptionResult(
            [
                TranscriptionSegment(
                    start_time=0,
                    end_time=1,
                    text="Hello.",
                    timed_spans=[
                        TranscriptTimedSpan(
                            text_start=0, text_end=5, start_ms=250, end_ms=800
                        )
                    ],
                )
            ],
            "Hello.",
            60,
        )

    monkeypatch.setattr(settings, "USAGE_ENFORCEMENT", "self_hosted")
    monkeypatch.setattr(settings, "USAGE_PAID_PROVIDER_CALLS_ENABLED", False)
    monkeypatch.setattr(settings, "TRANSCRIPTION_STAGING_DIR", str(tmp_path))
    monkeypatch.setattr(
        publisher_transcription.AliyunBailianTranscriptionEngine,
        "transcribe",
        transcribe,
    )

    async def unexpected_audio_read(*_args, **_kwargs):
        pytest.fail("operator-funded publisher jobs do not read or stage audio")

    monkeypatch.setattr(
        publisher_transcription, "publisher_audio_milliseconds", unexpected_audio_read
    )
    monkeypatch.setattr(
        transcription_service, "send_upstream_request_with_retry", unexpected_audio_read
    )

    async def run_job(**kwargs):
        await transcription_service.run_transcription_job(
            session_factory=sessions, **kwargs
        )

    async with sessions() as db:
        episode = await _create_subscribed_episode(db, user_id=owner)
        episode_id = episode.id
        episode.audio_url = source_url
        await transcription_service.queue_episode_transcription(
            db=db,
            route=_route("aliyun"),
            episode_id=episode_id,
            user_id=owner,
            trigger="publisher_url",
            publisher_audio=True,
            run_job_fn=run_job,
            create_task_fn=coroutines.append,
        )

    await coroutines[0]
    async with sessions() as db:
        (job,) = await transcription_service.list_latest_transcription_jobs(
            db=db, user_id=owner, episode_ids=[episode_id]
        )
        episode = await get_episode_content(db, episode_id)
        assert not list(tmp_path.iterdir())
        if public_https:
            assert submitted == [source_url]
            assert job.status == "completed"
            assert episode.transcript_text == "Hello."
            assert episode.transcript_segments == [
                {
                    "start_time": 0,
                    "end_time": 1,
                    "text": "Hello.",
                    "timed_spans": [
                        {"text_start": 0, "text_end": 5, "start_ms": 250, "end_ms": 800}
                    ],
                }
            ]
        else:
            assert submitted == []
            assert job.status == "failed"
            assert job.error_code == "podcast.transcription.not.started"
            assert episode.transcript_revision == "missing"


@pytest.mark.asyncio
async def test_hosted_publisher_denial_keeps_previous_publication(
    db_engine, monkeypatch
):
    from sqlalchemy.ext.asyncio import async_sessionmaker

    from app.services.core.observability import ApplicationError
    from app.services.usage import publisher_transcription

    monkeypatch.setattr(
        publisher_transcription,
        "get_usage_runtime",
        lambda: SimpleNamespace(hosted=True),
    )
    sessions = async_sessionmaker(db_engine, expire_on_commit=False)
    owner = "publisher-flow"
    coroutines = []
    async with sessions() as db:
        episode = await _create_subscribed_episode(db, user_id=owner)
        episode_id = episode.id
        episode.duration_seconds = 2  # playback hint does not replace RSS
        episode.rss_duration_seconds = 60
        await transcription_service.save_episode_transcription_result(
            db=db,
            episode_id=episode_id,
            full_text="Keep this.",
            segments=[{"start_time": 0, "end_time": 1, "text": "Keep this."}],
        )
        publication = episode.transcript_revision

        async def run_job(**kwargs):
            await transcription_service.run_transcription_job(
                session_factory=sessions, **kwargs
            )

        async def reject(**kwargs):
            assert db_engine.pool.checkedout() == 0
            assert kwargs["rss_duration_seconds"] == 60
            assert kwargs["url"] == episode.audio_url
            raise ApplicationError(
                code="podcast.transcription.not.started",
                status_code=422,
                safe_message="Transcription did not start.",
            )

        monkeypatch.setattr(
            publisher_transcription, "transcribe_publisher_episode", reject
        )
        assert (
            await transcription_service.queue_episode_transcription(
                db=db,
                route=_route("aliyun"),
                episode_id=episode_id,
                force=True,
                user_id=owner,
                publisher_audio=True,
                run_job_fn=run_job,
                create_task_fn=coroutines.append,
            )
            == "pending"
        )

    await coroutines[0]
    async with sessions() as db:
        (job,) = await transcription_service.list_latest_transcription_jobs(
            db=db, user_id=owner, episode_ids=[episode_id]
        )
        assert (
            job.status == "failed"
            and job.error_code == "podcast.transcription.not.started"
        )
        episode = await get_episode_content(db, episode_id)
        assert episode.transcript_revision == publication
        assert (
            episode.transcript_status == "completed"
            and episode.transcript_text == "Keep this."
        )


@pytest.mark.asyncio
async def test_complete_transcription_job_updates_job_and_episode_summary(
    client, db_session
):
    episode = await _create_subscribed_episode(db_session, user_id="default_user")
    job = await transcription_service.create_or_reuse_transcription_job(
        db=db_session,
        user_id="default_user",
        episode_id=episode.id,
        trigger="desktop_local",
        force=False,
    )
    segments = [
        {
            "start_time": 0.0,
            "end_time": 1.0,
            "text": "hello world",
            "timed_spans": [
                {"text_start": 0, "text_end": 5, "start_ms": 100, "end_ms": 430}
            ],
        }
    ]

    completed = await client.post(
        f"/api/podcast/transcription-jobs/{job.id}/result",
        json={"full_text": "hello world", "segments": segments},
    )

    refreshed_episode = await get_episode_content(db_session, episode.id)
    refreshed_job = await db_session.get(PodcastTranscriptionJob, job.id)
    assert completed.status_code == 200, completed.text
    assert completed.json()["status"] == "completed"
    assert refreshed_job.status == "completed"
    assert refreshed_job.completed_at is not None
    assert refreshed_episode.transcript_status == "completed"
    assert refreshed_episode.transcript_text == "hello world"
    assert refreshed_episode.transcript_segments == segments


@pytest.mark.asyncio
async def test_fail_desktop_local_job_updates_job_and_episode_summary(db_session):
    episode = await _create_subscribed_episode(db_session)
    episode.transcript_status = "pending"
    job = await transcription_service.create_or_reuse_transcription_job(
        db=db_session,
        user_id="u1",
        episode_id=episode.id,
        trigger="desktop_local",
        force=False,
    )

    failed = await transcription_service.fail_desktop_local_transcription_job(
        db=db_session,
        user_id="u1",
        job_id=job.id,
    )

    refreshed_episode = await db_session.get(PodcastEpisode, episode.id)
    refreshed_job = await db_session.get(PodcastTranscriptionJob, job.id)
    assert failed.status == "failed"
    assert refreshed_job.status == "failed"
    assert refreshed_job.error_code == "desktop_local_executor_failed"
    assert refreshed_job.completed_at is not None
    assert refreshed_episode.transcript_status == "failed"


@pytest.mark.asyncio
async def test_fail_desktop_local_job_preserves_safe_executor_error(db_session):
    episode = await _create_subscribed_episode(db_session)
    episode.transcript_status = "pending"
    job = await transcription_service.create_or_reuse_transcription_job(
        db=db_session,
        user_id="u1",
        episode_id=episode.id,
        trigger="desktop_local",
        force=False,
    )

    await transcription_service.fail_desktop_local_transcription_job(
        db=db_session,
        user_id="u1",
        job_id=job.id,
        error_code="ffmpeg_required_for_audio_recovery",
        error_message="Install FFmpeg and retry transcription.",
    )

    refreshed_job = await db_session.get(PodcastTranscriptionJob, job.id)
    assert refreshed_job.error_code == "ffmpeg_required_for_audio_recovery"
    assert refreshed_job.error_message == "Install FFmpeg and retry transcription."


@pytest.mark.asyncio
async def test_fail_job_rejects_non_desktop_executor(db_session):
    episode = await _create_subscribed_episode(db_session)
    job = await transcription_service.create_or_reuse_transcription_job(
        db=db_session,
        user_id="u1",
        episode_id=episode.id,
        trigger="web",
        force=False,
    )

    with pytest.raises(transcription_service.InvalidTranscriptionJobTransitionError):
        await transcription_service.fail_desktop_local_transcription_job(
            db=db_session,
            user_id="u1",
            job_id=job.id,
        )


@pytest.mark.asyncio
async def test_queue_transcription_requeues_completed_episode_when_forced():
    created_tasks = []

    def fake_create_task(coro):
        created_tasks.append(coro)
        coro.close()
        return SimpleNamespace()

    episode = SimpleNamespace(
        id=12, transcript_status="completed", audio_url="https://audio"
    )
    db = _FakeDB(episode)

    status = await transcription_service.queue_episode_transcription(
        db=db,
        route=_route(),
        episode_id=12,
        force=True,
        create_task_fn=fake_create_task,
    )

    assert status == "pending"
    assert episode.transcript_status == "pending"
    assert db.commits == 1
    assert len(created_tasks) == 1


@pytest.mark.asyncio
async def test_queue_transcription_does_not_force_duplicate_running_episode():
    created_tasks = []

    def fake_create_task(coro):
        created_tasks.append(coro)
        coro.close()
        return SimpleNamespace()

    episode = SimpleNamespace(
        id=13, transcript_status="pending", audio_url="https://audio"
    )
    db = _FakeDB(episode)

    with pytest.raises(transcription_service.TranscriptionAlreadyRunningError) as exc:
        await transcription_service.queue_episode_transcription(
            db=db,
            route=_route(),
            episode_id=13,
            force=True,
            create_task_fn=fake_create_task,
        )

    assert exc.value.status == "pending"
    assert episode.transcript_status == "pending"
    assert db.commits == 0
    assert created_tasks == []


@pytest.mark.asyncio
async def test_queue_transcription_overload_does_not_mark_episode_pending():
    created_tasks = []
    limiter = BoundedJobLimiter(max_concurrent=1, max_queued=0)
    held = limiter.try_reserve()
    assert held is not None

    def fake_create_task(coro):
        created_tasks.append(coro)
        coro.close()
        return SimpleNamespace()

    episode = SimpleNamespace(
        id=15, transcript_status="none", audio_url="https://audio"
    )
    db = _FakeDB(episode)

    try:
        with pytest.raises(transcription_service.TranscriptionCapacityExceededError):
            await transcription_service.queue_episode_transcription(
                db=db,
                route=_route(),
                episode_id=15,
                create_task_fn=fake_create_task,
                job_limiter=limiter,
            )
    finally:
        await held.release()

    assert episode.transcript_status == "none"
    assert db.commits == 0
    assert created_tasks == []


@pytest.mark.asyncio
async def test_queue_transcription_schedule_failure_reverts_pending_and_releases():
    limiter = BoundedJobLimiter(max_concurrent=1, max_queued=0)
    episode = SimpleNamespace(
        id=16, transcript_status="none", audio_url="https://audio"
    )
    db = _FakeDB(episode)

    def failing_create_task(coro):
        coro.close()
        raise RuntimeError("scheduler unavailable")

    with pytest.raises(RuntimeError, match="scheduler unavailable"):
        await transcription_service.queue_episode_transcription(
            db=db,
            route=_route(),
            episode_id=16,
            create_task_fn=failing_create_task,
            job_limiter=limiter,
        )

    assert episode.transcript_status == "none"
    assert db.commits == 2
    assert limiter.reserved_count == 0


@pytest.mark.asyncio
async def test_queue_transcription_pending_commit_cancellation_reverts_and_releases():
    limiter = BoundedJobLimiter(max_concurrent=1, max_queued=0)
    created_tasks = []
    episode = SimpleNamespace(
        id=17, transcript_status="none", audio_url="https://audio"
    )
    db = _CancellingCommitDB(episode)

    def fake_create_task(coro):
        created_tasks.append(coro)
        coro.close()
        return SimpleNamespace()

    with pytest.raises(asyncio.CancelledError):
        await transcription_service.queue_episode_transcription(
            db=db,
            route=_route(),
            episode_id=17,
            create_task_fn=fake_create_task,
            job_limiter=limiter,
        )

    assert episode.transcript_status == "none"
    assert db.commits == 1
    assert created_tasks == []
    assert limiter.reserved_count == 0


@pytest.mark.asyncio
async def test_queue_transcription_uses_uploaded_audio_url_and_cleanup_path():
    created_tasks = []
    run_kwargs = {}

    def fake_create_task(coro):
        created_tasks.append(coro)
        coro.close()
        return SimpleNamespace()

    def fake_run_transcription_job(**kwargs):
        run_kwargs.update(kwargs)

        async def _noop():
            return None

        return _noop()

    episode = SimpleNamespace(
        id=14, transcript_status="none", audio_url="https://rss.example.com/audio.mp3"
    )
    db = _FakeDB(episode)

    staged = transcription_service.StagedTranscriptionAudio(
        "upload-token",
        Path("/tmp/upload-token.mp3"),
        "https://app.example.com/staged/upload-token",
    )
    status = await transcription_service.queue_episode_transcription(
        db=db,
        route=_route("worker"),
        episode_id=14,
        staged_audio=staged,
        create_task_fn=fake_create_task,
        run_job_fn=fake_run_transcription_job,
    )

    assert status == "pending"
    assert episode.transcript_status == "pending"
    assert len(created_tasks) == 1
    assert run_kwargs.pop("job_reservation") is not None
    assert run_kwargs == {
        "episode_id": 14,
        "audio_url": None,
        "route": _route("worker"),
        "staged_audio": staged,
        "job_id": None,
    }


class _FakeUploadFile:
    def __init__(self, content: bytes, *, filename: str, content_type: str):
        self.filename = filename
        self.content_type = content_type
        self._file = BytesIO(content)

    async def read(self, size: int = -1):
        return self._file.read(size)


class _CancellingUploadFile:
    filename = "episode.mp3"
    content_type = "audio/mpeg"

    def __init__(self):
        self._reads = 0

    async def read(self, size: int = -1):
        _ = size
        self._reads += 1
        if self._reads == 1:
            return b"partial"
        raise asyncio.CancelledError()


@pytest.mark.asyncio
async def test_stage_mobile_transcription_upload_writes_file_and_returns_artifact_url(
    tmp_path,
):
    upload = _FakeUploadFile(
        b"mp3 bytes",
        filename="episode.mp3",
        content_type="audio/mpeg",
    )

    artifact = await transcription_service.stage_mobile_transcription_upload(
        file=upload,
        episode_id=42,
        user_id="u1",
        base_url="https://app.example.com/",
        upload_dir=tmp_path,
        max_bytes=100,
        token_factory=lambda: "upload-token",
    )

    assert artifact.token == "upload-token"
    assert artifact.file_path == tmp_path / "upload-token.mp3"
    assert artifact.file_path.read_bytes() == b"mp3 bytes"
    assert artifact.audio_url == (
        "https://app.example.com/api/podcast/transcription-artifacts/upload-token"
    )
    assert (tmp_path / "upload-token.json").exists()


@pytest.mark.asyncio
async def test_stage_mobile_transcription_upload_cleans_partial_file_on_cancellation(
    tmp_path,
):
    with pytest.raises(asyncio.CancelledError):
        await transcription_service.stage_mobile_transcription_upload(
            file=_CancellingUploadFile(),
            episode_id=42,
            user_id="u1",
            base_url="https://app.example.com/",
            upload_dir=tmp_path,
            max_bytes=100,
            token_factory=lambda: "upload-token",
        )

    assert not (tmp_path / "upload-token.mp3").exists()
    assert not (tmp_path / "upload-token.json").exists()


@pytest.mark.asyncio
async def test_stage_mobile_transcription_upload_cleans_audio_when_metadata_write_is_cancelled(
    tmp_path,
    monkeypatch,
):
    async def fake_run_in_threadpool(func, *args, **kwargs):
        if getattr(func, "__name__", "") == "write_text":
            raise asyncio.CancelledError()
        return func(*args, **kwargs)

    monkeypatch.setattr(
        transcription_service,
        "run_in_threadpool",
        fake_run_in_threadpool,
    )

    upload = _FakeUploadFile(
        b"mp3 bytes",
        filename="episode.mp3",
        content_type="audio/mpeg",
    )

    with pytest.raises(asyncio.CancelledError):
        await transcription_service.stage_mobile_transcription_upload(
            file=upload,
            episode_id=42,
            user_id="u1",
            base_url="https://app.example.com/",
            upload_dir=tmp_path,
            max_bytes=100,
            token_factory=lambda: "upload-token",
        )

    assert not (tmp_path / "upload-token.mp3").exists()
    assert not (tmp_path / "upload-token.json").exists()


@pytest.mark.asyncio
async def test_stage_mobile_transcription_upload_rejects_oversized_file(tmp_path):
    upload = _FakeUploadFile(
        b"too large",
        filename="episode.mp3",
        content_type="audio/mpeg",
    )

    with pytest.raises(transcription_service.MobileTranscriptionUploadError) as exc:
        await transcription_service.stage_mobile_transcription_upload(
            file=upload,
            episode_id=42,
            user_id="u1",
            base_url="https://app.example.com/",
            upload_dir=tmp_path,
            max_bytes=3,
            token_factory=lambda: "upload-token",
        )

    assert "too large" in str(exc.value).lower()
    assert not (tmp_path / "upload-token.mp3").exists()


@pytest.mark.asyncio
async def test_save_episode_transcription_result_updates_episode():
    episode = SimpleNamespace(
        id=21,
        transcript_status="processing",
        transcript_text=None,
        transcript_segments=None,
    )
    db = _FakeDB(episode)
    segments = [{"start": 0.0, "end": 1.2, "text": "hello"}]

    await transcription_service.save_episode_transcription_result(
        db=db,
        episode_id=21,
        full_text="hello",
        segments=segments,
    )

    assert episode.transcript_status == "completed"
    assert episode.transcript_text == "hello"
    assert episode.transcript_segments == segments
    assert db.commits == 1


@pytest.mark.asyncio
async def test_save_episode_transcription_result_raises_for_unknown_episode():
    db = _FakeDB(None)

    with pytest.raises(transcription_service.EpisodeNotFoundError):
        await transcription_service.save_episode_transcription_result(
            db=db,
            episode_id=99,
            full_text="missing",
            segments=[],
        )

    assert db.commits == 0


@pytest.mark.asyncio
async def test_run_transcription_job_streams_download_and_writes_chunks_via_threadpool(
    tmp_path,
    monkeypatch,
):
    status_updates = []
    temp_dir = tmp_path / "podcast_transcribe_tmp"
    temp_dir.mkdir()

    class _FakeUpdateResult:
        def where(self, *args, **kwargs):
            _ = (args, kwargs)
            return self

        def values(self, **kwargs):
            status_updates.append(kwargs)
            return self

    class _FakeSession:
        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

        async def execute(self, stmt):
            _ = stmt

        async def commit(self):
            pass

    class _FakeSessionFactory:
        def __call__(self):
            return _FakeSession()

    class _FakeResponse:
        status_code = 200
        headers = {}

        def raise_for_status(self):
            pass

        async def aiter_bytes(self):
            yield b"abc"
            yield b"def"

        async def aclose(self):
            pass

    class _FakeUpstreamClient:
        async def aclose(self):
            pass

    class _FakeSegment:
        def to_dict(self):
            return {"start": 0.0, "end": 1.0, "text": "hello"}

    class _FakeResult:
        full_text = "hello"
        segments = [_FakeSegment()]

    class _FakeAudioInput:
        def __init__(self, path):
            self.path = path
            self.cleaned = False

        @classmethod
        def from_file(cls, path):
            return cls(path)

        def cleanup(self):
            self.cleaned = True

    threadpool_calls = []

    async def fake_run_in_threadpool(func, *args, **kwargs):
        threadpool_calls.append(getattr(func, "__name__", repr(func)))
        if getattr(func, "__name__", "") == "do_transcription":
            return _FakeResult()
        return func(*args, **kwargs)

    monkeypatch.setattr(
        transcription_service.tempfile, "mkdtemp", lambda prefix: str(temp_dir)
    )
    monkeypatch.setattr(
        transcription_service, "update", lambda _model: _FakeUpdateResult()
    )

    async def fake_send_upstream_request(**kwargs):
        assert kwargs["method"] == "GET"
        assert kwargs["audio_url"] == "https://example.com/audio.mp3"
        return _FakeUpstreamClient(), _FakeResponse()

    monkeypatch.setattr(
        transcription_service,
        "send_upstream_request_with_retry",
        fake_send_upstream_request,
    )

    await transcription_service.run_transcription_job(
        episode_id=42,
        route=_route("worker"),
        audio_url="https://example.com/audio.mp3",
        session_factory=_FakeSessionFactory(),
        run_in_threadpool_fn=fake_run_in_threadpool,
        audio_input_cls=_FakeAudioInput,
    )

    assert not (temp_dir / "audio.mp3").exists()
    assert not temp_dir.exists()
    assert "_append_bytes_to_file" in threadpool_calls
    assert status_updates[0]["transcript_status"] == "processing"
    assert status_updates[-1]["transcript_status"] == "completed"


@pytest.mark.asyncio
async def test_run_transcription_job_cancels_asr_before_releasing_reservation(
    tmp_path,
    monkeypatch,
):
    status_updates = []
    asr_started = asyncio.Event()
    asr_cancelled = asyncio.Event()
    asr_task_holder = {}
    limiter = BoundedJobLimiter(max_concurrent=1, max_queued=0)
    reservation = limiter.try_reserve()
    assert reservation is not None
    audio_path = tmp_path / "audio.mp3"
    audio_path.write_bytes(b"audio")

    class _FakeUpdateResult:
        def where(self, *args, **kwargs):
            _ = (args, kwargs)
            return self

        def values(self, **kwargs):
            status_updates.append(kwargs)
            return self

    class _FakeSession:
        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

        async def execute(self, stmt):
            _ = stmt

        async def commit(self):
            pass

    class _FakeSessionFactory:
        def __call__(self):
            return _FakeSession()

    class _FakeAudioInput:
        @classmethod
        def from_url(cls, url):
            assert url == "https://app.invalid/audio"
            return cls()

        def cleanup(self):
            pass

    async def fake_run_in_threadpool(func, *args, **kwargs):
        _ = (args, kwargs)
        if getattr(func, "__name__", "") != "do_transcription":
            return func(*args, **kwargs)
        asr_task_holder["task"] = asyncio.current_task()
        asr_started.set()
        try:
            await asyncio.Event().wait()
        except asyncio.CancelledError:
            asr_cancelled.set()
            raise

    monkeypatch.setattr(
        transcription_service, "update", lambda _model: _FakeUpdateResult()
    )

    task = asyncio.create_task(
        transcription_service.run_transcription_job(
            episode_id=43,
            audio_url=None,
            route=_route("worker"),
            staged_audio=transcription_service.StagedTranscriptionAudio(
                "staged-token", audio_path, "https://app.invalid/audio"
            ),
            session_factory=_FakeSessionFactory(),
            run_in_threadpool_fn=fake_run_in_threadpool,
            audio_input_cls=_FakeAudioInput,
            job_reservation=reservation,
        )
    )
    await asyncio.wait_for(asr_started.wait(), timeout=5)
    task.cancel()

    with pytest.raises(asyncio.CancelledError):
        await task

    assert asr_cancelled.is_set()
    assert asr_task_holder["task"].done()
    assert status_updates[0]["transcript_status"] == "processing"
    assert status_updates[-1]["transcript_status"] == "failed"
    assert limiter.reserved_count == 0
    assert audio_path.exists()
