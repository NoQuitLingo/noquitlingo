import asyncio
from types import SimpleNamespace

import pytest
from app.services.core.observability import ApplicationError
from sqlalchemy import select

from app.models.content.content_schemas import (
    ContentOcrTarget,
    ContentOcrTriggerPolicy,
)
from app.models.orm import (
    ContentOcrResultRecord,
    ContentSource,
    LibraryEntry,
    SourceItem,
    SourceItemUnit,
)
from app.services.content.core.content_payloads import (
    get_source_item_content,
    source_unit_content_options,
)
from app.services.content.ocr.cache_store import InMemoryContentOcrCacheStore
from app.services.content.ocr.content_ocr_service import (
    ContentOcrBadRequest,
    ContentOcrNotFound,
    ContentOcrOverloaded,
    ContentOcrRevisionChanged,
    ContentOcrRevisionRequired,
    ContentOcrUnavailable,
    ContentOcrService,
    ResolvedContentOcrTarget,
)
from app.services.content.ocr.providers import FakeContentOcrProvider
from app.services.transcription.job_limiter import BoundedJobLimiter


class _ComicProvider:
    def __init__(self):
        self.reads: list[tuple[str, str, str | None]] = []
        self.revision = "sha256:" + "c" * 64

    def get_manifest(self, filename, *, item_id=None):
        return SimpleNamespace(
            page_count=20,
            fingerprint=SimpleNamespace(
                document_revision=self.revision,
                size_bytes=1024,
                modified_ns=123,
            ),
        )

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
        assert expected_document_revision in (None, self.revision)
        self.reads.append((filename, image_path, item_id))
        return b"fake-image", "image/jpeg"


PDF_REVISION_A = "sha256:" + "a" * 64
PDF_REVISION_B = "sha256:" + "b" * 64


class _PdfProvider:
    def __init__(self):
        self.reads: list[tuple[str, str, str | None, str | None]] = []

    def resolve_item_reference(self, item_reference: str) -> str | None:
        return "sample.pdf" if item_reference == "pdf-id" else None

    def get_page_image(
        self,
        filename: str,
        asset_path: str,
        *,
        item_id: str | None = None,
        expected_document_revision: str | None = None,
        expected_source_size_bytes: int | None = None,
        expected_source_mtime_ns: int | None = None,
    ):
        self.reads.append((filename, asset_path, item_id, expected_document_revision))
        return b"fake-pdf-page", "image/png"


class _NoTextOcrProvider:
    async def scan_image(self, *_args, **_kwargs):
        from app.services.content.ocr.providers import ContentOcrProviderResult

        return ContentOcrProviderResult(
            image_width=1200,
            image_height=1800,
            regions=[],
            engine_signature="fake-no-text:v1",
            latency_ms=0,
        )


class _MemoryResultStore:
    def __init__(self):
        self.results = {}

    async def get_latest(self, _db, *, user_id, resolved):
        return self.results.get(
            (
                user_id,
                resolved.source_id,
                resolved.target.kind,
                resolved.target.id,
                getattr(resolved, "document_revision", None),
            )
        )

    async def save(self, _db, *, user_id, result):
        self.results[
            (
                user_id,
                result.source_id,
                result.target.kind,
                result.target.id,
                getattr(result, "document_revision", None),
            )
        ] = result
        return result


class _EmptyScalarResult:
    def scalar_one_or_none(self):
        return None


class _DbWithNoIndexedComic:
    async def scalar(self, _stmt):
        return None


@pytest.fixture(autouse=True)
def explicit_comic_admission_for_unit_stubs(monkeypatch):
    # Provider/cache unit tests use object() as an explicit DB stand-in. Keep
    # this seam in tests, not a runtime authorization fallback. Real sessions
    # (and the negative empty-index double) use the actual admission queries.
    from app.services.content.ocr import content_ocr_service as module

    resolve = module.resolve_indexed_comic_filename
    lock = module.lock_indexed_comic_publication

    async def resolve_stub(db, *, item_id, user_id):
        if type(db) is object:
            assert item_id == "comic-id" and user_id in {"u1", "u2"}
            return "comic.cbz"
        return await resolve(db, item_id=item_id, user_id=user_id)

    async def lock_stub(db, **kwargs):
        if type(db) is object:
            assert kwargs["item_id"] == "comic-id"
            assert kwargs["user_id"] in {"u1", "u2"}
            return
        await lock(db, **kwargs)

    monkeypatch.setattr(module, "resolve_indexed_comic_filename", resolve_stub)
    monkeypatch.setattr(module, "lock_indexed_comic_publication", lock_stub)


