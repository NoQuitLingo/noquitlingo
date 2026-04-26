from datetime import datetime, timedelta

import pytest
from sqlalchemy import select

from app.api.routers.content_interfaces.content_continue import get_continue_items
from app.services.content import continue_items_service
from app.models.content.podcast_orm import (
    PodcastEpisode,
    PodcastEpisodeProgress,
    PodcastFeed,
    PodcastFeedSubscription,
    UserEpisodeState,
)
from app.models.orm import ContentProgressCursor
from app.services.content.podcast_progress_service import podcast_progress_service
from app.services.content.podcast_service import podcast_service


class _TrackingSession:
    def __init__(self, session):
        self._session = session
        self.sql = []

    async def execute(self, stmt, *args, **kwargs):
        self.sql.append(str(stmt.compile(compile_kwargs={"literal_binds": True})))
        return await self._session.execute(stmt, *args, **kwargs)

    async def delete(self, instance):
        return await self._session.delete(instance)

    async def commit(self):
        return await self._session.commit()

    def __getattr__(self, name):
        return getattr(self._session, name)


async def _seed_podcast_scope_data(db_session, user_id: str):
    subscribed_feed = PodcastFeed(
        rss_url=f"https://example.com/{user_id}/subscribed.xml",
        title="Subscribed Feed",
    )
    other_feed = PodcastFeed(
        rss_url=f"https://example.com/{user_id}/other.xml",
        title="Other Feed",
    )
    db_session.add_all([subscribed_feed, other_feed])
    await db_session.flush()

    subscribed_episode = PodcastEpisode(
        feed_id=subscribed_feed.id,
        guid=f"{user_id}-sub-guid",
        title="Subscribed Episode",
        audio_url="https://cdn.example.com/sub.mp3",
        duration_seconds=1200,
    )
    other_episode = PodcastEpisode(
        feed_id=other_feed.id,
        guid=f"{user_id}-other-guid",
        title="Other Episode",
        audio_url="https://cdn.example.com/other.mp3",
        duration_seconds=1200,
    )
    db_session.add_all([subscribed_episode, other_episode])
    await db_session.flush()

    db_session.add(
        PodcastFeedSubscription(
            user_id=user_id,
            feed_id=subscribed_feed.id,
        )
    )

    now = datetime.utcnow()
    db_session.add_all(
        [
            UserEpisodeState(
                user_id=user_id,
                episode_id=subscribed_episode.id,
                current_position_seconds=180,
                is_finished=False,
                listened_at=now - timedelta(minutes=2),
            ),
            UserEpisodeState(
                user_id=user_id,
                episode_id=other_episode.id,
                current_position_seconds=240,
                is_finished=False,
                listened_at=now,
            ),
        ]
    )

    db_session.add_all(
        [
            ContentProgressCursor(
                user_id=user_id,
                source_type="podcast",
                content_id=str(subscribed_episode.id),
                position_seconds=180,
                duration_seconds=1200,
                is_finished=False,
                last_mode="podcast_normal",
                updated_at=now - timedelta(minutes=2),
            ),
            ContentProgressCursor(
                user_id=user_id,
                source_type="podcast",
                content_id=str(other_episode.id),
                position_seconds=240,
                duration_seconds=1200,
                is_finished=False,
                last_mode="podcast_normal",
                updated_at=now,
            ),
            PodcastEpisodeProgress(
                user_id=user_id,
                episode_id=subscribed_episode.id,
                resume_position_seconds=180,
                furthest_position_seconds=180,
                duration_seconds=1200,
                is_finished=False,
                last_mode="podcast_normal",
                updated_at=now - timedelta(minutes=2),
            ),
            PodcastEpisodeProgress(
                user_id=user_id,
                episode_id=other_episode.id,
                resume_position_seconds=240,
                furthest_position_seconds=240,
                duration_seconds=1200,
                is_finished=False,
                last_mode="podcast_normal",
                updated_at=now,
            ),
        ]
    )

    await db_session.commit()
    return subscribed_episode, other_episode


@pytest.mark.asyncio
async def test_recently_played_ignores_unsubscribed_feed(db_session):
    user_id = "scope_recent_user"
    subscribed_episode, other_episode = await _seed_podcast_scope_data(
        db_session, user_id
    )

    rows = await podcast_service.get_recently_played(db_session, user_id, limit=10)
    returned_ids = [item["episode"]["id"] for item in rows]

    assert subscribed_episode.id in returned_ids
    assert other_episode.id not in returned_ids


