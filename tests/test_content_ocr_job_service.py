import pytest
from sqlalchemy import select

from app.models.content.content_orm import ContentOcrJob
from app.models.content.content_schemas import ContentOcrTarget
from app.models.orm import ContentSource, SourceItem
from app.services.content.ocr.cache_store import InMemoryContentOcrCacheStore
from app.services.content.ocr.content_ocr_job_service import ContentOcrJobService
from app.services.content.ocr.content_ocr_service import ContentOcrBadRequest, ContentOcrService
from app.services.content.ocr.providers import FakeContentOcrProvider


class _ComicProvider:
    def __init__(self):
        self.reads: list[tuple[str, str, str | None]] = []
        self.repository = self

    def resolve_scoped_filepath(self, filename: str) -> str | None:
        return filename if filename == "comic.cbz" else None

    def resolve_item_reference(self, item_reference: str) -> str | None:
        return "comic.cbz" if item_reference == "comic-id" else None

    def get_image(self, filename: str, image_path: str, *, item_id: str | None = None):
        self.reads.append((filename, image_path, item_id))
        return b"fake-image", "image/jpeg"


class _MemoryResultStore:
    def __init__(self):
        self.results = {}

    async def get_latest(self, _db, *, user_id, resolved):
        return self.results.get((user_id, resolved.source_id, resolved.target.kind, resolved.target.id))

    async def save(self, _db, *, user_id, result):
        self.results[(user_id, result.source_id, result.target.kind, result.target.id)] = result
        return result


async def _seed_indexed_comic(db_session, *, item_id: str = "comic-id"):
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
    return item


class _ReadyOcrService:
    def __init__(self):
        self.pages: list[int] = []

    async def scan_page_for_job(self, *, source_id, page_index, user_id, db, force=False):
        from app.models.content.content_schemas import ContentOcrResponse, ContentOcrTarget

        assert force is False
        self.pages.append(page_index)
        return ContentOcrResponse(
            status="no_text",
            source_id=source_id,
            target=ContentOcrTarget(kind="page", id=str(page_index), index=page_index),
        )


class _FailingOcrService:
    async def scan_page_for_job(self, *, source_id, page_index, user_id, db, force=False):
        _ = (source_id, page_index, user_id, db, force)
        raise RuntimeError("OCR provider unavailable")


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
async def test_content_ocr_job_service_reuses_durable_result_without_rescanning(db_session):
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
