from datetime import datetime, timezone

import pytest

from app.models.content.podcast_orm import (
    PodcastEpisode,
    PodcastFeed,
    PodcastPlaybackContext,
    PodcastPlaylist,
    PodcastPlaylistItem,
)
from app.services.content.podcast.podcast_playback_context_service import (
    podcast_playback_context_service,
)


async def _create_episode(db_session, *, title: str) -> PodcastEpisode:
    feed = PodcastFeed(
        rss_url=f"https://example.com/context-{title}.xml",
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
        guid=f"context-guid-{title}",
        title=title,
        description=None,
        audio_url=f"https://example.com/context-{title}.mp3",
        file_size=None,
        duration_seconds=120,
        image_url=None,
        published_at=datetime.now(timezone.utc),
        transcript_status="none",
    )
    db_session.add(episode)
    await db_session.flush()
    return episode


async def _create_playlist_with_episode(
    db_session,
    *,
    user_id: str,
    episode: PodcastEpisode,
) -> PodcastPlaylist:
    playlist = PodcastPlaylist(
        id=f"pl_context_{episode.id}",
        user_id=user_id,
        name="Context Queue",
        items=[],
    )
    playlist.items.append(
        PodcastPlaylistItem(
            playlist_id=playlist.id,
            episode_id=episode.id,
            position=0,
        )
    )
    db_session.add(playlist)
    await db_session.flush()
    return playlist


@pytest.mark.asyncio
async def test_upserts_single_playback_context(db_session):
    user_id = "playback-context-user"
    episode = await _create_episode(db_session, title="single")

    context = await podcast_playback_context_service.record_single_playback(
        db_session,
        user_id=user_id,
        episode_id=episode.id,
    )

    assert context["mode"] == "single"
    assert context["playlist_id"] is None
    assert context["current_episode_id"] == episode.id

    persisted = await db_session.get(PodcastPlaybackContext, user_id)
    assert persisted is not None
    assert persisted.mode == "single"


@pytest.mark.asyncio
async def test_upserts_playlist_playback_context(db_session):
    user_id = "playback-context-user"
    episode = await _create_episode(db_session, title="playlist")
    playlist = await _create_playlist_with_episode(
        db_session,
        user_id=user_id,
        episode=episode,
    )

    context = await podcast_playback_context_service.record_playlist_playback(
        db_session,
        user_id=user_id,
        playlist_id=playlist.id,
        episode_id=episode.id,
    )

    assert context["mode"] == "playlist"
    assert context["playlist_id"] == playlist.id
    assert context["current_episode_id"] == episode.id

    persisted = await db_session.get(PodcastPlaybackContext, user_id)
    assert persisted is not None
    assert persisted.mode == "playlist"
    assert persisted.playlist_id == playlist.id


@pytest.mark.asyncio
async def test_playlist_context_requires_episode_in_playlist(db_session):
    user_id = "playback-context-user"
    playlist_episode = await _create_episode(db_session, title="playlist-member")
    other_episode = await _create_episode(db_session, title="not-in-playlist")
    playlist = await _create_playlist_with_episode(
        db_session,
        user_id=user_id,
        episode=playlist_episode,
    )

    with pytest.raises(ValueError, match="playlist"):
        await podcast_playback_context_service.record_playlist_playback(
            db_session,
            user_id=user_id,
            playlist_id=playlist.id,
            episode_id=other_episode.id,
        )