@pytest.mark.asyncio
async def test_recently_played_uses_progress_resume_not_legacy_state(db_session):
    user_id = "scope_recent_split_user"
    subscribed_episode, _ = await _seed_podcast_scope_data(db_session, user_id)

    state_result = await db_session.execute(
        select(UserEpisodeState).where(
            UserEpisodeState.user_id == user_id,
            UserEpisodeState.episode_id == subscribed_episode.id,
        )
    )
    state = state_result.scalar_one()
    state.current_position_seconds = 850

    progress_result = await db_session.execute(
        select(PodcastEpisodeProgress).where(
            PodcastEpisodeProgress.user_id == user_id,
            PodcastEpisodeProgress.episode_id == subscribed_episode.id,
        )
    )
    progress = progress_result.scalar_one()
    progress.resume_position_seconds = 80
    progress.furthest_position_seconds = 850
    progress.duration_seconds = 1000
    progress.is_finished = False
    await db_session.commit()

    rows = await podcast_service.get_recently_played(db_session, user_id, limit=10)
    row = next(item for item in rows if item["episode"]["id"] == subscribed_episode.id)

    assert row["last_position_seconds"] == pytest.approx(80)


@pytest.mark.asyncio
async def test_recently_played_filters_finished_authoritative_progress(db_session):
    user_id = "scope_recent_finished_user"
    subscribed_episode, _ = await _seed_podcast_scope_data(db_session, user_id)

    state_result = await db_session.execute(
        select(UserEpisodeState).where(
            UserEpisodeState.user_id == user_id,
            UserEpisodeState.episode_id == subscribed_episode.id,
        )
    )
    state = state_result.scalar_one()
    state.is_finished = False

    progress_result = await db_session.execute(
        select(PodcastEpisodeProgress).where(
            PodcastEpisodeProgress.user_id == user_id,
            PodcastEpisodeProgress.episode_id == subscribed_episode.id,
        )
    )
    progress = progress_result.scalar_one()
    progress.is_finished = True
    await db_session.commit()

    rows = await podcast_service.get_recently_played(db_session, user_id, limit=10)
    returned_ids = [item["episode"]["id"] for item in rows]

    assert subscribed_episode.id not in returned_ids


@pytest.mark.asyncio
async def test_podcast_continue_uses_resume_but_progress_uses_furthest(db_session):
    user_id = "split_continue_user"
    feed = PodcastFeed(rss_url="https://example.com/split.xml", title="Feed")
    db_session.add(feed)
    await db_session.flush()
    episode = PodcastEpisode(
        feed_id=feed.id,
        guid="split-guid",
        title="Split Episode",
        audio_url="https://cdn.example.com/audio.mp3",
        duration_seconds=1000,
    )
    db_session.add(episode)
    await db_session.flush()
    db_session.add(PodcastFeedSubscription(user_id=user_id, feed_id=feed.id))
    await podcast_progress_service.upsert_progress(
        db_session,
        user_id=user_id,
        episode_id=episode.id,
        position_seconds=850,
        duration_seconds=1000,
        is_finished=False,
        last_mode="podcast_normal",
        commit=False,
    )
    await podcast_progress_service.upsert_progress(
        db_session,
        user_id=user_id,
        episode_id=episode.id,
        position_seconds=80,
        duration_seconds=1000,
        is_finished=False,
        last_mode="podcast_normal",
        commit=False,
    )
    await db_session.commit()

    items = await continue_items_service.build_continue_items(db_session, user_id)
    podcast_item = next(item for item in items if item["source_type"] == "podcast")

    assert podcast_item["position_seconds"] == pytest.approx(80)
    assert podcast_item["progress_percent"] == 85

    feed_data = await podcast_service.get_feed_with_episodes(db_session, user_id, feed.id)
    listed = feed_data["episodes"][0]
    assert listed["current_position"] == pytest.approx(80)
    assert listed["resume_position_seconds"] == pytest.approx(80)
    assert listed["furthest_position_seconds"] == pytest.approx(850)
    assert listed["progress_percent"] == 85


