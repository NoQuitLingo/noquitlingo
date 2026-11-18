import asyncio
from types import SimpleNamespace

import pytest
from sqlalchemy import select

from app.models.content.content_orm import ContentOcrJob
from app.models.content.content_schemas import ContentOcrTarget
from app.models.orm import ContentSource, LibraryEntry, SourceItem
from app.services.content.ocr.cache_store import InMemoryContentOcrCacheStore
from app.services.content.ocr.content_ocr_job_service import ContentOcrJobService
from app.services.content.ocr.content_ocr_service import (
    ContentOcrBadRequest,
    ContentOcrError,
    ContentOcrService,
)
from app.services.transcription.job_limiter import BoundedJobLimiter
from app.services.content.ocr.providers import FakeContentOcrProvider


class _ComicProvider:
    def __init__(self):
        self.reads: list[tuple[str, str, str | None]] = []
        self.repository = self

    def get_manifest(self, filename, *, item_id=None):
        return SimpleNamespace(
            page_count=20,
            fingerprint=SimpleNamespace(
                document_revision="sha256:" + "c" * 64,
                size_bytes=1024,
                modified_ns=123,
            ),
        )

    def resolve_scoped_filepath(self, filename: str) -> str | None:
        return filename if filename == "comic.cbz" else None

    def resolve_item_reference(self, item_reference: str) -> str | None:
        return "comic.cbz" if item_reference == "comic-id" else None

    def get_image(
        self,
        filename: str,
        image_path: str,
        *,
        item_id: str | None = None,
        expected_document_revision=None,
    ):
        self.reads.append((filename, image_path, item_id))
        return b"fake-image", "image/jpeg"


class _MemoryResultStore:
    def __init__(self):
        self.results = {}

    async def get_latest(self, _db, *, user_id, resolved):
        return self.results.get(
            (user_id, resolved.source_id, resolved.target.kind, resolved.target.id)
        )

    async def save(self, _db, *, user_id, result):
        self.results[
            (user_id, result.source_id, result.target.kind, result.target.id)
        ] = result
        return result


async def _seed_indexed_comic(db_session, *, item_id: str = "comic-id"):
    source = await db_session.scalar(
        select(ContentSource).where(
            ContentSource.source_id == "builtin:visual-reading:local"
        )
    )
    if source is None:
        source = ContentSource(
            source_id="builtin:visual-reading:local",
            source_type="visual-reading",
            title="Local Comic Library",
            detail_json={"provider": "builtin_local"},
            status="active",
        )
        db_session.add(source)
        await db_session.flush()
    item = SourceItem(
        source_db_id=source.id,
        item_id=item_id,
        title="Comic",
        item_type="comic_book",
        status="active",
        detail_json={"filename": "comic.cbz"},
    )
    db_session.add(item)
    await db_session.flush()
    db_session.add(LibraryEntry(user_id="u1", source_item_id=item.id))
    await db_session.commit()
    return item


class _ReadyOcrService:
    def __init__(self):
        self.pages: list[int] = []

    async def scan_page_for_job(
        self, *, source_id, page_index, user_id, db, force=False
    ):
        from app.models.content.content_schemas import (
            ContentOcrResponse,
            ContentOcrTarget,
        )

        assert force is False
        self.pages.append(page_index)
        return ContentOcrResponse(
            status="no_text",
            source_id=source_id,
            target=ContentOcrTarget(kind="page", id=str(page_index), index=page_index),
        )


class _FailingOcrService:
    async def scan_page_for_job(
        self, *, source_id, page_index, user_id, db, force=False
    ):
        _ = (source_id, page_index, user_id, db, force)
        raise RuntimeError("OCR provider unavailable")


class _CancellingOcrService:
    async def scan_page_for_job(
        self, *, source_id, page_index, user_id, db, force=False
    ):
        _ = (source_id, page_index, user_id, db, force)
        raise asyncio.CancelledError()


