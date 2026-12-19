# ruff: noqa: F811 -- shared parameterized fixture owners
"""Managed Comic/PDF OCR uses original bytes and live admission, not source paths."""

import asyncio
from hashlib import sha256

from httpx import ASGITransport, AsyncClient
import pytest
from sqlalchemy import func, select

from app.api.routers.content_interfaces import content_ocr
from app.config import settings
from app.models.content.content_orm import (
    ContentOcrJob,
    ContentOcrResultRecord,
    SourceItem,
)
from app.models.content.content_upload_orm import ContentUploadAsset
from app.services.content.core.content_payloads import get_source_item_content
from app.services.content.core.content_publications import withdraw_content_entry
from app.services.content.ocr.content_ocr_service import (
    ContentOcrService,
    ContentOcrUnavailable,
)
from app.services.content.ocr.content_ocr_job_service import ContentOcrJobService
from app.services.content.ocr.providers import (
    ContentOcrFileInput,
    ContentOcrProviderResult,
)
from app.services.core.storage_materialization import DiskBudget
from app.services.core.storage_workspace import StorageWorkspaces
from tests.integration.test_comic_managed_read import (
    library_database,  # noqa: F401
    _publish,
    _guard_io,
)  # noqa: F401
from tests.helpers.content_publications import publications  # noqa: F401
from tests.helpers.library_runtime import library_database as shared_database  # noqa: F401
from tests.integration.test_managed_reading_upload import (
    reading_upload,  # noqa: F401
    book_input,
    uploaded,
)  # noqa: F401
from tests.integration.test_managed_pdf_routes import product_app

pytestmark = pytest.mark.integration


@pytest.fixture(autouse=True)
def configured_ocr_provider(monkeypatch):
    monkeypatch.setattr(settings, "CONTENT_OCR_PROVIDER", "fake")


def result():
    return ContentOcrProviderResult(
        image_width=3,
        image_height=5,
        regions=[],
        engine_signature="managed-test:v1",
        latency_ms=0,
    )


async def install_tables(sessions):
    async with sessions.kw["bind"].begin() as conn:
        for model in (ContentOcrResultRecord, ContentOcrJob):
            await conn.run_sync(
                lambda sync, model=model: model.__table__.create(sync, checkfirst=True)
            )


async def comic_app(publications, tmp_path, **publish_kwargs):
    files, sessions, ids, _ = publications
    files.workspaces = await files.work.run(
        StorageWorkspaces,
        tmp_path / "scratch",
        DiskBudget(tmp_path, total_bytes=128 * 1024**2, min_free_bytes=0),
        files.work,
    )
    manifest, images, _ = await _publish(publications, tmp_path, **publish_kwargs)
    await install_tables(sessions)
    async with sessions() as db:
        item = await get_source_item_content(db, ids[1])
        item.detail_json = {**item.detail_json, "storage_mode": "managed"}
        await db.commit()
    app = product_app(None, files, sessions)
    app.include_router(content_ocr.router)
    return app, manifest, images


