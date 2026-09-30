# ruff: noqa: F811 -- shared parameterized SQL fixture
"""Shared authenticated image cache on real SQL and local/deterministic-S3 bytes.

Only the remote image provider is synthetic. Tiny controlled validations use the
owned worker pool; one representative PNG traverses the actual fresh process.
"""

import asyncio
from hashlib import sha256
import threading
from types import SimpleNamespace
from urllib.parse import quote
from uuid import uuid4

from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
import pytest
import pytest_asyncio
from sqlalchemy import event, func, insert, select, text

from app.api.routers.ai_tools import images as routes
from app.app_factory import register_exception_handlers
from app.core.db import get_async_session_factory, get_db
from app.models.ai_tools.cache_orm import GeneratedImage
from app.models.auth.user_orm import User
from app.models.core.managed_storage_orm import (
    ManagedObject,
    ManagedObjectPublication,
    ManagedObjectReference,
)
from app.services.ai_tools import image_generation as images
from app.services.ai_tools.generated_image_preparation import validate_generated_image
from app.services.core.auth import create_access_token
from app.services.core.managed_byte_response import ManagedByteRead
from app.services.core.managed_storage import StorageError, fingerprint
from app.services.core.process_isolation import run_in_fresh_process
from tests.helpers.generated_images import IMAGE_TABLES, make_owner, raster
from tests.integration.test_library_entries import library_database  # noqa: F401

pytestmark = pytest.mark.integration

SENTENCE = "They take off at noon."
BODY = {
    "word": "take off",
    "sentence": SENTENCE,
    "image_prompt": "An airplane taking off",
}
GENERATE = "/api/generated-images/generate"


def bearer(user_id, *, token_version=0):
    token, _ = create_access_token(
        {"sub": str(user_id), "token_version": token_version}
    )
    return {"Authorization": f"Bearer {token}"}


def image_url(word=BODY["word"], sentence=SENTENCE):
    context_hash = images.ImageGenerationService.get_context_hash(sentence)
    return f"/api/generated-images/{quote(word, safe='')}?context_hash={context_hash}"


def image_app(owner, sessions):
    app = FastAPI()
    register_exception_handlers(app)
    app.include_router(routes.router)
    app.state.content_runtime = SimpleNamespace(
        generated_images=owner, files=owner.files
    )
    app.dependency_overrides[get_async_session_factory] = lambda: sessions

    async def db():
        async with sessions() as session:
            yield session

    app.dependency_overrides[get_db] = db
    return app


@pytest_asyncio.fixture(params=["local", "s3"], loop_scope="function")
async def image_runtime(library_database, request, tmp_path, monkeypatch):
    engine, sessions = library_database
    async with engine.begin() as conn:
        for table in (*IMAGE_TABLES, User.__table__):
            await conn.run_sync(table.create)
        if engine.dialect.name == "sqlite":
            assert await conn.scalar(text("PRAGMA foreign_keys")) == 1
    async with sessions() as db:
        users = [
            User(email=f"{name}@example.test", hashed_password="unused", is_active=True)
            for name in ("alice", "bob")
        ]
        db.add_all(users)
        await db.commit()
        user_ids = tuple(user.id for user in users)
    owner, files, provider = make_owner(tmp_path, sessions, storage=request.param)
    runtime = SimpleNamespace(
        owner=owner,
        files=files,
        provider=provider,
        engine=engine,
        sessions=sessions,
        users=user_ids,
        payload=raster(),
        provider_calls=[],
        native_calls=[],
        storage_calls=[],
        cache_selects=[],
    )
    loop_thread = threading.get_ident()

    def check_worker():
        assert engine.pool.checkedout() == 0
        assert threading.get_ident() != loop_thread

    def guarded(operation, name):
        def call(*args, **kwargs):
            check_worker()
            runtime.storage_calls.append(name)
            return operation(*args, **kwargs)

        return call

    for name in ("publish", "verify", "recover", "open_read", "read_range"):
        monkeypatch.setattr(
            files.storage, name, guarded(getattr(files.storage, name), name)
        )

    def write_image(destination):
        check_worker()
        with destination.open("xb") as output:
            output.write(runtime.payload)

    async def provider_image(prompt, destination):
        assert engine.pool.checkedout() == 0
        runtime.provider_calls.append(prompt)
        await files.work.run(write_image, destination)

    async def controlled_native(function, path, **kwargs):
        assert engine.pool.checkedout() == 0
        assert function is validate_generated_image
        assert path.parent == kwargs["workspace"].root
        runtime.native_calls.append(path)
        return await files.work.run(guarded(function, "validate"), path)

    def record_select(_conn, _cursor, statement, _params, _context, _many):
        sql = " ".join(statement.lower().split())
        if sql.startswith("select ") and " from generated_images " in sql:
            runtime.cache_selects.append(sql)

    monkeypatch.setattr(owner, "_call_zhipu_api", provider_image)
    monkeypatch.setattr(images, "run_in_fresh_process", controlled_native)
    event.listen(engine.sync_engine, "before_cursor_execute", record_select)
    try:
        async with AsyncClient(
            transport=ASGITransport(app=image_app(owner, sessions)),
            base_url="http://test",
        ) as client:
            runtime.client = client
            yield runtime
    finally:
        await owner.aclose()
        await files.aclose()
        event.remove(engine.sync_engine, "before_cursor_execute", record_select)


