"""Startup ordering and App lifetime, independent of any external provider."""

import asyncio
from types import SimpleNamespace

import pytest

from app.services.content.runtime import ContentRuntime
from app.services.core.managed_storage import StorageError
from app.services.core.storage_work import drain_task


class Files:
    def __init__(self, calls):
        self.calls = calls
        self.collected = asyncio.Event()

    async def reconcile_batch(self, *, after_id=None):
        self.calls.append(("bytes", after_id))
        return SimpleNamespace(
            scanned=2 if after_id is None else 0,
            failed=1 if after_id is None else 0,
            last_id="last-record" if after_id is None else None,
        )

    async def collect(self, *, limit):
        self.calls.append(("collect", limit))
        self.collected.set()
        return 0

    async def aclose(self):
        self.calls.append("storage closed")


class Uploads:
    def __init__(self, calls):
        self.calls = calls

    async def reconcile_preparations(self):
        self.calls.append("preparations")
        return SimpleNamespace(scanned=3, released=2)

    async def resume_pending(self):
        self.calls.append("uploads resumed")
        return 4

    async def shutdown(self):
        self.calls.append("uploads closed")


@pytest.mark.asyncio
@pytest.mark.parametrize("failure", [False, True])
async def test_transcript_recovery_finishes_before_resuming_uploads(
    monkeypatch, failure
):
    from app.services.content import runtime as runtime_module

    calls = []
    sessions = object()

    async def recover(factory, *, should_stop):
        assert factory is sessions and not should_stop()
        calls.append("transcripts recovered")
        if failure:
            raise RuntimeError("transcript SQL unavailable")
        return SimpleNamespace(interrupted_jobs=2, scanned_parts=4, removed_parts=3)

    monkeypatch.setattr(runtime_module, "recover_transcript_work", recover)
    runtime = ContentRuntime(Files(calls), Uploads(calls), session_factory=sessions)
    # This transcript-ordering fixture has no SQL session. Account-deletion
    # recovery is covered with a real session in its own lifecycle tests.
    runtime.account_deletions = None
    try:
        if failure:
            with pytest.raises(RuntimeError, match="transcript SQL"):
                await runtime.recover()
            assert calls == ["transcripts recovered"]
        else:
            assert await runtime.recover() == 4
            assert calls[:3] == [
                "transcripts recovered",
                "preparations",
                ("bytes", None),
            ]
            assert calls.index("transcripts recovered") < calls.index("uploads resumed")
    finally:
        await runtime.aclose()


@pytest.mark.asyncio
async def test_normalized_asr_dependencies_require_completed_content_startup():
    from fastapi import FastAPI, Request
    from app.api.deps.content_runtime import (
        get_managed_audiobook_transcription,
        get_rss_audiobook_transcription,
    )

    app = FastAPI()
    request = Request({"type": "http", "app": app})
    managed, rss = object(), object()
    app.state.content_runtime = SimpleNamespace(
        audiobook_transcription=managed,
        rss_audiobook_transcription=rss,
    )
    for getter, expected in (
        (get_managed_audiobook_transcription, managed),
        (get_rss_audiobook_transcription, rss),
    ):
        app.state.content_upload_module = None
        assert getter(request) is None
        app.state.content_upload_module = object()
        assert getter(request) is expected


@pytest.mark.asyncio
async def test_rebuild_recovery_precedes_bytes_and_owned_scheduler_drains_before_files():
    calls = []
    entered, release = asyncio.Event(), asyncio.Event()

    class Rebuilds:
        async def recover(self):
            calls.append("rebuild recovery")

        async def aclose(self):
            calls.append("rebuilds closed")

    class Index:
        async def aclose(self):
            entered.set()
            await release.wait()
            calls.append("scheduler drained")

    files = Files(calls)
    runtime = ContentRuntime(
        files, Uploads(calls), rebuilds=Rebuilds(), content_index=Index()
    )
    await runtime.recover()
    await files.collected.wait()
    assert calls[:3] == ["rebuild recovery", "preparations", ("bytes", None)]
    close = asyncio.create_task(runtime.aclose())
    try:
        await asyncio.wait_for(entered.wait(), 5)
        close.cancel()
        await asyncio.sleep(0)
        close.cancel()
        assert not close.done() and "storage closed" not in calls
    finally:
        release.set()
    with pytest.raises(asyncio.CancelledError):
        await close
    await runtime.aclose()
    assert calls[-4:] == [
        "scheduler drained",
        "rebuilds closed",
        "uploads closed",
        "storage closed",
    ]


@pytest.mark.asyncio
async def test_startup_reconciles_before_jobs_once_and_owns_bounded_collection():
    calls = []
    files = Files(calls)
    runtime = ContentRuntime(files, Uploads(calls))
    try:
        assert await asyncio.gather(runtime.recover(), runtime.recover()) == [4, 4]
        await asyncio.wait_for(files.collected.wait(), 5)
        assert calls == [
            "preparations",
            ("bytes", None),
            ("bytes", "last-record"),
            "uploads resumed",
            ("collect", 32),
        ]
    finally:
        await runtime.aclose()
    assert calls[-2:] == ["uploads closed", "storage closed"]
    with pytest.raises(StorageError, match="storage.closed"):
        await runtime.recover()


