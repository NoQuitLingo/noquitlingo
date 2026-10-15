from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
from threading import Event
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

from app import app_factory
from app.api.routers.content_interfaces import content_uploads
from app.config import Settings
from app.services.content import runtime as runtime_module
from app.services.content.runtime import ContentRuntime
from app.services.content.upload.module import (
    ContentUploadTaskRegistry,
    _run_blocking_to_completion,
)


@pytest.mark.asyncio
async def test_runtime_owns_one_module_and_storage_pool_without_provider_calls(
    tmp_path,
):
    config = Settings(
        _env_file=None,
        CONTENT_ROOT=str(tmp_path / "content"),
        CONTENT_STORAGE_BACKEND="local",
        CONTENT_STORAGE_MIN_FREE_BYTES=0,
        AWS_ACCESS_KEY_ID="",
        AWS_SECRET_ACCESS_KEY="",
        AWS_BUCKET_NAME="",
    )

    def no_database_during_setup():
        pytest.fail("runtime construction must not check out a database connection")

    runtime = await ContentRuntime.create(config, no_database_during_setup)
    cache_root = runtime.files.materializations.root
    try:
        assert cache_root.is_dir()
        assert runtime.uploads._session_factory is no_database_during_setup
        assert runtime.uploads._store.root == config.content_root.resolve()
        other = await ContentRuntime.create(config, no_database_during_setup)
        try:
            assert other.uploads is not runtime.uploads
            assert other.uploads._tasks is not runtime.uploads._tasks
            assert other.uploads._admission is not runtime.uploads._admission
            assert other.files.work is not runtime.files.work
            assert runtime.rebuilds._files is runtime.files
            assert runtime.rebuilds is not other.rebuilds
            assert runtime.content_index is not other.content_index
            assert runtime.podcast_review_assets.files is runtime.files
            assert runtime.avatars.files is runtime.files
            assert runtime.generated_images.files is runtime.files
            assert runtime.rss_audiobook_transcription.files is runtime.files
            assert (
                runtime.rss_audiobook_transcription.jobs.limiter
                is runtime.audiobook_transcription.jobs.limiter
            )
            assert (
                runtime.rss_audiobook_transcription
                is not other.rss_audiobook_transcription
            )
            assert runtime.generated_images is not other.generated_images
            assert other.podcast_review_assets is not runtime.podcast_review_assets
            assert other.files.materializations.root != cache_root
            assert runtime.ocr._files is runtime.files
            assert runtime.ocr_jobs._ocr_service is runtime.ocr
            assert runtime.ocr_jobs._session_factory is no_database_during_setup
            assert other.ocr._scan_limiter is not runtime.ocr._scan_limiter
            assert other.ocr_jobs._job_limiter is not runtime.ocr_jobs._job_limiter
        finally:
            await other.aclose()
    finally:
        await runtime.aclose()
    await runtime.aclose()
    assert not cache_root.exists()
    assert not runtime.uploads._tasks.schedule("late", lambda: asyncio.sleep(0))


@pytest.mark.asyncio
async def test_constructor_failure_closes_acquired_storage(monkeypatch):
    calls = []

    class Work:
        async def run(self, *args, **kwargs):
            raise OSError("store construction failed")

    class Files:
        work = Work()

        async def aclose(self):
            calls.append("files closed")

    async def create(*args):
        return Files()

    monkeypatch.setattr(runtime_module, "create_managed_files", create)
    with pytest.raises(OSError):
        await ContentRuntime.create(object(), object())
    assert calls == ["files closed"]


@pytest.mark.asyncio
async def test_shutdown_drains_uploads_before_storage_despite_repeated_cancellation():
    entered = asyncio.Event()
    release = asyncio.Event()
    order = []
    tasks = ContentUploadTaskRegistry()

    async def work():
        entered.set()
        try:
            await asyncio.Future()
        finally:
            order.append("draining worker")
            await release.wait()
            order.append("worker exited")

    class Files:
        async def aclose(self):
            order.append("storage closed")

    runtime = ContentRuntime(Files(), SimpleNamespace(shutdown=tasks.cancel_all))
    assert tasks.schedule("owned", work)
    await entered.wait()
    close = asyncio.create_task(runtime.aclose())
    while "draining worker" not in order:
        await asyncio.sleep(0)
    assert not tasks.schedule("late", work)
    close.cancel()
    await asyncio.sleep(0)
    close.cancel()
    await asyncio.sleep(0)
    assert not close.done()
    assert "storage closed" not in order
    release.set()
    with pytest.raises(asyncio.CancelledError):
        await close
    assert order == ["draining worker", "worker exited", "storage closed"]
    await runtime.aclose()
    assert order.count("storage closed") == 1


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "domain",
    [
        "ocr_jobs",
        "audiobook_transcription",
        "rss_audiobook_transcription",
        "avatars",
        "podcast_review_assets",
        "generated_images",
    ],
)
async def test_shutdown_drains_asset_jobs_before_managed_storage_closes(domain):
    entered, release = asyncio.Event(), asyncio.Event()
    order = []

    class Jobs:
        async def aclose(self):
            order.append(f"{domain} draining")
            entered.set()
            await release.wait()
            order.append(f"{domain} drained")

    class Files:
        async def aclose(self):
            order.append("storage closed")

    async def uploads():
        order.append("uploads drained")

    runtime = ContentRuntime(
        Files(), SimpleNamespace(shutdown=uploads), **{domain: Jobs()}
    )
    close = asyncio.create_task(runtime.aclose())
    await entered.wait()
    close.cancel()
    await asyncio.sleep(0)
    close.cancel()
    await asyncio.sleep(0)
    assert not close.done() and order == ["uploads drained", f"{domain} draining"]
    release.set()
    with pytest.raises(asyncio.CancelledError):
        await close
    await runtime.aclose()
    assert order == [
        "uploads drained",
        f"{domain} draining",
        f"{domain} drained",
        "storage closed",
    ]


