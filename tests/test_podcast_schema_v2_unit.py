from app.models.content.podcast_orm import (
    PodcastListeningDelta,
    PodcastListeningSession,
)


def test_podcast_listening_session_v2_columns_exist():
    columns = PodcastListeningSession.__table__.c

    assert "tracking_version" in columns
    assert "session_token_hash" in columns
    assert "last_seq" in columns
    assert "last_client_ts_ms" in columns
    assert "last_server_ts" in columns
    assert "last_is_playing" in columns
    assert "last_playback_rate" in columns


def test_podcast_listening_deltas_table_contract():
    table = PodcastListeningDelta.__table__

    assert table.name == "podcast_listening_deltas"
    assert "session_id" in table.c
    assert "user_id" in table.c
    assert "episode_id" in table.c
    assert "seq" in table.c
    assert "delta_seconds" in table.c
    assert "occurred_at" in table.c

    unique_constraints = [
        c for c in table.constraints if c.__class__.__name__ == "UniqueConstraint"
    ]
    constrained_columns = [
        tuple(sorted(col.name for col in constraint.columns))
        for constraint in unique_constraints
    ]

    assert ("seq", "session_id") in constrained_columns