@pytest.mark.asyncio
@pytest.mark.parametrize("withdraw_during_scan", [False, True])
async def test_comic_ocr_uses_exact_original_and_rechecks_before_result_publication(
    publications, tmp_path, monkeypatch, withdraw_during_scan
):
    files, sessions, ids, _ = publications
    app, manifest, images = await comic_app(publications, tmp_path)
    _guard_io(publications, monkeypatch)
    scanned = []

    class Ocr:
        async def scan_image(self, payload, media_type, **kwargs):
            assert sessions.kw["bind"].pool.checkedout() == 0
            assert isinstance(payload, ContentOcrFileInput)
            assert payload.path.read_bytes() == images[0] and media_type == "image/png"
            assert files.read_cache._users > 0
            assert files.workspaces.budget.used_bytes == len(images[0])
            scanned.append(payload.path)
            if withdraw_during_scan:
                async with sessions() as db:
                    await withdraw_content_entry(db, item_id=ids[1], user_id="alice")
                    await db.commit()
            return result()

    app.state.content_runtime.ocr = ContentOcrService(
        managed_files=files, ocr_provider=Ocr()
    )
    sid = manifest.metadata.source_id
    body = {
        "source_id": sid,
        "target": {"kind": "page", "id": "0"},
        "trigger": "manual_current_target",
        "document_revision": manifest.metadata.revision,
    }
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        scan = await client.post("/api/content/ocr/scan", json=body)
        assert scan.status_code == (404 if withdraw_during_scan else 200), scan.text
        assert len(scanned) == 1
        if not withdraw_during_scan:
            assert (
                scan.json()["result"]["document_revision"] == manifest.metadata.revision
            )
            cached = await client.get(
                "/api/content/ocr",
                params={"source_id": sid, "target_kind": "page", "target_id": "0"},
            )
            assert cached.status_code == 200 and cached.json()["status"] == "no_text"
            assert len(scanned) == 1
            async with sessions() as db:
                await withdraw_content_entry(db, item_id=ids[1], user_id="alice")
                await db.commit()
        denied = await client.get(
            "/api/content/ocr",
            params={"source_id": sid, "target_kind": "page", "target_id": "0"},
        )
        assert denied.status_code == 404
        denied = await client.post("/api/content/ocr/scan", json=body)
        assert denied.status_code == 404 and len(scanned) == 1
    async with sessions() as db:
        assert await db.scalar(
            select(func.count()).select_from(ContentOcrResultRecord)
        ) == (0 if withdraw_during_scan else 1)
    assert not files._readers and files.read_cache._users == 0
    assert files.workspaces.budget.used_bytes == 0
    assert all(not path.exists() for path in scanned)


@pytest.mark.asyncio
async def test_managed_comic_batch_job_uses_directory_and_app_session_factory(
    publications, tmp_path, monkeypatch
):
    files, sessions, _, _ = publications
    app, manifest, images = await comic_app(publications, tmp_path)
    _guard_io(publications, monkeypatch)
    scanned = []

    class Ocr:
        async def scan_image(self, payload, media_type, **kwargs):
            assert sessions.kw["bind"].pool.checkedout() == 0
            assert isinstance(payload, ContentOcrFileInput)
            scanned.append(payload.path.read_bytes())
            return result()

    service = ContentOcrService(managed_files=files, ocr_provider=Ocr())
    jobs = ContentOcrJobService(
        managed_files=files,
        ocr_service=service,
        session_factory=sessions,
        schedule_background=False,
    )
    app.state.content_runtime.ocr, app.state.content_runtime.ocr_jobs = service, jobs
    try:
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test"
        ) as client:
            created = await client.post(
                "/api/content/ocr/jobs",
                json={"source_id": manifest.metadata.source_id, "scope": "item"},
            )
            assert created.status_code == 200, created.text
            async with sessions() as db:
                completed = await jobs.process_job_with_session(
                    db, created.json()["job_id"]
                )
            assert completed.status == "completed", completed
            assert scanned == list(images)
    finally:
        await jobs.aclose()
    assert not files._readers and files.read_cache._users == 0


