# ruff: noqa: F811 -- shared parameterized SQL fixture
"""Podcast snapshot feeds keep exact identities while grouping only once."""

from datetime import timedelta

import pytest
from sqlalchemy import event, select, text

from app.core.db import Base
from app.core.datetime_utils import utc_now
from app.db.podcast_activity_identity_v1 import (
    downgrade_podcast_activity_identity_v1,
    upgrade_podcast_activity_identity_v1,
)
from app.models.content.podcast_orm import PodcastEpisode, PodcastFeed
from app.models.core.local_statistics_schemas import StatisticsSnapshotRequest
from app.models.learning.learning_orm import ContentActivityDaily
from app.services.learning.local_statistics_service import (
    create_statistics_snapshot,
    read_statistics_feed_page,
)
from tests.helpers.library_runtime import library_database  # noqa: F401

pytestmark = pytest.mark.integration


@pytest.mark.asyncio
async def test_snapshot_feed_pages_preserve_exact_id_modes_and_unmatched_totals(
    library_database,
):
    engine, sessions = library_database
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)
    today = utc_now().date()
    async with sessions() as db:
        first = PodcastFeed(rss_url="https://example.test/first", title="")
        second = PodcastFeed(rss_url="https://example.test/second", title="Second")
        db.add_all([first, second])
        await db.flush()
        db.add_all(
            [
                PodcastEpisode(
                    id=episode_id,
                    feed_id=feed_id,
                    guid=str(episode_id),
                    title="Episode",
                    audio_url="https://example.test/audio",
                )
                for episode_id, feed_id in ((11, first.id), (12, second.id))
            ]
        )
        rows = [
            ContentActivityDaily(
                user_id="owner",
                source_type="podcast",
                source_id="11",
                mode=mode,
                local_date=today - timedelta(days=offset),
                active_seconds=seconds,
            )
            for offset in range(201)
            for mode, seconds in (("podcast_normal", 3), ("podcast_intensive", 5))
        ]
        for source_id in (
            "011",
            "+11",
            " 11",
            "11 ",
            "podcast:11",
            "999999999999999999999999999999",
            "missing",
        ):
            rows.append(
                ContentActivityDaily(
                    user_id="owner",
                    source_type="podcast",
                    source_id=source_id,
                    mode="podcast_normal",
                    local_date=today,
                    active_seconds=100,
                )
            )
        rows.extend(
            [
                ContentActivityDaily(
                    user_id=user,
                    source_type="podcast",
                    source_id=source_id,
                    mode=mode,
                    local_date=today,
                    active_seconds=seconds,
                )
                for user, source_id, mode, seconds in (
                    ("owner", "12", "podcast_normal", 5),
                    ("other", "11", "podcast_normal", 500),
                    ("owner", "11", "reading", 500),
                )
            ]
        )
        db.add_all(rows)
        await db.commit()
        first_id, second_id = first.id, second.id
    feed_queries = []

    def capture(_connection, _cursor, sql, _parameters, _context, _many):
        if sql.lstrip().upper().startswith("SELECT") and "JOIN podcast_episodes" in sql:
            feed_queries.append(sql)

    event.listen(engine.sync_engine, "before_cursor_execute", capture)
    try:
        snapshot = await create_statistics_snapshot(
            sessions, "owner", StatisticsSnapshotRequest(candidate_event_ids=[])
        )
    finally:
        event.remove(engine.sync_engine, "before_cursor_execute", capture)
    assert len(feed_queries) == 1
    assert snapshot.feed_rows == 202
    # Unmatched legacy/malformed IDs still belong to the account-wide total.
    assert sum(row.podcast for row in snapshot.daily) == 2313
    async with sessions() as db:
        first_page = await read_statistics_feed_page(
            db, "owner", snapshot.snapshot_id, 0, 200
        )
        assert len(first_page.rows) == 200
        assert first_page.next_offset == 200
        last_page = await read_statistics_feed_page(
            db, "owner", snapshot.snapshot_id, first_page.next_offset, 200
        )
        assert last_page.next_offset is None
    feeds = first_page.rows + last_page.rows
    assert [(row.date, row.feed_id) for row in feeds] == [
        (today - timedelta(days=offset), first_id) for offset in range(200, -1, -1)
    ] + [(today, second_id)]
    assert all(
        (row.normal_seconds, row.intensive_seconds, row.title)
        == (3, 5, f"Podcast {first_id}")
        for row in feeds[:-1]
    )
    assert (feeds[-1].normal_seconds, feeds[-1].intensive_seconds) == (5, 0)


@pytest.mark.asyncio
async def test_activity_identity_index_roundtrip_preserves_episode(library_database):
    engine, sessions = library_database
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)
        for change in (
            downgrade_podcast_activity_identity_v1,
            upgrade_podcast_activity_identity_v1,
            upgrade_podcast_activity_identity_v1,
            downgrade_podcast_activity_identity_v1,
            upgrade_podcast_activity_identity_v1,
        ):
            await connection.run_sync(change)
        if connection.dialect.name == "postgresql":
            definition = await connection.scalar(
                text(
                    "SELECT indexdef FROM pg_indexes WHERE schemaname=current_schema() "
                    "AND indexname='idx_podcast_episode_activity_identity'"
                )
            )
            assert "INCLUDE (feed_id)" in definition
        else:
            definition = await connection.scalar(
                text(
                    "SELECT sql FROM sqlite_master WHERE type='index' "
                    "AND name='idx_podcast_episode_activity_identity'"
                )
            )
        assert "id" in definition
        assert any(
            type_name in definition.upper()
            for type_name in ("VARCHAR", "CHARACTER VARYING")
        )
    async with sessions() as db:
        feed = PodcastFeed(rss_url="https://example.test/retained", title="Feed")
        db.add(feed)
        await db.flush()
        episode = PodcastEpisode(
            feed_id=feed.id,
            guid="retained",
            title="Retained",
            audio_url="https://example.test/retained.mp3",
        )
        db.add(episode)
        await db.commit()
        episode_id = episode.id
    async with engine.begin() as connection:
        await connection.run_sync(downgrade_podcast_activity_identity_v1)
        await connection.run_sync(upgrade_podcast_activity_identity_v1)
    async with sessions() as db:
        assert (
            await db.scalar(
                select(PodcastEpisode.title).where(PodcastEpisode.id == episode_id)
            )
            == "Retained"
        )
