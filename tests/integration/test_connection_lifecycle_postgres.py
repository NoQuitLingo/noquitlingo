from __future__ import annotations

import asyncio
from hashlib import sha256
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

from app.models.core.managed_storage_orm import (
    ManagedObject,
    ManagedObjectPublication,
    ManagedObjectReference,
)
from app.models.orm import GeneratedImage, SentenceCollocationCache
from app.services.ai_tools import image_generation as image_service_module
from app.services.ai_tools.image_generation import ImageGenerationService
from app.services.core.managed_byte_response import ManagedByteRead
from app.services.core.observability import ApplicationError
from app.services.learning import sentence_study_service as sentence_service_module
from app.services.learning.collocation_detection_service import (
    CollocationAdmission,
    CollocationDetectionCoordinator,
)
from app.services.learning.sentence_study_service import SentenceStudyService
from tests.helpers.generated_images import IMAGE_TABLES, make_owner, raster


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
async def test_postgres_generated_image_race_converges_to_one_winner(
    tmp_path, monkeypatch
):
    admin_engine, engine, schema, application_name = await _create_isolated_engines(
        pool_size=2
    )
    session_factory = async_sessionmaker(
        engine,
        expire_on_commit=False,
        autoflush=False,
    )
    async with engine.begin() as connection:
        for table in IMAGE_TABLES:
            await connection.run_sync(table.create)

    first, files, _ = make_owner(tmp_path, session_factory)
    second = ImageGenerationService(files, session_factory, first.config)
    both_started, release_provider = asyncio.Event(), asyncio.Event()
    both_native, release_native = asyncio.Event(), asyncio.Event()
    payloads = (raster(color="red"), raster(color="blue"))
    started = native_started = 0
    attempts, committed, tasks = [], [], []

    async def provider(payload, destination):
        nonlocal started
        started += 1
        if started == 2:
            both_started.set()
        await release_provider.wait()
        await files.work.run(destination.write_bytes, payload)

    async def native(function, path, **kwargs):
        nonlocal native_started
        assert path.parent == kwargs["workspace"].root
        native_started += 1
        if native_started == 2:
            both_native.set()
        await release_native.wait()
        return await files.work.run(function, path)

    def track_activation(activate):
        async def tracked(*args):
            attempts.append(activate)
            result = await activate(*args)
            committed.append(result)
            return result

        return tracked

    async def assert_no_waiting_transaction():
        # Both independent owners are at the same external/native barrier here;
        # after release, another command may legitimately own its short SQL phase.
        assert engine.pool.checkedout() == 0
        async with session_factory() as db:
            assert await db.scalar(text("SELECT 1")) == 1
        async with admin_engine.connect() as connection:
            count = await connection.scalar(
                text(
                    "SELECT count(*) FROM pg_stat_activity WHERE application_name = :name AND state = 'idle in transaction'"
                ),
                {"name": application_name},
            )
        assert count == 0

    monkeypatch.setattr(
        first, "_call_zhipu_api", lambda _prompt, path: provider(payloads[0], path)
    )
    monkeypatch.setattr(
        second, "_call_zhipu_api", lambda _prompt, path: provider(payloads[1], path)
    )
    monkeypatch.setattr(first, "_activate", track_activation(first._activate))
    monkeypatch.setattr(second, "_activate", track_activation(second._activate))
    monkeypatch.setattr(image_service_module, "run_in_fresh_process", native)
    try:
        tasks = [
            asyncio.create_task(
                owner.get_or_generate_image(
                    "take off", "They take off at noon.", prompt
                )
            )
            for owner, prompt in ((first, "first prompt"), (second, "second prompt"))
        ]
        await asyncio.wait_for(both_started.wait(), timeout=5)
        await assert_no_waiting_transaction()
        release_provider.set()
        await asyncio.wait_for(both_native.wait(), timeout=5)
        await assert_no_waiting_transaction()
        release_native.set()
        try:
            first_result, second_result = await asyncio.wait_for(
                asyncio.gather(*tasks), timeout=10
            )
        except ApplicationError as exc:
            # Production correctly hides storage/SQL details. This isolated,
            # synthetic fixture must retain the causal failure for diagnosis.
            raise exc from exc.__context__

        assert len(attempts) == 2 and len(committed) == 1
        assert isinstance(first_result, ManagedByteRead)
        assert first_result == second_result == committed[0]
        assert first_result.sha256 in {
            sha256(payload).hexdigest() for payload in payloads
        }
        assert first_result.media_type == "image/png"
        winner_bytes = await files.read_range(
            first_result.object_id, start=0, end=first_result.size_bytes - 1
        )
        assert winner_bytes in payloads
        assert sha256(winner_bytes).hexdigest() == first_result.sha256
        async with session_factory() as db:
            rows = list(await db.scalars(select(GeneratedImage)))
            assert len(rows) == 1
            row = rows[0]
            assert row.word == "take off"
            assert row.context_hash == first.get_context_hash("They take off at noon.")
            assert (
                row.image_data is None
                and row.managed_object_id == first_result.object_id
            )
            refs = list(await db.scalars(select(ManagedObjectReference)))
            assert len(refs) == 1
            assert (
                refs[0].owner_kind,
                refs[0].owner_id,
                refs[0].role,
                refs[0].object_id,
            ) == ("generated_image", str(row.id), "image", first_result.object_id)
            objects = list(await db.scalars(select(ManagedObject)))
            assert len(objects) == 2
            assert {obj.sha256 for obj in objects} == {
                sha256(payload).hexdigest() for payload in payloads
            }
            for obj in objects:
                if obj.id == first_result.object_id:
                    assert obj.state == "ready" and obj.retire_after is None
                else:
                    assert obj.state == "retired" and obj.retire_after is not None
            assert list(await db.scalars(select(ManagedObjectPublication.state))) == [
                "released",
                "released",
            ]
        assert (
            await first.resolve(
                "take off", first.get_context_hash("They take off at noon.")
            )
            == first_result
        )
        assert (
            await second.resolve(
                "take off", second.get_context_hash("They take off at noon.")
            )
            == first_result
        )
        assert files.workspaces.budget.used_bytes == 0
        assert not list(files.workspaces.root.iterdir())
        assert not first._flights and not second._flights
        assert engine.pool.checkedout() == 0
    finally:
        release_provider.set()
        release_native.set()
        await first.aclose()
        await second.aclose()
        await asyncio.gather(*tasks, return_exceptions=True)
        await files.aclose()
        await _drop_isolated_schema(admin_engine, engine, schema)