async def _seed_indexed_pdf(db_session, *, revision: str = PDF_REVISION_A):
    source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local Reading Library",
        detail_json={},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    item = SourceItem(
        source_db_id=source.id,
        item_id="pdf-id",
        title="PDF Book",
        item_type="book",
        checksum=revision,
        status="active",
        capabilities_json={"reading": "native"},
        detail_json={
            "source_format": "pdf",
            "local_book_id": "pdf-id",
            "filename": "sample.pdf",
            "index_status": "indexed",
            "indexed_pdf_item_id": "pdf-id",
            "indexed_pdf_revision": revision,
            "page_count": 2,
        },
        resources_json={},
    )
    db_session.add(item)
    await db_session.flush()
    unit = SourceItemUnit(
        source_item_id=item.id,
        source_id="pdf:pdf-id:0",
        source_type="pdf",
        unit_index=0,
        title="PDF Book",
        progress_unit="page",
        progress_total=2,
        content_profile="fixed_layout",
        capabilities_json={},
        detail_json={
            "filename": "sample.pdf",
            "page_count": 2,
            "document_revision": revision,
        },
        status="active",
        indexed_generation=1,
    )
    db_session.add(unit)
    db_session.add(LibraryEntry(user_id="u1", source_item_id=item.id))
    await db_session.commit()
    return item, unit


@pytest.mark.asyncio
async def test_content_ocr_service_default_provider_comes_from_factory_lazily(
    monkeypatch,
):
    from app.services.content.ocr import provider_factory

    calls = 0
    sentinel = FakeContentOcrProvider()

    def create_provider():
        nonlocal calls
        calls += 1
        return sentinel

    monkeypatch.setattr(
        provider_factory, "create_content_ocr_provider", create_provider
    )

    service = ContentOcrService(
        comic_provider_factory=_ComicProvider,
        cache_store=InMemoryContentOcrCacheStore(),
    )

    assert service._ocr_provider is None

    await service.get_status(
        source_id="comic:comic-id:0",
        target=ContentOcrTarget(kind="page", id="0"),
        user_id="u1",
        db=object(),
    )

    assert calls == 0

    await service.scan(
        source_id="comic:comic-id:0",
        target=ContentOcrTarget(kind="page", id="0"),
        trigger="manual_current_target",
        user_id="u1",
        db=object(),
    )

    assert calls == 1
    assert service._ocr_provider is sentinel


@pytest.mark.asyncio
async def test_content_ocr_status_returns_missing_after_comic_access_check():
    service = ContentOcrService(
        comic_provider_factory=_ComicProvider,
        ocr_provider=FakeContentOcrProvider(),
        cache_store=InMemoryContentOcrCacheStore(),
    )

    response = await service.get_status(
        source_id="comic:comic-id:0",
        target=ContentOcrTarget(kind="page", id="0"),
        user_id="u1",
        db=object(),
    )

    assert response.status == "missing"
    assert response.source_id == "comic:comic-id:0"
    assert response.target.kind == "page"
    assert response.target.index == 0


@pytest.mark.asyncio
async def test_content_ocr_rejects_non_canonical_or_unsupported_source_ids():
    service = ContentOcrService(
        comic_provider_factory=_ComicProvider,
        ocr_provider=FakeContentOcrProvider(),
        cache_store=InMemoryContentOcrCacheStore(),
    )

    with pytest.raises(ContentOcrBadRequest):
        await service.get_status(
            source_id="comic:comic-id:0:extra",
            target=ContentOcrTarget(kind="page", id="0"),
            user_id="u1",
            db=object(),
        )


@pytest.mark.asyncio
async def test_content_ocr_rejects_prefetch_trigger_in_v1():
    service = ContentOcrService(
        comic_provider_factory=_ComicProvider,
        ocr_provider=FakeContentOcrProvider(),
        cache_store=InMemoryContentOcrCacheStore(),
    )

    with pytest.raises(ContentOcrBadRequest):
        await service.scan(
            source_id="comic:comic-id:0",
            target=ContentOcrTarget(kind="page", id="0"),
            trigger="prefetch_adjacent",
            user_id="u1",
            db=object(),
        )

    with pytest.raises(ContentOcrBadRequest):
        await service.scan(
            source_id="comic:comic-id:0",
            target=ContentOcrTarget(kind="page", id="0"),
            trigger="on_overlay_enabled",
            user_id="u1",
            db=object(),
        )

    with pytest.raises(ContentOcrBadRequest):
        await service.get_status(
            source_id="epub:book:0",
            target=ContentOcrTarget(kind="page", id="0"),
            user_id="u1",
            db=object(),
        )


