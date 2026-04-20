import pytest

from app.services.content.podcast_service import PodcastService, podcast_service


def test_first_checkpoint_does_not_inflate_from_resume_position():
    merged = podcast_service._resolve_total_active_seconds(
        previous_total_active_seconds=0,
        previous_last_position_seconds=0,
        reported_total_active_seconds=5,
        reported_last_position_seconds=1200,
    )
    assert merged == 5


def test_total_active_seconds_never_decreases():
    merged = podcast_service._resolve_total_active_seconds(
        previous_total_active_seconds=25,
        previous_last_position_seconds=300,
        reported_total_active_seconds=20,
        reported_last_position_seconds=300,
    )
    assert merged == 25


def test_recovers_missed_active_time_from_position_gain_after_checkpoint():
    merged = podcast_service._resolve_total_active_seconds(
        previous_total_active_seconds=25,
        previous_last_position_seconds=300,
        reported_total_active_seconds=25,
        reported_last_position_seconds=315,
    )
    assert merged == 40


def test_prefers_larger_reported_total_when_available():
    merged = podcast_service._resolve_total_active_seconds(
        previous_total_active_seconds=25,
        previous_last_position_seconds=300,
        reported_total_active_seconds=50,
        reported_last_position_seconds=305,
    )
    assert merged == 50


def test_seek_back_does_not_reduce_or_add_active_time():
    merged = podcast_service._resolve_total_active_seconds(
        previous_total_active_seconds=30,
        previous_last_position_seconds=100,
        reported_total_active_seconds=30,
        reported_last_position_seconds=80,
    )
    assert merged == 30


@pytest.mark.asyncio
async def test_get_feed_with_episodes_forwards_progress_filter(monkeypatch):
    service = PodcastService()

    async def fake_get_feed_with_episodes(**kwargs):
        assert kwargs["progress_filter"] == "unfinished"
        return {"episodes": [], "total_episodes": 0}

    monkeypatch.setattr(service.feed, "get_feed_with_episodes", fake_get_feed_with_episodes)

    result = await service.get_feed_with_episodes(
        db=object(),
        user_id="u1",
        feed_id=46,
        progress_filter="unfinished",
    )

    assert result == {"episodes": [], "total_episodes": 0}
