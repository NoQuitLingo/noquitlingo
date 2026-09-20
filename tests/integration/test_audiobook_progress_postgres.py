"""Real PostgreSQL concurrency contracts for audiobook progress."""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
import os
from uuid import uuid4

import pytest
from fastapi import HTTPException
from sqlalchemy import func, select, text
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.api.routers.content_interfaces import audiobook as router
from app.models.orm import AudiobookProgressMutation, ContentProgressCursor

pytestmark = [pytest.mark.integration, pytest.mark.external]


@asynccontextmanager
async def postgres_progress_rehearsal():
    raw = os.environ.get("LUMORA_TEST_POSTGRES_URL", "").strip()
    if not raw:
        pytest.skip("LUMORA_TEST_POSTGRES_URL is not configured")
    url = make_url(raw)
    assert url.get_backend_name() == "postgresql"
    assert url.host in {"127.0.0.1", "localhost", "::1"}
    assert any(part in (url.database or "").lower() for part in ("test", "rehearsal"))
    url = url.set(drivername="postgresql+asyncpg")
    schema = "lumora_audiobook_progress_" + uuid4().hex
    admin = create_async_engine(url)
    async with admin.begin() as connection:
        await connection.execute(text(f'CREATE SCHEMA "{schema}"'))
    engine = create_async_engine(
        url,
        pool_size=4,
        max_overflow=0,
        connect_args={"server_settings": {"search_path": schema}},
    )
    try:
        async with engine.begin() as connection:
            await connection.run_sync(ContentProgressCursor.__table__.create)
            await connection.run_sync(AudiobookProgressMutation.__table__.create)
        yield async_sessionmaker(engine, expire_on_commit=False)
    finally:
        await engine.dispose()
        async with admin.begin() as connection:
            await connection.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))
        await admin.dispose()


async def write_progress(sessions, *, event_id: str, position: float, basis=None):
    async with sessions() as db:
        return await router.upsert_audiobook_progress(
            "postgres-book",
            router.AudiobookProgressUpsertRequest(
                track_index=0,
                position_seconds=position,
                duration_seconds=100,
                progress_event_id=event_id,
                if_updated_at=basis,
            ),
            origin="local",
            user_id="postgres-user",
            db=db,
        )


@pytest.mark.asyncio
async def test_parallel_first_writes_serialize_without_unique_constraint_errors():
    async with postgres_progress_rehearsal() as sessions:
        results = await asyncio.gather(
            write_progress(sessions, event_id="first-a", position=10),
            write_progress(sessions, event_id="first-b", position=20),
        )

        assert {result["position_seconds"] for result in results} == {10, 20}
        async with sessions() as db:
            cursor = await db.scalar(select(ContentProgressCursor))
            assert cursor is not None
            assert cursor.position_seconds in {10, 20}
            assert (
                await db.scalar(select(func.count(AudiobookProgressMutation.id))) == 2
            )


@pytest.mark.asyncio
async def test_parallel_writes_from_one_basis_yield_one_conflict_and_replay_is_safe():
    async with postgres_progress_rehearsal() as sessions:
        initial = await write_progress(sessions, event_id="initial", position=5)
        outcomes = await asyncio.gather(
            write_progress(
                sessions,
                event_id="device-a",
                position=25,
                basis=initial["updated_at"],
            ),
            write_progress(
                sessions,
                event_id="device-b",
                position=75,
                basis=initial["updated_at"],
            ),
            return_exceptions=True,
        )

        successes = [value for value in outcomes if isinstance(value, dict)]
        conflicts = [
            value
            for value in outcomes
            if isinstance(value, HTTPException) and value.status_code == 409
        ]
        assert len(successes) == 1
        assert len(conflicts) == 1
        successful_event = (
            "device-a" if successes[0]["position_seconds"] == 25 else "device-b"
        )
        replay = await write_progress(
            sessions,
            event_id=successful_event,
            position=99,
            basis=initial["updated_at"],
        )
        assert replay["idempotent"] is True
        assert replay["position_seconds"] == successes[0]["position_seconds"]