def assert_clean(runtime):
    assert not runtime.owner._flights
    assert runtime.files.workspaces.budget.used_bytes == 0
    assert not list(runtime.files.workspaces.root.iterdir())
    assert not runtime.files._readers and not runtime.files._publications
    assert runtime.engine.pool.checkedout() == 0


def assert_narrow_cache_reads(runtime):
    assert runtime.cache_selects
    expected = {
        "generated_images.id",
        "generated_images.managed_object_id",
        "generated_images.mime_type",
    }
    for sql in runtime.cache_selects:
        projection = sql.removeprefix("select ").split(" from ", 1)[0]
        assert set(projection.split(", ")) == expected, sql
        assert all(
            field not in sql
            for field in ("image_data", "image_prompt", "generated_images.sentence")
        ), sql


def assert_private(response):
    assert response.headers["cache-control"] == "private, no-store"
    assert response.headers["x-content-type-options"] == "nosniff"


async def generate(runtime, **overrides):
    body = {**BODY, **overrides}
    response = await runtime.client.post(
        GENERATE, headers=bearer(runtime.users[0]), json=body
    )
    assert response.status_code == 200, response.text
    assert response.json() == {"image_url": image_url(body["word"], body["sentence"])}
    return response.json()["image_url"]


async def assert_generated(runtime, url, media_type):
    response = await runtime.client.get(url, headers=bearer(runtime.users[0]))
    assert response.status_code == 200, response.text
    assert response.content == runtime.payload
    assert response.headers["content-type"] == media_type
    assert int(response.headers["content-length"]) == len(runtime.payload)
    assert_private(response)
    read = await runtime.owner.resolve(
        BODY["word"], runtime.owner.get_context_hash(SENTENCE)
    )
    assert isinstance(read, ManagedByteRead)
    assert (read.sha256, read.size_bytes, read.media_type) == (
        sha256(runtime.payload).hexdigest(),
        len(runtime.payload),
        media_type,
    )
    assert_narrow_cache_reads(runtime)
    async with runtime.sessions() as db:
        row = (await db.scalars(select(GeneratedImage))).one()
        assert row.image_data is None and row.managed_object_id == read.object_id
        assert (row.word, row.sentence, row.image_prompt, row.model, row.mime_type) == (
            BODY["word"],
            SENTENCE,
            BODY["image_prompt"],
            "glm-image",
            media_type,
        )
        reference = (await db.scalars(select(ManagedObjectReference))).one()
        assert (
            reference.owner_kind,
            reference.owner_id,
            reference.role,
            reference.object_id,
        ) == ("generated_image", str(row.id), "image", read.object_id)
        obj = await db.get(ManagedObject, read.object_id)
        assert obj.state == "ready" and obj.retire_after is None
        publication = (await db.scalars(select(ManagedObjectPublication))).one()
        assert publication.operation_key.startswith("generated-image-request:")
        assert (
            len(publication.operation_key.removeprefix("generated-image-request:"))
            == 32
        )
        assert publication.state == "released"
    assert_clean(runtime)