class _FakeJobDB:
    def __init__(self):
        self.jobs = []
        self.added_jobs = []
        self.next_id = 1
        self.commits = 0

    def add(self, job):
        job.id = self.next_id
        self.next_id += 1
        self.jobs.append(job)
        self.added_jobs.append(job)

    async def commit(self):
        self.commits += 1

    async def refresh(self, _job):
        return None


@pytest.fixture(autouse=True)
async def admitted_scheduler_fixtures(db_session, monkeypatch):
    await _seed_indexed_comic(db_session, item_id="book-one")
    await _seed_indexed_comic(db_session, item_id="book-two")
    from app.services.content.ocr import content_ocr_job_service as module

    resolve = module.resolve_indexed_comic_filename

    async def resolve_fake_db(db, *, item_id, user_id):
        # Scheduler-only doubles explicitly stand in for the admission boundary.
        # Real DB tests still execute actual SQL against seeded private entries.
        if isinstance(db, _FakeJobDB):
            assert user_id == "u1" and item_id == "book-one"
            return "comic.cbz"
        return await resolve(db, item_id=item_id, user_id=user_id)

    monkeypatch.setattr(module, "resolve_indexed_comic_filename", resolve_fake_db)


class _CancellingRefreshJobDB(_FakeJobDB):
    async def refresh(self, _job):
        raise asyncio.CancelledError()


class _CancellingExecuteJobDB:
    async def execute(self, _stmt):
        raise asyncio.CancelledError()


class _SessionFactoryWrapper:
    def __init__(self, session):
        self._session = session

    def __call__(self):
        return self

    async def __aenter__(self):
        return self._session

    async def __aexit__(self, exc_type, exc, tb):
        return False


class _CountingReservation:
    def __init__(self):
        self.release_calls = 0

    async def wait_for_start(self):
        return None

    async def release(self):
        self.release_calls += 1


class _MemoryContentOcrJobService(ContentOcrJobService):
    async def _find_latest_job(self, db, *, user_id, source_id, statuses=None):
        matches = [
            job
            for job in db.jobs
            if job.user_id == user_id
            and job.source_id == source_id
            and job.target_scope == "item"
            and (statuses is None or job.status in statuses)
        ]
        return matches[0] if matches else None


class _RaceyContentOcrJobService(ContentOcrJobService):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self._lookup_calls = 0
        self._second_lookup_entered = asyncio.Event()

    async def _find_latest_job(self, db, *, user_id, source_id, statuses=None):
        self._lookup_calls += 1
        snapshot = [
            job
            for job in db.jobs
            if job.user_id == user_id
            and job.source_id == source_id
            and job.target_scope == "item"
            and (statuses is None or job.status in statuses)
        ]
        if not snapshot and self._lookup_calls == 1:
            try:
                await asyncio.wait_for(self._second_lookup_entered.wait(), timeout=0.05)
            except asyncio.TimeoutError:
                pass
        elif not snapshot and self._lookup_calls == 2:
            self._second_lookup_entered.set()
        return snapshot[0] if snapshot else None


@pytest.mark.asyncio
async def test_content_ocr_job_service_creates_queued_job(db_session):
    service = ContentOcrJobService(schedule_background=False)

    response = await service.start_item_job(
        db_session,
        user_id="u1",
        source_id="comic:book-one:0",
    )

    assert response.status == "queued"
    assert response.source_id == "comic:book-one:0"
    assert response.scope == "item"
    assert response.trigger == "manual_item_batch"


@pytest.mark.asyncio
async def test_content_ocr_job_service_rejects_pdf_batch_jobs(db_session):
    service = ContentOcrJobService(schedule_background=False)

    with pytest.raises(ContentOcrBadRequest):
        await service.start_item_job(
            db_session,
            user_id="u1",
            source_id="pdf:pdf-id:0",
        )