@pytest.mark.asyncio
async def test_content_ocr_scan_reads_pdf_current_page_and_returns_result():
    provider = _PdfProvider()
    service = ContentOcrService(
        comic_provider_factory=_ComicProvider,
        pdf_provider_factory=lambda: provider,
        ocr_provider=FakeContentOcrProvider(),
        cache_store=InMemoryContentOcrCacheStore(),
    )

    response = await service.scan(
        source_id="pdf:pdf-id:0",
        target=ContentOcrTarget(kind="page", id="0", index=0),
        trigger="manual_current_target",
        user_id="u1",
        db=object(),
    )

    assert response.status == "ready"
    assert response.result is not None
    assert response.result.source_type == "pdf"
    assert response.result.source_id == "pdf:pdf-id:0"
    assert response.result.source_context == {
        "source_type": "pdf",
        "source_id": "pdf:pdf-id:0",
        "anchor": {"kind": "page", "index": 0},
    }
    assert provider.reads == [("sample.pdf", "pages/0", "pdf-id", None)]


@pytest.mark.asyncio
async def test_content_ocr_rejects_missing_or_stale_pdf_revision_before_provider(
    db_session,
):
    await _seed_indexed_pdf(db_session)
    provider = _PdfProvider()
    service = ContentOcrService(
        pdf_provider_factory=lambda: provider,
        ocr_provider=FakeContentOcrProvider(),
        cache_store=InMemoryContentOcrCacheStore(),
    )

    with pytest.raises(ContentOcrRevisionRequired):
        await service.scan(
            source_id="pdf:pdf-id:0",
            target=ContentOcrTarget(kind="page", id="0", index=0),
            trigger="manual_current_target",
            user_id="u1",
            db=db_session,
        )
    with pytest.raises(ContentOcrRevisionChanged):
        await service.scan(
            source_id="pdf:pdf-id:0",
            target=ContentOcrTarget(kind="page", id="0", index=0),
            trigger="manual_current_target",
            user_id="u1",
            db=db_session,
            expected_document_revision=PDF_REVISION_B,
        )

    assert provider.reads == []


@pytest.mark.asyncio
async def test_content_ocr_pdf_results_are_isolated_by_document_revision(
    db_session,
):
    await _seed_indexed_pdf(db_session)
    provider = _PdfProvider()
    service = ContentOcrService(
        pdf_provider_factory=lambda: provider,
        ocr_provider=FakeContentOcrProvider(),
        cache_store=InMemoryContentOcrCacheStore(),
    )

    first = await service.scan(
        source_id="pdf:pdf-id:0",
        target=ContentOcrTarget(kind="page", id="0", index=0),
        trigger="manual_current_target",
        user_id="u1",
        db=db_session,
        expected_document_revision=PDF_REVISION_A,
    )
    assert first.result is not None
    assert first.result.document_revision == PDF_REVISION_A

    item = (
        await db_session.execute(
            select(SourceItem).where(SourceItem.item_id == "pdf-id")
        )
    ).scalar_one()
    item = await get_source_item_content(db_session, item.id)
    unit = (
        await db_session.execute(
            select(SourceItemUnit)
            .where(SourceItemUnit.source_id == "pdf:pdf-id:0")
            .options(source_unit_content_options())
        )
    ).scalar_one()
    item.checksum = PDF_REVISION_B
    item_detail = dict(item.detail_json or {})
    item_detail["indexed_pdf_revision"] = PDF_REVISION_B
    item.detail_json = item_detail
    unit_detail = dict(unit.detail_json or {})
    unit_detail["document_revision"] = PDF_REVISION_B
    unit.detail_json = unit_detail
    await db_session.commit()

    second = await service.scan(
        source_id="pdf:pdf-id:0",
        target=ContentOcrTarget(kind="page", id="0", index=0),
        trigger="manual_current_target",
        user_id="u1",
        db=db_session,
        expected_document_revision=PDF_REVISION_B,
    )

    assert second.result is not None
    assert second.result.document_revision == PDF_REVISION_B

    third = await service.scan(
        source_id="pdf:pdf-id:0",
        target=ContentOcrTarget(kind="page", id="0", index=0),
        trigger="manual_current_target",
        user_id="u1",
        db=db_session,
        force=True,
        expected_document_revision=PDF_REVISION_B,
    )
    assert third.result is not None
    assert third.result.document_revision == PDF_REVISION_B
    assert provider.reads == [
        ("sample.pdf", "pages/0", "pdf-id", PDF_REVISION_A),
        ("sample.pdf", "pages/0", "pdf-id", PDF_REVISION_B),
        ("sample.pdf", "pages/0", "pdf-id", PDF_REVISION_B),
    ]
    records = (
        (
            await db_session.execute(
                select(ContentOcrResultRecord).where(
                    ContentOcrResultRecord.source_id == "pdf:pdf-id:0"
                )
            )
        )
        .scalars()
        .all()
    )
    assert {record.document_revision for record in records} == {
        PDF_REVISION_A,
        PDF_REVISION_B,
    }