@pytest.mark.asyncio
@pytest.mark.parametrize("image_runtime", ["local"], indirect=True)
async def test_real_fresh_worker_png_preserves_exact_bytes(image_runtime, monkeypatch):
    runtime = image_runtime
    workers = []

    async def actual_native(function, path, **kwargs):
        assert runtime.engine.pool.checkedout() == 0
        assert function is validate_generated_image
        assert path.parent == kwargs["workspace"].root
        workers.append(path)
        return await run_in_fresh_process(function, path, **kwargs)

    monkeypatch.setattr(images, "run_in_fresh_process", actual_native)
    url = await generate(runtime)
    assert len(workers) == 1 and not runtime.native_calls
    assert len(runtime.provider_calls) == 1
    await assert_generated(runtime, url, "image/png")


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "format,media_type", [("JPEG", "image/jpeg"), ("WEBP", "image/webp")]
)
async def test_controlled_native_preserves_other_supported_formats(
    image_runtime, format, media_type
):
    runtime = image_runtime
    runtime.payload = raster(format=format)
    url = await generate(runtime)
    assert len(runtime.native_calls) == 1
    await assert_generated(runtime, url, media_type)


@pytest.mark.asyncio
async def test_shared_cache_http_admission_metadata_and_disabled_generation(
    image_runtime, monkeypatch
):
    runtime = image_runtime
    alice, bob = (bearer(user) for user in runtime.users)
    word = "café + 50%?"
    url = await generate(runtime, word=word)
    assert url.startswith("/api/generated-images/caf%C3%A9%20%2B%2050%25%3F?")
    runtime.storage_calls.clear()
    runtime.provider.calls.clear()
    enabled_hit = await runtime.client.post(
        GENERATE, headers=bob, json={**BODY, "word": word, "image_prompt": "unused"}
    )
    assert enabled_hit.status_code == 200 and enabled_hit.json() == {"image_url": url}
    assert len(runtime.provider_calls) == len(runtime.native_calls) == 1

    def forbidden(*args, **kwargs):
        pytest.fail("cache transport must not hash/materialize mutable input")

    monkeypatch.setattr(runtime.files, "materialize", forbidden)
    monkeypatch.setattr("app.services.core.managed_storage.fingerprint", forbidden)
    runtime.owner.config.ENABLE_IMAGE_GENERATION = False
    # Cache identity is global word + normalized context, not account or prompt.
    cached = await runtime.client.post(
        GENERATE,
        headers=bob,
        json={
            **BODY,
            "word": word,
            "sentence": f"  {SENTENCE.upper()}  ",
            "image_prompt": "unused new prompt",
        },
    )
    assert cached.status_code == 200 and cached.json() == {"image_url": url}
    assert len(runtime.provider_calls) == len(runtime.native_calls) == 1

    head = await runtime.client.head(url, headers=bob)
    assert head.status_code == 200 and not head.content
    assert head.headers["content-type"] == "image/png"
    assert int(head.headers["content-length"]) == len(runtime.payload)
    assert_private(head)
    etag = head.headers["etag"]
    not_modified = await runtime.client.get(url, headers={**bob, "If-None-Match": etag})
    assert not_modified.status_code == 304 and not not_modified.content
    assert "content-length" not in not_modified.headers
    assert_private(not_modified)
    assert not runtime.storage_calls and not runtime.provider.calls

    complete = await runtime.client.get(url, headers=alice)
    assert complete.status_code == 200 and complete.content == runtime.payload
    assert_private(complete)
    shared = await runtime.client.get(url, headers=bob)
    assert shared.status_code == 200 and shared.content == complete.content
    assert shared.headers["etag"] == etag
    assert_private(shared)
    partial = await runtime.client.get(url, headers={**bob, "Range": "bytes=2-14"})
    assert partial.status_code == 206 and partial.content == runtime.payload[2:15]
    assert partial.headers["content-range"] == f"bytes 2-14/{len(runtime.payload)}"
    assert_private(partial)
    opened = list(runtime.storage_calls)
    range_head = await runtime.client.head(url, headers={**bob, "Range": "bytes=2-14"})
    assert range_head.status_code == 206 and not range_head.content
    assert range_head.headers["content-range"] == partial.headers["content-range"]
    assert_private(range_head)
    assert runtime.storage_calls == opened

    disabled = await runtime.client.post(
        GENERATE, headers=alice, json={**BODY, "word": "uncached"}
    )
    assert disabled.status_code == 503
    assert disabled.json()["error"] == "image.disabled"
    assert disabled.headers["cache-control"] == "private, no-store"
    assert len(runtime.provider_calls) == 1
    missing = await runtime.client.get(image_url("uncached"), headers=alice)
    assert missing.status_code == 404

    # Warm bytes and validators never substitute for the next request's auth SQL.
    for identity in ({}, {"Authorization": "Bearer not-a-valid-token"}):
        for method in ("GET", "HEAD"):
            denied = await runtime.client.request(
                method, url, headers={**identity, "If-None-Match": etag}
            )
            assert denied.status_code == 401
        assert (
            await runtime.client.post(
                GENERATE, headers=identity, json={**BODY, "word": word}
            )
        ).status_code == 401
    async with runtime.sessions() as db:
        (await db.get(User, runtime.users[0])).is_active = False
        (await db.get(User, runtime.users[1])).token_version += 1
        await db.commit()
    for identity in (alice, bob):
        for method in ("GET", "HEAD"):
            denied = await runtime.client.request(
                method, url, headers={**identity, "If-None-Match": etag}
            )
            assert denied.status_code == 401
        assert (
            await runtime.client.post(
                GENERATE, headers=identity, json={**BODY, "word": word}
            )
        ).status_code == 401
    assert runtime.storage_calls == opened
    renewed = await runtime.client.head(
        url, headers=bearer(runtime.users[1], token_version=1)
    )
    assert renewed.status_code == 200 and renewed.headers["etag"] == etag
    assert len(runtime.provider_calls) == 1
    assert_narrow_cache_reads(runtime)
    assert_clean(runtime)


