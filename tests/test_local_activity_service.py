from datetime import date, timedelta

import pytest
from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core.db import Base
from app.core.datetime_utils import utc_now
from app.db.local_activity_v1 import tables, upgrade_local_activity_v1
from app.db.pragmas import install_sqlite_pragmas
from app.models.content.content_schemas import ContentActivityRequest
from app.models.content.podcast_local_activity_schemas import (
    PodcastLocalActivityRequest,
)
from app.models.content.podcast_orm import (
    PodcastEpisode,
    PodcastFeed,
    PodcastEpisodeProgress,
)
from app.models.core.local_statistics_schemas import StatisticsSnapshotRequest
from app.models.learning.learning_orm import ContentActivityDaily
from app.models.learning.local_activity_orm import ContentActivityReceipt
from app.services.learning.local_activity_service import (
    claim_activity_receipt,
    has_activity_receipt,
)
from app.services.learning.local_statistics_service import (
    create_statistics_snapshot,
    read_statistics_receipt_page,
)
from app.services.content.podcast.podcast_local_activity_service import (
    record_local_listening,
    local_listening_seconds,
)


@pytest.fixture
async def local_activity_store(tmp_path):
    url = f"sqlite+aiosqlite:///{(tmp_path / 'activity.sqlite').as_posix()}"
    engine = create_async_engine(url)
    install_sqlite_pragmas(engine, database_url=url)
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)
    try:
        yield engine, async_sessionmaker(engine, expire_on_commit=False)
    finally:
        await engine.dispose()


def request(event_id="activity:one", seconds=10):
    return ContentActivityRequest(
        event_id=event_id,
        source_type="youtube",
        source_id="youtube:abcdefghijk",
        mode="youtube",
        local_date=date(2026, 10, 4),
        active_seconds_delta=seconds,
    )


@pytest.mark.asyncio
async def test_receipt_and_effect_rollback_then_exact_lost_response_retry(
    local_activity_store,
):
    _, factory = local_activity_store
    async with factory() as db:
        assert await claim_activity_receipt(db, "a", request())
        db.add(
            ContentActivityDaily(
                user_id="a",
                source_type="youtube",
                source_id="youtube:abcdefghijk",
                mode="youtube",
                local_date=date(2026, 10, 4),
                active_seconds=10,
            )
        )
        await db.flush()
        await db.rollback()
    async with factory() as db:
        assert not await has_activity_receipt(db, "a", request())
        assert (
            await db.scalar(select(func.count()).select_from(ContentActivityDaily)) == 0
        )
        assert await claim_activity_receipt(db, "a", request())
        db.add(
            ContentActivityDaily(
                user_id="a",
                source_type="youtube",
                source_id="youtube:abcdefghijk",
                mode="youtube",
                local_date=date(2026, 10, 4),
                active_seconds=10,
            )
        )
        await db.commit()
    async with factory() as db:
        assert not await claim_activity_receipt(db, "a", request())
        assert (
            await db.scalar(select(func.sum(ContentActivityDaily.active_seconds))) == 10
        )
        with pytest.raises(HTTPException) as raised:
            await claim_activity_receipt(db, "a", request(seconds=20))
        assert raised.value.status_code == 409
        assert await claim_activity_receipt(db, "different-account", request())


@pytest.mark.asyncio
async def test_native_interval_retry_counts_once_without_changing_resume(
    local_activity_store,
):
    _, factory = local_activity_store
    now = utc_now()
    end = int(now.timestamp() * 1000)
    async with factory() as db:
        feed = PodcastFeed(rss_url="https://example.test/rss", title="Feed")
        db.add(feed)
        await db.flush()
        episode = PodcastEpisode(
            feed_id=feed.id,
            guid="native",
            title="Episode",
            audio_url="https://example.test/audio",
        )
        db.add(episode)
        await db.commit()
        episode_id = episode.id
    value = PodcastLocalActivityRequest(
        event_id="local:native-00000000-0000-4000-8000-000000000001:2",
        episode_id=episode_id,
        listening_mode="normal",
        timezone="UTC",
        local_date=(now - timedelta(seconds=15)).date(),
        previous={
            "seq": 1,
            "client_ts_ms": end - 15000,
            "position_seconds": 0,
            "playback_rate": 1,
            "is_playing": True,
            "reason": "heartbeat",
        },
        current={
            "seq": 2,
            "client_ts_ms": end,
            "position_seconds": 0,
            "playback_rate": 1,
            "is_playing": False,
            "reason": "pause",
        },
    )
    async with factory() as db:
        assert (await record_local_listening(db, "a", value))[
            "event_id"
        ] == value.event_id
    async with factory() as db:
        await record_local_listening(db, "a", value)
        assert (
            await db.scalar(select(func.sum(ContentActivityDaily.active_seconds))) == 15
        )
        assert (
            await db.scalar(select(func.count()).select_from(PodcastEpisodeProgress))
            == 0
        )


