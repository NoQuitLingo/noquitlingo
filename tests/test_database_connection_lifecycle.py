import asyncio
from hashlib import sha256
import json
import threading
from types import SimpleNamespace

import pytest
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.api.security import auth_deps
from app.config import settings
from app.db.pragmas import install_sqlite_pragmas
from app.models.core.managed_storage_orm import ManagedObjectReference
from app.models.orm import (
    ContentSource,
    ContextExplanationCache,
    GeneratedImage,
    SentenceCollocationCache,
    SourceItem,
    SourceItemUnit,
    User,
)
from app.services.ai_tools import image_generation as image_service_module
from app.services.core import auth as auth_service
from app.services.core.managed_byte_response import ManagedByteRead
from app.services.learning import sentence_study_service as sentence_service_module
from app.services.learning.collocation_detection_service import (
    CollocationAdmission,
    CollocationDetectionCoordinator,
)
from app.services.content.subscription import source_subscription_service
from app.services.learning.sentence_study_service import SentenceStudyService
from tests.helpers.generated_images import IMAGE_TABLES, make_owner, raster


async def _pool_one_factory(database_path, *tables):
    engine = create_async_engine(
        f"sqlite+aiosqlite:///{database_path}",
        pool_size=1,
        max_overflow=0,
        pool_timeout=0.25,
    )
    async with engine.begin() as connection:
        for table in tables:
            await connection.run_sync(table.create)
    return engine, async_sessionmaker(engine, expire_on_commit=False, autoflush=False)


async def _assert_second_operation_completes(engine, session_factory):
    assert engine.pool.checkedout() == 0

    async def probe():
        async with session_factory() as db:
            await db.execute(text("SELECT 1"))

    await asyncio.wait_for(probe(), timeout=0.5)


@pytest.mark.asyncio
async def test_pdf_source_collection_releases_pool_connection(monkeypatch, tmp_path):
    engine, session_factory = await _pool_one_factory(
        tmp_path / "pdf-source-refresh-lifecycle.db",
        ContentSource.__table__,
        SourceItem.__table__,
        SourceItemUnit.__table__,
    )
    collection_started = asyncio.Event()
    release_collection = threading.Event()
    loop = asyncio.get_running_loop()

    def blocked_collection(_existing_cover_metadata):
        loop.call_soon_threadsafe(collection_started.set)
        assert release_collection.wait(timeout=2)
        return []

    monkeypatch.setattr(
        source_subscription_service.refresh_ops,
        "collect_reading_source_items_for_refresh",
        blocked_collection,
    )

    async def refresh_source():
        async with session_factory() as db:
            await db.execute(text("SELECT 1"))
            return await source_subscription_service.refresh_builtin_local_source_items(
                db,
                source_subscription_service.BUILTIN_READING_SOURCE_ID,
            )

    try:
        task = asyncio.create_task(refresh_source())
        await asyncio.wait_for(collection_started.wait(), timeout=1)
        await _assert_second_operation_completes(engine, session_factory)
        release_collection.set()
        assert await asyncio.wait_for(task, timeout=1) == 0
    finally:
        release_collection.set()
        await engine.dispose()


@pytest.mark.asyncio
async def test_authenticated_slow_work_releases_pool_connection(
    monkeypatch,
    tmp_path,
):
    engine, session_factory = await _pool_one_factory(
        tmp_path / "auth-lifecycle.db",
        User.__table__,
    )
    slow_started = asyncio.Event()
    release_slow = asyncio.Event()
    monkeypatch.setattr(
        auth_deps,
        "verify_token",
        lambda *_args, **_kwargs: SimpleNamespace(
            user_id=1, token_version=0, expires_at=None, session_id=None
        ),
    )

    try:
        async with session_factory() as db:
            db.add(
                User(
                    id=1,
                    email="lifecycle@example.com",
                    hashed_password="not-used",
                    is_active=True,
                )
            )
            await db.commit()

        async def authenticated_slow_work():
            principal = await auth_deps.get_current_user(
                token="valid-token",
                session_factory=session_factory,
            )
            assert principal == auth_deps.AuthenticatedPrincipal(user_id=1)
            slow_started.set()
            await release_slow.wait()

        task = asyncio.create_task(authenticated_slow_work())
        await asyncio.wait_for(slow_started.wait(), timeout=1)
        await _assert_second_operation_completes(engine, session_factory)
        release_slow.set()
        await asyncio.wait_for(task, timeout=1)
    finally:
        release_slow.set()
        await engine.dispose()