@pytest.mark.asyncio
async def test_equal_bytes_share_object_not_cache_rows_or_representation_mime(
    image_runtime, tmp_path
):
    runtime = image_runtime
    source = tmp_path / "other-domain.bin"
    await runtime.files.work.run(source.write_bytes, runtime.payload)
    published = await runtime.files.publish(
        source,
        operation_key="synthetic-content-preview",
        content_type="application/octet-stream",
    )
    async with runtime.sessions() as db:
        await runtime.files.attach(
            db,
            published.object_id,
            owner_kind="content_publication",
            owner_id="synthetic-preview",
            role="cover",
        )
        await runtime.files.release_publication(db, "synthetic-content-preview")
        await db.commit()
    first_url = await generate(runtime)
    second_url = await generate(
        runtime, word="lift off", sentence="The rocket lifts off."
    )
    first = await runtime.owner.resolve(
        BODY["word"], runtime.owner.get_context_hash(SENTENCE)
    )
    second = await runtime.owner.resolve(
        "lift off", runtime.owner.get_context_hash("The rocket lifts off.")
    )
    assert first.object_id == second.object_id == published.object_id
    assert first.validator != second.validator and first_url != second_url
    assert first.media_type == second.media_type == "image/png"
    assert published.receipt.content_type == "application/octet-stream"
    assert runtime.storage_calls.count("publish") == 1
    first_read = await runtime.client.get(first_url, headers=bearer(runtime.users[0]))
    second_read = await runtime.client.get(
        second_url,
        headers={
            **bearer(runtime.users[1]),
            "If-None-Match": first_read.headers["etag"],
        },
    )
    for response in (first_read, second_read):
        assert response.status_code == 200 and response.content == runtime.payload
        assert response.headers["content-type"] == "image/png"
        assert_private(response)
    assert first_read.headers["etag"] != second_read.headers["etag"]
    assert_narrow_cache_reads(runtime)
    async with runtime.sessions() as db:
        rows = list(await db.scalars(select(GeneratedImage)))
        assert len(rows) == 2
        assert all(
            row.image_data is None and row.managed_object_id == published.object_id
            for row in rows
        )
        assert await db.scalar(select(func.count()).select_from(ManagedObject)) == 1
        refs = list(await db.scalars(select(ManagedObjectReference)))
        assert len(refs) == 3
        assert {
            (ref.owner_id, ref.role)
            for ref in refs
            if ref.owner_kind == "generated_image"
        } == {(str(row.id), "image") for row in rows}
        assert all(ref.object_id == published.object_id for ref in refs)
    assert_clean(runtime)