@pytest.mark.asyncio
async def test_podcast_continue_uses_last_synced_recency_not_migration_updated_at(
    db_session,
):
    user_id = "migration_recency_user"
    feed = PodcastFeed(
        rss_url="https://example.com/migration-recency.xml",
        title="Migration Recency Feed",
    )
    db_session.add(feed)
    await db_session.flush()
    db_session.add(PodcastFeedSubscription(user_id=user_id, feed_id=feed.id))

    old_episode = PodcastEpisode(
        feed_id=feed.id,
        guid="migration-recency-old",
        title="Old Episode",
        audio_url="https://cdn.example.com/old.mp3",
        duration_seconds=1000,
    )
    recent_episode = PodcastEpisode(
        feed_id=feed.id,
        guid="migration-recency-recent",
        title="Recent Episode",
        audio_url="https://cdn.example.com/recent.mp3",
        duration_seconds=1000,
    )
    db_session.add_all([old_episode, recent_episode])
    await db_session.flush()

    migration_time = datetime.utcnow()
    old_activity_time = migration_time - timedelta(days=30)
    recent_activity_time = migration_time - timedelta(minutes=5)

    db_session.add_all(
        [
            PodcastEpisodeProgress(
                user_id=user_id,
                episode_id=old_episode.id,
                resume_position_seconds=120,
                furthest_position_seconds=120,
                duration_seconds=1000,
                is_finished=False,
                last_mode="podcast_normal",
                last_synced_at=old_activity_time,
                created_at=old_activity_time,
                updated_at=migration_time,
            ),
            PodcastEpisodeProgress(
                user_id=user_id,
                episode_id=recent_episode.id,
                resume_position_seconds=240,
                furthest_position_seconds=240,
                duration_seconds=1000,
                is_finished=False,
                last_mode="podcast_normal",
                last_synced_at=recent_activity_time,
                created_at=recent_activity_time,
                updated_at=recent_activity_time,
            ),
        ]
    )
    await db_session.commit()

    items = await continue_items_service.build_continue_items(db_session, user_id)
    podcast_item = next(item for item in items if item["source_type"] == "podcast")

    assert podcast_item["content_id"] == str(recent_episode.id)


@pytest.mark.asyncio
async def test_continue_items_ignores_unsubscribed_podcast_cursor(db_session):
    user_id = "scope_continue_user"
    subscribed_episode, other_episode = await _seed_podcast_scope_data(
        db_session, user_id
    )

    payload = await get_continue_items(limit=5, user_id=user_id, db=db_session)
    podcast_items = [
        item for item in payload["items"] if item.get("source_type") == "podcast"
    ]

    assert len(podcast_items) == 1
    assert podcast_items[0]["content_id"] == str(subscribed_episode.id)
    assert podcast_items[0]["content_id"] != str(other_episode.id)


@pytest.mark.asyncio
async def test_continue_items_skips_podcast_finished_in_episode_state(db_session):
    user_id = "scope_continue_finished_user"
    subscribed_episode, _ = await _seed_podcast_scope_data(db_session, user_id)

    state_result = await db_session.execute(
        select(UserEpisodeState).where(
            UserEpisodeState.user_id == user_id,
            UserEpisodeState.episode_id == subscribed_episode.id,
        )
    )
    state = state_result.scalar_one()
    state.current_position_seconds = float(subscribed_episode.duration_seconds or 0)
    state.is_finished = True

    progress_result = await db_session.execute(
        select(PodcastEpisodeProgress).where(
            PodcastEpisodeProgress.user_id == user_id,
            PodcastEpisodeProgress.episode_id == subscribed_episode.id,
        )
    )
    progress = progress_result.scalar_one()
    progress.resume_position_seconds = float(subscribed_episode.duration_seconds or 0)
    progress.furthest_position_seconds = float(subscribed_episode.duration_seconds or 0)
    progress.is_finished = True
    await db_session.commit()

    payload = await get_continue_items(limit=5, user_id=user_id, db=db_session)

    podcast_items = [
        item for item in payload["items"] if item.get("source_type") == "podcast"
    ]
    assert podcast_items == []


@pytest.mark.asyncio
async def test_continue_items_skips_near_complete_podcast_cursor(
    db_session,
):
    user_id = "scope_continue_near_complete_user"
    subscribed_episode, _ = await _seed_podcast_scope_data(db_session, user_id)

    progress_result = await db_session.execute(
        select(PodcastEpisodeProgress).where(
            PodcastEpisodeProgress.user_id == user_id,
            PodcastEpisodeProgress.episode_id == subscribed_episode.id,
        )
    )
    progress = progress_result.scalar_one()
    progress.resume_position_seconds = float(subscribed_episode.duration_seconds or 0) - 1
    progress.furthest_position_seconds = float(subscribed_episode.duration_seconds or 0) - 1
    progress.duration_seconds = float(subscribed_episode.duration_seconds or 0)
    progress.is_finished = False
    await db_session.commit()

    payload = await get_continue_items(limit=5, user_id=user_id, db=db_session)

    podcast_items = [
        item for item in payload["items"] if item.get("source_type") == "podcast"
    ]
    assert podcast_items == []


