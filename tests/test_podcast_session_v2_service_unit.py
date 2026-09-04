from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import func, select

from app.models.content.podcast_orm import (
    PodcastEpisode,
    PodcastFeed,
    PodcastListeningSession,
)
from app.models.learning.learning_orm import ContentActivityDaily
from app.services.content.podcast import (
    podcast_session_service as podcast_session_service_module,
)
from app.services.content.podcast.podcast_service import podcast_service


async def _create_episode(db_session, suffix: str) -> PodcastEpisode:
    feed = PodcastFeed(
        rss_url=f"https://example.com/{suffix}.xml",
        title=f"Feed {suffix}",
    )
    episode = PodcastEpisode(
        feed=feed,
        guid=f"guid-{suffix}",
        title=f"Episode {suffix}",
        audio_url=f"https://example.com/{suffix}.mp3",
        transcript_status="none",
    )
    db_session.add(feed)
    db_session.add(episode)
    await db_session.commit()
    await db_session.refresh(episode)
    return episode


@pytest.mark.asyncio
async def test_v2_ingest_in_order_accumulates(db_session):
    episode = await _create_episode(db_session, "in-order")
    session, token = await podcast_service.start_listening_session_v2(
        db_session,
        user_id="u1",
        episode_id=episode.id,
        listening_mode="normal",
    )

    r1 = await podcast_service.ingest_listening_snapshot_v2(
        db_session,
        session_id=session.id,
        session_token=token,
        seq=1,
        client_ts_ms=1_000,
        position_seconds=10,
        playback_rate=1.0,
        is_playing=True,
        reason="heartbeat",
        user_id="u1",
    )
    r2 = await podcast_service.ingest_listening_snapshot_v2(
        db_session,
        session_id=session.id,
        session_token=token,
        seq=2,
        client_ts_ms=6_000,
        position_seconds=15,
        playback_rate=1.0,
        is_playing=True,
        reason="heartbeat",
        user_id="u1",
    )
    r3 = await podcast_service.ingest_listening_snapshot_v2(
        db_session,
        session_id=session.id,
        session_token=token,
        seq=3,
        client_ts_ms=11_000,
        position_seconds=20,
        playback_rate=1.0,
        is_playing=False,
        reason="pause",
        user_id="u1",
    )

    assert r1 is not None and r1["applied_delta_seconds"] == 0
    assert r2 is not None and r2["applied_delta_seconds"] == 5
    assert r3 is not None and r3["applied_delta_seconds"] == 5
    assert r3["server_total_active_seconds"] == 10

    rows = (
        (
            await db_session.execute(
                select(ContentActivityDaily).where(
                    ContentActivityDaily.user_id == "u1",
                    ContentActivityDaily.source_type == "podcast",
                    ContentActivityDaily.source_id == str(episode.id),
                    ContentActivityDaily.mode == "podcast_normal",
                )
            )
        )
        .scalars()
        .all()
    )
    assert len(rows) == 1
    assert rows[0].active_seconds == 10


@pytest.mark.asyncio
async def test_v2_ingest_duplicate_and_out_of_order_are_noop(db_session):
    episode = await _create_episode(db_session, "dedupe")
    session, token = await podcast_service.start_listening_session_v2(
        db_session,
        user_id="u1",
        episode_id=episode.id,
        listening_mode="normal",
    )

    await podcast_service.ingest_listening_snapshot_v2(
        db_session,
        session_id=session.id,
        session_token=token,
        seq=1,
        client_ts_ms=1_000,
        position_seconds=5,
        playback_rate=1.0,
        is_playing=True,
        reason="heartbeat",
        user_id="u1",
    )
    await podcast_service.ingest_listening_snapshot_v2(
        db_session,
        session_id=session.id,
        session_token=token,
        seq=3,
        client_ts_ms=11_000,
        position_seconds=15,
        playback_rate=1.0,
        is_playing=True,
        reason="heartbeat",
        user_id="u1",
    )

    duplicate = await podcast_service.ingest_listening_snapshot_v2(
        db_session,
        session_id=session.id,
        session_token=token,
        seq=3,
        client_ts_ms=12_000,
        position_seconds=16,
        playback_rate=1.0,
        is_playing=True,
        reason="heartbeat",
        user_id="u1",
    )
    out_of_order = await podcast_service.ingest_listening_snapshot_v2(
        db_session,
        session_id=session.id,
        session_token=token,
        seq=2,
        client_ts_ms=6_000,
        position_seconds=10,
        playback_rate=1.0,
        is_playing=True,
        reason="heartbeat",
        user_id="u1",
    )

    assert duplicate is not None and duplicate["accepted"] is False
    assert out_of_order is not None and out_of_order["accepted"] is False

    session_row = await db_session.get(PodcastListeningSession, session.id)
    assert session_row is not None
    assert session_row.last_seq == 3

    activity_seconds = await db_session.scalar(
        select(func.coalesce(func.sum(ContentActivityDaily.active_seconds), 0)).where(
            ContentActivityDaily.user_id == "u1",
            ContentActivityDaily.source_type == "podcast",
            ContentActivityDaily.source_id == str(episode.id),
        )
    )
    assert activity_seconds == 10