@pytest.mark.asyncio
async def test_legacy_inline_cache_fails_closed_without_provider_or_hydration(
    image_runtime,
):
    runtime = image_runtime
    async with runtime.sessions() as db:
        db.add(
            GeneratedImage(
                word=BODY["word"],
                context_hash=runtime.owner.get_context_hash(SENTENCE),
                sentence=SENTENCE,
                image_prompt="retained historical prompt",
                image_data=runtime.payload,
                mime_type="image/png",
            )
        )
        await db.commit()
    for enabled in (True, False):
        runtime.owner.config.ENABLE_IMAGE_GENERATION = enabled
        for method in ("GET", "HEAD"):
            response = await runtime.client.request(
                method,
                image_url(),
                headers={**bearer(runtime.users[0]), "If-None-Match": "*"},
            )
            assert response.status_code == 409
            assert response.headers["cache-control"] == "private, no-store"
        response = await runtime.client.post(
            GENERATE, headers=bearer(runtime.users[1]), json=BODY
        )
        assert response.status_code == 409
    assert not runtime.provider_calls and not runtime.native_calls
    assert not runtime.storage_calls and not runtime.provider.calls
    assert_narrow_cache_reads(runtime)
    async with runtime.sessions() as db:
        row = (await db.scalars(select(GeneratedImage))).one()
        assert row.image_data == runtime.payload and row.managed_object_id is None
        assert (
            await db.scalar(select(func.count()).select_from(ManagedObjectReference))
            == 0
        )
    assert_clean(runtime)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "invalid",
    [
        "missing-reference",
        "wrong-role",
        "wrong-owner",
        "retired-object",
        "missing-receipt",
        "malformed-receipt",
        "mismatched-receipt",
        "invalid-mime",
    ],
)
async def test_warm_cache_rechecks_exact_reference_and_immutable_metadata(
    image_runtime, invalid
):
    runtime = image_runtime
    url = await generate(runtime)
    head = await runtime.client.head(url, headers=bearer(runtime.users[0]))
    assert head.status_code == 200
    async with runtime.sessions() as db:
        row = (await db.scalars(select(GeneratedImage))).one()
        obj = await db.get(ManagedObject, row.managed_object_id)
        ref = await db.get(
            ManagedObjectReference, ("generated_image", str(row.id), "image")
        )
        if invalid == "missing-reference":
            # A different live reference must not authorize this cache row.
            await runtime.files.attach(
                db,
                obj.id,
                owner_kind="content_publication",
                owner_id="another-domain",
                role="cover",
            )
            await runtime.files.detach(
                db,
                obj.id,
                owner_kind="generated_image",
                owner_id=str(row.id),
                role="image",
            )
        elif invalid == "wrong-role":
            ref.role = "thumbnail"
        elif invalid == "wrong-owner":
            ref.owner_id = str(uuid4())
        elif invalid == "retired-object":
            obj.state = "retired"
        elif invalid == "missing-receipt":
            obj.receipt_json = None
        elif invalid == "malformed-receipt":
            obj.receipt_json = {"key": "untrusted/private/path"}
        elif invalid == "mismatched-receipt":
            obj.receipt_json = {**obj.receipt_json, "sha256": "0" * 64}
        else:
            row.mime_type = "text/html"
        await db.commit()
    runtime.storage_calls.clear()
    runtime.provider.calls.clear()
    runtime.cache_selects.clear()
    for method in ("GET", "HEAD"):
        response = await runtime.client.request(
            method,
            url,
            headers={**bearer(runtime.users[1]), "If-None-Match": head.headers["etag"]},
        )
        assert response.status_code == 409
        assert response.headers["cache-control"] == "private, no-store"
    response = await runtime.client.post(
        GENERATE, headers=bearer(runtime.users[0]), json=BODY
    )
    assert response.status_code == 409
    assert len(runtime.provider_calls) == len(runtime.native_calls) == 1
    assert not runtime.storage_calls and not runtime.provider.calls
    assert_narrow_cache_reads(runtime)
    assert_clean(runtime)