@pytest.mark.asyncio
async def test_pdf_ocr_revalidates_revision_after_provider_work_before_persisting(
    db_session,
    monkeypatch,
):
    await _seed_indexed_pdf(db_session)
    result_store = _MemoryResultStore()
    service = ContentOcrService(
        pdf_provider_factory=_PdfProvider,
        ocr_provider=FakeContentOcrProvider(),
        cache_store=InMemoryContentOcrCacheStore(),
        result_store=result_store,
    )

    async def _stale_revision(*_args, **_kwargs):
        raise ApplicationError(
            code="pdf.revision_changed",
            status_code=409,
            safe_message="The PDF changed and must be reloaded.",
            safe_params={"current_document_revision": PDF_REVISION_B},
        )

    monkeypatch.setattr(
        "app.services.content.ocr.content_ocr_service."
        "content_index_query_service.lock_indexed_pdf_revision",
        _stale_revision,
    )

    with pytest.raises(ContentOcrRevisionChanged) as exc_info:
        await service.scan(
            source_id="pdf:pdf-id:0",
            target=ContentOcrTarget(kind="page", id="0", index=0),
            trigger="manual_current_target",
            user_id="u1",
            db=db_session,
            expected_document_revision=PDF_REVISION_A,
        )

    assert exc_info.value.detail["current_document_revision"] == PDF_REVISION_B
    assert result_store.results == {}


@pytest.mark.asyncio
async def test_content_ocr_scan_reads_opaque_comic_page_and_returns_fake_result():
    provider = _ComicProvider()
    service = ContentOcrService(
        comic_provider_factory=lambda: provider,
        ocr_provider=FakeContentOcrProvider(),
        cache_store=InMemoryContentOcrCacheStore(),
    )

    response = await service.scan(
        source_id="comic:comic-id:0",
        target=ContentOcrTarget(kind="page", id="0"),
        trigger="manual_current_target",
        user_id="u1",
        db=object(),
    )

    assert response.status == "ready"
    assert response.result is not None
    assert response.result.schema_version == "content-ocr-v1"
    assert response.result.source_type == "comic"
    assert response.result.source_id == "comic:comic-id:0"
    assert response.result.target.index == 0
    assert response.result.regions[0].text == "Hello from OCR."
    assert provider.reads == [("comic.cbz", "pages/0", "comic-id")]


@pytest.mark.asyncio
async def test_content_ocr_scan_page_for_job_uses_batch_trigger_policy():
    provider = _ComicProvider()
    service = ContentOcrService(
        comic_provider_factory=lambda: provider,
        ocr_provider=FakeContentOcrProvider(),
        cache_store=InMemoryContentOcrCacheStore(),
    )

    response = await service.scan_page_for_job(
        source_id="comic:comic-id:0",
        page_index=0,
        user_id="u1",
        db=object(),
    )

    assert response.status == "ready"
    assert response.result is not None
    assert response.result.trigger_policy.default == "manual_item_batch"
    assert response.result.trigger_policy.allowed == ["manual_current_target"]
    assert response.result.trigger_policy.phase2_allowed == ["manual_item_batch"]
    assert provider.reads == [("comic.cbz", "pages/0", "comic-id")]