@pytest.mark.asyncio
async def test_explicit_next_intake_waits_for_previous_owner_without_failure_retry():
    registry = ContentUploadTaskRegistry()
    entered, release, next_entered, finish = (asyncio.Event() for _ in range(4))
    order = []

    async def previous():
        order.append("old start")
        entered.set()
        await release.wait()
        order.append("old drained")

    async def following():
        order.append("new start")
        next_entered.set()
        await finish.wait()

    assert registry.schedule("asset", previous)
    await entered.wait()
    assert not registry.schedule("asset", following, after_current=True)
    assert not registry.schedule("asset", previous)  # replay cannot replace new intent
    assert order == ["old start"]
    release.set()
    await asyncio.wait_for(next_entered.wait(), 5)
    assert order == ["old start", "old drained", "new start"]
    finish.set()
    await registry.cancel_all()
    assert not registry._next
    assert not registry._tasks


@pytest.mark.asyncio
async def test_shutdown_drops_only_local_continuation_without_starting_it():
    registry = ContentUploadTaskRegistry()
    entered = asyncio.Event()
    following_started = False

    async def previous():
        entered.set()
        await asyncio.Future()

    async def following():
        nonlocal following_started
        following_started = True

    registry.schedule("asset", previous)
    await entered.wait()
    registry.schedule("asset", following, after_current=True)
    await registry.cancel_all()
    assert not following_started
    assert not registry._next


@pytest.mark.asyncio
async def test_blocking_upload_work_retains_ownership_until_native_return():
    started = Event()
    release = Event()
    exited = Event()

    def blocking():
        started.set()
        assert release.wait(5)
        exited.set()

    task = asyncio.create_task(_run_blocking_to_completion(blocking))
    try:
        assert await asyncio.to_thread(started.wait, 5)
        task.cancel()
        await asyncio.sleep(0)
        task.cancel()
        await asyncio.sleep(0)
        assert not task.done()
        assert not exited.is_set()
    finally:
        release.set()
        with pytest.raises(asyncio.CancelledError):
            await task
    assert exited.is_set()


@pytest.mark.asyncio
@pytest.mark.parametrize("phase", ["startup", "request", "shutdown", "normal"])
async def test_outer_lifespan_closes_runtime_on_every_exit(monkeypatch, phase):
    order = []
    uploads = object()

    class Runtime:
        async def aclose(self):
            order.append("content closed")

    runtime = Runtime()

    async def create():
        return runtime

    @asynccontextmanager
    async def services(app):
        assert app.state.content_runtime is runtime
        assert app.state.content_upload_module is None
        if phase == "startup":
            raise RuntimeError("startup")
        app.state.content_upload_module = uploads
        yield
        if phase == "shutdown":
            raise RuntimeError("shutdown")

    import app.services.transcription as transcription

    monkeypatch.setattr(
        transcription, "shutdown_engine", lambda: order.append("transcription closed")
    )
    monkeypatch.setattr(app_factory, "_create_content_runtime", create)
    monkeypatch.setattr(app_factory, "_application_lifespan", services)
    app = FastAPI()

    async def journey():
        async with app_factory.lifespan(app):
            assert app.state.content_upload_module is uploads
            if phase == "request":
                raise RuntimeError("request")

    if phase == "normal":
        await journey()
    else:
        with pytest.raises(RuntimeError, match=phase):
            await journey()
    assert order == ["content closed", "transcription closed"]
    assert app.state.content_runtime is None
    assert app.state.content_upload_module is None


@pytest.mark.asyncio
async def test_http_dependency_reuses_startup_owner_and_fails_closed_without_it():
    app = FastAPI()
    app_factory.register_exception_handlers(app)
    app.include_router(content_uploads.router)
    app.dependency_overrides[content_uploads.get_current_user_id] = lambda: "owner"
    calls = []

    class Uploads:
        async def list_active_sessions(self, **kwargs):
            calls.append(kwargs)
            return {"items": []}

    uploads = Uploads()
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        unavailable = await client.get("/api/content/uploads/sessions")
        assert unavailable.status_code == 503
        assert unavailable.json()["error"] == "content.upload.unavailable"
        app.state.content_upload_module = uploads
        for _ in range(2):
            response = await client.get("/api/content/uploads/sessions")
            assert response.status_code == 200
        app.state.content_upload_module = None
        assert (await client.get("/api/content/uploads/sessions")).status_code == 503
    assert calls == [{"user_id": "owner", "limit": 20}] * 2
