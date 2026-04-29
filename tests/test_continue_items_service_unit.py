import pytest

from app.models.content.podcast_orm import (
    PodcastEpisode,
    PodcastEpisodeProgress,
    PodcastFeed,
    PodcastFeedSubscription,
)
from app.services.content.continue_items_service import (
    _build_podcast_continue_item,
    sort_continue_items,
)


def test_sort_continue_items_handles_mixed_offset_and_naive_iso_values():
    items = [
        {"id": "older-aware", "updated_at": "2026-04-13T08:59:00+00:00"},
        {"id": "newer-naive", "updated_at": "2026-04-13T09:00:00"},
    ]

    sorted_items = sort_continue_items(items)

    assert [item["id"] for item in sorted_items] == ["newer-naive", "older-aware"]


@pytest.mark.asyncio
async def test_podcast_continue_skips_finished_progress_without_duration(db_session):
    feed = PodcastFeed(
        rss_url="https://example.com/finished-no-duration.xml",
        title="Finished Feed",
    )
    episode = PodcastEpisode(
        feed=feed,
        guid="finished-no-duration-guid",
        title="Finished Episode",
        audio_url="https://example.com/finished-no-duration.mp3",
        duration_seconds=None,
        transcript_status="none",
    )
    db_session.add(feed)
    db_session.add(episode)
    await db_session.flush()

    db_session.add(PodcastFeedSubscription(user_id="u1", feed_id=feed.id))
    db_session.add(
        PodcastEpisodeProgress(
            user_id="u1",
            episode_id=episode.id,
            position_seconds=42,
            duration_seconds=0,
            is_finished=True,
            last_mode="podcast_normal",
        )
    )
    await db_session.commit()

    item = await _build_podcast_continue_item(db_session, "u1")

    assert item is None