@pytest.mark.asyncio
async def test_content_ocr_scan_reuses_ready_cache_without_duplicate_provider_read():
    provider = _ComicProvider()
    service = ContentOcrService(
        comic_provider_factory=lambda: provider,
        ocr_provider=FakeContentOcrProvider(),
        cache_store=InMemoryContentOcrCacheStore(),
    )

    first = await service.scan(
        source_id="comic:comic-id:0",
        target=ContentOcrTarget(kind="page", id="0"),
        trigger="manual_current_target",
        user_id="u1",
        db=object(),
    )
    second = await service.scan(
        source_id="comic:comic-id:0",
        target=ContentOcrTarget(kind="page", id="0"),
        trigger="manual_current_target",
        user_id="u1",
        db=object(),
    )

    assert first.status == "ready"
    assert second.status == "ready"
    assert len(provider.reads) == 1


@pytest.mark.asyncio
async def test_content_ocr_memory_cache_is_isolated_by_user():
    provider = _ComicProvider()
    service = ContentOcrService(
        comic_provider_factory=lambda: provider,
        ocr_provider=FakeContentOcrProvider(),
        cache_store=InMemoryContentOcrCacheStore(),
    )

    first = await service.scan(
        source_id="comic:comic-id:0",
        target=ContentOcrTarget(kind="page", id="0"),
        trigger="manual_current_target",
        user_id="u1",
        db=object(),
    )
    second = await service.scan(
        source_id="comic:comic-id:0",
        target=ContentOcrTarget(kind="page", id="0"),
        trigger="manual_current_target",
        user_id="u2",
        db=object(),
    )

    assert first.status == "ready"
    assert second.status == "ready"
    assert len(provider.reads) == 2


@pytest.mark.asyncio
async def test_content_ocr_force_scan_bypasses_ready_cache_for_manual_rescan():
    provider = _ComicProvider()
    service = ContentOcrService(
        comic_provider_factory=lambda: provider,
        ocr_provider=FakeContentOcrProvider(),
        cache_store=InMemoryContentOcrCacheStore(),
    )

    await service.scan(
        source_id="comic:comic-id:0",
        target=ContentOcrTarget(kind="page", id="0"),
        trigger="manual_current_target",
        user_id="u1",
        db=object(),
    )
    response = await service.scan(
        source_id="comic:comic-id:0",
        target=ContentOcrTarget(kind="page", id="0"),
        trigger="manual_current_target",
        user_id="u1",
        db=object(),
        force=True,
    )

    assert response.status == "ready"
    assert len(provider.reads) == 2


@pytest.mark.asyncio
async def test_content_ocr_status_reads_durable_result_after_service_recreation():
    provider = _ComicProvider()
    result_store = _MemoryResultStore()
    first_service = ContentOcrService(
        comic_provider_factory=lambda: provider,
        ocr_provider=FakeContentOcrProvider(),
        cache_store=InMemoryContentOcrCacheStore(),
        result_store=result_store,
    )

    await first_service.scan(
        source_id="comic:comic-id:0",
        target=ContentOcrTarget(kind="page", id="0"),
        trigger="manual_current_target",
        user_id="u1",
        db=object(),
    )

    second_service = ContentOcrService(
        comic_provider_factory=lambda: provider,
        ocr_provider=FakeContentOcrProvider(),
        cache_store=InMemoryContentOcrCacheStore(),
        result_store=result_store,
    )
    response = await second_service.get_status(
        source_id="comic:comic-id:0",
        target=ContentOcrTarget(kind="page", id="0"),
        user_id="u1",
        db=object(),
    )

    assert response.status == "ready"
    assert response.result is not None
    assert response.result.regions[0].text == "Hello from OCR."


@pytest.mark.asyncio
async def test_content_ocr_scan_reuses_durable_result_without_duplicate_provider_read():
    provider = _ComicProvider()
    result_store = _MemoryResultStore()
    first_service = ContentOcrService(
        comic_provider_factory=lambda: provider,
        ocr_provider=FakeContentOcrProvider(),
        cache_store=InMemoryContentOcrCacheStore(),
        result_store=result_store,
    )
    second_service = ContentOcrService(
        comic_provider_factory=lambda: provider,
        ocr_provider=FakeContentOcrProvider(),
        cache_store=InMemoryContentOcrCacheStore(),
        result_store=result_store,
    )

    await first_service.scan(
        source_id="comic:comic-id:0",
        target=ContentOcrTarget(kind="page", id="0"),
        trigger="manual_current_target",
        user_id="u1",
        db=object(),
    )
    await second_service.scan(
        source_id="comic:comic-id:0",
        target=ContentOcrTarget(kind="page", id="0"),
        trigger="manual_current_target",
        user_id="u1",
        db=object(),
    )

    assert provider.reads == [("comic.cbz", "pages/0", "comic-id")]


