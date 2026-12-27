from __future__ import annotations

from tests.helpers.postgres import postgres_test_url

import asyncio
import os
import uuid
from types import SimpleNamespace

import pytest
from sqlalchemy import text
from sqlalchemy.engine import URL, make_url
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    async_sessionmaker,
    create_async_engine,
)

from app.models.orm import SentenceCollocationCache
from app.services.learning import sentence_study_service as sentence_service_module
from app.services.learning.collocation_detection_service import (
    CollocationAdmission,
    CollocationDetectionCoordinator,
)
from app.services.learning.sentence_study_service import SentenceStudyService


pytestmark = [pytest.mark.integration, pytest.mark.postgres]


def _rehearsal_url() -> URL:
    raw = postgres_test_url()

    url = make_url(raw)
    if url.get_backend_name() != "postgresql":
        pytest.fail("NOQUITLINGO_TEST_POSTGRES_URL must use PostgreSQL")

    database = (url.database or "").lower()
    if "test" not in database and "rehearsal" not in database:
        pytest.fail("PostgreSQL lifecycle target name must contain test or rehearsal")

    host = (url.host or "").lower()
    loopback_hosts = {"localhost", "127.0.0.1", "::1"}
    in_ci = os.getenv("CI", "").strip().lower() in {"1", "true", "yes"}
    if host not in loopback_hosts and not in_ci:
        pytest.fail("PostgreSQL lifecycle target must be loopback unless running in CI")

    return url.set(drivername="postgresql+asyncpg")


async def _create_isolated_engines(
    *,
    pool_size: int,
) -> tuple[AsyncEngine, AsyncEngine, str, str]:
    url = _rehearsal_url()
    suffix = uuid.uuid4().hex[:12]
    schema = f"noquitlingo_lifecycle_{suffix}"
    application_name = f"noquitlingo-lifecycle-{suffix}"
    admin_engine = create_async_engine(url)
    async with admin_engine.begin() as connection:
        await connection.execute(text(f'CREATE SCHEMA "{schema}"'))

    app_engine = create_async_engine(
        url,
        pool_size=pool_size,
        max_overflow=0,
        pool_timeout=0.5,
        connect_args={
            "server_settings": {
                "application_name": application_name,
                "search_path": schema,
            }
        },
    )
    return admin_engine, app_engine, schema, application_name


async def _drop_isolated_schema(
    admin_engine: AsyncEngine,
    app_engine: AsyncEngine,
    schema: str,
) -> None:
    await app_engine.dispose()
    async with admin_engine.begin() as connection:
        await connection.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))
    await admin_engine.dispose()


@pytest.mark.asyncio
async def test_postgres_collocation_wait_has_no_idle_transaction():
    admin_engine, engine, schema, application_name = await _create_isolated_engines(
        pool_size=1
    )
    session_factory = async_sessionmaker(
        engine,
        expire_on_commit=False,
        autoflush=False,
    )
    async with engine.begin() as connection:
        await connection.run_sync(SentenceCollocationCache.__table__.create)

    provider_started = asyncio.Event()
    release_provider = asyncio.Event()
    service = SentenceStudyService()
    coordinator = CollocationDetectionCoordinator(
        service,
        CollocationAdmission(
            max_concurrent=1,
            max_queued=1,
            queue_wait_timeout_seconds=1,
            retry_after_seconds=1,
        ),
    )
    sentence_service_module._collocation_cache.clear()

    async def blocked_provider(**_kwargs):
        provider_started.set()
        await release_provider.wait()
        return SimpleNamespace(
            choices=[SimpleNamespace(message=SimpleNamespace(content="-"))]
        )

    service.llm = type(
        "BlockedLLM",
        (),
        {
            "model_name": "postgres-lifecycle-model",
            "create_primary_chat_completion": staticmethod(blocked_provider),
        },
    )()

    try:
        task = asyncio.create_task(
            coordinator.get_or_detect("They take off at noon.", session_factory)
        )
        await asyncio.wait_for(provider_started.wait(), timeout=2)
        assert engine.pool.checkedout() == 0

        async with session_factory() as db:
            assert await db.scalar(text("SELECT 1")) == 1

        async with admin_engine.connect() as connection:
            idle_in_transaction = await connection.scalar(
                text(
                    """
                    SELECT count(*)
                    FROM pg_stat_activity
                    WHERE application_name = :application_name
                      AND state = 'idle in transaction'
                    """
                ),
                {"application_name": application_name},
            )
        assert idle_in_transaction == 0

        release_provider.set()
        assert await asyncio.wait_for(task, timeout=2) == []
    finally:
        release_provider.set()
        coordinator.reset_for_tests()
        await _drop_isolated_schema(admin_engine, engine, schema)
