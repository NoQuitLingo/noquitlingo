import pytest

from app.models.content.podcast_orm import PodcastEpisode, PodcastFeed
from app.services.content.podcast.podcast_progress_service import podcast_progress_service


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
async def test_progress_position_can_decrease_and_progress_follows_current_position(
    db_session,
):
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
    assert first.position_seconds == pytest.approx(850)
    assert first.progress_percent == pytest.approx(85.0)

    second = await podcast_progress_service.upsert_progress(
        db_session,
        user_id="u1",
        episode_id=episode.id,
        position_seconds=80,
        duration_seconds=1000,
        is_finished=False,
        last_mode="podcast_normal",
    )

    assert second.position_seconds == pytest.approx(80)
    assert second.progress_percent == pytest.approx(8.0)
    assert second.is_finished is False


@pytest.mark.asyncio
async def test_progress_preserves_finished_after_later_replay_position(db_session):
    episode = await _create_episode(db_session, guid="finish-episode", duration=1000)

    finished = await podcast_progress_service.upsert_progress(
        db_session,
        user_id="u1",
        episode_id=episode.id,
        position_seconds=1000,
        duration_seconds=1000,
        is_finished=True,
        last_mode="podcast_normal",
    )

    assert finished.position_seconds == pytest.approx(1000)
    assert finished.progress_percent == pytest.approx(100.0)
    assert finished.is_finished is True

    rewound = await podcast_progress_service.upsert_progress(
        db_session,
        user_id="u1",
        episode_id=episode.id,
        position_seconds=120,
        duration_seconds=1000,
        is_finished=False,
        last_mode="podcast_normal",
    )

    assert rewound.position_seconds == pytest.approx(120)
    assert rewound.progress_percent == pytest.approx(12.0)
    assert rewound.is_finished is True


@pytest.mark.asyncio
async def test_progress_requires_explicit_finished_flag_near_end(
    db_session,
):
    episode = await _create_episode(db_session, guid="threshold-episode", duration=1000)

    almost_finished = await podcast_progress_service.upsert_progress(
        db_session,
        user_id="u1",
        episode_id=episode.id,
        position_seconds=996,
        duration_seconds=1000,
        is_finished=False,
        last_mode="podcast_normal",
    )

    assert almost_finished.position_seconds == pytest.approx(996)
    assert almost_finished.progress_percent == pytest.approx(99.6)
    assert almost_finished.is_finished is False

    near_end = await podcast_progress_service.upsert_progress(
        db_session,
        user_id="u1",
        episode_id=episode.id,
        position_seconds=997,
        duration_seconds=1000,
        is_finished=False,
        last_mode="podcast_normal",
    )

    assert near_end.position_seconds == pytest.approx(997)
    assert near_end.progress_percent == pytest.approx(99.7)
    assert near_end.is_finished is False

    finished = await podcast_progress_service.upsert_progress(
        db_session,
        user_id="u1",
        episode_id=episode.id,
        position_seconds=997,
        duration_seconds=1000,
        is_finished=True,
        last_mode="podcast_normal",
    )

    assert finished.is_finished is True


@pytest.mark.asyncio
async def test_progress_does_not_finish_short_episode_at_zero(db_session):
    episode = await _create_episode(db_session, guid="short-episode", duration=2)

    progress = await podcast_progress_service.upsert_progress(
        db_session,
        user_id="u1",
        episode_id=episode.id,
        position_seconds=0,
        duration_seconds=2,
        is_finished=False,
        last_mode="podcast_normal",
    )

    assert progress.position_seconds == pytest.approx(0)
    assert progress.progress_percent == pytest.approx(0.0)
    assert progress.is_finished is False
