from dataclasses import FrozenInstanceError
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from sqlalchemy import event, inspect, select
from sqlalchemy.exc import InvalidRequestError
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.api.routers.content_interfaces.content_player import (
    _get_podcast_player_content,
)
from app.models.content.content_orm import ContentSource, SourceItem
from app.models.content.podcast_orm import (
    PodcastEpisode,
    PodcastEpisodeProgress,
    PodcastFavoriteEpisode,
    PodcastFeed,
    PodcastFeedSubscription,
    PodcastPlaybackContext,
    PodcastPlaylist,
    PodcastPlaylistItem,
)
from app.services.content import source_item_refresh
from app.services.content.podcast.episode_reads import (
    episode_content_options,
    episode_summary_columns,
    episode_summary_from_row,
    get_episode_content,
)
from app.services.content.podcast.podcast_playback_context_service import (
    podcast_playback_context_service,
)
from app.services.content.podcast.podcast_service import PodcastService
from app.services.content.podcast.podcast_transcription_service import (
    EpisodeAccessDeniedError,
    EpisodeNotFoundError,
    ensure_episode_transcription_access,
    save_episode_transcription_result,
)


@pytest.fixture
async def episode_graph(db_session):
    feed = PodcastFeed(
        rss_url="https://example.com/metadata.xml", title="Metadata feed"
    )
    source = ContentSource(
        source_id="podcast-metadata", source_type="podcast", title="Source"
    )
    db_session.add_all([feed, source])
    await db_session.flush()
    episodes = [
        PodcastEpisode(
            feed_id=feed.id,
            guid=f"metadata-{index}",
            title=f"Episode {index}",
            description="Episode description",
            audio_url=f"https://example.com/{index}.mp3",
            file_size=1234,
            duration_seconds=120,
            chapters=[{"start_time_seconds": 0, "title": "Opening"}],
            chapters_source_url="https://example.com/chapters.json",
            image_url="https://example.com/episode.jpg",
            published_at=datetime(2026, 1, 1, tzinfo=timezone.utc)
            + timedelta(days=index),
            transcript_status="processing",
            transcript_revision="published-revision",
            transcript_text="A retained transcript.",
            transcript_segments=[
                {"text": "A retained transcript.", "start_time": 0, "end_time": 2}
            ],
        )
        for index in range(3)
    ]
    db_session.add_all(episodes)
    await db_session.flush()
    playlist = PodcastPlaylist(id="metadata-playlist", user_id="reader", name="Saved")
    db_session.add_all(
        [
            playlist,
            PodcastFeedSubscription(user_id="reader", feed_id=feed.id),
            PodcastFavoriteEpisode(user_id="reader", episode_id=episodes[1].id),
            PodcastEpisodeProgress(
                user_id="reader",
                episode_id=episodes[1].id,
                position_seconds=20,
                last_synced_at=datetime(2026, 1, 1, tzinfo=timezone.utc),
                duration_seconds=200,
                is_finished=False,
            ),
            PodcastEpisodeProgress(
                user_id="someone-else",
                episode_id=episodes[2].id,
                position_seconds=90,
                duration_seconds=120,
                is_finished=True,
            ),
        ]
    )
    await db_session.flush()
    db_session.add_all(
        [
            PodcastPlaylistItem(
                playlist_id=playlist.id, episode_id=episode.id, position=index
            )
            for index, episode in enumerate(episodes)
        ]
    )
    await db_session.flush()
    ids = SimpleNamespace(
        feed=feed.id, source=source.id, episodes=[episode.id for episode in episodes]
    )
    db_session.expunge_all()
    return ids


