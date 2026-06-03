from datetime import datetime, timezone

import pytest

from app.models.content.podcast_orm import PodcastEpisode, PodcastFeed
from app.services.content.podcast.podcast_playlist_service import podcast_playlist_service


async def _create_episode(db_session, *, title: str) -> PodcastEpisode:
    feed = PodcastFeed(
        rss_url=f"https://example.com/service-{title}.xml",
        title=f"Feed {title}",
        description=None,
        author=None,
        image_url=None,
        website_url=None,
    )
    db_session.add(feed)
    await db_session.flush()
    episode = PodcastEpisode(
        feed_id=feed.id,
        guid=f"service-guid-{title}",
        title=title,
        description=None,
        audio_url=f"https://example.com/service-{title}.mp3",
        file_size=None,
        duration_seconds=120,
        image_url=None,
        published_at=datetime.now(timezone.utc),
        transcript_status="none",
    )
    db_session.add(episode)
    await db_session.flush()
    return episode


@pytest.mark.asyncio
async def test_list_playlists_creates_default_play_queue_first(db_session):
    user_id = "playlist-service-user"

    playlists = await podcast_playlist_service.list_playlists(db_session, user_id)

    assert playlists[0]["name"] == "Play Queue"
    assert playlists[0]["is_default"] is True
    assert playlists[0]["items"] == []


@pytest.mark.asyncio
async def test_default_playlist_cannot_be_renamed_or_deleted(db_session):
    user_id = "playlist-service-user"
    default_playlist = (await podcast_playlist_service.list_playlists(db_session, user_id))[0]

    with pytest.raises(ValueError, match="default playlist"):
        await podcast_playlist_service.rename_playlist(
            db_session,
            user_id,
            default_playlist["id"],
            "Other name",
        )

    with pytest.raises(ValueError, match="default playlist"):
        await podcast_playlist_service.delete_playlist(
            db_session,
            user_id,
            default_playlist["id"],
        )


@pytest.mark.asyncio
async def test_append_episode_to_play_queue_moves_existing_item_to_end(db_session):
    user_id = "playlist-service-user"
    first = await _create_episode(db_session, title="first")
    second = await _create_episode(db_session, title="second")

    await podcast_playlist_service.append_episode_to_play_queue_for_play(
        db_session,
        user_id,
        first.id,
    )
    await podcast_playlist_service.append_episode_to_play_queue_for_play(
        db_session,
        user_id,
        second.id,
    )
    playlist = await podcast_playlist_service.append_episode_to_play_queue_for_play(
        db_session,
        user_id,
        first.id,
    )

    assert playlist is not None
    assert [item["episode_id"] for item in playlist["items"]] == [second.id, first.id]