@pytest.mark.asyncio
async def test_password_verification_releases_pool_connection(monkeypatch, tmp_path):
    engine, session_factory = await _pool_one_factory(
        tmp_path / "password-lifecycle.db",
        User.__table__,
    )
    verification_started = asyncio.Event()
    release_verification = threading.Event()
    loop = asyncio.get_running_loop()

    def blocked_verify(_password, _stored_hash):
        loop.call_soon_threadsafe(verification_started.set)
        assert release_verification.wait(timeout=2)
        return True

    monkeypatch.setattr(auth_service, "verify_password", blocked_verify)

    try:
        async with session_factory() as db:
            db.add(
                User(
                    id=1,
                    email="password-lifecycle@example.com",
                    hashed_password="stored-hash",
                    is_active=True,
                )
            )
            await db.commit()

        task = asyncio.create_task(
            auth_service.authenticate_user(
                session_factory,
                "password-lifecycle@example.com",
                "password",
            )
        )
        await asyncio.wait_for(verification_started.wait(), timeout=1)
        await _assert_second_operation_completes(engine, session_factory)
        release_verification.set()
        authenticated = await asyncio.wait_for(task, timeout=1)
        assert authenticated is not None
        assert authenticated.id == 1
    finally:
        release_verification.set()
        await engine.dispose()


@pytest.mark.asyncio
async def test_collocation_provider_wait_releases_pool_connection(tmp_path):
    engine, session_factory = await _pool_one_factory(
        tmp_path / "collocation-lifecycle.db",
        SentenceCollocationCache.__table__,
    )
    provider_started = asyncio.Event()
    release_provider = asyncio.Event()
    service = SentenceStudyService()
    admission = CollocationAdmission(
        max_concurrent=1,
        max_queued=1,
        queue_wait_timeout_seconds=0.5,
        retry_after_seconds=1,
    )
    coordinator = CollocationDetectionCoordinator(service, admission)
    sentence_service_module._collocation_cache.clear()

    async def blocked_provider(**_kwargs):
        provider_started.set()
        await release_provider.wait()
        return SimpleNamespace(
            choices=[SimpleNamespace(message=SimpleNamespace(content="-"))]
        )

    service.llm = SimpleNamespace(
        model_name="lifecycle-model",
        create_primary_chat_completion=blocked_provider,
    )

    try:
        task = asyncio.create_task(
            coordinator.get_or_detect("They take off at noon.", session_factory)
        )
        await asyncio.wait_for(provider_started.wait(), timeout=1)
        await _assert_second_operation_completes(engine, session_factory)
        release_provider.set()
        assert await asyncio.wait_for(task, timeout=1) == []
    finally:
        release_provider.set()
        coordinator.reset_for_tests()
        await engine.dispose()


@pytest.mark.asyncio
async def test_streamed_explanation_wait_releases_pool_connection(
    monkeypatch,
    tmp_path,
):
    engine, session_factory = await _pool_one_factory(
        tmp_path / "explanation-lifecycle.db",
        ContextExplanationCache.__table__,
    )
    provider_started = asyncio.Event()
    release_provider = asyncio.Event()
    service = SentenceStudyService()
    sentence_service_module._explain_cache.clear()
    monkeypatch.setattr(settings, "ENABLE_IMAGE_GENERATION", False)

    async def upstream():
        provider_started.set()
        await release_provider.wait()
        yield SimpleNamespace(
            choices=[SimpleNamespace(delta=SimpleNamespace(content="explanation"))]
        )

    async def create_completion(**_kwargs):
        return upstream()

    service.llm = SimpleNamespace(
        model_name="lifecycle-model",
        create_primary_chat_completion=create_completion,
    )
    identity = service.build_explanation_cache_identity(
        text="take off",
        sentence="They take off at noon.",
        style="default",
        learning_language="en",
        explanation_locale="zh-CN",
    )
    async with session_factory() as db:
        cached = await service.load_explanation_from_db(db, identity.cache_key)

    async def persist(completed_identity, explanation):
        async with session_factory() as db:
            return await service.persist_explanation_to_db(
                db=db,
                cache_key=completed_identity.cache_key,
                text="take off",
                sentence="They take off at noon.",
                style=completed_identity.style,
                model_signature=completed_identity.model_signature,
                prompt_version=completed_identity.prompt_version,
                explanation=explanation,
            )

    async def consume_stream():
        return [
            json.loads(item)
            async for item in service.stream_word_explanation(
                text="take off",
                sentence="They take off at noon.",
                style="default",
                learning_language="en",
                explanation_locale="zh-CN",
                identity=identity,
                cached_explanation=cached,
                persist_complete=persist,
            )
        ]

    try:
        task = asyncio.create_task(consume_stream())
        await asyncio.wait_for(provider_started.wait(), timeout=1)
        await _assert_second_operation_completes(engine, session_factory)
        release_provider.set()
        events = await asyncio.wait_for(task, timeout=1)
        assert events[-1] == {"type": "done"}
    finally:
        release_provider.set()
        await engine.dispose()