@pytest.mark.asyncio
async def test_snapshot_pages_keep_the_original_inclusion_view(local_activity_store):
    _, factory = local_activity_store
    now = utc_now()
    async with factory() as db:
        db.add_all(
            [
                ContentActivityReceipt(
                    user_id="a",
                    event_id=f"activity:{index:03}",
                    payload_hash="a" * 64,
                    local_date=now.date(),
                    created_at=now,
                )
                for index in range(250)
            ]
        )
        db.add(
            ContentActivityDaily(
                user_id="a",
                source_type="youtube",
                source_id="youtube:abcdefghijk",
                mode="youtube",
                local_date=now.date(),
                active_seconds=250,
            )
        )
        await db.commit()
    snapshot = await create_statistics_snapshot(
        factory, "a", StatisticsSnapshotRequest(timezone="UTC")
    )
    assert snapshot.receipt_rows == 250
    async with factory() as db:
        first = await read_statistics_receipt_page(
            db, "a", snapshot.snapshot_id, 0, 200
        )
        assert len(first.event_ids) == 200
        assert first.next_offset == 200
        db.add(
            ContentActivityReceipt(
                user_id="a",
                event_id="activity:late",
                payload_hash="b" * 64,
                local_date=now.date(),
                created_at=now,
            )
        )
        await db.commit()
    async with factory() as db:
        second = await read_statistics_receipt_page(
            db, "a", snapshot.snapshot_id, 200, 200
        )
        assert len(second.event_ids) == 50
        assert second.next_offset is None
        assert "activity:late" not in first.event_ids + second.event_ids
        with pytest.raises(HTTPException) as raised:
            await read_statistics_receipt_page(db, "b", snapshot.snapshot_id, 0, 200)
        assert raised.value.status_code == 410


@pytest.mark.asyncio
async def test_additive_ddl_keeps_populated_activity(local_activity_store):
    engine, factory = local_activity_store
    async with factory() as db:
        db.add(
            ContentActivityDaily(
                user_id="existing",
                source_type="youtube",
                source_id="youtube:abcdefghijk",
                mode="youtube",
                local_date=date(2026, 10, 4),
                active_seconds=42,
            )
        )
        await db.commit()

    def migrate(connection):
        for table in reversed(tables()):
            table.drop(connection)
        upgrade_local_activity_v1(connection)

    async with engine.begin() as connection:
        await connection.run_sync(migrate)
    async with factory() as db:
        assert (
            await db.scalar(select(func.sum(ContentActivityDaily.active_seconds))) == 42
        )


@pytest.mark.parametrize("mode", ["normal", "intensive"])
def test_local_interval_math_preserves_pause_and_interaction(mode):
    previous = {
        "seq": 1,
        "client_ts_ms": 1791115200000,
        "position_seconds": 20,
        "playback_rate": 2,
        "is_playing": False,
        "is_interacting": mode == "intensive",
        "reason": "manual",
    }
    current = {
        **previous,
        "seq": 2,
        "client_ts_ms": previous["client_ts_ms"] + 15000,
        "reason": "pause",
    }
    value = PodcastLocalActivityRequest(
        event_id="local:session:2",
        episode_id=1,
        listening_mode=mode,
        timezone="UTC",
        local_date=date(2026, 10, 4),
        previous=previous,
        current=current,
    )
    assert local_listening_seconds(value) == (15 if mode == "intensive" else 0)