@pytest.mark.asyncio
async def test_content_ocr_scan_reuses_durable_no_text_result():
    provider = _ComicProvider()
    result_store = _MemoryResultStore()
    first_service = ContentOcrService(
        comic_provider_factory=lambda: provider,
        ocr_provider=_NoTextOcrProvider(),
        cache_store=InMemoryContentOcrCacheStore(),
        result_store=result_store,
    )
    second_service = ContentOcrService(
        comic_provider_factory=lambda: provider,
        ocr_provider=FakeContentOcrProvider(),
        cache_store=InMemoryContentOcrCacheStore(),
        result_store=result_store,
    )

    first = await first_service.scan(
        source_id="comic:comic-id:0",
        target=ContentOcrTarget(kind="page", id="0"),
        trigger="manual_current_target",
        user_id="u1",
        db=object(),
    )
    second = await second_service.scan(
        source_id="comic:comic-id:0",
        target=ContentOcrTarget(kind="page", id="0"),
        trigger="manual_current_target",
        user_id="u1",
        db=object(),
    )

    assert first.status == "no_text"
    assert second.status == "no_text"
    assert second.result is not None
    assert second.result.status == "no_text"
    assert provider.reads == [("comic.cbz", "pages/0", "comic-id")]


@pytest.mark.asyncio
async def test_content_ocr_cache_preserves_no_text_status():
    provider = _ComicProvider()
    service = ContentOcrService(
        comic_provider_factory=lambda: provider,
        ocr_provider=_NoTextOcrProvider(),
        cache_store=InMemoryContentOcrCacheStore(),
    )

    first = await service.scan(
        source_id="comic:comic-id:0",
        target=ContentOcrTarget(kind="page", id="0"),
        trigger="manual_current_target",
        user_id="u1",
        db=object(),
    )
    second = await service.scan(
        source_id="comic:comic-id:0",
        target=ContentOcrTarget(kind="page", id="0"),
        trigger="manual_current_target",
        user_id="u1",
        db=object(),
    )

    assert first.status == "no_text"
    assert second.status == "no_text"
    assert second.result is not None
    assert second.result.status == "no_text"
    assert len(provider.reads) == 1


@pytest.mark.asyncio
async def test_content_ocr_requires_indexed_comic_when_database_is_available():
    class _Provider(_ComicProvider):
        def resolve_item_reference(self, item_reference: str) -> str | None:
            raise AssertionError("OCR access must not scan provider fallback with DB")

    service = ContentOcrService(
        comic_provider_factory=_Provider,
        ocr_provider=FakeContentOcrProvider(),
        cache_store=InMemoryContentOcrCacheStore(),
    )

    with pytest.raises(ContentOcrNotFound):
        await service.get_status(
            source_id="comic:comic-id:0",
            target=ContentOcrTarget(kind="page", id="0"),
            user_id="u1",
            db=_DbWithNoIndexedComic(),
        )


@pytest.mark.asyncio
async def test_content_ocr_scan_surfaces_provider_unavailable():
    from app.services.content.ocr.providers import DisabledContentOcrProvider

    service = ContentOcrService(
        comic_provider_factory=_ComicProvider,
        ocr_provider=DisabledContentOcrProvider(),
        cache_store=InMemoryContentOcrCacheStore(),
    )

    with pytest.raises(ContentOcrUnavailable, match="disabled"):
        await service.scan(
            source_id="comic:comic-id:0",
            target=ContentOcrTarget(kind="page", id="0"),
            trigger="manual_current_target",
            user_id="u1",
            db=object(),
        )


