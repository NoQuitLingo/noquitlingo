"""Statistics aggregates and candidate membership share one PostgreSQL view."""

from contextlib import asynccontextmanager
from uuid import uuid4

import pytest
from sqlalchemy import select, text, update
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core.db import Base
from app.core.datetime_utils import utc_now
from app.models.core.local_statistics_schemas import (
    StatisticsCandidatePageRequest,
    StatisticsSnapshotRequest,
)
from app.models.learning.learning_orm import ContentActivityDaily
from app.models.learning.local_activity_orm import ContentActivityReceipt
from app.services.learning import local_statistics_service as statistics
from tests.helpers.postgres import postgres_test_url

pytestmark = [pytest.mark.integration, pytest.mark.postgres]


@asynccontextmanager
async def rehearsal():
    url = make_url(postgres_test_url())
    assert url.get_backend_name() == "postgresql"
    assert url.host in {"localhost", "127.0.0.1", "::1"}
    assert any(word in (url.database or "").lower() for word in ("test", "rehearsal"))
    url = url.set(drivername="postgresql+asyncpg")
    schema = "statistics_test_" + uuid4().hex
    admin = create_async_engine(url)
    engine = create_async_engine(
        url,
        connect_args={
            "server_settings": {"search_path": schema, "statement_timeout": "10000"}
        },
    )
    try:
        async with admin.begin() as connection:
            await connection.execute(text(f'CREATE SCHEMA "{schema}"'))
        async with engine.begin() as connection:
            await connection.run_sync(Base.metadata.create_all)
        yield async_sessionmaker(engine, expire_on_commit=False)
    finally:
        await engine.dispose()
        async with admin.begin() as connection:
            await connection.execute(text(f'DROP SCHEMA IF EXISTS "{schema}" CASCADE'))
        await admin.dispose()


@pytest.mark.parametrize("registered", [False, True])
async def test_late_device_upload_cannot_mix_new_membership_with_old_aggregate(
    monkeypatch, registered
):
    async with rehearsal() as factory:
        now = utc_now()
        async with factory() as db:
            db.add(
                ContentActivityDaily(
                    user_id="statistics-owner",
                    source_type="youtube",
                    source_id="youtube:abcdefghijk",
                    mode="youtube",
                    local_date=now.date(),
                    active_seconds=10,
                )
            )
            db.add(
                ContentActivityReceipt(
                    user_id="statistics-owner",
                    event_id="device:one",
                    payload_hash="a" * 64,
                    local_date=now.date(),
                    created_at=now,
                )
            )
            await db.commit()
        ids = ["device:one", "device:late"]
        if registered:
            candidate = await statistics.register_statistics_candidates(
                factory,
                "statistics-owner",
                StatisticsCandidatePageRequest(event_ids=ids),
            )
            request = StatisticsSnapshotRequest(
                candidate_set_id=candidate.candidate_set_id, candidate_event_count=2
            )
        else:
            request = StatisticsSnapshotRequest(candidate_event_ids=ids)
        original = statistics.fetch_daily_study_data
        uploaded = False

        async def interleave(db, **kwargs):
            nonlocal uploaded
            result = await original(db, **kwargs)
            if not uploaded:
                assert (
                    await db.scalar(text("SHOW transaction_isolation"))
                    == "repeatable read"
                )
                uploaded = True
                # Another device commits through a different physical connection.
                async with factory() as writer:
                    writer.add(
                        ContentActivityReceipt(
                            user_id="statistics-owner",
                            event_id="device:late",
                            payload_hash="b" * 64,
                            local_date=now.date(),
                            created_at=now,
                        )
                    )
                    await writer.execute(
                        update(ContentActivityDaily)
                        .where(ContentActivityDaily.user_id == "statistics-owner")
                        .values(active_seconds=30)
                    )
                    await writer.commit()
            return result

        monkeypatch.setattr(statistics, "fetch_daily_study_data", interleave)
        snapshot = await statistics.create_statistics_snapshot(
            factory, "statistics-owner", request
        )
        assert sum(row.youtube for row in snapshot.daily) == 10
        if registered:
            async with factory() as db:
                matches = (
                    await statistics.read_statistics_receipt_page(
                        db, "statistics-owner", snapshot.snapshot_id, 0, 200
                    )
                ).event_ids
        else:
            matches = snapshot.included_event_ids
        assert matches == ["device:one"]
        monkeypatch.setattr(statistics, "fetch_daily_study_data", original)
        current = await statistics.create_statistics_snapshot(
            factory, "statistics-owner", request
        )
        assert sum(row.youtube for row in current.daily) == 30
        if not registered:
            assert set(current.included_event_ids) == set(ids)
        async with factory() as db:
            assert (
                len((await db.scalars(select(ContentActivityReceipt.event_id))).all())
                == 2
            )