@pytest.mark.asyncio
async def test_native_catchup_idempotently_records_daily_activity(db_session):
    episode = await _create_episode(db_session, "native-catchup")
    occurred_at = datetime(2026, 6, 15, 16, 29, tzinfo=timezone.utc)

    first = await podcast_service.record_native_listening_catchup(
        db_session,
        user_id="u1",
        episode_id=episode.id,
        idempotency_key="test-native-scope:run-1:progress:12",
        from_position_seconds=120,
        to_position_seconds=420,
        occurred_at=occurred_at,
        playback_rate=1.5,
        listening_mode="normal",
        timezone_name="Asia/Shanghai",
    )
    duplicate = await podcast_service.record_native_listening_catchup(
        db_session,
        user_id="u1",
        episode_id=episode.id,
        idempotency_key="test-native-scope:run-1:progress:12",
        from_position_seconds=120,
        to_position_seconds=420,
        occurred_at=occurred_at,
        playback_rate=1.5,
        listening_mode="normal",
        timezone_name="Asia/Shanghai",
    )

    assert first == {
        "accepted": True,
        "applied_delta_seconds": 200,
        "equivalent": False,
    }
    assert duplicate == {
        "accepted": True,
        "applied_delta_seconds": 0,
        "equivalent": True,
    }

    sessions = (
        (
            await db_session.execute(
                select(PodcastListeningSession).where(
                    PodcastListeningSession.user_id == "u1",
                    PodcastListeningSession.episode_id == episode.id,
                )
            )
        )
        .scalars()
        .all()
    )
    activity_rows = (
        (
            await db_session.execute(
                select(ContentActivityDaily).where(
                    ContentActivityDaily.user_id == "u1",
                    ContentActivityDaily.source_type == "podcast",
                    ContentActivityDaily.source_id == str(episode.id),
                )
            )
        )
        .scalars()
        .all()
    )

    assert len(sessions) == 1
    assert sessions[0].tracking_version == 2
    assert sessions[0].listening_mode == "normal"
    assert sessions[0].timezone == "Asia/Shanghai"
    assert sessions[0].total_active_seconds == 200
    assert sessions[0].started_at.replace(
        tzinfo=timezone.utc
    ) == occurred_at - timedelta(seconds=200)
    assert sessions[0].ended_at.replace(tzinfo=timezone.utc) == occurred_at
    assert len(activity_rows) == 1
    assert activity_rows[0].mode == "podcast_normal"
    assert activity_rows[0].local_date.isoformat() == "2026-06-16"
    assert activity_rows[0].active_seconds == 200


def test_session_token_hash_has_unique_user_index():
    indexes = PodcastListeningSession.__table__.indexes

    assert any(
        index.name == "uq_pls_user_session_token_hash"
        and index.unique
        and [column.name for column in index.columns]
        == ["user_id", "session_token_hash"]
        for index in indexes
    )


@pytest.mark.asyncio
async def test_v2_ingest_previous_not_playing_yields_zero_delta(db_session):
    episode = await _create_episode(db_session, "not-playing")
    session, token = await podcast_service.start_listening_session_v2(
        db_session,
        user_id="u1",
        episode_id=episode.id,
    )

    first = await podcast_service.ingest_listening_snapshot_v2(
        db_session,
        session_id=session.id,
        session_token=token,
        seq=1,
        client_ts_ms=1_000,
        position_seconds=1,
        playback_rate=1.0,
        is_playing=False,
        reason="manual",
        user_id="u1",
    )
    second = await podcast_service.ingest_listening_snapshot_v2(
        db_session,
        session_id=session.id,
        session_token=token,
        seq=2,
        client_ts_ms=6_000,
        position_seconds=2,
        playback_rate=1.0,
        is_playing=False,
        reason="manual",
        user_id="u1",
    )

    assert first is not None and first["applied_delta_seconds"] == 0
    assert second is not None and second["applied_delta_seconds"] == 0
    assert second["server_total_active_seconds"] == 0
    activity_count = await db_session.scalar(
        select(func.count(ContentActivityDaily.id)).where(
            ContentActivityDaily.user_id == "u1",
            ContentActivityDaily.source_type == "podcast",
            ContentActivityDaily.source_id == str(episode.id),
        )
    )
    assert activity_count == 0