@pytest.mark.asyncio
async def test_content_ocr_scan_rejects_work_beyond_bounded_admission():
    class _BlockingOcrProvider(_NoTextOcrProvider):
        def __init__(self):
            self.started = asyncio.Event()
            self.release = asyncio.Event()

        async def scan_image(self, *_args, **_kwargs):
            self.started.set()
            await self.release.wait()
            return await super().scan_image(*_args, **_kwargs)

    ocr_provider = _BlockingOcrProvider()
    service = ContentOcrService(
        comic_provider_factory=_ComicProvider,
        ocr_provider=ocr_provider,
        cache_store=InMemoryContentOcrCacheStore(),
        result_store=_MemoryResultStore(),
        scan_limiter=BoundedJobLimiter(max_concurrent=1, max_queued=0),
        scan_queue_timeout_seconds=0.1,
    )
    resolved = ResolvedContentOcrTarget(
        source_type="comic",
        source_id="comic:comic-id:0",
        item_id="comic-id",
        filename="comic.cbz",
        provider_item_id="comic-id",
        page_index=0,
        target=ContentOcrTarget(kind="page", id="0", index=0),
    )
    trigger_policy = ContentOcrTriggerPolicy(
        default="manual_current_target",
        allowed=["manual_current_target"],
        phase2_allowed=["manual_item_batch"],
    )

    first = asyncio.create_task(
        service._scan_resolved_target(
            resolved,
            user_id="u1",
            db=object(),
            trigger_policy=trigger_policy,
            force=True,
        )
    )
    await asyncio.wait_for(ocr_provider.started.wait(), timeout=1)

    with pytest.raises(ContentOcrOverloaded) as exc:
        await service._scan_resolved_target(
            resolved,
            user_id="u2",
            db=object(),
            trigger_policy=trigger_policy,
            force=True,
        )

    assert exc.value.detail["code"] == "content_ocr_overloaded"
    ocr_provider.release.set()
    assert (await first).status == "no_text"


@pytest.mark.asyncio
async def test_comic_job_retries_16_but_preserves_previous_result_on_failure():
    old_engine = "paddleocr-vl-1.6:official-api:paddle-vl-parser:v2"
    new_engine = "paddleocr-vl-1.8:official-api:paddle-vl-parser:v2"

    class Provider:
        paddle_vl_provider = "official_api"
        engine = old_engine
        calls = 0

        async def scan_image(self, *args, **kwargs):
            self.calls += 1
            if self.engine is None:
                raise ContentOcrUnavailable("job failed")
            from app.services.content.ocr.providers import ContentOcrProviderResult

            return ContentOcrProviderResult(
                image_width=100,
                image_height=100,
                regions=[],
                engine_signature=self.engine,
            )

    provider = Provider()
    service = ContentOcrService(
        comic_provider_factory=_ComicProvider,
        ocr_provider=provider,
        cache_store=InMemoryContentOcrCacheStore(),
        result_store=_MemoryResultStore(),
    )
    page = dict(source_id="comic:comic-id:0", user_id="u1", db=object())
    await service.scan_page_for_job(**page, page_index=0)
    provider.engine = None
    with pytest.raises(ContentOcrUnavailable, match="job failed"):
        await service.scan_page_for_job(**page, page_index=0)
    status = await service.get_status(
        **page, target=ContentOcrTarget(kind="page", id="0", index=0)
    )
    assert status.result.engine_signature == old_engine

    provider.engine = new_engine
    for force in (False, False, True):
        result = await service.scan_page_for_job(**page, page_index=0, force=force)
        assert result.result.engine_signature == new_engine
    assert provider.calls == 4  # Baseline, failure, retry and explicit rescan.