@pytest.mark.asyncio
@pytest.mark.parametrize("fails", [False, True])
@pytest.mark.parametrize(
    "domain", ["avatars", "podcast_review_assets", "generated_images"]
)
async def test_asset_preparations_recover_before_generic_bytes_and_close_before_storage(
    fails,
    domain,
):
    calls = []

    class Assets:
        async def recover(self):
            calls.append(f"{domain} recovered")
            if fails:
                raise RuntimeError("asset recovery unavailable")
            return 2

        async def aclose(self):
            calls.append(f"{domain} closed")

    runtime = ContentRuntime(Files(calls), Uploads(calls), **{domain: Assets()})
    try:
        if fails:
            with pytest.raises(RuntimeError, match="asset recovery"):
                await runtime.recover()
            assert calls == [f"{domain} recovered"]
        else:
            assert await runtime.recover() == 4
            assert calls[:3] == [f"{domain} recovered", "preparations", ("bytes", None)]
    finally:
        await runtime.aclose()
    assert calls[-3:] == ["uploads closed", f"{domain} closed", "storage closed"]


@pytest.mark.asyncio
@pytest.mark.parametrize("phase", ["preparations", "bytes", "resume"])
async def test_failed_startup_does_not_schedule_collection(monkeypatch, phase):
    calls = []
    files, uploads = Files(calls), Uploads(calls)
    runtime = ContentRuntime(files, uploads)

    async def fail(*args, **kwargs):
        raise RuntimeError("safe synthetic startup failure")

    target, method = {
        "preparations": (uploads, "reconcile_preparations"),
        "bytes": (files, "reconcile_batch"),
        "resume": (uploads, "resume_pending"),
    }[phase]
    monkeypatch.setattr(target, method, fail)
    with pytest.raises(RuntimeError, match="synthetic"):
        await runtime.recover()
    assert not files.collected.is_set()
    if phase != "resume":
        assert "uploads resumed" not in calls
    await runtime.aclose()
    assert calls[-2:] == ["uploads closed", "storage closed"]


@pytest.mark.asyncio
async def test_shutdown_drains_running_collection_before_closing_storage(monkeypatch):
    calls = []
    files = Files(calls)
    runtime = ContentRuntime(files, Uploads(calls))
    entered, release, cancellation = (asyncio.Event() for _ in range(3))

    async def collect(*, limit):
        async def worker():
            entered.set()
            await release.wait()
            calls.append("collection drained")

        task = asyncio.create_task(worker())
        try:
            await asyncio.shield(task)
        except asyncio.CancelledError:
            cancellation.set()
            await drain_task(task)
            raise

    monkeypatch.setattr(files, "collect", collect)
    await runtime.recover()
    await asyncio.wait_for(entered.wait(), 5)
    close = asyncio.create_task(runtime.aclose())
    try:
        await asyncio.wait_for(cancellation.wait(), 5)
        close.cancel()
        await asyncio.sleep(0)
        close.cancel()
        await asyncio.sleep(0)
        assert not close.done()
        assert "storage closed" not in calls
    finally:
        release.set()
    with pytest.raises(asyncio.CancelledError):
        await close
    assert calls[-3:] == ["collection drained", "uploads closed", "storage closed"]
    await runtime.aclose()


@pytest.mark.asyncio
async def test_collection_failure_does_not_disable_content_or_leak_diagnostics(
    monkeypatch, caplog
):
    calls = []
    files = Files(calls)
    runtime = ContentRuntime(files, Uploads(calls))
    entered = asyncio.Event()

    async def fail(*, limit):
        entered.set()
        raise RuntimeError("private-provider-url-and-secret")

    monkeypatch.setattr(files, "collect", fail)
    try:
        assert await runtime.recover() == 4
        await asyncio.wait_for(entered.wait(), 5)
        assert runtime._maintenance is not None and not runtime._maintenance.done()
        assert "private-provider-url-and-secret" not in caplog.text
    finally:
        await runtime.aclose()


@pytest.mark.asyncio
async def test_shutdown_does_not_cancel_provisional_recovery_session(monkeypatch):
    calls = []
    uploads = Uploads(calls)
    runtime = ContentRuntime(Files(calls), uploads)
    entered, release = asyncio.Event(), asyncio.Event()

    async def preparations():
        entered.set()
        try:
            await release.wait()
        except asyncio.CancelledError:
            pytest.fail("startup SQL checkout must drain, not be abandoned")
        calls.append("preparations drained")
        return SimpleNamespace(scanned=0, released=0)

    monkeypatch.setattr(uploads, "reconcile_preparations", preparations)
    start = asyncio.create_task(runtime.recover())
    await asyncio.wait_for(entered.wait(), 5)
    close = asyncio.create_task(runtime.aclose())
    await runtime._stopping.wait()
    assert not close.done()
    assert "uploads closed" not in calls
    release.set()
    assert await start == 0
    await close
    assert calls == ["preparations drained", "uploads closed", "storage closed"]