@pytest.mark.asyncio
async def test_continue_items_scans_past_filtered_podcast_cursors(db_session):
    user_id = "scope_continue_many_filtered_user"
    feed = PodcastFeed(
        rss_url="https://example.com/many-filtered.xml",
        title="Many Filtered Feed",
    )
    db_session.add(feed)
    await db_session.flush()
    db_session.add(PodcastFeedSubscription(user_id=user_id, feed_id=feed.id))

    now = datetime.utcnow()
    for index in range(20):
        episode = PodcastEpisode(
            feed_id=feed.id,
            guid=f"many-filtered-finished-{index}",
            title=f"Finished Episode {index}",
            audio_url=f"https://cdn.example.com/finished-{index}.mp3",
            duration_seconds=100,
        )
        db_session.add(episode)
        await db_session.flush()
        db_session.add(
            UserEpisodeState(
                user_id=user_id,
                episode_id=episode.id,
                current_position_seconds=100,
                is_finished=True,
                listened_at=now - timedelta(minutes=index),
            )
        )
        db_session.add(
            ContentProgressCursor(
                user_id=user_id,
                source_type="podcast",
                content_id=str(episode.id),
                position_seconds=100,
                duration_seconds=100,
                is_finished=False,
                last_mode="podcast_normal",
                updated_at=now - timedelta(minutes=index),
            )
        )
        db_session.add(
            PodcastEpisodeProgress(
                user_id=user_id,
                episode_id=episode.id,
                resume_position_seconds=100,
                furthest_position_seconds=100,
                duration_seconds=100,
                is_finished=True,
                last_mode="podcast_normal",
                updated_at=now - timedelta(minutes=index),
            )
        )

    valid_episode = PodcastEpisode(
        feed_id=feed.id,
        guid="many-filtered-valid",
        title="Valid Active Episode",
        audio_url="https://cdn.example.com/valid-active.mp3",
        duration_seconds=100,
    )
    db_session.add(valid_episode)
    await db_session.flush()
    db_session.add(
        UserEpisodeState(
            user_id=user_id,
            episode_id=valid_episode.id,
            current_position_seconds=40,
            is_finished=False,
            listened_at=now - timedelta(minutes=21),
        )
    )
    db_session.add(
        ContentProgressCursor(
            user_id=user_id,
            source_type="podcast",
            content_id=str(valid_episode.id),
            position_seconds=40,
            duration_seconds=100,
            is_finished=False,
            last_mode="podcast_normal",
            updated_at=now - timedelta(minutes=21),
        )
    )
    db_session.add(
        PodcastEpisodeProgress(
            user_id=user_id,
            episode_id=valid_episode.id,
            resume_position_seconds=40,
            furthest_position_seconds=40,
            duration_seconds=100,
            is_finished=False,
            last_mode="podcast_normal",
            updated_at=now - timedelta(minutes=21),
        )
    )
    await db_session.commit()

    payload = await get_continue_items(limit=5, user_id=user_id, db=db_session)

    podcast_items = [
        item for item in payload["items"] if item.get("source_type") == "podcast"
    ]
    assert len(podcast_items) == 1
    assert podcast_items[0]["content_id"] == str(valid_episode.id)


@pytest.mark.asyncio
async def test_continue_items_does_not_load_epub_articles_for_dashboard(
    db_session, monkeypatch
):
    user_id = "scope_epub_continue_user"
    now = datetime.utcnow()
    source_id = "epub:test-book:2"

    db_session.add(
        ContentProgressCursor(
            user_id=user_id,
            source_type="epub",
            content_id=source_id,
            position_seconds=42,
            duration_seconds=120,
            is_finished=False,
            last_mode="reading",
            updated_at=now,
        )
    )
    await db_session.commit()

    monkeypatch.setattr(
        continue_items_service,
        "_book_maps",
        lambda: (
            {
                "test-book": {
                    "id": "test-book",
                    "filename": "local/test-book.epub",
                    "title": "Test Book",
                    "thumbnail_url": "/covers/test-book.jpg",
                }
            },
            {
                "local/test-book.epub": {
                    "id": "test-book",
                    "filename": "local/test-book.epub",
                    "title": "Test Book",
                    "thumbnail_url": "/covers/test-book.jpg",
                }
            },
        ),
    )

    payload = await get_continue_items(limit=5, user_id=user_id, db=db_session)

    epub_items = [
        item for item in payload["items"] if item.get("source_type") == "epub"
    ]
    assert len(epub_items) == 1
    assert epub_items[0]["title"] == "Test Book"
    assert epub_items[0]["subtitle"] == "Continue in Reading - Chapter 3"