@pytest.mark.asyncio
async def test_image_provider_wait_releases_pool_connection(tmp_path, monkeypatch):
    engine, session_factory = await _pool_one_factory(
        tmp_path / "image-lifecycle.db", *IMAGE_TABLES
    )
    # The generic fixture's initial DDL predates the runtime pragma hooks. Replace
    # its idle connection so all image work uses real FK/transaction policy.
    install_sqlite_pragmas(engine, database_url=str(engine.url))
    await engine.dispose()
    async with engine.connect() as connection:
        assert await connection.scalar(text("PRAGMA foreign_keys")) == 1
    provider_started, release_provider = asyncio.Event(), asyncio.Event()
    native_started, release_native = asyncio.Event(), asyncio.Event()
    service, files, _ = make_owner(tmp_path / "managed", session_factory)
    payload = raster()
    loop_thread = threading.get_ident()
    task = None

    def write_image(destination):
        assert engine.pool.checkedout() == 0
        assert threading.get_ident() != loop_thread
        with destination.open("xb") as output:
            output.write(payload)

    async def blocked_provider(_prompt, destination):
        assert engine.pool.checkedout() == 0
        provider_started.set()
        await release_provider.wait()
        await files.work.run(write_image, destination)

    async def blocked_native(function, path, **kwargs):
        assert engine.pool.checkedout() == 0
        assert path.parent == kwargs["workspace"].root
        native_started.set()
        await release_native.wait()

        def validate():
            assert engine.pool.checkedout() == 0
            assert threading.get_ident() != loop_thread
            return function(path)

        return await files.work.run(validate)

    monkeypatch.setattr(service, "_call_zhipu_api", blocked_provider)
    monkeypatch.setattr(image_service_module, "run_in_fresh_process", blocked_native)
    try:
        task = asyncio.create_task(
            service.get_or_generate_image(
                "take off", "They take off at noon.", "An airplane taking off"
            )
        )
        await asyncio.wait_for(provider_started.wait(), timeout=5)
        await _assert_second_operation_completes(engine, session_factory)
        release_provider.set()
        await asyncio.wait_for(native_started.wait(), timeout=5)
        await _assert_second_operation_completes(engine, session_factory)
        release_native.set()
        result = await asyncio.wait_for(task, timeout=5)
        assert isinstance(result, ManagedByteRead)
        assert (result.sha256, result.size_bytes, result.media_type) == (
            sha256(payload).hexdigest(),
            len(payload),
            "image/png",
        )
        assert (
            await files.read_range(result.object_id, start=0, end=len(payload) - 1)
            == payload
        )
        assert (
            await service.resolve(
                "take off", service.get_context_hash("They take off at noon.")
            )
            == result
        )
        async with session_factory() as db:
            row = (await db.scalars(select(GeneratedImage))).one()
            assert row.image_data is None and row.managed_object_id == result.object_id
            ref = (await db.scalars(select(ManagedObjectReference))).one()
            assert (ref.owner_kind, ref.owner_id, ref.role, ref.object_id) == (
                "generated_image",
                str(row.id),
                "image",
                result.object_id,
            )
        assert files.workspaces.budget.used_bytes == 0
        assert not list(files.workspaces.root.iterdir())
        assert engine.pool.checkedout() == 0
    finally:
        release_provider.set()
        release_native.set()
        await service.aclose()
        if task is not None:
            await asyncio.gather(task, return_exceptions=True)
        await files.aclose()
        await engine.dispose()
