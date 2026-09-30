from __future__ import annotations

import asyncio
import os
import uuid
from types import SimpleNamespace

import pytest
from sqlalchemy import select, text
from sqlalchemy.engine import URL, make_url
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    async_sessionmaker,
    create_async_engine,
)

from app.models.core.managed_storage_orm import ManagedObject
from app.models.orm import GeneratedImage, SentenceCollocationCache
from app.services.ai_tools.image_generation import ImageGenerationService
from app.services.learning import sentence_study_service as sentence_service_module
from app.services.learning.collocation_detection_service import (
    CollocationAdmission,
    CollocationDetectionCoordinator,
)
from app.services.learning.sentence_study_service import SentenceStudyService


pytestmark = pytest.mark.integration


def _rehearsal_url() -> URL:
    raw = os.getenv("LUMORA_TEST_POSTGRES_URL", "").strip()
    if not raw:
        pytest.skip("LUMORA_TEST_POSTGRES_URL is not configured")

    url = make_url(raw)
    if url.get_backend_name() != "postgresql":
        pytest.fail("LUMORA_TEST_POSTGRES_URL must use PostgreSQL")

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
    schema = f"lumora_lifecycle_{suffix}"
    application_name = f"lumora-lifecycle-{suffix}"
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


@pytest.mark.asyncio
async def test_postgres_generated_image_race_converges_to_one_winner():
    admin_engine, engine, schema, _application_name = await _create_isolated_engines(
        pool_size=2
    )
    session_factory = async_sessionmaker(
        engine,
        expire_on_commit=False,
        autoflush=False,
    )
    async with engine.begin() as connection:
        await connection.run_sync(ManagedObject.__table__.create)
        await connection.run_sync(GeneratedImage.__table__.create)

    first = ImageGenerationService()
    second = ImageGenerationService()
    both_started = asyncio.Event()
    release_provider = asyncio.Event()
    started = 0

    async def provider(payload: bytes):
        nonlocal started
        started += 1
        if started == 2:
            both_started.set()
        await release_provider.wait()
        return payload

    first._call_zhipu_api = lambda _prompt: provider(b"first")
    second._call_zhipu_api = lambda _prompt: provider(b"second")

    try:
        first_task = asyncio.create_task(
            first.get_or_generate_image(
                "take off",
                "They take off at noon.",
                "first prompt",
                session_factory,
            )
        )
        second_task = asyncio.create_task(
            second.get_or_generate_image(
                "take off",
                "They take off at noon.",
                "second prompt",
                session_factory,
            )
        )
        await asyncio.wait_for(both_started.wait(), timeout=2)
        release_provider.set()
        first_result, second_result = await asyncio.wait_for(
            asyncio.gather(first_task, second_task),
            timeout=3,
        )

        assert first_result == second_result
        assert first_result in {b"first", b"second"}
        async with session_factory() as db:
            rows = (
                (
                    await db.execute(
                        select(GeneratedImage.image_data).where(
                            GeneratedImage.word == "take off",
                            GeneratedImage.context_hash
                            == first.get_context_hash("They take off at noon."),
                        )
                    )
                )
                .scalars()
                .all()
            )
        assert rows == [first_result]
    finally:
        release_provider.set()
        await first.reset_for_tests()
        await second.reset_for_tests()
        await _drop_isolated_schema(admin_engine, engine, schema)