@pytest.mark.asyncio
async def test_default_episode_read_raises_and_explicit_content_loads_cached_instance(
    db_session, episode_graph
):
    episode_id = episode_graph.episodes[1]
    episode = await db_session.scalar(
        select(PodcastEpisode).where(PodcastEpisode.id == episode_id)
    )
    assert {"transcript_text", "transcript_segments"} <= inspect(episode).unloaded
    for attribute in ("transcript_text", "transcript_segments"):
        with pytest.raises(InvalidRequestError, match="raiseload"):
            getattr(episode, attribute)

    row = (
        (
            await db_session.execute(
                select(
                    *episode_summary_columns(), PodcastFeed.title.label("feed_title")
                )
                .join(PodcastFeed, PodcastFeed.id == PodcastEpisode.feed_id)
                .where(PodcastEpisode.id == episode_id)
            )
        )
        .mappings()
        .one()
    )
    summary = episode_summary_from_row(row)
    assert summary.id == episode_id
    assert summary.feed_id == episode_graph.feed
    assert summary.chapters_source_url == "https://example.com/chapters.json"
    assert summary.transcript_revision == "published-revision"
    assert summary.created_at is not None
    assert not hasattr(summary, "transcript_text")
    assert not hasattr(summary, "transcript_segments")
    with pytest.raises(FrozenInstanceError):
        summary.title = "Changed"

    full_episode = await get_episode_content(db_session, episode_id)
    assert full_episode is episode
    assert full_episode.transcript_text == "A retained transcript."
    assert full_episode.transcript_segments == [
        {"text": "A retained transcript.", "start_time": 0, "end_time": 2}
    ]
    assert await get_episode_content(db_session, -1) is None
    # The class-bound option also composes with a joined ORM query.
    joined = (
        await db_session.execute(
            select(PodcastEpisode, PodcastFeed)
            .join(PodcastFeed, PodcastEpisode.feed_id == PodcastFeed.id)
            .options(episode_content_options())
            .where(PodcastEpisode.id == episode_id)
        )
    ).one()
    assert joined.PodcastEpisode.transcript_segments == full_episode.transcript_segments


@pytest.mark.asyncio
async def test_metadata_surfaces_project_no_episode_bodies(
    db_session, db_engine, episode_graph, monkeypatch
):
    service = PodcastService(artwork_prewarm_scheduler=lambda **_: None)
    episode_id = episode_graph.episodes[1]
    statements = []

    def record(_conn, _cursor, statement, _parameters, _context, _many):
        statements.append(statement.lower())

    event.listen(db_engine.sync_engine, "before_cursor_execute", record)
    try:
        batch = await service.get_episodes_batch(
            db_session, "reader", episode_graph.episodes
        )
        favorite = (await service.get_favorite_episodes(db_session, "reader"))[0]
        detail = await service.get_feed_with_episodes(
            db_session,
            "reader",
            episode_graph.feed,
            query="Episode 1",
            progress_filter="unfinished",
        )
        recent = await service.get_recently_played(db_session, "reader")
        assert [item["episode"]["id"] for item in recent] == [episode_id]
        assert recent[0]["episode"]["progress_percent"] == 10.0
        expected = {
            "id": episode_id,
            "guid": "metadata-1",
            "title": "Episode 1",
            "description": "Episode description",
            "audio_url": "https://example.com/1.mp3",
            "file_size": 1234,
            "duration_seconds": 120,
            "chapters": [{"start_time_seconds": 0, "title": "Opening"}],
            "image_url": "https://example.com/episode.jpg",
            "artwork": {
                "thumbnail_url": f"/api/podcast/episode/{episode_id}/artwork?variant=thumb",
                "image_url": "https://example.com/episode.jpg",
                "version": None,
            },
            "published_at": "2026-01-02T00:00:00+00:00",
            "transcript_status": "processing",
            "position_seconds": 20.0,
            "position_updated_at_ms": 1767225600000,
            "progress_percent": 10.0,
            "is_finished": False,
        }
        assert favorite["episode"] == expected
        assert detail["episodes"] == [expected]
        assert detail["total_episodes"] == 1
        assert (
            next(
                item["episode"] for item in batch if item["episode"]["id"] == episode_id
            )
            == expected
        )
        assert (
            next(
                item["episode"]
                for item in batch
                if item["episode"]["id"] == episode_graph.episodes[2]
            )["position_seconds"]
            == 0
        )

        context = PodcastPlaybackContext(
            user_id="reader",
            current_episode_id=episode_id,
            source_type="channel",
            source_id=str(episode_graph.feed),
        )
        db_session.add(context)
        await db_session.flush()
        for source_type, source_id, expected_ids in [
            (
                "channel",
                str(episode_graph.feed),
                list(reversed(episode_graph.episodes)),
            ),
            ("playlist", "metadata-playlist", episode_graph.episodes),
        ]:
            context.source_type = source_type
            context.source_id = source_id
            await db_session.flush()
            await db_session.refresh(context, ["updated_at"])
            preview = await podcast_playback_context_service.get_current_list_preview(
                db_session, user_id="reader", limit=3
            )
            assert [item["episode"]["id"] for item in preview["items"]] == expected_ids
            assert preview["current_episode"]["episode"] == expected
            assert preview["upcoming"][0]["episode"]["id"] == expected_ids[2]

        feed = await db_session.get(PodcastFeed, episode_graph.feed)

        async def existing_feed(_db, _url):
            return feed

        monkeypatch.setattr(
            source_item_refresh.podcast_service, "get_or_create_feed", existing_feed
        )
        source = await db_session.get(ContentSource, episode_graph.source)
        changed, active_ids = await source_item_refresh.refresh_podcast_source_items(
            db_session, source, {}, feed.rss_url
        )
        assert changed == 3
        assert active_ids == {"metadata-0", "metadata-1", "metadata-2"}
        created = next(
            item
            for item in db_session.new
            if isinstance(item, SourceItem) and item.item_id == "metadata-1"
        )
        assert created.summary == "Episode description"
        assert created.resources_json["native"][0]["size_bytes"] == 1234
        assert created.detail_json["transcript_status"] == "processing"
    finally:
        event.remove(db_engine.sync_engine, "before_cursor_execute", record)

    episode_queries = [
        sql for sql in statements if "select " in sql and "podcast_episodes" in sql
    ]
    assert episode_queries
    assert all(
        "transcript_text" not in sql and "transcript_segments" not in sql
        for sql in episode_queries
    )
    assert not any(
        isinstance(item, PodcastEpisode) for item in db_session.identity_map.values()
    )


