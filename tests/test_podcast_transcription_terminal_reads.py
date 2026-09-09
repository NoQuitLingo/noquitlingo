from datetime import timedelta

import pytest

from app.api.routers.content_interfaces import podcast_transcription_routes as router
from app.api.routers.content_interfaces import content_player
from app.core.datetime_utils import utc_now
from app.models.content.podcast_orm import (
    PodcastEpisode,
    PodcastFeed,
    PodcastFeedSubscription,
    PodcastTranscriptionJob,
)
from app.models.content.podcast_schemas import PodcastTranscriptionJobBatchRequest
from app.services.content.podcast import podcast_transcription_service as service


@pytest.mark.asyncio
async def test_published_revision_is_atomic_shared_content_and_independent_of_running_task(
    db_session,
):
    episode = await _episode(db_session, subscribed=False)
    await db_session.commit()

    async def read():
        return await router.get_current_transcription_jobs_batch(
            req=PodcastTranscriptionJobBatchRequest(episode_ids=[episode.id]),
            user_id="u1",
            db=db_session,
        )

    initial = (await read()).transcripts[episode.id]
    assert initial.revision == "missing"
    assert initial.available is False
    segments = [{"start_time": 0, "end_time": 1, "text": "Published caption"}]
    await service.save_episode_transcription_result(
        db=db_session,
        episode_id=episode.id,
        full_text="Published caption",
        segments=segments,
    )
    first = (await read()).transcripts[episode.id]
    assert len(first.revision) == 64 and first.available is True
    # A new/failed task does not delete the last published subtitle content.
    episode.transcript_status = "processing"
    await db_session.commit()
    assert (await read()).transcripts[episode.id] == first
    bundle = await content_player._get_podcast_player_content(
        episode.id, "u1", db_session
    )
    assert bundle["metadata"]["transcript_revision"] == first.revision
    assert bundle["blocks"][0]["text"] == "Published caption"
    await service.save_episode_transcription_result(
        db=db_session,
        episode_id=episode.id,
        full_text="Next caption",
        segments=[{**segments[0], "text": "Next caption"}],
    )
    second = (await read()).transcripts[episode.id]
    assert second.revision != first.revision
    await service.save_episode_transcription_result(
        db=db_session, episode_id=episode.id, full_text="", segments=[]
    )
    assert (await read()).transcripts[episode.id].available is False


async def _episode(db, *, subscribed=True, suffix="one"):
    feed = PodcastFeed(rss_url=f"https://fixture.invalid/{suffix}", title=suffix)
    db.add(feed)
    await db.flush()
    episode = PodcastEpisode(
        feed_id=feed.id,
        guid=suffix,
        title=suffix,
        audio_url="https://fixture.invalid/audio",
    )
    db.add(episode)
    if subscribed:
        db.add(PodcastFeedSubscription(user_id="u1", feed_id=feed.id))
    await db.flush()
    return episode


@pytest.mark.asyncio
async def test_actual_batch_reads_terminal_job_and_omits_other_user_and_unsubscribed(
    db_session,
):
    episode = await _episode(db_session)
    private = await _episode(db_session, subscribed=False, suffix="private")
    now = utc_now()
    db_session.add_all(
        [
            PodcastTranscriptionJob(
                id="older",
                user_id="u1",
                episode_id=episode.id,
                status="failed",
                created_at=now - timedelta(days=1),
            ),
            PodcastTranscriptionJob(
                id="completed",
                user_id="u1",
                episode_id=episode.id,
                status="completed",
                created_at=now,
                completed_at=now,
            ),
            PodcastTranscriptionJob(
                id="foreign",
                user_id="u2",
                episode_id=episode.id,
                status="completed",
                created_at=now + timedelta(seconds=1),
            ),
            PodcastTranscriptionJob(
                id="inaccessible",
                user_id="u1",
                episode_id=private.id,
                status="completed",
                created_at=now,
            ),
        ]
    )
    await db_session.commit()
    response = await router.get_current_transcription_jobs_batch(
        req=PodcastTranscriptionJobBatchRequest(
            episode_ids=[episode.id, private.id, 999999]
        ),
        user_id="u1",
        db=db_session,
    )
    assert set(response.jobs) == {episode.id}
    assert response.jobs[episode.id].id == "completed"
    assert response.jobs[episode.id].status == "completed"
    # Queue admission and /current retain their existing active-only semantics.
    assert (
        await service.get_current_transcription_job(
            db=db_session, user_id="u1", episode_id=episode.id
        )
        is None
    )


@pytest.mark.asyncio
async def test_actual_batch_observes_running_then_failed_with_same_job_id(db_session):
    episode = await _episode(db_session)
    now = utc_now()
    job = PodcastTranscriptionJob(
        id="retry",
        user_id="u1",
        episode_id=episode.id,
        status="running",
        created_at=now,
        updated_at=now,
    )
    db_session.add_all(
        [
            job,
            PodcastTranscriptionJob(
                id="old-completed",
                user_id="u1",
                episode_id=episode.id,
                status="completed",
                created_at=now - timedelta(days=1),
            ),
        ]
    )
    await db_session.commit()

    async def read():
        return await router.get_current_transcription_jobs_batch(
            req=PodcastTranscriptionJobBatchRequest(episode_ids=[episode.id]),
            user_id="u1",
            db=db_session,
        )

    assert (await read()).jobs[episode.id].status == "running"
    job.status = "failed"
    job.completed_at = now
    await db_session.commit()
    terminal = (await read()).jobs[episode.id]
    assert terminal.id == "retry"
    assert terminal.status == "failed"


@pytest.mark.asyncio
async def test_actual_batch_reports_stale_interrupted_task_instead_of_silently_dropping_it(
    db_session,
):
    episode = await _episode(db_session)
    episode.transcript_status = "pending"
    db_session.add(
        PodcastTranscriptionJob(
            id="stale",
            user_id="u1",
            episode_id=episode.id,
            status="queued",
            updated_at=utc_now() - timedelta(hours=7),
        )
    )
    await db_session.commit()
    response = await router.get_current_transcription_jobs_batch(
        req=PodcastTranscriptionJobBatchRequest(episode_ids=[episode.id]),
        user_id="u1",
        db=db_session,
    )
    assert response.jobs[episode.id].status == "interrupted"
    assert response.jobs[episode.id].error_code == "stale"


@pytest.mark.asyncio
async def test_legacy_same_second_jobs_use_terminal_instant_before_random_id(
    db_session,
):
    episode = await _episode(db_session)
    now = utc_now()
    created = now.replace(microsecond=0)
    db_session.add_all(
        [
            PodcastTranscriptionJob(
                id="z-older",
                user_id="u1",
                episode_id=episode.id,
                status="completed",
                created_at=created,
                completed_at=created,
            ),
            PodcastTranscriptionJob(
                id="a-newer",
                user_id="u1",
                episode_id=episode.id,
                status="failed",
                created_at=created,
                completed_at=created + timedelta(microseconds=1),
            ),
        ]
    )
    await db_session.commit()
    jobs = await service.list_latest_transcription_jobs(
        db=db_session, user_id="u1", episode_ids=[episode.id]
    )
    assert [job.id for job in jobs] == ["a-newer"]