@pytest.mark.asyncio
async def test_content_ocr_job_service_reuses_active_job(db_session):
    service = ContentOcrJobService(schedule_background=False)

    first = await service.start_item_job(
        db_session,
        user_id="u1",
        source_id="comic:book-one:0",
    )
    second = await service.start_item_job(
        db_session,
        user_id="u1",
        source_id="comic:book-one:0",
    )

    assert second.job_id == first.job_id

    result = await db_session.execute(select(ContentOcrJob))
    assert len(result.scalars().all()) == 1


@pytest.mark.asyncio
async def test_content_ocr_job_service_concurrent_same_item_starts_share_one_job():
    limiter = BoundedJobLimiter(max_concurrent=1, max_queued=1)
    service = _RaceyContentOcrJobService(
        schedule_background=False,
        job_limiter=limiter,
    )
    db = _FakeJobDB()

    first, second = await asyncio.gather(
        service.start_item_job(
            db,
            user_id="u1",
            source_id="comic:book-one:0",
        ),
        service.start_item_job(
            db,
            user_id="u1",
            source_id="comic:book-one:0",
        ),
    )

    assert first.job_id == second.job_id
    assert len(db.added_jobs) == 1
    assert limiter.reserved_count == 1


@pytest.mark.asyncio
async def test_content_ocr_job_service_reuses_processing_item_job(db_session):
    service = ContentOcrJobService(schedule_background=False)

    first = await service.start_item_job(
        db_session,
        user_id="u1",
        source_id="comic:book-one:0",
    )
    job = await db_session.get(ContentOcrJob, first.job_id)
    job.status = "processing"
    await db_session.commit()

    second = await service.start_item_job(
        db_session,
        user_id="u1",
        source_id="comic:book-one:0",
    )

    assert second.job_id == first.job_id


@pytest.mark.asyncio
async def test_content_ocr_job_service_reuses_active_item_job_even_when_forced(
    db_session,
):
    service = ContentOcrJobService(schedule_background=False)

    first = await service.start_item_job(
        db_session,
        user_id="u1",
        source_id="comic:book-one:0",
    )
    second = await service.start_item_job(
        db_session,
        user_id="u1",
        source_id="comic:book-one:0",
        force=True,
    )

    assert second.job_id == first.job_id
    result = await db_session.execute(select(ContentOcrJob))
    assert len(result.scalars().all()) == 1


@pytest.mark.asyncio
async def test_content_ocr_job_service_rejects_new_job_when_global_queue_full(
    db_session,
):
    limiter = BoundedJobLimiter(max_concurrent=1, max_queued=0)
    service = ContentOcrJobService(schedule_background=False, job_limiter=limiter)

    first = await service.start_item_job(
        db_session,
        user_id="u1",
        source_id="comic:book-one:0",
    )

    with pytest.raises(ContentOcrError) as exc:
        await service.start_item_job(
            db_session,
            user_id="u1",
            source_id="comic:book-two:0",
        )

    assert exc.value.status_code == 429
    result = await db_session.execute(select(ContentOcrJob))
    jobs = result.scalars().all()
    assert [job.id for job in jobs] == [first.job_id]


@pytest.mark.asyncio
async def test_content_ocr_job_service_releases_capacity_after_processing(db_session):
    limiter = BoundedJobLimiter(max_concurrent=1, max_queued=0)
    service = ContentOcrJobService(
        schedule_background=False,
        ocr_service=_ReadyOcrService(),
        page_count_resolver=lambda *_args, **_kwargs: 0,
        job_limiter=limiter,
    )
    first = await service.start_item_job(
        db_session,
        user_id="u1",
        source_id="comic:book-one:0",
    )

    await service.process_job_with_session(db_session, first.job_id)
    second = await service.start_item_job(
        db_session,
        user_id="u1",
        source_id="comic:book-two:0",
    )

    assert second.status == "queued"
    assert limiter.reserved_count == 1