@pytest.mark.asyncio
async def test_managed_comic_provider_failure_reclaims_borrowed_page(
    publications, tmp_path
):
    files, sessions, _, _ = publications
    app, manifest, _ = await comic_app(publications, tmp_path)
    paths = []

    class Ocr:
        async def scan_image(self, payload, media_type, **kwargs):
            paths.append(payload.path)
            assert payload.path.is_file()
            assert files.workspaces.budget.used_bytes > 0
            assert sessions.kw["bind"].pool.checkedout() == 0
            raise ContentOcrUnavailable("Synthetic unavailable provider")

    app.state.content_runtime.ocr = ContentOcrService(
        managed_files=files, ocr_provider=Ocr()
    )
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.post(
            "/api/content/ocr/scan",
            json={
                "source_id": manifest.metadata.source_id,
                "target": {"kind": "page", "id": "0"},
                "trigger": "manual_current_target",
                "document_revision": manifest.metadata.revision,
            },
        )
    assert response.status_code == 503
    assert len(paths) == 1 and not paths[0].exists()
    assert files.workspaces.budget.used_bytes == 0 and not files.workspaces._owned
    assert not files._readers and files.read_cache._users == 0
    async with sessions() as db:
        assert (
            await db.scalar(select(func.count()).select_from(ContentOcrResultRecord))
            == 0
        )


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", ["zip", "prepared"])
async def test_large_comic_ocr_leases_exact_page_below_default_ram_budget(
    publications, tmp_path, monkeypatch, kind
):
    files, sessions, _, _ = publications
    app, manifest, images = await comic_app(
        publications, tmp_path, kind=kind, large=True, large_bytes=24 * 1024**2
    )
    calls = _guard_io(publications, monkeypatch)
    assert files.read_cache._total == 64 * 1024**2
    assert 3 * len(images[0]) > files.read_cache._total
    expected = sha256(images[0]).hexdigest()
    paths = []

    def digest(path):
        value = sha256()
        with path.open("rb") as stream:
            while chunk := stream.read(64 * 1024):
                value.update(chunk)
        return value.hexdigest()

    class Ocr:
        async def scan_image(self, payload, media_type, **kwargs):
            assert sessions.kw["bind"].pool.checkedout() == 0
            assert isinstance(payload, ContentOcrFileInput)
            assert media_type == "image/png"
            assert payload.path.stat().st_size == len(images[0])
            assert await payload.work.run(digest, payload.path) == expected
            assert 0 < files.read_cache.used_bytes < 1024**2
            assert files.workspaces.budget.used_bytes == len(images[0])
            paths.append(payload.path)
            return result()

    app.state.content_runtime.ocr = ContentOcrService(
        managed_files=files, ocr_provider=Ocr()
    )
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        scanned = await client.post(
            "/api/content/ocr/scan",
            json={
                "source_id": manifest.metadata.source_id,
                "target": {"kind": "page", "id": "0"},
                "trigger": "manual_current_target",
                "document_revision": manifest.metadata.revision,
            },
        )
    assert scanned.status_code == 200, scanned.text
    assert len(paths) == 1 and not paths[0].exists()
    # The small directory itself may also be streamed. Only the selected page
    # has this large span; assert its exact admitted member/object boundaries.
    page_streams = [
        args
        for op, _, args in calls
        if op == "stream" and args["end"] - args["start"] + 1 > 24 * 1024**2
    ]
    page = manifest.pages[0]
    start = page.member.offset if page.member is not None else 0
    length = page.member.length if page.member is not None else page.prepared.size_bytes
    assert page_streams == [{"start": start, "end": start + length - 1}]
    assert not files._readers and files.read_cache._users == 0
    assert files.workspaces.budget.used_bytes == 0
    assert not files.workspaces._owned


@pytest.mark.asyncio
async def test_managed_pdf_ocr_materializes_only_explicit_page_without_snapshot(
    reading_upload, tmp_path, monkeypatch
):
    module, files, sessions, _, _ = reading_upload
    accepted = await module.accept(
        user_id="alice", upload=uploaded("private.pdf", book_input(tmp_path, "pdf"))
    )
    await module._process_asset(accepted.asset_id)
    ready = await module.get(user_id="alice", upload_id=accepted.upload_id)
    async with sessions() as db:
        asset = await db.get(ContentUploadAsset, accepted.asset_id)
        item = await db.get(SourceItem, asset.source_item_id)
        revision = item.checksum
    scans = []

    def forbidden(*args, **kwargs):
        pytest.fail("managed PDF OCR must not snapshot or hash original again")

    monkeypatch.setattr(
        "app.services.content_providers.pdf.provider.acquire_verified_pdf_snapshot",
        forbidden,
    )

    class Ocr:
        async def scan_image(self, payload, media_type, **kwargs):
            assert sessions.kw["bind"].pool.checkedout() == 0
            assert payload.startswith(b"\x89PNG") and media_type == "image/png"
            scans.append(payload)
            return result()

    app = product_app(module, files, sessions)
    app.include_router(content_ocr.router)
    app.state.content_runtime.ocr = ContentOcrService(
        managed_files=files, ocr_provider=Ocr()
    )
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        scanned = await client.post(
            "/api/content/ocr/scan",
            json={
                "source_id": f"pdf:{ready.item_id}:0",
                "target": {"kind": "page", "id": "0"},
                "trigger": "manual_current_target",
                "document_revision": revision,
            },
        )
        assert scanned.status_code == 200, scanned.text
        assert len(scans) == 1
    assert not files._readers