@pytest.mark.asyncio
async def test_transcription_access_distinguishes_missing_and_denied_without_content(
    db_session, db_engine, episode_graph
):
    statements = []

    def record(_conn, _cursor, statement, _parameters, _context, _many):
        statements.append(statement.lower())

    event.listen(db_engine.sync_engine, "before_cursor_execute", record)
    try:
        await ensure_episode_transcription_access(
            db=db_session, user_id="reader", episode_id=episode_graph.episodes[0]
        )
        with pytest.raises(EpisodeAccessDeniedError):
            await ensure_episode_transcription_access(
                db=db_session,
                user_id="unsubscribed",
                episode_id=episode_graph.episodes[0],
            )
        with pytest.raises(EpisodeNotFoundError):
            await ensure_episode_transcription_access(
                db=db_session, user_id="reader", episode_id=-1
            )
    finally:
        event.remove(db_engine.sync_engine, "before_cursor_execute", record)
    assert all(
        "transcript_text" not in sql and "transcript_segments" not in sql
        for sql in statements
    )
    assert not any(
        isinstance(item, PodcastEpisode) for item in db_session.identity_map.values()
    )


@pytest.mark.asyncio
async def test_transcription_replacement_publishes_content_and_revision(
    db_session, episode_graph
):
    episode_id = episode_graph.episodes[1]
    episode = await db_session.get(PodcastEpisode, episode_id)
    assert "transcript_segments" in inspect(episode).unloaded
    segments = [{"text": "New transcript.", "start_time": 1, "end_time": 3}]
    await save_episode_transcription_result(
        db=db_session,
        episode_id=episode_id,
        full_text="New transcript.",
        segments=segments,
    )
    db_session.expunge_all()
    full = await get_episode_content(db_session, episode_id)
    assert full.transcript_status == "completed"
    assert full.transcript_revision not in {"missing", "published-revision"}
    assert full.transcript_text == "New transcript."
    assert full.transcript_segments == segments


@pytest.mark.asyncio
async def test_player_explicitly_reads_retained_publication_while_replacement_runs(
    db_session, episode_graph
):
    factory = async_sessionmaker(
        bind=await db_session.connection(),
        expire_on_commit=False,
        join_transaction_mode="create_savepoint",
    )
    async with factory() as player_db:
        bundle = await _get_podcast_player_content(
            episode_graph.episodes[1], "reader", player_db
        )
    assert bundle["blocks"][0]["text"] == "A retained transcript."
    assert bundle["metadata"]["transcript_revision"] == "published-revision"
    assert bundle["metadata"]["position_seconds"] == 20.0