@pytest.mark.asyncio
async def test_content_ocr_job_service_marks_job_failed_when_scheduling_fails(
    db_session,
):
    limiter = BoundedJobLimiter(max_concurrent=1, max_queued=0)

    def failing_create_task(coro):
        coro.close()
        raise RuntimeError("scheduler unavailable")

    service = ContentOcrJobService(
        schedule_background=True,
        job_limiter=limiter,
        create_task_fn=failing_create_task,
    )

    with pytest.raises(RuntimeError, match="scheduler unavailable"):
        await service.start_item_job(
            db_session,
            user_id="u1",
            source_id="comic:book-one:0",
        )

    result = await db_session.execute(select(ContentOcrJob))
    job = result.scalar_one()
    assert job.status == "failed"
    assert "scheduler unavailable" in job.last_error
    assert limiter.reserved_count == 0


@pytest.mark.asyncio
async def test_content_ocr_job_service_marks_job_cancelled_on_processing_cancellation(
    db_session,
):
    limiter = BoundedJobLimiter(max_concurrent=1, max_queued=0)
    service = ContentOcrJobService(
        schedule_background=False,
        ocr_service=_CancellingOcrService(),
        page_count_resolver=lambda *_args, **_kwargs: 1,
        job_limiter=limiter,
    )
    created = await service.start_item_job(
        db_session,
        user_id="u1",
        source_id="comic:book-one:0",
    )

    with pytest.raises(asyncio.CancelledError):
        await service.process_job_with_session(db_session, created.job_id)

    job = await db_session.get(ContentOcrJob, created.job_id)
    assert job.status == "cancelled"
    assert limiter.reserved_count == 0


@pytest.mark.asyncio
async def test_content_ocr_job_service_start_cancellation_releases_capacity_and_cancels_job():
    limiter = BoundedJobLimiter(max_concurrent=1, max_queued=0)
    service = _MemoryContentOcrJobService(
        schedule_background=True,
        job_limiter=limiter,
    )
    db = _CancellingRefreshJobDB()

    with pytest.raises(asyncio.CancelledError):
        await service.start_item_job(
            db,
            user_id="u1",
            source_id="comic:book-one:0",
        )

    assert limiter.reserved_count == 0
    assert db.added_jobs[0].status == "cancelled"


@pytest.mark.asyncio
async def test_content_ocr_job_service_marks_job_cancelled_when_cancelled_before_row_load(
    db_session,
    monkeypatch,
):
    job = ContentOcrJob(
        user_id="u1",
        source_type="comic",
        source_id="comic:book-one:0",
        target_scope="item",
        trigger="manual_item_batch",
        status="queued",
        total_targets=0,
        processed_targets=0,
        ready_targets=0,
        no_text_targets=0,
        failed_targets=0,
        force_rescan=False,
    )
    db_session.add(job)
    await db_session.commit()
    await db_session.refresh(job)
    reservation = _CountingReservation()
    service = ContentOcrJobService(schedule_background=False)

    monkeypatch.setattr(
        "app.services.content.ocr.content_ocr_job_service.AsyncSessionLocal",
        _SessionFactoryWrapper(db_session),
    )

    with pytest.raises(asyncio.CancelledError):
        await service.process_job_with_session(
            _CancellingExecuteJobDB(),
            job.id,
            reservation=reservation,
        )

    await db_session.refresh(job)
    assert job.status == "cancelled"
    assert job.completed_at is not None
    assert reservation.release_calls == 1


@pytest.mark.asyncio
async def test_content_ocr_job_service_rejects_non_comic_source(db_session):
    service = ContentOcrJobService(schedule_background=False)

    with pytest.raises(ContentOcrBadRequest):
        await service.start_item_job(
            db_session,
            user_id="u1",
            source_id="epub:book-one:0",
        )