@pytest.mark.asyncio
async def test_v2_ingest_rejects_other_user_session(db_session):
    episode = await _create_episode(db_session, "ownership")
    session, token = await podcast_service.start_listening_session_v2(
        db_session,
        user_id="owner",
        episode_id=episode.id,
    )

    result = await podcast_service.ingest_listening_snapshot_v2(
        db_session,
        session_id=session.id,
        session_token=token,
        seq=1,
        client_ts_ms=int(datetime.utcnow().timestamp() * 1000),
        position_seconds=10,
        playback_rate=1.0,
        is_playing=True,
        reason="heartbeat",
        user_id="other-user",
    )

    assert result is None


@pytest.mark.asyncio
async def test_v2_end_does_not_force_episode_finished(db_session):
    episode = await _create_episode(db_session, "end-not-finished")
    session, token = await podcast_service.start_listening_session_v2(
        db_session,
        user_id="u1",
        episode_id=episode.id,
        listening_mode="intensive",
    )

    await podcast_service.ingest_listening_snapshot_v2(
        db_session,
        session_id=session.id,
        session_token=token,
        seq=1,
        client_ts_ms=1_000,
        position_seconds=30,
        playback_rate=1.0,
        is_playing=True,
        reason="heartbeat",
        user_id="u1",
    )

    await podcast_service.end_listening_session_v2(
        db_session,
        session_id=session.id,
        session_token=token,
        seq=2,
        client_ts_ms=6_000,
        position_seconds=40,
        playback_rate=1.0,
        is_playing=False,
        reason="end",
        is_finished=False,
        user_id="u1",
    )

    state = await podcast_service.get_episode_state(db_session, "u1", episode.id)
    assert state is not None
    assert state.current_position_seconds == pytest.approx(40.0)
    assert state.is_finished is False


@pytest.mark.asyncio
async def test_v2_finished_end_bumps_content_cache_for_continue_items(
    db_session, monkeypatch
):
    episode = await _create_episode(db_session, "finished-cache-bump")
    session, token = await podcast_service.start_listening_session_v2(
        db_session,
        user_id="u1",
        episode_id=episode.id,
        listening_mode="normal",
    )

    bumped = []

    async def fake_bump_version(domain: str, user_id: str) -> int:
        bumped.append((domain, user_id))
        return len(bumped)

    monkeypatch.setattr(
        podcast_session_service_module.cache_service,
        "bump_version",
        fake_bump_version,
    )

    await podcast_service.end_listening_session_v2(
        db_session,
        session_id=session.id,
        session_token=token,
        seq=1,
        client_ts_ms=1_000,
        position_seconds=60,
        playback_rate=1.0,
        is_playing=False,
        reason="end",
        is_finished=True,
        user_id="u1",
    )

    assert ("content", "u1") in bumped


@pytest.mark.asyncio
async def test_v2_ingest_lower_position_updates_single_current_position(db_session):
    episode = await _create_episode(db_session, "split-progress")
    episode.duration_seconds = 1000
    await db_session.commit()
    session, token = await podcast_service.start_listening_session_v2(
        db_session,
        user_id="u1",
        episode_id=episode.id,
        listening_mode="normal",
    )

    await podcast_service.ingest_listening_snapshot_v2(
        db_session,
        session_id=session.id,
        session_token=token,
        seq=1,
        client_ts_ms=1_000,
        position_seconds=850,
        playback_rate=1.0,
        is_playing=True,
        reason="heartbeat",
        user_id="u1",
    )
    await podcast_service.ingest_listening_snapshot_v2(
        db_session,
        session_id=session.id,
        session_token=token,
        seq=2,
        client_ts_ms=6_000,
        position_seconds=80,
        playback_rate=1.0,
        is_playing=False,
        reason="pause",
        user_id="u1",
    )

    progress = await podcast_service.get_episode_state(db_session, "u1", episode.id)
    assert progress is not None
    assert progress.position_seconds == pytest.approx(80)
    assert progress.progress_percent == pytest.approx(8.0)
    assert progress.last_mode == "podcast_normal"


