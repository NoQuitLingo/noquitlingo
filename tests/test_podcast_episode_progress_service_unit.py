import pytest

from app.models.content.podcast_orm import PodcastEpisode, PodcastFeed
from app.services.content.podcast_progress_service import podcast_progress_service


async def _create_episode(db_session, guid="progress-episode", duration=1000):
    feed = PodcastFeed(rss_url=f"https://example.com/{guid}.xml", title="Feed")
    db_session.add(feed)
    await db_session.flush()
    episode = PodcastEpisode(
        feed_id=feed.id,
        guid=guid,
        title="Episode",
        audio_url="https://cdn.example.com/audio.mp3",
        duration_seconds=duration,
    )
    db_session.add(episode)
    await db_session.commit()
    return episode


@pytest.mark.asyncio
async def test_progress_resume_can_decrease_but_furthest_does_not(db_session):
    episode = await _create_episode(db_session)

    first = await podcast_progress_service.upsert_progress(
        db_session,
        user_id="u1",
        episode_id=episode.id,
        position_seconds=850,
        duration_seconds=1000,
        is_finished=False,
        last_mode="podcast_normal",
    )
    assert first.resume_position_seconds == pytest.approx(850)
    assert first.furthest_position_seconds == pytest.approx(850)

    second = await podcast_progress_service.upsert_progress(
        db_session,
        user_id="u1",
        episode_id=episode.id,
        position_seconds=80,
        duration_seconds=1000,
        is_finished=False,
        last_mode="podcast_normal",
    )

    assert second.resume_position_seconds == pytest.approx(80)
    assert second.furthest_position_seconds == pytest.approx(850)
    assert second.progress_percent == 85
    assert second.is_finished is False


@pytest.mark.asyncio
async def test_progress_marks_effective_completion_at_99_percent(db_session):
    episode = await _create_episode(db_session, guid="finish-episode", duration=1000)

    progress = await podcast_progress_service.upsert_progress(
        db_session,
        user_id="u1",
        episode_id=episode.id,
        position_seconds=995,
        duration_seconds=1000,
        is_finished=False,
        last_mode="podcast_normal",
    )

    assert progress.resume_position_seconds == pytest.approx(995)
    assert progress.furthest_position_seconds == pytest.approx(995)
    assert progress.progress_percent == 100
    assert progress.is_finished is True