@pytest.mark.asyncio
async def test_content_ocr_job_service_processes_pages_and_counts_progress(db_session):
    ocr_service = _ReadyOcrService()
    service = ContentOcrJobService(
        schedule_background=False,
        ocr_service=ocr_service,
        page_count_resolver=lambda *_args, **_kwargs: 3,
    )
    created = await service.start_item_job(
        db_session,
        user_id="u1",
        source_id="comic:book-one:0",
    )

    response = await service.process_job_with_session(db_session, created.job_id)

    assert response.status == "completed"
    assert response.total_targets == 3
    assert response.processed_targets == 3
    assert response.no_text_targets == 3
    assert response.progress_percent == 100.0
    assert ocr_service.pages == [0, 1, 2]


@pytest.mark.asyncio
async def test_content_ocr_job_service_marks_all_page_failures_as_failed(db_session):
    service = ContentOcrJobService(
        schedule_background=False,
        ocr_service=_FailingOcrService(),
        page_count_resolver=lambda *_args, **_kwargs: 2,
    )
    created = await service.start_item_job(
        db_session,
        user_id="u1",
        source_id="comic:book-one:0",
        force=True,
    )

    response = await service.process_job_with_session(db_session, created.job_id)

    assert response.status == "failed"
    assert response.total_targets == 2
    assert response.processed_targets == 2
    assert response.ready_targets == 0
    assert response.no_text_targets == 0
    assert response.failed_targets == 2
    assert response.last_error == "OCR provider unavailable"


@pytest.mark.asyncio
async def test_content_ocr_job_service_reuses_durable_result_without_rescanning(
    db_session,
):
    provider = _ComicProvider()
    await _seed_indexed_comic(db_session)
    result_store = _MemoryResultStore()
    ocr_service = ContentOcrService(
        comic_provider_factory=lambda: provider,
        ocr_provider=FakeContentOcrProvider(),
        cache_store=InMemoryContentOcrCacheStore(),
        result_store=result_store,
    )
    await ocr_service.scan(
        source_id="comic:comic-id:0",
        target=ContentOcrTarget(kind="page", id="0"),
        trigger="manual_current_target",
        user_id="u1",
        db=db_session,
    )
    service = ContentOcrJobService(
        schedule_background=False,
        ocr_service=ocr_service,
        page_count_resolver=lambda *_args, **_kwargs: 1,
    )
    created = await service.start_item_job(
        db_session,
        user_id="u1",
        source_id="comic:comic-id:0",
    )

    response = await service.process_job_with_session(db_session, created.job_id)

    assert response.status == "completed"
    assert response.processed_targets == 1
    assert response.ready_targets == 1
    assert provider.reads == [("comic.cbz", "pages/0", "comic-id")]


@pytest.mark.asyncio
async def test_content_ocr_job_service_force_rescans_durable_result(db_session):
    provider = _ComicProvider()
    await _seed_indexed_comic(db_session)
    result_store = _MemoryResultStore()
    ocr_service = ContentOcrService(
        comic_provider_factory=lambda: provider,
        ocr_provider=FakeContentOcrProvider(),
        cache_store=InMemoryContentOcrCacheStore(),
        result_store=result_store,
    )
    await ocr_service.scan(
        source_id="comic:comic-id:0",
        target=ContentOcrTarget(kind="page", id="0"),
        trigger="manual_current_target",
        user_id="u1",
        db=db_session,
    )
    service = ContentOcrJobService(
        schedule_background=False,
        ocr_service=ocr_service,
        page_count_resolver=lambda *_args, **_kwargs: 1,
    )
    created = await service.start_item_job(
        db_session,
        user_id="u1",
        source_id="comic:comic-id:0",
        force=True,
    )

    response = await service.process_job_with_session(db_session, created.job_id)

    assert response.status == "completed"
    assert response.ready_targets == 1
    assert provider.reads == [
        ("comic.cbz", "pages/0", "comic-id"),
        ("comic.cbz", "pages/0", "comic-id"),
    ]