@pytest.mark.asyncio
async def test_v2_ingest_uses_client_duration_without_near_end_completion(db_session):
    episode = await _create_episode(db_session, "client-duration")
    episode.duration_seconds = 5213
    await db_session.commit()
    session, token = await podcast_service.start_listening_session_v2(
        db_session,
        user_id="u1",
        episode_id=episode.id,
        listening_mode="normal",
    )

    await podcast_service.ingest_listening_snapshot_v2(
        db_session,
        session_id=session.id,
        session_token=token,
        seq=1,
        client_ts_ms=1_000,
        position_seconds=5234,
        duration_seconds=5650,
        playback_rate=1.0,
        is_playing=True,
        reason="heartbeat",
        is_finished=False,
        user_id="u1",
    )

    progress = await podcast_service.get_episode_state(db_session, "u1", episode.id)
    assert progress is not None
    assert progress.position_seconds == pytest.approx(5234.0)
    assert progress.duration_seconds == pytest.approx(5650.0)
    assert progress.progress_percent == pytest.approx(92.6)
    assert progress.is_finished is False


@pytest.mark.asyncio
async def test_v2_ingest_recovers_long_background_gap_from_position_delta(
    db_session, monkeypatch
):
    episode = await _create_episode(db_session, "background-gap")
    session, token = await podcast_service.start_listening_session_v2(
        db_session,
        user_id="u1",
        episode_id=episode.id,
        listening_mode="normal",
    )

    bumped = []

    async def fake_bump_version(
        domain: str, user_id: str, min_interval_seconds: int
    ) -> int:
        bumped.append((domain, user_id, min_interval_seconds))
        return len(bumped)

    monkeypatch.setattr(
        podcast_session_service_module.cache_service,
        "bump_version_throttled",
        fake_bump_version,
    )

    first = await podcast_service.ingest_listening_snapshot_v2(
        db_session,
        session_id=session.id,
        session_token=token,
        seq=1,
        client_ts_ms=1_000,
        position_seconds=10,
        playback_rate=1.0,
        is_playing=True,
        reason="heartbeat",
        user_id="u1",
    )

    session_row = await db_session.get(PodcastListeningSession, session.id)
    assert session_row is not None
    session_row.last_server_ts = session_row.last_server_ts - timedelta(hours=1)
    await db_session.commit()

    second = await podcast_service.ingest_listening_snapshot_v2(
        db_session,
        session_id=session.id,
        session_token=token,
        seq=2,
        client_ts_ms=3_601_000,
        position_seconds=3610,
        playback_rate=1.0,
        is_playing=False,
        reason="pause",
        user_id="u1",
    )

    assert first is not None and first["applied_delta_seconds"] == 0
    assert second is not None
    assert second["applied_delta_seconds"] == 3600
    assert second["server_total_active_seconds"] == 3600
    assert bumped == [("podcast", "u1", 45)]


@pytest.mark.asyncio
async def test_v2_ingest_caps_position_recovery_to_server_elapsed_time(db_session):
    episode = await _create_episode(db_session, "seek-cap")
    session, token = await podcast_service.start_listening_session_v2(
        db_session,
        user_id="u1",
        episode_id=episode.id,
        listening_mode="normal",
    )

    await podcast_service.ingest_listening_snapshot_v2(
        db_session,
        session_id=session.id,
        session_token=token,
        seq=1,
        client_ts_ms=1_000,
        position_seconds=10,
        playback_rate=1.0,
        is_playing=True,
        reason="heartbeat",
        user_id="u1",
    )

    session_row = await db_session.get(PodcastListeningSession, session.id)
    assert session_row is not None
    session_row.last_server_ts = session_row.last_server_ts - timedelta(seconds=60)
    await db_session.commit()

    second = await podcast_service.ingest_listening_snapshot_v2(
        db_session,
        session_id=session.id,
        session_token=token,
        seq=2,
        client_ts_ms=61_000,
        position_seconds=3610,
        playback_rate=1.0,
        is_playing=False,
        reason="pause",
        user_id="u1",
    )

    assert second is not None
    assert second["applied_delta_seconds"] == 60
    assert second["server_total_active_seconds"] == 60


