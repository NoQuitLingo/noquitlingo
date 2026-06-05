from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy.exc import IntegrityError

from app.models.content.podcast_orm import PodcastEpisode, PodcastEpisodeProgress, PodcastFeed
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


@pytest.mark.asyncio
async def test_progress_version_starts_at_one_and_increments_on_changed_write(
    db_session,
):
    episode = await _create_episode(db_session, guid="version-episode", duration=1000)

    created = await podcast_progress_service.upsert_progress(
        db_session,
        user_id="u1",
        episode_id=episode.id,
        position_seconds=10,
        duration_seconds=1000,
        is_finished=False,
        last_mode="podcast_normal",
    )

    assert created.progress_version == 1

    updated = await podcast_progress_service.upsert_progress(
        db_session,
        user_id="u1",
        episode_id=episode.id,
        position_seconds=25,
        duration_seconds=1000,
        is_finished=False,
        last_mode="podcast_normal",
    )

    assert updated.position_seconds == pytest.approx(25)
    assert updated.progress_version == 2


@pytest.mark.asyncio
async def test_stale_completion_sync_sticky_merges_finished_without_rewinding_timestamp(
    db_session,
):
    episode = await _create_episode(db_session, guid="stale-completion", duration=1000)
    newer_server_time = datetime(2026, 1, 1, 12, 0, tzinfo=timezone.utc)
    stale_device_time = newer_server_time - timedelta(hours=1)
    progress = await podcast_progress_service.upsert_progress(
        db_session,
        user_id="u1",
        episode_id=episode.id,
        position_seconds=120,
        duration_seconds=900,
        is_finished=False,
        device_id="server-device",
        timestamp=newer_server_time,
    )
    assert progress.is_finished is False

    result = await podcast_progress_service.sync_completion_position(
        db_session,
        user_id="u1",
        episode_id=episode.id,
        position_seconds=998,
        duration_seconds=1000,
        timestamp=stale_device_time,
        device_id="android-background",
        device_type="mobile",
        playback_rate=1.0,
    )

    assert result.outcome == "applied"
    assert result.state.is_finished is True
    assert result.state.position_seconds == pytest.approx(998)
    assert result.state.duration_seconds == pytest.approx(1000)
    assert result.state.last_synced_at == newer_server_time
    assert result.state.progress_version == 2


@pytest.mark.asyncio
async def test_completion_sync_retries_after_concurrent_progress_insert():
    concurrent = PodcastEpisodeProgress(
        user_id="u1",
        episode_id=42,
        position_seconds=10,
        duration_seconds=100,
        is_finished=False,
        progress_version=1,
        last_synced_at=datetime(2026, 1, 1, tzinfo=timezone.utc),
        playback_rate=1.0,
    )

    class FakeResult:
        def __init__(self, value):
            self.value = value

        def scalar_one_or_none(self):
            return self.value

    class RaceDb:
        def __init__(self):
            self.execute_count = 0
            self.commit_count = 0
            self.rollback_count = 0

        async def execute(self, _statement):
            self.execute_count += 1
            return FakeResult(None if self.execute_count == 1 else concurrent)

        def add(self, _row):
            return None

        async def commit(self):
            self.commit_count += 1
            if self.commit_count == 1:
                raise IntegrityError("insert", {}, Exception("unique"))

        async def rollback(self):
            self.rollback_count += 1

        async def refresh(self, _row):
            return None

    db = RaceDb()

    result = await podcast_progress_service.sync_completion_position(
        db,  # type: ignore[arg-type]
        user_id="u1",
        episode_id=42,
        position_seconds=100,
        duration_seconds=100,
        timestamp=datetime(2026, 1, 1, 0, 1, tzinfo=timezone.utc),
        device_id="android-background",
        device_type="mobile",
        playback_rate=1.0,
    )

    assert db.rollback_count == 1
    assert db.commit_count == 2
    assert result.outcome == "applied"
    assert result.state.is_finished is True
    assert result.state.position_seconds == pytest.approx(100)


@pytest.mark.asyncio
async def test_conditional_progress_repair_applies_only_when_expected_state_matches(
    db_session,
):
    episode = await _create_episode(db_session, guid="conditional-repair", duration=1000)
    initial = await podcast_progress_service.upsert_progress(
        db_session,
        user_id="u1",
        episode_id=episode.id,
        position_seconds=200,
        duration_seconds=1000,
        is_finished=False,
        device_id="server-device",
    )
    initial_version = initial.progress_version

    applied = await podcast_progress_service.repair_progress_if_unchanged(
        db_session,
        user_id="u1",
        episode_id=episode.id,
        position_seconds=260,
        duration_seconds=1000,
        device_id="android-background",
        device_type="mobile",
        playback_rate=1.0,
        expected={
            "exists": True,
            "progress_version": initial_version,
            "position_seconds": 200,
            "is_finished": False,
        },
    )

    assert applied.outcome == "applied"
    assert applied.state.position_seconds == pytest.approx(260)
    assert applied.state.progress_version == initial_version + 1

    conflict = await podcast_progress_service.repair_progress_if_unchanged(
        db_session,
        user_id="u1",
        episode_id=episode.id,
        position_seconds=100,
        duration_seconds=1000,
        device_id="android-background",
        device_type="mobile",
        playback_rate=1.0,
        expected={
            "exists": True,
            "progress_version": initial_version,
            "position_seconds": 200,
            "is_finished": False,
        },
    )

    assert conflict.outcome == "conflict"
    assert conflict.state.position_seconds == pytest.approx(260)
    assert conflict.state.progress_version == initial_version + 1


@pytest.mark.asyncio
async def test_conditional_progress_repair_insert_if_absent_is_atomic_contract(
    db_session,
):
    episode = await _create_episode(db_session, guid="conditional-insert", duration=1000)

    inserted = await podcast_progress_service.repair_progress_if_unchanged(
        db_session,
        user_id="u1",
        episode_id=episode.id,
        position_seconds=45,
        duration_seconds=1000,
        device_id="android-background",
        device_type="mobile",
        playback_rate=1.0,
        expected={"exists": False},
    )

    assert inserted.outcome == "applied"
    assert inserted.state.exists is True
    assert inserted.state.position_seconds == pytest.approx(45)
    assert inserted.state.progress_version == 1

    conflict = await podcast_progress_service.repair_progress_if_unchanged(
        db_session,
        user_id="u1",
        episode_id=episode.id,
        position_seconds=60,
        duration_seconds=1000,
        device_id="android-background",
        device_type="mobile",
        playback_rate=1.0,
        expected={"exists": False},
    )

    assert conflict.outcome == "conflict"
    assert conflict.state.position_seconds == pytest.approx(45)
