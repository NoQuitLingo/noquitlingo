"""Exercise the PostgreSQL side of portable database seams on a real server."""

import asyncio
from datetime import UTC, datetime, timedelta, timezone
import os
from uuid import uuid4

import asyncpg
import pytest
from sqlalchemy import Column, Integer, MetaData, Table, func, select, text
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.db.pragmas import build_engine_connect_args
from app.db.types import AppBoolean, AppDateTime, AppEnum, AppJSON, AppUUID
from app.db.upsert import with_for_update_if_supported
from app.models.orm import AUIInputRecord
from app.services.aui.aui_input import AUIInputService, AUIUserInput
from app.models.content.podcast_orm import PodcastFeed, PodcastFeedSubscription
from app.services.content.podcast.podcast_service import PodcastService
from app.services.content.subscription import source_summary_service
from app.services.core.swr_cache import SwrCache


pytestmark = pytest.mark.integration


@pytest.fixture
async def postgres_contract():
    raw = os.getenv("LUMORA_TEST_POSTGRES_URL", "").strip()
    if not raw:
        pytest.skip("LUMORA_TEST_POSTGRES_URL is not configured")
    url = make_url(raw)
    assert url.get_backend_name() == "postgresql"
    assert url.host in {"127.0.0.1", "localhost", "::1"}
    assert any(part in (url.database or "").lower() for part in ("test", "rehearsal"))
    url = url.set(drivername="postgresql+asyncpg")
    schema = "lumora_capabilities_" + uuid4().hex
    admin = create_async_engine(url)
    async with admin.begin() as connection:
        await connection.execute(text(f'CREATE SCHEMA "{schema}"'))
    connect_args = build_engine_connect_args(str(url))
    connect_args["server_settings"].update(search_path=schema, statement_timeout="5000")
    engine = create_async_engine(
        url, pool_size=3, max_overflow=0, connect_args=connect_args
    )
    try:
        yield engine, url, schema
    finally:
        await engine.dispose()
        async with admin.begin() as connection:
            await connection.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))
        await admin.dispose()


@pytest.mark.asyncio
async def test_source_summary_membership_survives_independent_worker_caches(
    postgres_contract, monkeypatch
):
    engine, _, _ = postgres_contract
    async with engine.begin() as connection:
        await connection.run_sync(PodcastFeed.__table__.create)
        await connection.run_sync(PodcastFeedSubscription.__table__.create)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    service = PodcastService(artwork_prewarm_scheduler=lambda **_: None)
    caches = [SwrCache(), SwrCache()]
    async with sessions() as db:
        feed = PodcastFeed(
            title="Owned membership fixture",
            rss_url="https://example.com/membership.rss",
        )
        db.add(feed)
        await db.commit()
        feed_id = feed.id

    async def read_workers(expected_count):
        for cache in caches:
            monkeypatch.setattr(source_summary_service, "swr_cache", cache)
            async with sessions() as db:
                response = await source_summary_service.get_content_source_summary(
                    db, user_id="membership-owner", collection="podcast"
                )
                assert response.collections["podcast"].count == expected_count

    await read_workers(0)
    async with sessions() as db:
        _, added = await service.subscribe(
            db, "membership-owner", "https://example.com/membership.rss"
        )
        assert added
    await read_workers(1)
    async with sessions() as db:
        assert await service.unsubscribe(db, "membership-owner", feed_id)
    await read_workers(0)