@pytest.mark.asyncio
async def test_v2_ingest_counts_paused_interaction_windows(db_session):
    episode = await _create_episode(db_session, "interaction-window")
    session, token = await podcast_service.start_listening_session_v2(
        db_session,
        user_id="u1",
        episode_id=episode.id,
        listening_mode="intensive",
    )

    first = await podcast_service.ingest_listening_snapshot_v2(
        db_session,
        session_id=session.id,
        session_token=token,
        seq=1,
        client_ts_ms=1_000,
        position_seconds=120,
        playback_rate=1.0,
        is_playing=False,
        is_interacting=True,
        reason="manual",
        user_id="u1",
    )
    second = await podcast_service.ingest_listening_snapshot_v2(
        db_session,
        session_id=session.id,
        session_token=token,
        seq=2,
        client_ts_ms=6_000,
        position_seconds=120,
        playback_rate=1.0,
        is_playing=False,
        is_interacting=True,
        reason="heartbeat",
        user_id="u1",
    )
    third = await podcast_service.ingest_listening_snapshot_v2(
        db_session,
        session_id=session.id,
        session_token=token,
        seq=3,
        client_ts_ms=11_000,
        position_seconds=120,
        playback_rate=1.0,
        is_playing=False,
        is_interacting=False,
        reason="pause",
        user_id="u1",
    )

    assert first is not None and first["applied_delta_seconds"] == 0
    assert second is not None and second["applied_delta_seconds"] == 5
    assert third is not None and third["applied_delta_seconds"] == 5
    assert third["server_total_active_seconds"] == 10


@pytest.mark.asyncio
async def test_v2_ingest_does_not_backfill_stale_paused_interaction_resume(db_session):
    episode = await _create_episode(db_session, "stale-interaction-resume")
    session, token = await podcast_service.start_listening_session_v2(
        db_session,
        user_id="u1",
        episode_id=episode.id,
        listening_mode="intensive",
    )

    first = await podcast_service.ingest_listening_snapshot_v2(
        db_session,
        session_id=session.id,
        session_token=token,
        seq=1,
        client_ts_ms=1_000,
        position_seconds=120,
        playback_rate=1.0,
        is_playing=False,
        is_interacting=True,
        reason="manual",
        user_id="u1",
    )

    session_row = await db_session.get(PodcastListeningSession, session.id)
    assert session_row is not None
    session_row.last_server_ts = session_row.last_server_ts - timedelta(seconds=60)
    await db_session.commit()

    second = await podcast_service.ingest_listening_snapshot_v2(
        db_session,
        session_id=session.id,
        session_token=token,
        seq=2,
        client_ts_ms=61_000,
        position_seconds=120,
        playback_rate=1.0,
        is_playing=False,
        is_interacting=True,
        reason="manual",
        user_id="u1",
    )

    assert first is not None and first["applied_delta_seconds"] == 0
    assert second is not None and second["applied_delta_seconds"] == 0
    assert second["server_total_active_seconds"] == 0


@pytest.mark.asyncio
async def test_v2_ingest_splits_activity_across_session_local_midnight(db_session):
    episode = await _create_episode(db_session, "local-midnight")
    session, token = await podcast_service.start_listening_session_v2(
        db_session,
        user_id="u1",
        episode_id=episode.id,
        listening_mode="intensive",
        timezone_name="Asia/Shanghai",
    )
    before_midnight = datetime(2026, 6, 15, 15, 59, 55, tzinfo=timezone.utc)
    after_midnight = datetime(2026, 6, 15, 16, 0, 10, tzinfo=timezone.utc)

    await podcast_service.ingest_listening_snapshot_v2(
        db_session,
        session_id=session.id,
        session_token=token,
        seq=1,
        client_ts_ms=int(before_midnight.timestamp() * 1000),
        position_seconds=100,
        playback_rate=1.0,
        is_playing=True,
        reason="manual",
        user_id="u1",
    )
    result = await podcast_service.ingest_listening_snapshot_v2(
        db_session,
        session_id=session.id,
        session_token=token,
        seq=2,
        client_ts_ms=int(after_midnight.timestamp() * 1000),
        position_seconds=115,
        playback_rate=1.0,
        is_playing=False,
        reason="pause",
        user_id="u1",
    )

    assert result is not None
    assert result["applied_delta_seconds"] == 15
    rows = (
        (
            await db_session.execute(
                select(ContentActivityDaily)
                .where(
                    ContentActivityDaily.user_id == "u1",
                    ContentActivityDaily.source_type == "podcast",
                    ContentActivityDaily.source_id == str(episode.id),
                    ContentActivityDaily.mode == "podcast_intensive",
                )
                .order_by(ContentActivityDaily.local_date.asc())
            )
        )
        .scalars()
        .all()
    )
    assert [(row.local_date.isoformat(), row.active_seconds) for row in rows] == [
        ("2026-06-15", 5),
        ("2026-06-16", 10),
    ]


@pytest.mark.asyncio
async def test_start_v2_rejects_unknown_timezone(db_session):
    episode = await _create_episode(db_session, "invalid-timezone")

    with pytest.raises(ValueError, match="timezone"):
        await podcast_service.start_listening_session_v2(
            db_session,
            user_id="u1",
            episode_id=episode.id,
            timezone_name="Mars/Olympus_Mons",
        )