@pytest.mark.asyncio
@pytest.mark.parametrize("phase", ["provider", "native", "storage", "sql"])
async def test_failed_generation_never_exposes_cache_or_dangling_reference(
    image_runtime, monkeypatch, phase
):
    runtime = image_runtime
    provider = runtime.owner._call_zhipu_api
    publish = runtime.files.storage.publish
    attach = runtime.files.attach

    async def failed_provider(prompt, destination):
        await provider(prompt, destination)
        raise RuntimeError("private provider URL/token/path")

    def failed_storage(*args, **kwargs):
        publish(*args, **kwargs)  # Ambiguous failure after the physical write.
        raise StorageError("storage.publication_failed")

    async def failed_sql(db, *args, **kwargs):
        await attach(db, *args, **kwargs)
        # A real unrelated FK violation after the cache/ref inserts must roll
        # back the whole transaction, not be swallowed as a cache-key race.
        await db.execute(
            insert(ManagedObjectReference).values(
                owner_kind="generated_image",
                owner_id="uncommitted",
                role="image",
                object_id="0" * 32,
            )
        )

    with monkeypatch.context() as patch:
        if phase == "provider":
            patch.setattr(runtime.owner, "_call_zhipu_api", failed_provider)
        elif phase == "native":
            runtime.payload = b"not a valid raster"
        elif phase == "storage":
            patch.setattr(runtime.files.storage, "publish", failed_storage)
        else:
            patch.setattr(runtime.files, "attach", failed_sql)
        response = await runtime.client.post(
            GENERATE, headers=bearer(runtime.users[0]), json=BODY
        )
    assert response.status_code == 503
    assert response.json()["error"] == "image.unavailable"
    assert "private provider" not in response.text
    assert (
        await runtime.client.get(image_url(), headers=bearer(runtime.users[0]))
    ).status_code == 404
    async with runtime.sessions() as db:
        assert await db.scalar(select(func.count()).select_from(GeneratedImage)) == 0
        assert (
            await db.scalar(select(func.count()).select_from(ManagedObjectReference))
            == 0
        )
        publications = list(await db.scalars(select(ManagedObjectPublication)))
        objects = list(await db.scalars(select(ManagedObject)))
        if phase in {"provider", "native"}:
            assert not publications and not objects
        else:
            assert len(publications) == len(objects) == 1
            assert publications[0].state == (
                "failed" if phase == "storage" else "released"
            )
            assert objects[0].state == ("failed" if phase == "storage" else "retired")
            if phase == "sql":
                assert objects[0].retire_after is not None
    assert_clean(runtime)
    if phase == "storage":
        writes = runtime.storage_calls.count("publish")
        await runtime.files.reconcile(objects[0].id)
        assert runtime.storage_calls.count("publish") == writes
        async with runtime.sessions() as db:
            assert (await db.get(ManagedObject, objects[0].id)).state == "retired"
            assert (
                await db.get(ManagedObjectPublication, publications[0].operation_key)
            ).state == "failed"
        assert (
            await runtime.client.get(image_url(), headers=bearer(runtime.users[0]))
        ).status_code == 404
    # Failure never becomes an empty cache hit; a fresh request may start anew.
    runtime.payload = raster()
    url = await generate(runtime)
    response = await runtime.client.get(url, headers=bearer(runtime.users[1]))
    assert response.status_code == 200 and response.content == runtime.payload
    assert_clean(runtime)


@pytest.mark.asyncio
async def test_cancel_during_storage_keeps_workspace_until_put_and_sql_drain(
    image_runtime, monkeypatch
):
    runtime = image_runtime
    entered, leaving = asyncio.Event(), asyncio.Event()
    release = threading.Event()
    loop = asyncio.get_running_loop()
    publish = runtime.files.storage.publish
    leave = runtime.owner._leave_flight

    def blocked_publish(path, intent):
        assert runtime.engine.pool.checkedout() == 0
        loop.call_soon_threadsafe(entered.set)
        assert release.wait(10), "test did not release storage"
        assert path.exists(), "cancellation removed the worker's input"
        return publish(path, intent)

    async def observed_leave(*args):
        leaving.set()
        return await leave(*args)

    monkeypatch.setattr(runtime.files.storage, "publish", blocked_publish)
    monkeypatch.setattr(runtime.owner, "_leave_flight", observed_leave)
    task = asyncio.create_task(
        runtime.owner.get_or_generate_image(
            BODY["word"], SENTENCE, BODY["image_prompt"]
        )
    )
    try:
        await asyncio.wait_for(entered.wait(), 5)
        assert runtime.engine.pool.checkedout() == 0
        task.cancel()
        await asyncio.wait_for(leaving.wait(), 5)
        task.cancel()
        await asyncio.sleep(0)
        assert not task.done()
        assert runtime.files.workspaces.budget.used_bytes > 0
        assert list(runtime.files.workspaces.root.iterdir())
        async with runtime.sessions() as db:
            assert await db.scalar(text("SELECT 1")) == 1
    finally:
        release.set()
        result = await asyncio.gather(task, return_exceptions=True)
    assert isinstance(result[0], asyncio.CancelledError)
    async with runtime.sessions() as db:
        assert await db.scalar(select(func.count()).select_from(GeneratedImage)) == 0
        assert (
            await db.scalar(select(func.count()).select_from(ManagedObjectReference))
            == 0
        )
        assert list(await db.scalars(select(ManagedObjectPublication.state))) == [
            "released"
        ]
        obj = (await db.scalars(select(ManagedObject))).one()
        assert obj.state == "retired" and obj.retire_after is not None
    assert_clean(runtime)


