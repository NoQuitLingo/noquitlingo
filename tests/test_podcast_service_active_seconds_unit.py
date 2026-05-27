import pytest

from app.services.content.podcast.podcast_service import PodcastService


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