@pytest.mark.asyncio
async def test_cleanup_unsubscribed_progress_removes_polluted_rows(db_session):
    user_id = "scope_cleanup_user"
    subscribed_episode, other_episode = await _seed_podcast_scope_data(
        db_session, user_id
    )

    cleanup = await podcast_service.cleanup_unsubscribed_progress(db_session, user_id)

    assert cleanup["removed_user_episode_states"] == 1
    assert cleanup["removed_content_progress_cursors"] == 1
    assert cleanup["removed_podcast_episode_progress"] == 1

    states_result = await db_session.execute(
        select(UserEpisodeState).where(UserEpisodeState.user_id == user_id)
    )
    state_episode_ids = {row.episode_id for row in states_result.scalars().all()}
    assert state_episode_ids == {subscribed_episode.id}

    cursors_result = await db_session.execute(
        select(ContentProgressCursor).where(
            ContentProgressCursor.user_id == user_id,
            ContentProgressCursor.source_type == "podcast",
        )
    )
    cursor_content_ids = {row.content_id for row in cursors_result.scalars().all()}
    assert cursor_content_ids == {str(subscribed_episode.id)}
    assert str(other_episode.id) not in cursor_content_ids

    progress_result = await db_session.execute(
        select(PodcastEpisodeProgress).where(PodcastEpisodeProgress.user_id == user_id)
    )
    progress_episode_ids = {row.episode_id for row in progress_result.scalars().all()}
    assert progress_episode_ids == {subscribed_episode.id}
    assert other_episode.id not in progress_episode_ids


@pytest.mark.asyncio
async def test_cleanup_unsubscribed_progress_scopes_episode_lookup(db_session):
    user_id = "scope_cleanup_query_user"
    await _seed_podcast_scope_data(db_session, user_id)
    tracking_session = _TrackingSession(db_session)

    await podcast_service.cleanup_unsubscribed_progress(tracking_session, user_id)

    episode_map_queries = [
        sql
        for sql in tracking_session.sql
        if "SELECT podcast_episodes.id, podcast_episodes.feed_id" in sql
        and "FROM podcast_episodes" in sql
    ]

    assert episode_map_queries
    assert all("WHERE podcast_episodes.id IN" in sql for sql in episode_map_queries)


@pytest.mark.asyncio
async def test_podcast_progress_preserves_finished_after_later_unfinished_sync(
    db_session,
):
    user_id = "scope_cursor_finished_user"
    feed = PodcastFeed(
        rss_url="https://example.com/cursor-finished.xml",
        title="Cursor Finished Feed",
    )
    db_session.add(feed)
    await db_session.flush()

    episode = PodcastEpisode(
        feed_id=feed.id,
        guid="cursor-finished-episode",
        title="Cursor Finished Episode",
        audio_url="https://cdn.example.com/cursor-finished.mp3",
        duration_seconds=120,
    )
    db_session.add(episode)
    await db_session.flush()

    await podcast_service.update_episode_state(
        db_session,
        user_id=user_id,
        episode_id=episode.id,
        position=120,
        is_finished=True,
        duration=120,
    )
    await podcast_service.update_episode_state(
        db_session,
        user_id=user_id,
        episode_id=episode.id,
        position=60,
        is_finished=False,
        duration=120,
    )

    state_result = await db_session.execute(
        select(UserEpisodeState).where(
            UserEpisodeState.user_id == user_id,
            UserEpisodeState.episode_id == episode.id,
        )
    )
    progress_result = await db_session.execute(
        select(PodcastEpisodeProgress).where(
            PodcastEpisodeProgress.user_id == user_id,
            PodcastEpisodeProgress.episode_id == episode.id,
        )
    )

    state = state_result.scalar_one()
    progress = progress_result.scalar_one()
    assert state.is_finished is True
    assert state.current_position_seconds == 120
    assert progress.is_finished is True
    assert progress.resume_position_seconds == 60
    assert progress.furthest_position_seconds == 120