@pytest.mark.asyncio
@pytest.mark.parametrize("durable", [False, True])
@pytest.mark.parametrize(
    "old_engine",
    [
        "paddleocr-vl-1.6:official-api",
        "paddleocr-vl-1.6:local:cpu",
        "paddleocr-vl-1.6:local:gpu:paddle-vl-parser:v1",
        "paddleocr-vl-1.6:local:cpu:paddle-vl-parser:v2",
        "paddleocr-vl-1.8:official-api:paddle-vl-parser:v2",
    ],
)
async def test_explicit_scan_replaces_legacy_paddle_cache_but_preserves_saved_evidence(
    db_session,
    tmp_path,
    durable,
    old_engine,
):
    from io import BytesIO
    from PIL import Image
    from app.core.datetime_utils import utc_now
    from app.models.content.content_schemas import ContentOcrResult
    from app.services.content.ocr.paddle_vl_local import PaddleOcrVlLocalProvider
    from app.services.content.ocr.paddle_vl_normalizer import (
        normalize_paddle_vl_payload,
    )
    from app.services.content.ocr.result_store import ContentOcrResultStore

    await _seed_indexed_pdf(db_session)
    image_stream = BytesIO()
    Image.new("RGB", (20, 20), "white").save(image_stream, format="PNG")
    table = "<table style='margin:auto'><tr><td>A calm garden.</td></tr><tr><td>Keep &amp; learn.</td></tr></table>"
    historical_projection = normalize_paddle_vl_payload(
        [
            {
                "parsing_res_list": [
                    {
                        # Historical fixture deliberately represents the old saved verbatim HTML.
                        "block_label": "text",
                        "block_content": table,
                        "block_bbox": [1, 2, 11, 12],
                        "block_id": 7,
                        "block_order": 3,
                    }
                ]
            }
        ],
        image_width=20,
        image_height=20,
        provider="historical",
        engine_signature=old_engine,
    )
    target = ContentOcrTarget(kind="page", id="0", index=0, label="Page 1")
    historical = ContentOcrResult(
        source_type="pdf",
        source_id="pdf:pdf-id:0",
        document_revision=PDF_REVISION_A,
        target=target,
        image_width=20,
        image_height=20,
        engine_signature=old_engine,
        normalization_signature="content-ocr-normalizer:v1",
        generated_at=utc_now(),
        regions=historical_projection.regions,
    )
    original_payload = historical.model_dump(mode="json")
    result_store = ContentOcrResultStore()
    if durable:
        await result_store.save(db_session, user_id="u1", result=historical)
    cache = InMemoryContentOcrCacheStore()
    await cache.set(
        cache.build_key(
            user_id="u1",
            source_id=historical.source_id,
            document_revision=PDF_REVISION_A,
            target_kind="page",
            target_id="0",
        ),
        historical,
    )

    class PdfProvider(_PdfProvider):
        def get_page_image(self, *args, **kwargs):
            super().get_page_image(*args, **kwargs)
            return image_stream.getvalue(), "image/png"

    class Pipeline:
        def predict(self, **kwargs):
            return [
                {
                    "parsing_res_list": [
                        {
                            "block_label": "table",
                            "block_content": table,
                            "block_bbox": [1, 2, 11, 12],
                            "block_id": 7,
                            "block_order": 3,
                        }
                    ]
                }
            ]

    provider = PdfProvider()
    local = PaddleOcrVlLocalProvider(
        runtime=SimpleNamespace(has_gpu=lambda: False, set_device=lambda device: None),
        pipeline_factory=Pipeline,
        temp_dir=tmp_path,
    )
    service = ContentOcrService(
        pdf_provider_factory=lambda: provider,
        ocr_provider=local,
        cache_store=cache,
        result_store=result_store,
    )
    status = await service.get_status(
        source_id=historical.source_id,
        target=target,
        user_id="u1",
        db=db_session,
        expected_document_revision=PDF_REVISION_A,
    )
    assert status.result.model_dump(mode="json") == original_payload
    assert provider.reads == []  # Merely reading historical evidence does not rescan.
    scanned = await service.scan(
        source_id=historical.source_id,
        target=target,
        user_id="u1",
        db=db_session,
        trigger="manual_current_target",
        expected_document_revision=PDF_REVISION_A,
    )
    assert (
        scanned.result.engine_signature
        == "paddleocr-vl-1.8:local:cpu:paddle-vl-parser:v2"
    )
    assert scanned.result.regions[0].text == "A calm garden.\nKeep & learn."
    assert scanned.result.regions[0].id == "r7"
    assert scanned.result.regions[0].bbox == historical.regions[0].bbox
    assert scanned.result.regions[0].reading_order == 3
    # A version-admitted result is reusable both hot and after service recreation.
    for reader in (
        service,
        ContentOcrService(
            pdf_provider_factory=lambda: provider,
            ocr_provider=local,
            cache_store=InMemoryContentOcrCacheStore(),
            result_store=result_store,
        ),
    ):
        reused = await reader.scan(
            source_id=historical.source_id,
            target=target,
            user_id="u1",
            db=db_session,
            trigger="manual_current_target",
            expected_document_revision=PDF_REVISION_A,
        )
        assert reused.result.engine_signature == scanned.result.engine_signature
        assert reused.result.regions[0].text == scanned.result.regions[0].text
    assert len(provider.reads) == 1
    records = (
        (
            await db_session.execute(
                select(ContentOcrResultRecord).where(
                    ContentOcrResultRecord.source_id == historical.source_id,
                )
            )
        )
        .scalars()
        .all()
    )
    assert len(records) == (2 if durable else 1)
    if durable:
        saved_old = next(
            record for record in records if record.engine_signature == old_engine
        )
        assert saved_old.result_json == original_payload
    assert not list(tmp_path.iterdir())
