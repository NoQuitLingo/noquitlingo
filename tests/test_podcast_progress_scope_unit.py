from datetime import datetime, timedelta

import pytest
from sqlalchemy import select

from app.api.routers.content_interfaces.content_continue import get_continue_items
from app.services.content import continue_items_service
from app.models.content.podcast_orm import (
    PodcastEpisode,
    PodcastFeed,
    PodcastFeedSubscription,
    UserEpisodeState,
)
from app.models.orm import ContentProgressCursor
from app.services.content.podcast_service import podcast_service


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
