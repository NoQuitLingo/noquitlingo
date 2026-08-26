import app.models.content.podcast_orm as podcast_orm
from app.models.content.podcast_orm import (
    PodcastEpisodeProgress,
    PodcastListeningSession,
)
from app.models.learning.learning_orm import ContentActivityDaily


def test_podcast_listening_session_v2_columns_exist():
    columns = PodcastListeningSession.__table__.c

    assert "tracking_version" in columns
    assert "session_token_hash" in columns
    assert "last_seq" in columns
    assert "last_client_ts_ms" in columns
    assert "last_server_ts" in columns
    assert "last_is_playing" in columns
    assert "last_playback_rate" in columns
    assert "timezone" in columns
    assert columns["timezone"].server_default is not None


def test_podcast_activity_uses_shared_daily_aggregate():
    assert not hasattr(podcast_orm, "PodcastListeningDelta")

    mode_constraint = next(
        constraint
        for constraint in ContentActivityDaily.__table__.constraints
        if constraint.name == "ck_content_activity_daily_mode"
    )
    sql = str(mode_constraint.sqltext)
    assert "podcast_normal" in sql
    assert "podcast_intensive" in sql


def test_podcast_session_timestamps_use_timezone_aware_columns():
    columns = PodcastListeningSession.__table__.c

    assert columns["started_at"].type.timezone is True
    assert columns["ended_at"].type.timezone is True
    assert columns["last_server_ts"].type.timezone is True


def test_podcast_episode_progress_uses_single_position_column():
    columns = PodcastEpisodeProgress.__table__.c

    assert "position_seconds" in columns
    assert "resume_position_seconds" not in columns
    assert "furthest_position_seconds" not in columns
    assert columns["last_synced_at"].type.timezone is True


def test_user_episode_state_orm_is_removed():
    assert not hasattr(podcast_orm, "UserEpisodeState")