@pytest.mark.asyncio
async def test_recovery_releases_only_exact_request_holds_and_retains_published_cache(
    image_runtime, tmp_path
):
    runtime = image_runtime
    current_url = await generate(runtime)
    current = await runtime.owner.resolve(
        BODY["word"], runtime.owner.get_context_hash(SENTENCE)
    )

    async def stage(name, color):
        path = tmp_path / name
        await runtime.files.work.run(path.write_bytes, raster(color=color))
        return path, await runtime.files.work.run(fingerprint, path)

    pending_key = "generated-image-request:" + uuid4().hex
    pending_path, identity = await stage("interrupted.png", "blue")
    pending_id, created, intent = await runtime.files._reserve(
        pending_key, identity, "image/png"
    )
    assert created
    # Actual PUT completed, but receipt and cache activation never committed.
    await runtime.files.work.run(runtime.files.storage.publish, pending_path, intent)
    ready_key = "generated-image-request:" + uuid4().hex
    ready_path, _ = await stage("ready.png", "green")
    ready = await runtime.files.publish(
        ready_path, operation_key=ready_key, content_type="image/png"
    )
    _, current_identity = await stage("published.png", "red")
    retained_key = "generated-image-request:" + uuid4().hex
    held_id, created, _ = await runtime.files._reserve(
        retained_key, current_identity, "image/png"
    )
    assert held_id == current.object_id and not created
    untouched = [
        "generated-image-migration:" + uuid4().hex,
        "generated-image-request:migration:" + uuid4().hex,
        "generated-image-request:" + "A" * 32,
        "generated-image-request:" + "b" * 32 + ":image",
        "Generated-image-request:" + "c" * 32,
    ]
    for operation in untouched:
        await runtime.files._reserve(operation, current_identity, "image/png")
    _, unknown_identity = await stage("operator-pending.png", "yellow")
    unknown_key = "generated-image-request:operator-pending"
    await runtime.files._reserve(unknown_key, unknown_identity, "image/png")
    writes = runtime.storage_calls.count("publish")
    assert await runtime.owner.recover() == 3
    assert await runtime.owner.recover() == 0
    async with runtime.sessions() as db:
        assert (await db.get(ManagedObjectPublication, pending_key)).state == "failed"
        for key in (ready_key, retained_key):
            assert (await db.get(ManagedObjectPublication, key)).state == "released"
        for key in untouched:
            assert (await db.get(ManagedObjectPublication, key)).state == "ready"
        assert (await db.get(ManagedObjectPublication, unknown_key)).state == "pending"
        assert (await db.get(ManagedObject, ready.object_id)).state == "retired"
        row = (await db.scalars(select(GeneratedImage))).one()
        ref = await db.get(
            ManagedObjectReference, ("generated_image", str(row.id), "image")
        )
        assert row.managed_object_id == ref.object_id == current.object_id
        assert row.image_data is None
        assert (await db.get(ManagedObject, current.object_id)).state == "ready"
    await runtime.files.reconcile(pending_id)
    assert runtime.storage_calls.count("publish") == writes
    async with runtime.sessions() as db:
        assert (await db.get(ManagedObject, pending_id)).state == "retired"
        assert (await db.get(ManagedObjectPublication, pending_key)).state == "failed"
        assert await db.scalar(select(func.count()).select_from(GeneratedImage)) == 1
        assert (
            await db.scalar(select(func.count()).select_from(ManagedObjectReference))
            == 1
        )
    with pytest.raises(StorageError):
        await runtime.files.publish(
            pending_path, operation_key=pending_key, content_type="image/png"
        )
    assert runtime.storage_calls.count("publish") == writes
    runtime.owner.config.ENABLE_IMAGE_GENERATION = False
    response = await runtime.client.get(current_url, headers=bearer(runtime.users[1]))
    assert response.status_code == 200 and response.content == runtime.payload
    assert len(runtime.provider_calls) == 1
    assert_clean(runtime)
