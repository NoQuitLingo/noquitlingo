from datetime import datetime, timezone

import pytest

from app.models.content.podcast_orm import PodcastEpisode, PodcastFeed, PodcastPlaylist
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
async def test_list_playlists_starts_empty_without_default_queue(db_session):
    user_id = "playlist-service-user"

    playlists = await podcast_playlist_service.list_playlists(db_session, user_id)

    assert playlists == []


@pytest.mark.asyncio
async def test_legacy_default_playlist_is_hidden_and_protected(db_session):
    user_id = "playlist-service-user"
    default_playlist_id = podcast_playlist_service._default_playlist_id(user_id)
    db_session.add(
        PodcastPlaylist(
            id=default_playlist_id,
            user_id=user_id,
            name="Play Queue",
            created_at=datetime.now(timezone.utc),
            updated_at=datetime.now(timezone.utc),
        )
    )
    await db_session.commit()

    assert await podcast_playlist_service.list_playlists(db_session, user_id) == []
    assert await podcast_playlist_service.get_playlist(
        db_session,
        user_id,
        default_playlist_id,
    ) is None

    with pytest.raises(ValueError, match="default playlist"):
        await podcast_playlist_service.rename_playlist(
            db_session,
            user_id,
            default_playlist_id,
            "Other name",
        )

    with pytest.raises(ValueError, match="default playlist"):
        await podcast_playlist_service.delete_playlist(
            db_session,
            user_id,
            default_playlist_id,
        )


@pytest.mark.asyncio
async def test_add_episode_rejects_legacy_default_playlist(db_session):
    user_id = "playlist-service-user"
    episode = await _create_episode(db_session, title="first")
    default_playlist_id = podcast_playlist_service._default_playlist_id(user_id)
    db_session.add(
        PodcastPlaylist(
            id=default_playlist_id,
            user_id=user_id,
            name="Play Queue",
            created_at=datetime.now(timezone.utc),
            updated_at=datetime.now(timezone.utc),
        )
    )
    await db_session.commit()

    playlist = await podcast_playlist_service.add_episode(
        db_session,
        user_id,
        default_playlist_id,
        episode.id,
    )

    assert playlist is None