@pytest.mark.asyncio
async def test_managed_scan_rechecks_withdrawal_after_queued_wait_before_image_io(
    publications, tmp_path, monkeypatch
):
    from app.services.transcription.job_limiter import BoundedJobLimiter

    files, sessions, ids, _ = publications
    app, manifest, _ = await comic_app(publications, tmp_path)
    calls = _guard_io(publications, monkeypatch)
    queued = asyncio.Event()

    class Limiter(BoundedJobLimiter):
        def try_reserve(self):
            reservation = super().try_reserve()
            if self.reserved_count == 2:
                queued.set()
            return reservation

    class NoScan:
        async def scan_image(self, *args, **kwargs):
            pytest.fail("withdrawn queued requester must not start OCR")

    limiter = Limiter(max_concurrent=1, max_queued=1)
    blocker = limiter.try_reserve()
    await blocker.wait_for_start()
    app.state.content_runtime.ocr = ContentOcrService(
        managed_files=files,
        ocr_provider=NoScan(),
        scan_limiter=limiter,
        scan_queue_timeout_seconds=10,
    )
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        task = asyncio.create_task(
            client.post(
                "/api/content/ocr/scan",
                json={
                    "source_id": manifest.metadata.source_id,
                    "target": {"kind": "page", "id": "0"},
                    "trigger": "manual_current_target",
                    "document_revision": manifest.metadata.revision,
                },
            )
        )
        try:
            await asyncio.wait_for(queued.wait(), 5)
            before = len(calls)
            assert sessions.kw["bind"].pool.checkedout() == 0
            async with sessions() as db:
                await withdraw_content_entry(db, item_id=ids[1], user_id="alice")
                await db.commit()
            await blocker.release()
            denied = await asyncio.wait_for(task, 5)
            assert denied.status_code == 404, denied.text
            assert len(calls) == before
        finally:
            await blocker.release()
            if not task.done():
                task.cancel()
            await asyncio.gather(task, return_exceptions=True)
    assert limiter.reserved_count == 0 and not files._readers


@pytest.mark.asyncio
@pytest.mark.parametrize("before_start", [False, True])
async def test_managed_job_shutdown_drains_provider_and_marks_owned_intent(
    publications, tmp_path, monkeypatch, before_start
):
    files, sessions, _, _ = publications
    app, manifest, _ = await comic_app(publications, tmp_path)
    _guard_io(publications, monkeypatch)
    entered, draining, release = asyncio.Event(), asyncio.Event(), asyncio.Event()
    paths = []

    class Ocr:
        async def scan_image(self, payload, *args, **kwargs):
            assert isinstance(payload, ContentOcrFileInput)
            paths.append(payload.path)
            entered.set()
            try:
                await asyncio.Future()
            finally:
                draining.set()
                await release.wait()

    def create_task(coro):
        task = asyncio.create_task(coro)
        if before_start:
            task.cancel()
        return task

    service = ContentOcrService(managed_files=files, ocr_provider=Ocr())
    jobs = ContentOcrJobService(
        managed_files=files,
        ocr_service=service,
        session_factory=sessions,
        create_task_fn=create_task,
    )
    app.state.content_runtime.ocr, app.state.content_runtime.ocr_jobs = service, jobs
    close = None
    try:
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test"
        ) as client:
            created = await client.post(
                "/api/content/ocr/jobs",
                json={"source_id": manifest.metadata.source_id, "scope": "item"},
            )
            assert created.status_code == 200, created.text
            if not before_start:
                await asyncio.wait_for(entered.wait(), 5)
            close = asyncio.create_task(jobs.aclose())
            if not before_start:
                await asyncio.wait_for(draining.wait(), 5)
                assert not close.done()
                assert files.read_cache._users > 0
                assert paths[0].exists() and files.workspaces.budget.used_bytes > 0
                close.cancel()
                await asyncio.sleep(0)
                close.cancel()
                await asyncio.sleep(0)
                assert not close.done()
                release.set()
                with pytest.raises(asyncio.CancelledError):
                    await asyncio.wait_for(close, 5)
            else:
                await asyncio.wait_for(close, 5)
            await jobs.aclose()
            async with sessions() as db:
                job = await db.get(ContentOcrJob, created.json()["job_id"])
                assert job.status == "cancelled"
            assert not jobs._tasks and not jobs._job_reservations
            assert jobs._job_limiter.reserved_count == 0
            assert not files._readers and files.read_cache._users == 0
            assert files.workspaces.budget.used_bytes == 0
            assert all(not path.exists() for path in paths)
    finally:
        release.set()
        if close is not None:
            await asyncio.gather(close, return_exceptions=True)
        await jobs.aclose()