@pytest.mark.asyncio
async def test_portable_types_use_real_jsonb_uuid_enum_and_utc(postgres_contract):
    engine, _, _ = postgres_contract
    table = Table(
        "portable_contract",
        MetaData(),
        Column("id", AppUUID(), primary_key=True),
        Column("payload", AppJSON()),
        Column("enabled", AppBoolean()),
        Column("state", AppEnum(["queued", "done"], name="contract_state")),
        Column("instant", AppDateTime(), server_default=func.now()),
    )
    first, second = uuid4(), uuid4()
    instant = datetime(2030, 9, 8, 23, 30, 1, 123456, tzinfo=UTC)
    async with engine.begin() as connection:
        assert await connection.scalar(text("SHOW timezone")) == "UTC"
        await connection.execute(
            text("CREATE TYPE contract_state AS ENUM ('queued', 'done')")
        )
        await connection.run_sync(table.create)
        await connection.execute(
            table.insert(),
            dict(
                id=first,
                payload={"nested": {"value": 7}, "null": None},
                enabled=True,
                state="queued",
                instant=instant.astimezone(timezone(timedelta(hours=8))),
            ),
        )
        await connection.execute(
            table.insert(), dict(id=second, payload=None, enabled=False, state="done")
        )
    await engine.dispose()  # A new physical connection must preserve the contract.
    async with engine.connect() as connection:
        row = (await connection.execute(select(table).where(table.c.id == first))).one()
        assert row.id == first
        assert row.payload == {"nested": {"value": 7}, "null": None}
        assert row.enabled is True and row.state == "queued"
        assert row.instant == instant and row.instant.tzinfo is UTC
        assert (
            await connection.scalar(
                select(table.c.id).where(
                    table.c.instant == instant.astimezone(timezone(timedelta(hours=-7)))
                )
            )
            == first
        )
        assert (
            await connection.scalar(
                text(
                    'SELECT payload @> \'{"nested": {"value": 7}}\'::jsonb '
                    "FROM portable_contract WHERE enabled"
                )
            )
            is True
        )
        assert (
            await connection.scalar(
                text(
                    "SELECT payload = 'null'::jsonb AND payload IS NOT NULL "
                    "FROM portable_contract WHERE NOT enabled"
                )
            )
            is True
        )
        default = (
            await connection.execute(select(table).where(table.c.id == second))
        ).one()
        assert default.enabled is False and default.instant.tzinfo is UTC
        assert abs((datetime.now(UTC) - default.instant).total_seconds()) < 30
        assert (
            await connection.scalar(
                text(
                    "SELECT (instant AT TIME ZONE 'Asia/Shanghai')::date::text "
                    "FROM portable_contract WHERE enabled"
                )
            )
            == "2030-09-09"
        )


@pytest.mark.asyncio
async def test_for_update_skip_locked_uses_independent_connections(postgres_contract):
    engine, _, _ = postgres_contract
    table = Table("claims", MetaData(), Column("id", Integer, primary_key=True))
    async with engine.begin() as connection:
        await connection.run_sync(table.create)
        await connection.execute(table.insert(), [{"id": 1}, {"id": 2}])
    factory = async_sessionmaker(engine)
    async with factory() as owner, factory() as competitor:
        assert (
            await owner.scalar(
                with_for_update_if_supported(
                    select(table.c.id).where(table.c.id == 1), owner
                )
            )
            == 1
        )
        claim = with_for_update_if_supported(
            select(table.c.id).order_by(table.c.id).limit(1),
            competitor,
            skip_locked=True,
        )
        assert await asyncio.wait_for(competitor.scalar(claim), timeout=2) == 2
        await competitor.rollback()
        await owner.rollback()
        assert await competitor.scalar(claim) == 1


@pytest.mark.asyncio
async def test_aui_submit_persists_and_notifies_another_real_connection(
    postgres_contract,
):
    engine, url, schema = postgres_contract
    async with engine.begin() as connection:
        await connection.run_sync(AUIInputRecord.__table__.create)
    listener = await asyncpg.connect(
        url.set(drivername="postgresql").render_as_string(hide_password=False),
        server_settings={"search_path": schema},
    )
    notified = asyncio.get_running_loop().create_future()
    session_id = "contract-" + uuid4().hex

    def receive(_connection, _pid, _channel, payload):
        if payload == session_id and not notified.done():
            notified.set_result(payload)

    try:
        await listener.add_listener(AUIInputService.CHANNEL_NAME, receive)
        service = AUIInputService()
        async with async_sessionmaker(engine)() as db:
            assert (
                await service.submit_input(
                    db,
                    AUIUserInput(
                        session_id=session_id, action="confirm", payload={"value": 7}
                    ),
                )
                is True
            )
        assert await asyncio.wait_for(notified, timeout=3) == session_id
        row = await listener.fetchrow(
            "SELECT action, payload, processed FROM aui_inputs WHERE session_id=$1",
            session_id,
        )
        assert row["action"] == "confirm" and row["processed"] is False
        # Independent visibility proves NOTIFY did not replace durable storage.
        assert (
            await listener.fetchval(
                "SELECT (payload->>'value')::int FROM aui_inputs WHERE session_id=$1",
                session_id,
            )
            == 7
        )
    finally:
        await listener.close()
