import pytest
from unittest.mock import patch
from datetime import datetime, timedelta
import time
from app.models.content.podcast_orm import (
    PodcastEpisode,
    PodcastEpisodeProgress,
    PodcastFeed,
)
from app.services.content.podcast.podcast_service import podcast_service


@pytest.mark.asyncio
async def test_update_episode_state_conflict(db_session):
    """Test that update_episode_state detects conflicts based on timestamp."""
    user_id = "test_user_conflict"
    episode_id = 1

    # Setup: Create a feed and episode first (constraints)
    feed = PodcastFeed(rss_url="http://test.com/rss", title="Test Feed")
    db_session.add(feed)
    await db_session.flush()

    episode = PodcastEpisode(
        feed_id=feed.id, guid="test_guid", title="Test Ep", audio_url="http://audio.com"
    )
    db_session.add(episode)
    await db_session.flush()
    episode_id = episode.id

    # Setup: Create initial state with a recent timestamp
    now = datetime.utcnow()
    initial_state = PodcastEpisodeProgress(
        user_id=user_id,
        episode_id=episode_id,
        position_seconds=100.0,
        last_synced_at=now,
        device_id="device_A",
    )
    db_session.add(initial_state)
    await db_session.commit()

    # Attempt update with OLDER timestamp
    old_timestamp = now - timedelta(seconds=10)

    # We expect this to return None due to conflict check BEFORE the insert
    result = await podcast_service.update_episode_state(
        db_session,
        user_id=user_id,
        episode_id=episode_id,
        position=50.0,
        device_id="device_B",
        timestamp=old_timestamp,
    )

    assert result is None


@pytest.mark.asyncio
async def test_update_episode_state_success_mock_db(db_session):
    """Test successful update flow."""
    user_id = "test_user_success"
    feed = PodcastFeed(rss_url="http://test.com/success-rss", title="Test Feed")
    db_session.add(feed)
    await db_session.flush()
    episode = PodcastEpisode(
        feed_id=feed.id,
        guid="test_success_guid",
        title="Test Success Ep",
        audio_url="http://audio.com/success",
        duration_seconds=1000,
    )
    db_session.add(episode)
    await db_session.flush()

    state = await podcast_service.update_episode_state(
        db_session,
        user_id=user_id,
        episode_id=episode.id,
        position=200.0,
        duration=1000,
        device_id="device_A",
        timestamp=datetime.utcnow(),
    )

    assert state is not None
    assert state.position_seconds == pytest.approx(200.0)
    assert state.progress_percent == pytest.approx(20.0)


@pytest.mark.asyncio
async def test_sync_endpoint_conflict(client):
    """Test the sync endpoint handles conflict correctly."""

    # Mock the service to return None (Conflict)
    with patch(
        "app.services.content.podcast.podcast_service.podcast_service.update_episode_state",
        return_value=None,
    ):
        # Mock get_episode_state to return the "server" state
        server_ts = datetime.utcnow()
        mock_state = PodcastEpisodeProgress(
            user_id="u1",
            episode_id=1,
            position_seconds=500.0,
            last_synced_at=server_ts,
            is_finished=False,
        )

        with patch(
            "app.services.content.podcast.podcast_service.podcast_service.get_episode_state",
            return_value=mock_state,
        ):
            response = await client.post(
                "/api/podcast/episode/1/position/sync",
                json={
                    "position_seconds": 100.0,
                    "timestamp": (server_ts.timestamp() * 1000) - 5000,  # Older
                    "device_id": "device_B",
                    "device_type": "web",
                    "playback_rate": 1.0,
                },
            )

            assert response.status_code == 200
            data = response.json()
            assert data["success"] is True
            assert data["conflict_resolved"] is True
            assert data["position_seconds"] == 500.0  # Server position
            assert data["message"] == "Position not updated (server has newer data)"


@pytest.mark.asyncio
async def test_sync_endpoint_success(client):
    """Test the sync endpoint handles success correctly."""

    # Mock the service to return a State (Success)
    mock_state = PodcastEpisodeProgress(
        user_id="u1", episode_id=1, position_seconds=100.0, is_finished=False
    )

    with patch(
        "app.services.content.podcast.podcast_service.podcast_service.update_episode_state",
        return_value=mock_state,
    ):
        response = await client.post(
            "/api/podcast/episode/1/position/sync",
            json={
                "position_seconds": 100.0,
                "timestamp": time.time() * 1000,
                "device_id": "device_A",
                "device_type": "web",
                "playback_rate": 1.0,
            },
        )

        assert response.status_code == 200
        data = response.json()
        assert data["success"] is True
        assert data["conflict_resolved"] is False
        assert data["position_seconds"] == 100.0


@pytest.mark.asyncio
async def test_resolve_position_endpoint(client):
    """Test resolve_position endpoint."""

    # Case 1: Server is authoritative when it has state
    server_ts = datetime.utcnow()
    mock_state = PodcastEpisodeProgress(
        user_id="u1",
        episode_id=1,
        position_seconds=500.0,
        last_synced_at=server_ts,
        is_finished=False,
    )

    with patch(
        "app.services.content.podcast.podcast_service.podcast_service.get_episode_state",
        return_value=mock_state,
    ):
        response = await client.post(
            "/api/podcast/episode/1/position/resolve",
            json={
                "position_seconds": 100.0,
                "timestamp": (server_ts.timestamp() * 1000) - 5000,  # Older
                "device_id": "device_B",
                "device_type": "web",
                "playback_rate": 1.0,
            },
        )
        assert response.status_code == 200
        data = response.json()
        assert data["conflict_resolved"] is True
        assert data["position_seconds"] == 500.0
        assert data["message"] == "Server is authoritative"

    # Case 2: Local timestamps do not override server state before playback
    with patch(
        "app.services.content.podcast.podcast_service.podcast_service.get_episode_state",
        return_value=mock_state,
    ):
        response = await client.post(
            "/api/podcast/episode/1/position/resolve",
            json={
                "position_seconds": 100.0,
                "timestamp": (server_ts.timestamp() * 1000) + 5000,  # Newer
                "device_id": "device_B",
                "device_type": "web",
                "playback_rate": 1.0,
            },
        )
        assert response.status_code == 200
        data = response.json()
        assert data["conflict_resolved"] is True
        assert data["position_seconds"] == 500.0
        assert data["message"] == "Server is authoritative"
