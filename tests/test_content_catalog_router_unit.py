from datetime import datetime
import json
from types import SimpleNamespace
from typing import Any, cast

import pytest
from fastapi import FastAPI, HTTPException
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select
from app.api.routers.content_interfaces import content_catalog as router
from app.models.orm import (
    ContentSource,
    ContentProgress,
    LibraryEntry,
    SourceItem,
    SourceItemUnit,
)
from app.services.content.core.content_payloads import source_unit_content_options
from app.services.content_providers.comic import provider as comic_provider
from app.services.core.source_id import build_epub_source_id
from tests.helpers.session_factories import borrowed_session_factory


class _ExecResult:
    def __init__(self, rows):
        self._rows = rows

    def fetchall(self):
        return list(self._rows)

    def scalars(self):
        return self

    def all(self):
        return list(self._rows)


class _FakeDB:
    def __init__(self, results):
        self._results = list(results)

    async def execute(self, _stmt):
        return self._results.pop(0)


def _boom(*_args, **_kwargs):
    raise AssertionError("provider scan must not run in indexed catalog path")


def _patch_epub_provider(monkeypatch, provider_cls):
    import app.services.content_providers.epub_provider as epub_provider_module

    monkeypatch.setattr(epub_provider_module, "EpubProvider", provider_cls)


@pytest.fixture(autouse=True)
def _stub_instance_book_materialization(monkeypatch):
    import app.services.content.subscription.source_subscription_service as service

    async def _materialize(_db, item, **_kwargs):
        detail = json.loads(item.detail)
        return str(
            detail.get("epub_filename") or detail.get("filename") or item.item_id
        )

    monkeypatch.setattr(
        service, "materialize_local_book_epub_in_sessions", _materialize
    )


async def _seed_indexed_epub(db_session, *, user_id="u1", include_unit=True):
    source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local Books",
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    item = SourceItem(
        source_db_id=source.id,
        item_id="book-1.epub",
        title="Book One",
        item_type="book",
        status="active",
        cover_url="/cover.jpg",
        detail_json={
            "filename": "book-1.epub",
            "indexed_epub_book_id": "stable-book",
            "local_book_id": "stable-book",
            "source_format": "epub",
        },
    )
    db_session.add(item)
    await db_session.flush()
    db_session.add(LibraryEntry(user_id=user_id, source_item_id=item.id))
    if include_unit:
        db_session.add(
            SourceItemUnit(
                source_item_id=item.id,
                source_id="epub:stable-book:0",
                source_type="epub",
                unit_index=0,
                title="Unit A",
                preview="Preview",
                progress_unit="sentence",
                progress_total=5,
                content_profile="prose",
                capabilities_json={"supports_sentence_study": True},
                detail_json={"filename": "book-1.epub", "sentence_count": 5},
                status="active",
                indexed_generation=1,
            )
        )
    await db_session.flush()
    return item


async def _seed_indexed_epub_with_item_id(
    db_session,
    *,
    item_id: str,
    stable_book_id: str,
    user_id: str = "u1",
):
    source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local Books",
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    item = SourceItem(
        source_db_id=source.id,
        item_id=item_id,
        title="Slash Book",
        item_type="book",
        status="active",
        detail_json={
            "filename": item_id,
            "indexed_epub_book_id": stable_book_id,
            "local_book_id": stable_book_id,
            "source_format": "epub",
        },
    )
    db_session.add(item)
    await db_session.flush()
    db_session.add(LibraryEntry(user_id=user_id, source_item_id=item.id))
    db_session.add(
        SourceItemUnit(
            source_item_id=item.id,
            source_id=f"epub:{stable_book_id}:0",
            source_type="epub",
            unit_index=0,
            title="Slash Unit",
            preview="Preview",
            progress_unit="sentence",
            progress_total=5,
            content_profile="prose",
            capabilities_json={"supports_sentence_study": True},
            detail_json={"filename": item_id, "sentence_count": 5},
            status="active",
            indexed_generation=1,
        )
    )
    await db_session.flush()
    return item


async def _request_catalog_router(db_session, *, user_id: str, path: str, params=None):
    app = FastAPI()
    app.include_router(router.router)

    async def override_get_db():
        yield db_session

    async def override_get_current_user_id():
        return user_id

    app.dependency_overrides[router.get_db] = override_get_db
    app.dependency_overrides[router.get_async_session_factory] = lambda: (
        borrowed_session_factory(db_session)
    )
    app.dependency_overrides[router.get_current_user_id] = override_get_current_user_id

    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        return await client.get(path, params=params)


async def _seed_indexed_comic(db_session):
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
        item_id="comic-id",
        title="Comic",
        item_type="comic_book",
        status="active",
        cover_url="/thumb.jpg",
        detail_json={
            "filename": "comic.cbz",
            "page_count": 4,
            "cover_asset_path": "pages/0",
            "metadata": {},
        },
    )
    db_session.add(item)
    await db_session.flush()
    db_session.add(LibraryEntry(user_id="u1", source_item_id=item.id))
    db_session.add(
        SourceItemUnit(
            source_item_id=item.id,
            source_id="comic:comic-id:0",
            source_type="comic",
            unit_index=0,
            title="Comic",
            progress_unit="page",
            progress_total=4,
            content_profile="image_pages",
            capabilities_json={},
            detail_json={"filename": "comic.cbz", "page_count": 4},
            status="active",
            indexed_generation=1,
        )
    )
    await db_session.flush()
    return item


async def _seed_indexed_pdf(db_session):
    source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local Reading Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    item = SourceItem(
        source_db_id=source.id,
        item_id="pdf-item",
        title="PDF Book",
        item_type="book",
        status="active",
        cover_url="/thumb.jpg",
        detail_json={
            "filename": "sample.pdf",
            "local_book_id": "pdf-item",
            "source_format": "pdf",
            "indexed_pdf_item_id": "pdf-item",
            "index_status": "indexed",
            "page_count": 12,
        },
    )
    db_session.add(item)
    await db_session.flush()
    db_session.add(LibraryEntry(user_id="u1", source_item_id=item.id))
    db_session.add(
        SourceItemUnit(
            source_item_id=item.id,
            source_id="pdf:pdf-item:0",
            source_type="pdf",
            unit_index=0,
            title="PDF Book",
            preview="12 pages",
            progress_unit="page",
            progress_total=12,
            content_profile="fixed_layout",
            capabilities_json={"supports_sentence_study": False},
            detail_json={"filename": "sample.pdf", "page_count": 12},
            status="active",
            indexed_generation=1,
        )
    )
    await db_session.flush()
    return item


@pytest.mark.asyncio
async def test_epub_catalog_and_units_read_index_without_provider_scan(
    db_session, monkeypatch
):
    await _seed_indexed_epub(db_session, user_id="u1")

    class _ProviderBoom:
        def __init__(self):
            pass

        list_books = _boom
        get_articles = _boom
        resolve_filename = _boom

    _patch_epub_provider(monkeypatch, _ProviderBoom)

    catalog = await router.get_content_catalog("epub", "u1", db_session)
    units = await router.get_content_units("epub", "book-1.epub", "u1", db_session)

    assert catalog["items"][0]["id"] == "book-1.epub"
    assert catalog["items"][0]["title"] == "Book One"
    assert catalog["items"][0]["source_format"] == "epub"
    assert units["title"] == "Book One"
    assert units["units"][0]["source_id"] == "epub:stable-book:0"


@pytest.mark.asyncio
async def test_epub_catalog_prefers_local_book_thumbnail_url(db_session, monkeypatch):
    item = await _seed_indexed_epub(db_session, user_id="u_thumb")
    item.cover_url = (
        "/api/content/asset?source_id=local-book:local-book-thumb:0&path=cover"
    )
    item.detail_json = {
        **item.detail_json,
        "local_book_id": "local-book-thumb",
        "cover": {
            "thumbnail_asset_key": "local-book/local-book-thumb/v1-thumb.webp",
            "version": "v1",
        },
    }
    await db_session.flush()

    class _ProviderBoom:
        def __init__(self):
            pass

        list_books = _boom
        get_articles = _boom
        resolve_filename = _boom

    _patch_epub_provider(monkeypatch, _ProviderBoom)

    catalog = await router.get_content_catalog("epub", "u_thumb", db_session)

    item_payload = catalog["items"][0]
    assert item_payload["cover_url"].endswith("&path=cover")
    assert item_payload["thumbnail_url"] == (
        "/api/content/asset?source_id=local-book:local-book-thumb:0"
        "&path=cover-thumb&v=v1"
    )


@pytest.mark.asyncio
async def test_epub_catalog_thumbnail_url_is_null_without_thumbnail_metadata(
    db_session, monkeypatch
):
    item = await _seed_indexed_epub(db_session, user_id="u_no_thumb")
    item.cover_url = (
        "/api/content/asset?source_id=local-book:local-book-no-thumb:0&path=cover"
    )
    item.detail_json = {
        **item.detail_json,
        "local_book_id": "local-book-no-thumb",
    }
    await db_session.flush()

    class _ProviderBoom:
        def __init__(self):
            pass

        list_books = _boom
        get_articles = _boom
        resolve_filename = _boom

    _patch_epub_provider(monkeypatch, _ProviderBoom)

    catalog = await router.get_content_catalog("epub", "u_no_thumb", db_session)

    item_payload = catalog["items"][0]
    assert item_payload["cover_url"].endswith("&path=cover")
    assert item_payload["thumbnail_url"] is None


@pytest.mark.asyncio
async def test_epub_catalog_omits_inline_cover_url_without_thumbnail_metadata(
    db_session, monkeypatch
):
    item = await _seed_indexed_epub(db_session, user_id="u_inline_cover")
    item.cover_url = "data:image/jpeg;base64,abc"
    item.detail_json = {**item.detail_json}
    await db_session.flush()

    class _ProviderBoom:
        def __init__(self):
            pass

        list_books = _boom
        get_articles = _boom
        resolve_filename = _boom

    _patch_epub_provider(monkeypatch, _ProviderBoom)

    catalog = await router.get_content_catalog("epub", "u_inline_cover", db_session)

    item_payload = catalog["items"][0]
    assert item_payload["cover_url"] is None
    assert item_payload["thumbnail_url"] is None


@pytest.mark.asyncio
async def test_indexed_epub_units_with_status_includes_saved_reading_progress(
    db_session, monkeypatch
):
    await _seed_indexed_epub(db_session, user_id="u_indexed_status")
    db_session.add(
        ContentProgress(
            user_id="u_indexed_status",
            source_type="epub",
            source_id="epub:stable-book:0",
            anchor_kind="sentence",
            anchor_index=4,
            updated_at=datetime(2026, 1, 5, 9, 0, 0),
        )
    )
    await db_session.flush()

    class _ProviderBoom:
        def __init__(self):
            pass

        list_books = _boom
        get_articles = _boom
        resolve_filename = _boom

    _patch_epub_provider(monkeypatch, _ProviderBoom)

    payload = await router.get_content_units_with_status(
        "epub",
        "book-1.epub",
        "u_indexed_status",
        db_session,
    )

    unit = payload["units"][0]
    assert unit["status"] == "completed"
    assert unit["content_progress"] == {
        "anchor": {"kind": "sentence", "index": 4},
        "current_index": 5,
        "total": 5,
        "updated_at": "2026-01-05T09:00:00+00:00",
    }


@pytest.mark.asyncio
async def test_indexed_single_page_epub_unit_is_completed_at_page_zero(
    db_session, monkeypatch
):
    item = await _seed_indexed_epub(
        db_session,
        user_id="u_indexed_single_page",
        include_unit=False,
    )
    db_session.add(
        SourceItemUnit(
            source_item_id=item.id,
            source_id="epub:stable-book:0",
            source_type="epub",
            unit_index=0,
            title="Single Page Unit",
            preview="One page",
            progress_unit="page",
            progress_total=1,
            content_profile="fixed_layout",
            capabilities_json={"supports_sentence_study": False},
            detail_json={"filename": "book-1.epub", "page_count": 1},
            status="active",
            indexed_generation=1,
        )
    )
    db_session.add(
        ContentProgress(
            user_id="u_indexed_single_page",
            source_type="epub",
            source_id="epub:stable-book:0",
            anchor_kind="page",
            anchor_index=0,
            updated_at=datetime(2026, 1, 5, 10, 0, 0),
        )
    )
    await db_session.flush()

    class _ProviderBoom:
        def __init__(self):
            pass

        list_books = _boom
        get_articles = _boom
        resolve_filename = _boom

    _patch_epub_provider(monkeypatch, _ProviderBoom)

    payload = await router.get_content_units_with_status(
        "epub",
        "book-1.epub",
        "u_indexed_single_page",
        db_session,
    )

    unit = payload["units"][0]
    assert unit["progress_unit"] == "page"
    assert unit["status"] == "completed"
    assert unit["content_progress"] == {
        "anchor": {"kind": "page", "index": 0},
        "current_index": 1,
        "total": 1,
        "updated_at": "2026-01-05T10:00:00+00:00",
    }


@pytest.mark.asyncio
async def test_units_query_endpoint_supports_slash_item_ids_with_status(db_session):
    user_id = "u_slash_query"
    item_id = "01_economist/te_2026.02.28/TheEconomist.2026.02.28.epub"
    await _seed_indexed_epub_with_item_id(
        db_session,
        item_id=item_id,
        stable_book_id="stable-slash-book",
        user_id=user_id,
    )
    db_session.add(
        ContentProgress(
            user_id=user_id,
            source_type="epub",
            source_id="epub:stable-slash-book:0",
            anchor_kind="sentence",
            anchor_index=1,
            updated_at=datetime(2026, 2, 28, 9, 0, 0),
        )
    )
    await db_session.flush()

    response = await _request_catalog_router(
        db_session,
        user_id=user_id,
        path="/api/content/units/epub",
        params={"item_id": item_id, "include_status": "true"},
    )

    assert response.status_code == 200, response.text
    payload = response.json()
    assert payload["title"] == "Slash Book"
    unit = payload["units"][0]
    assert unit["source_id"] == "epub:stable-slash-book:0"
    assert unit["status"] == "in_progress"
    assert unit["content_progress"]["current_index"] == 2


@pytest.mark.asyncio
async def test_units_query_endpoint_paginates_lightweight_reading_payload(db_session):
    user_id = "u_reading_page"
    item = await _seed_indexed_epub(db_session, user_id=user_id)
    db_session.add_all(
        [
            SourceItemUnit(
                source_item_id=item.id,
                source_id="epub:stable-book:1",
                source_type="epub",
                unit_index=1,
                title="Unit B",
                preview="Preview B",
                progress_unit="sentence",
                progress_total=6,
                content_profile="prose",
                capabilities_json={"supports_sentence_study": True},
                detail_json={
                    "filename": "book-1.epub",
                    "sentence_count": 6,
                    "epub_parse_report": {"large": "x" * 4096},
                    "topics": ["retired-topic"],
                    "difficulty_hint": "retired hint",
                },
                status="active",
                indexed_generation=1,
            ),
            SourceItemUnit(
                source_item_id=item.id,
                source_id="epub:stable-book:2",
                source_type="epub",
                unit_index=2,
                title="Unit C",
                preview="Preview C",
                progress_unit="sentence",
                progress_total=7,
                content_profile="prose",
                capabilities_json={"supports_sentence_study": True},
                detail_json={"filename": "book-1.epub", "sentence_count": 7},
                status="active",
                indexed_generation=1,
            ),
        ]
    )
    db_session.add(
        ContentProgress(
            user_id=user_id,
            source_type="epub",
            source_id="epub:stable-book:1",
            anchor_kind="sentence",
            anchor_index=1,
            updated_at=datetime(2026, 3, 1, 9, 0, 0),
        )
    )
    await db_session.flush()

    response = await _request_catalog_router(
        db_session,
        user_id=user_id,
        path="/api/content/units/epub",
        params={
            "item_id": "book-1.epub",
            "include_status": "true",
            "mode": "reading",
            "limit": "2",
            "offset": "1",
        },
    )

    assert response.status_code == 200, response.text
    payload = response.json()
    assert payload["total_units"] == 3
    assert payload["offset"] == 1
    assert payload["limit"] == 2
    assert payload["has_more"] is False
    assert [unit["title"] for unit in payload["units"]] == ["Unit B", "Unit C"]
    assert payload["units"][0]["status"] == "in_progress"
    assert "epub_parse_report" not in payload["units"][0]
    assert "topics" not in payload["units"][0]
    assert "difficulty_hint" not in payload["units"][0]


@pytest.mark.asyncio
async def test_comic_catalog_and_units_read_index_without_provider_scan(
    db_session, monkeypatch
):
    await _seed_indexed_comic(db_session)

    class _ProviderBoom:
        list_books = _boom
        resolve_item_reference = _boom
        get_units = _boom

    monkeypatch.setattr(comic_provider, "ComicProvider", _ProviderBoom)

    catalog = await router.get_content_catalog("comic", "u1", db_session)
    units = await router.get_content_units("comic", "comic-id", "u1", db_session)

    assert catalog["items"][0]["id"] == "comic-id"
    assert catalog["items"][0]["source_id"] == "comic:comic-id:0"
    assert units["units"][0]["progress_unit"] == "page"


@pytest.mark.asyncio
async def test_pdf_catalog_and_units_read_index_without_provider_scan(db_session):
    await _seed_indexed_pdf(db_session)

    catalog = await router.get_content_catalog("pdf", "u1", db_session)
    units = await router.get_content_units("pdf", "pdf-item", "u1", db_session)

    assert catalog["source_type"] == "pdf"
    assert catalog["items"][0]["id"] == "pdf-item"
    assert catalog["items"][0]["source_format"] == "pdf"
    assert catalog["items"][0]["page_count"] == 12
    assert units["source_type"] == "pdf"
    assert units["units"][0]["source_id"] == "pdf:pdf-item:0"
    assert units["units"][0]["progress_unit"] == "page"
    assert units["units"][0]["capabilities"]["supports_sentence_study"] is False


@pytest.mark.asyncio
async def test_get_content_catalog_and_units_endpoints(db_session):
    await _seed_indexed_epub(db_session, user_id="u1")

    catalog = await router.get_content_catalog("epub", "u1", db_session)
    assert catalog["items"][0]["id"] == "book-1.epub"

    units = await router.get_content_units("epub", "book-1.epub", "u1", db_session)
    assert units["title"] == "Book One"
    assert units["units"][0]["source_id"] == "epub:stable-book:0"
    assert units["toc"] == []


@pytest.mark.asyncio
async def test_indexed_epub_unit_payload_exposes_logical_unit_metadata(db_session):
    item = await _seed_indexed_epub(db_session, user_id="u_unit_metadata")
    unit_result = await db_session.execute(
        SourceItemUnit.__table__.select().where(
            SourceItemUnit.source_item_id == item.id
        )
    )
    unit_id = unit_result.first().id
    unit = await db_session.get(SourceItemUnit, unit_id)
    unit.detail_json = {
        "filename": "book-1.epub",
        "article_index": 0,
        "sentence_count": 5,
        "unit_model_version": 2,
        "href": "index_split_000.html#filepos100",
        "document_path": "index_split_000.html",
        "spine_index": 1,
        "physical_article_index": 1,
        "toc_href": "index_split_000.html#filepos100",
        "start_fragment": "filepos100",
        "end_fragment": "filepos200",
        "split_strategy": "toc_fragment",
        "physical_sentence_start": 0,
        "physical_sentence_end": 5,
        "physical_sentence_count": 12,
        "logical_sentence_start": 0,
        "logical_sentence_end": 5,
    }
    await db_session.flush()

    units = await router.get_content_units(
        "epub", "book-1.epub", "u_unit_metadata", db_session
    )

    payload = units["units"][0]
    assert payload["unit_model_version"] == 2
    assert payload["href"] == "index_split_000.html#filepos100"
    assert payload["document_path"] == "index_split_000.html"
    assert payload["spine_index"] == 1
    assert payload["physical_article_index"] == 1
    assert payload["toc_href"] == "index_split_000.html#filepos100"
    assert payload["start_fragment"] == "filepos100"
    assert payload["end_fragment"] == "filepos200"
    assert payload["split_strategy"] == "toc_fragment"
    assert payload["physical_sentence_start"] == 0
    assert payload["physical_sentence_end"] == 5

    with pytest.raises(HTTPException) as exc:
        await router.get_content_catalog("podcast", "u1", db_session)
    assert exc.value.status_code == 400


@pytest.mark.asyncio
async def test_get_content_catalog_and_units_supports_comic(db_session):
    await _seed_indexed_comic(db_session)

    catalog = await router.get_content_catalog("comic", "u1", db_session)
    assert catalog["items"][0]["id"] == "comic-id"
    assert catalog["items"][0]["source_id"] == "comic:comic-id:0"
    assert catalog["items"][0]["card_state"] == "new"
    assert catalog["items"][0]["progress"] is None

    units = await router.get_content_units("comic", "comic-id", "u1", db_session)
    assert units["units"][0]["source_id"] == "comic:comic-id:0"


@pytest.mark.asyncio
async def test_get_comic_catalog_includes_progress_and_missing_file_history(db_session):
    updated_at = datetime(2026, 5, 5, 9, 30)
    revision = "sha256:" + "a" * 64
    comic = await _seed_indexed_comic(db_session)
    # Available cards admit progress only for the current item/unit revision.
    comic.detail_json = {**comic.detail_json, "document_revision": revision}
    unit = (
        await db_session.scalars(
            select(SourceItemUnit)
            .where(SourceItemUnit.source_item_id == comic.id)
            .options(source_unit_content_options())
        )
    ).one()
    unit.detail_json = {**unit.detail_json, "document_revision": revision}
    # A missing file retains indexed identity and membership, not just history.
    missing_item = SourceItem(
        source_db_id=comic.source_db_id,
        item_id="missing-id",
        title="Missing comic",
        item_type="comic_book",
        status="inactive",
    )
    db_session.add(missing_item)
    await db_session.flush()
    db_session.add_all(
        [
            LibraryEntry(user_id="u1", source_item_id=missing_item.id),
            SourceItemUnit(
                source_item_id=missing_item.id,
                source_id="comic:missing-id:0",
                source_type="comic",
                unit_index=0,
                title="Missing comic",
                progress_unit="page",
                status="inactive",
            ),
            ContentProgress(
                user_id="u1",
                source_type="comic",
                source_id="comic:comic-id:0",
                document_revision=revision,
                anchor_kind="page",
                anchor_index=1,
                is_completed=False,
                updated_at=updated_at,
            ),
            ContentProgress(
                user_id="u1",
                source_type="comic",
                source_id="comic:missing-id:0",
                anchor_kind="page",
                anchor_index=2,
                is_completed=False,
                updated_at=updated_at,
            ),
        ]
    )
    await db_session.flush()

    catalog = await router.get_content_catalog("comic", "u1", db_session)

    assert catalog["items"][0]["card_state"] == "continue"
    assert catalog["items"][0]["native_progress_label"] == "Page 2/4"
    missing = catalog["items"][1]
    assert missing["id"] == "missing-id"
    assert missing["card_state"] == "unreadable"
    assert missing["metadata"]["problem_reason"] == "missing_file"
    assert missing["progress"]["anchor"] == {"kind": "page", "index": 2}


@pytest.mark.asyncio
async def test_get_content_units_requires_access(db_session):
    with pytest.raises(HTTPException) as exc:
        await router.get_content_units("epub", "book-1", "u1", db_session)
    assert exc.value.status_code == 404


@pytest.mark.asyncio
async def test_get_content_units_with_status_requires_access(db_session):
    with pytest.raises(HTTPException) as exc:
        await router.get_content_units_with_status("epub", "book-1", "u1", db_session)
    assert exc.value.status_code == 404


@pytest.mark.asyncio
async def test_get_content_units_does_not_blocking_refresh_when_units_missing(
    db_session, monkeypatch
):
    await _seed_indexed_epub(
        db_session,
        user_id="u_no_units_refresh",
        include_unit=False,
    )

    async def _refresh_content_index(*_args, **_kwargs):
        raise AssertionError("unit reads must not run a blocking full index scan")

    import app.services.content.index.content_index_service as content_index_service

    monkeypatch.setattr(
        content_index_service.ContentIndexService,
        "refresh",
        _refresh_content_index,
    )

    with pytest.raises(HTTPException) as exc:
        await router.get_content_units(
            "epub",
            "book-1.epub",
            "u_no_units_refresh",
            db_session,
        )

    assert exc.value.status_code == 404
    assert exc.value.detail == "Indexed content units not ready"


@pytest.mark.asyncio
async def test_get_content_units_with_status_normalizes_legacy_articles_when_index_still_missing(
    db_session, monkeypatch
):
    await _seed_indexed_epub(
        db_session,
        user_id="u_fallback",
        include_unit=False,
    )
    fallback_calls = []

    async def _refresh_content_index(*, scope: str, wait: bool, reason: str):
        return {"status": "completed", "stats": {"indexed_units": 0}}

    async def _legacy_articles_with_status(*, filename: str, user_id: str, db):
        fallback_calls.append({"filename": filename, "user_id": user_id, "db": db})
        return {
            "filename": filename,
            "total_articles": 1,
            "articles": [
                {
                    "source_id": "epub:stable-book:0",
                    "title": "Legacy Unit A",
                    "index": 0,
                    "sentence_count": 5,
                    "status": "not_started",
                }
            ],
        }

    import app.services.content.index.content_index_service as content_index_service

    monkeypatch.setattr(
        content_index_service.ContentIndexService,
        "refresh",
        _refresh_content_index,
    )
    monkeypatch.setattr(
        router.content_catalog_service,
        "list_epub_articles_with_status",
        _legacy_articles_with_status,
    )

    payload = await router.get_content_units_with_status(
        "epub",
        "book-1.epub",
        "u_fallback",
        db_session,
        session_factory=borrowed_session_factory(db_session),
    )

    assert payload["units"][0]["title"] == "Legacy Unit A"
    assert payload["total_units"] == 1
    assert fallback_calls == [
        {"filename": "book-1.epub", "user_id": "u_fallback", "db": db_session}
    ]


@pytest.mark.asyncio
async def test_get_content_units_with_status_falls_back_without_blocking_full_index(
    db_session, monkeypatch
):
    await _seed_indexed_epub(
        db_session,
        user_id="u_no_blocking_refresh",
        include_unit=False,
    )
    fallback_calls = []

    async def _refresh_content_index(*_args, **_kwargs):
        raise AssertionError("with-status must not run a blocking full index scan")

    async def _legacy_articles_with_status(*, filename: str, user_id: str, db):
        fallback_calls.append({"filename": filename, "user_id": user_id, "db": db})
        return {
            "filename": filename,
            "total_articles": 1,
            "articles": [
                {
                    "source_id": "epub:stable-book:0",
                    "title": "Legacy Unit A",
                    "index": 0,
                    "sentence_count": 5,
                    "status": "not_started",
                }
            ],
        }

    import app.services.content.index.content_index_service as content_index_service

    monkeypatch.setattr(
        content_index_service.ContentIndexService,
        "refresh",
        _refresh_content_index,
    )
    monkeypatch.setattr(
        router.content_catalog_service,
        "list_epub_articles_with_status",
        _legacy_articles_with_status,
    )

    payload = await router.get_content_units_with_status(
        "epub",
        "book-1.epub",
        "u_no_blocking_refresh",
        db_session,
        session_factory=borrowed_session_factory(db_session),
    )

    assert payload["articles"][0]["title"] == "Legacy Unit A"
    assert fallback_calls == [
        {
            "filename": "book-1.epub",
            "user_id": "u_no_blocking_refresh",
            "db": db_session,
        }
    ]


@pytest.mark.asyncio
async def test_get_content_units_with_status_resolves_local_book_before_legacy_fallback(
    db_session, monkeypatch
):
    source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local Reading",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    item = SourceItem(
        source_db_id=source.id,
        item_id="local-book-7455be1153417bc4",
        title="Dragon Ball Complete Edition",
        item_type="book",
        status="active",
        detail_json={
            "local_book_id": "local-book-7455be1153417bc4",
            "source_path": "unused.epub",
            "source_format": "epub",
        },
        capabilities_json={},
        resources_json={},
    )
    db_session.add(item)
    await db_session.flush()
    fallback_calls = []

    async def _refresh_content_index(*, scope: str, wait: bool, reason: str):
        return {"status": "completed", "stats": {"indexed_units": 0}}

    db_session.add(LibraryEntry(user_id="u_local_fallback", source_item_id=item.id))
    await db_session.flush()

    async def _materialize_local_book_epub(db, materialized_item, **_kwargs):
        assert callable(db)
        assert materialized_item.item_id == "local-book-7455be1153417bc4"
        return "local-cache/dragon-ball-7455be1153417bc4.epub"

    async def _legacy_articles_with_status(*, filename: str, user_id: str, db):
        fallback_calls.append({"filename": filename, "user_id": user_id, "db": db})
        return {
            "filename": filename,
            "total_articles": 1,
            "articles": [
                {
                    "source_id": "epub:dragon-ball:0",
                    "title": "Legacy Unit A",
                    "index": 0,
                    "sentence_count": 5,
                    "status": "not_started",
                }
            ],
        }

    import app.services.content.index.content_index_service as content_index_service
    import app.services.content.subscription.source_subscription_service as source_subscription_service

    monkeypatch.setattr(
        content_index_service.ContentIndexService,
        "refresh",
        _refresh_content_index,
    )
    monkeypatch.setattr(
        source_subscription_service,
        "materialize_local_book_epub_in_sessions",
        _materialize_local_book_epub,
    )
    monkeypatch.setattr(
        router.content_catalog_service,
        "list_epub_articles_with_status",
        _legacy_articles_with_status,
    )

    payload = await router.get_content_units_with_status(
        "epub",
        "local-book-7455be1153417bc4",
        "u_local_fallback",
        db_session,
        session_factory=borrowed_session_factory(db_session),
    )

    assert payload["articles"][0]["title"] == "Legacy Unit A"
    assert fallback_calls == [
        {
            "filename": "local-cache/dragon-ball-7455be1153417bc4.epub",
            "user_id": "u_local_fallback",
            "db": db_session,
        }
    ]


@pytest.mark.asyncio
async def test_get_content_units_with_status_reading_mode_falls_back_for_too_large_local_book(
    db_session, monkeypatch
):
    source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local Reading",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    item = SourceItem(
        source_db_id=source.id,
        item_id="huge-book",
        title="Huge Book",
        item_type="book",
        status="active",
        detail_json={
            "local_book_id": "huge-book",
            "source_path": "unused.epub",
            "source_format": "epub",
            "epub_filename": "local-cache/huge-book.epub",
            "index_status": "too_many_units",
        },
        capabilities_json={},
        resources_json={},
    )
    db_session.add(item)
    await db_session.flush()
    fallback_calls = []

    db_session.add(LibraryEntry(user_id="u_huge", source_item_id=item.id))
    await db_session.flush()

    async def _materialize_local_book_epub(db, materialized_item, **_kwargs):
        assert callable(db)
        assert materialized_item.item_id == "huge-book"
        return "local-cache/huge-book.epub"

    async def _legacy_articles_with_status(*, filename: str, user_id: str, db):
        fallback_calls.append({"filename": filename, "user_id": user_id, "db": db})
        return {
            "filename": filename,
            "total_articles": 1,
            "articles": [
                {
                    "source_id": "epub:huge-book:0",
                    "title": "Huge Chapter",
                    "index": 0,
                    "sentence_count": 5,
                    "status": "not_started",
                }
            ],
        }

    import app.services.content.subscription.source_subscription_service as source_subscription_service

    monkeypatch.setattr(
        source_subscription_service,
        "materialize_local_book_epub_in_sessions",
        _materialize_local_book_epub,
    )
    monkeypatch.setattr(
        router.content_catalog_service,
        "list_epub_articles_with_status",
        _legacy_articles_with_status,
    )

    with pytest.raises(HTTPException) as blocked:
        await router.get_content_units_query(
            "epub",
            "huge-book",
            True,
            None,
            "u_huge",
            db_session,
            session_factory=borrowed_session_factory(db_session),
        )
    assert blocked.value.status_code == 404
    assert fallback_calls == []

    payload = await router.get_content_units_query(
        "epub",
        "huge-book",
        True,
        "reading",
        "u_huge",
        db_session,
        session_factory=borrowed_session_factory(db_session),
    )

    assert payload["units"][0]["title"] == "Huge Chapter"
    assert payload["articles"][0]["title"] == "Huge Chapter"
    assert fallback_calls == [
        {
            "filename": "local-cache/huge-book.epub",
            "user_id": "u_huge",
            "db": db_session,
        }
    ]

    with pytest.raises(HTTPException) as blocked_after_cache:
        await router.get_content_units_query(
            "epub",
            "huge-book",
            True,
            None,
            "u_huge",
            db_session,
            session_factory=borrowed_session_factory(db_session),
        )
    assert blocked_after_cache.value.status_code == 404


@pytest.mark.asyncio
async def test_units_query_endpoint_paginates_lightweight_legacy_reading_fallback(
    db_session, monkeypatch
):
    source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local Reading",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    item = SourceItem(
        source_db_id=source.id,
        item_id="huge-book-page",
        title="Huge Book Page",
        item_type="book",
        status="active",
        detail_json={
            "local_book_id": "huge-book-page",
            "source_path": "unused.epub",
            "source_format": "epub",
            "epub_filename": "local-cache/huge-book-page.epub",
            "index_status": "too_many_units",
        },
        capabilities_json={},
        resources_json={},
    )
    db_session.add(item)
    await db_session.flush()

    db_session.add(LibraryEntry(user_id="u_huge_page", source_item_id=item.id))
    await db_session.flush()

    async def _materialize_local_book_epub(db, materialized_item, **_kwargs):
        assert callable(db)
        assert materialized_item.item_id == "huge-book-page"
        return "local-cache/huge-book-page.epub"

    async def _legacy_articles_with_status(*, filename: str, user_id: str, db):
        return {
            "filename": filename,
            "total_articles": 2,
            "articles": [
                {
                    "source_id": "epub:huge-book-page:0",
                    "title": "Huge Chapter One",
                    "index": 0,
                    "sentence_count": 5,
                    "status": "not_started",
                    "epub_parse_report": {"large": "x" * 4096},
                },
                {
                    "source_id": "epub:huge-book-page:1",
                    "title": "Huge Chapter Two",
                    "index": 1,
                    "sentence_count": 6,
                    "status": "not_started",
                    "epub_parse_report": {"large": "y" * 4096},
                },
            ],
        }

    import app.services.content.subscription.source_subscription_service as source_subscription_service

    monkeypatch.setattr(
        source_subscription_service,
        "materialize_local_book_epub_in_sessions",
        _materialize_local_book_epub,
    )
    monkeypatch.setattr(
        router.content_catalog_service,
        "list_epub_articles_with_status",
        _legacy_articles_with_status,
    )

    response = await _request_catalog_router(
        db_session,
        user_id="u_huge_page",
        path="/api/content/units/epub",
        params={
            "item_id": "huge-book-page",
            "include_status": "true",
            "mode": "reading",
            "limit": "1",
            "offset": "1",
        },
    )

    assert response.status_code == 200, response.text
    payload = response.json()
    assert payload["total_units"] == 2
    assert payload["offset"] == 1
    assert payload["limit"] == 1
    assert payload["has_more"] is False
    assert [unit["title"] for unit in payload["units"]] == ["Huge Chapter Two"]
    assert "epub_parse_report" not in payload["units"][0]


@pytest.mark.asyncio
async def test_get_content_units_with_status_reports_failed_local_book_conversion(
    db_session, monkeypatch
):
    source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local Reading",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    db_session.add(
        SourceItem(
            source_db_id=source.id,
            item_id="local-book-drm",
            title="DRM Book",
            item_type="book",
            status="active",
            detail_json={
                "local_book_id": "local-book-drm",
                "source_path": "unused.azw3",
                "source_format": "azw3",
                "index_status": "failed",
                "index_error": "ebook-convert failed: DRMError",
            },
            capabilities_json={},
            resources_json={},
        )
    )
    await db_session.flush()

    async def _refresh_content_index(*_args, **_kwargs):
        raise AssertionError("with-status must not run a blocking full index scan")

    item = await db_session.scalar(
        select(SourceItem).where(SourceItem.item_id == "local-book-drm")
    )
    db_session.add(LibraryEntry(user_id="u_local_failed", source_item_id=item.id))
    await db_session.flush()

    async def _legacy_articles_with_status(*_args, **_kwargs):
        raise AssertionError("failed local conversion should not call EPUB parser")

    import app.services.content.index.content_index_service as content_index_service

    monkeypatch.setattr(
        content_index_service.ContentIndexService,
        "refresh",
        _refresh_content_index,
    )
    monkeypatch.setattr(
        router.content_catalog_service,
        "list_epub_articles_with_status",
        _legacy_articles_with_status,
    )

    with pytest.raises(HTTPException) as exc:
        await router.get_content_units_with_status(
            "epub",
            "local-book-drm",
            "u_local_failed",
            db_session,
        )

    assert exc.value.status_code == 422
    assert exc.value.code == "content.local.book.conversion.failed"
    assert exc.value.safe_message == "The local book could not be converted."
    assert exc.value.safe_params == {"item_id": "local-book-drm"}
    assert exc.value.diagnostic_fields == {
        "item_id": "local-book-drm",
        "index_error": "ebook-convert failed: DRMError",
    }
    assert "DRMError" not in exc.value.safe_message


def test_list_epub_books_success_and_error(monkeypatch):
    class _ProviderOK:
        def list_books(self):
            return [{"id": "a"}]

    class _ProviderErr:
        def __init__(self):
            raise RuntimeError("boom")

    _patch_epub_provider(monkeypatch, _ProviderOK)
    assert router.list_epub_books() == {"books": [{"id": "a", "thumbnail_url": None}]}

    _patch_epub_provider(monkeypatch, _ProviderErr)
    with pytest.raises(HTTPException) as exc:
        router.list_epub_books()
    assert exc.value.status_code == 500


def test_list_epub_books_allows_managed_local_cache_without_download(monkeypatch):
    class _ProviderOK:
        def list_books(self):
            return [
                {"id": "local", "filename": "local-cache/local-book.epub"},
                {"id": "remote", "filename": "remote-book.epub"},
            ]

    _patch_epub_provider(monkeypatch, _ProviderOK)

    payload = router.list_epub_books(allowed_filenames=set())

    assert [book["filename"] for book in payload["books"]] == [
        "local-cache/local-book.epub"
    ]


def test_list_epub_articles_filters_and_fallbacks(monkeypatch):
    class _Provider:
        def list_books(self):
            return [{"id": "book-id", "filename": "book.epub"}]

        def get_book_id(self, _filename):
            return "book-id"

        def get_articles(self, _filename):
            return [
                {"is_toc": True, "full_text": "skip"},
                {"title": "Too Short", "full_text": "x"},
                {
                    "title": "Image Page",
                    "full_text": "Panel",
                    "raw_images": [{"path": "images/panel.jpg"}],
                },
                {
                    "title": "Fixed Page",
                    "full_text": "One panel.",
                    "content_profile": "fixed_layout",
                    "progress_unit": "region",
                },
                {"title": "Good", "full_text": "Sentence one. Sentence two."},
                {"title": "No Split", "full_text": "y" * 210},
            ]

        def get_block_sentence_count(self, article):
            if article.get("title") == "Too Short":
                return 2
            if article.get("title") == "Image Page":
                return 0
            if article.get("title") == "Fixed Page":
                return 1
            if article.get("title") == "No Split":
                return 3
            return 4

        def split_sentences(self, full_text):
            if full_text.startswith("Sentence"):
                return ["Sentence one"]
            return []

        def get_toc(self, _filename):
            return [{"id": "toc-good", "title": "Good", "children": []}]

    _patch_epub_provider(monkeypatch, _Provider)

    data = router.list_epub_articles()
    assert data["filename"] == "book-id"
    assert data["toc"] == [{"id": "toc-good", "title": "Good", "children": []}]
    assert data["total_articles"] == 4
    image_page = next(a for a in data["articles"] if a["title"] == "Image Page")
    assert image_page["sentence_count"] == 0
    assert image_page["content_profile"] == "image_pages"
    assert image_page["progress_unit"] == "page"
    assert image_page["capabilities"]["supports_sentence_study"] is False
    fixed_page = next(a for a in data["articles"] if a["title"] == "Fixed Page")
    assert fixed_page["sentence_count"] == 1
    assert fixed_page["content_profile"] == "fixed_layout"
    assert fixed_page["progress_unit"] == "page"
    assert fixed_page["capabilities"]["supports_sentence_study"] is False
    assert data["articles"][2]["preview"] == "Sentence one"
    assert data["articles"][3]["preview"].endswith("...")


def test_list_epub_articles_empty_and_error_paths(monkeypatch):
    class _ProviderNoBooks:
        def list_books(self):
            return []

    class _ProviderNotFound:
        def list_books(self):
            return [{"id": "x", "filename": "x.epub"}]

        def get_book_id(self, _filename):
            return "x"

        def get_articles(self, _filename):
            return []

    class _ProviderErr:
        def list_books(self):
            raise RuntimeError("failed")

    _patch_epub_provider(monkeypatch, _ProviderNoBooks)
    empty = router.list_epub_articles()
    assert empty["total_articles"] == 0

    _patch_epub_provider(monkeypatch, _ProviderNotFound)
    with pytest.raises(HTTPException) as exc:
        router.list_epub_articles("x")
    assert exc.value.status_code == 404

    _patch_epub_provider(monkeypatch, _ProviderErr)
    with pytest.raises(HTTPException) as exc2:
        router.list_epub_articles("x")
    assert exc2.value.status_code == 500


@pytest.mark.asyncio
async def test_list_epub_articles_with_status_success(monkeypatch):
    class _Provider:
        def list_books(self):
            return [{"id": "book-1", "filename": "book-1.epub"}]

        def get_book_id(self, _filename):
            return "book-1"

        def get_articles(self, _filename):
            return [
                {"title": "A", "full_text": "A"},
                {"title": "B", "full_text": "B"},
                {"title": "C", "full_text": "C"},
                {"title": "D", "full_text": "D"},
                {
                    "title": "E",
                    "full_text": "E",
                    "content_profile": "fixed_layout",
                    "progress_unit": "region",
                },
            ]

        def get_block_sentence_count(self, article):
            return {"A": 2, "B": 5, "C": 4, "D": 6, "E": 1}[article["title"]]

        def split_sentences(self, full_text):
            return [f"{full_text} preview"]

        def get_toc(self, _filename):
            return [{"id": "toc-b", "title": "B", "children": []}]

    _patch_epub_provider(monkeypatch, _Provider)

    study_rows = [
        SimpleNamespace(
            source_id=build_epub_source_id("book-1", 1),
            studied_count=2,
            clear_count=1,
            unclear_count=1,
            max_index=2,
            last_studied_at=datetime(2026, 1, 2, 9, 0, 0),
        ),
        SimpleNamespace(
            source_id=build_epub_source_id("book-1", 3),
            studied_count=6,
            clear_count=6,
            unclear_count=0,
            max_index=6,
            last_studied_at=datetime(2026, 1, 3, 9, 0, 0),
        ),
    ]
    progress_rows = [
        SimpleNamespace(
            source_id=build_epub_source_id("book-1", 2),
            anchor_kind="sentence",
            anchor_index=3,
            last_activity_at=datetime(2026, 1, 4, 9, 0, 0),
        ),
        SimpleNamespace(
            source_id=build_epub_source_id("book-1", 3),
            anchor_kind="sentence",
            anchor_index=1,
            last_activity_at=datetime(2026, 1, 5, 9, 0, 0),
        ),
    ]

    db = cast(
        Any,
        _FakeDB(
            [
                _ExecResult(study_rows),
                _ExecResult(progress_rows),
            ]
        ),
    )
    result = await router.list_epub_articles_with_status("book-1", "u1", db)

    assert result["total_articles"] == 4
    assert result["toc"] == [{"id": "toc-b", "title": "B", "children": []}]
    statuses = {a["title"]: a["status"] for a in result["articles"]}
    assert statuses["B"] == "not_started"
    assert statuses["C"] == "completed"
    assert statuses["D"] == "in_progress"
    assert statuses["E"] == "not_started"

    b = next(a for a in result["articles"] if a["title"] == "B")
    assert "topics" not in b
    assert "difficulty_hint" not in b
    assert "reading_sessions" not in b

    c = next(a for a in result["articles"] if a["title"] == "C")
    assert c["content_progress"] == {
        "anchor": {"kind": "sentence", "index": 3},
        "current_index": 4,
        "total": 4,
        "updated_at": "2026-01-04T09:00:00",
    }
    d = next(a for a in result["articles"] if a["title"] == "D")
    assert d["content_progress"]["current_index"] == 2
    assert d["content_progress"]["total"] == 6
    assert d["study_progress"]["current_index"] == 7

    e = next(a for a in result["articles"] if a["title"] == "E")
    assert e["content_profile"] == "fixed_layout"
    assert e["progress_unit"] == "page"
    assert e["content_progress"]["current_index"] == 0
    assert e["content_progress"]["updated_at"] is None
    assert e["capabilities"]["supports_sentence_study"] is False


@pytest.mark.asyncio
async def test_list_epub_articles_with_status_uses_cached_preview_sentence(monkeypatch):
    class _Provider:
        def get_book_id(self, _filename):
            return "book-1"

        def get_articles(self, _filename):
            return [
                {
                    "title": "Big Chapter",
                    "full_text": "A long chapter. " * 5000,
                    "preview_sentence": "A long chapter.",
                }
            ]

        def get_block_sentence_count(self, _article):
            return 3

        def split_sentences(self, _full_text):
            raise AssertionError("full chapter text should not be split for preview")

        def get_toc(self, _filename):
            return []

    _patch_epub_provider(monkeypatch, _Provider)

    db = cast(Any, _FakeDB([_ExecResult([]), _ExecResult([])]))
    result = await router.list_epub_articles_with_status("book-1", "u1", db)

    assert result["total_articles"] == 1
    assert result["articles"][0]["preview"] == "A long chapter."


@pytest.mark.asyncio
async def test_list_epub_articles_with_status_empty_404_and_500(monkeypatch):
    class _ProviderNoBooks:
        def list_books(self):
            return []

    _patch_epub_provider(monkeypatch, _ProviderNoBooks)
    empty = await router.list_epub_articles_with_status(
        None, "u1", cast(Any, _FakeDB([]))
    )
    assert empty["total_articles"] == 0

    class _ProviderNotFound:
        def list_books(self):
            return [{"id": "x", "filename": "x.epub"}]

        def get_book_id(self, _filename):
            return "x"

        def get_articles(self, _filename):
            return []

    _patch_epub_provider(monkeypatch, _ProviderNotFound)
    with pytest.raises(HTTPException) as exc:
        await router.list_epub_articles_with_status("x", "u1", cast(Any, _FakeDB([])))
    assert exc.value.status_code == 404

    class _ProviderError:
        def list_books(self):
            return [{"id": "x", "filename": "x.epub"}]

        def get_book_id(self, _filename):
            return "x"

        def get_articles(self, _filename):
            return [{"title": "A", "full_text": "A"}]

        def get_block_sentence_count(self, _article):
            return 3

        def split_sentences(self, _full_text):
            return ["A"]

    _patch_epub_provider(monkeypatch, _ProviderError)

    class _ExplodingDB:
        async def execute(self, _stmt):
            raise RuntimeError("db boom")

    with pytest.raises(HTTPException) as exc2:
        await router.list_epub_articles_with_status(
            "x", "u1", cast(Any, _ExplodingDB())
        )
    assert exc2.value.status_code == 500


@pytest.mark.asyncio
async def test_get_article_status_success_and_errors(monkeypatch):
    class _Provider:
        def get_articles(self, _filename):
            return [
                {"title": "A", "full_text": "A"},
                {"title": "B", "full_text": "B"},
                {
                    "title": "C",
                    "full_text": "C",
                    "content_profile": "fixed_layout",
                    "progress_unit": "region",
                },
                {"is_toc": True, "full_text": "skip"},
            ]

        def get_block_sentence_count(self, article):
            if article.get("title") == "C":
                return 1
            return 4 if article.get("title") == "A" else 5

    _patch_epub_provider(monkeypatch, _Provider)

    study_rows = [
        SimpleNamespace(
            source_id="epub:book.epub:0",
            studied_count=4,
            clear_count=3,
            unclear_count=1,
            max_index=4,
            last_studied_at=datetime(2026, 1, 6, 11, 0, 0),
        ),
        SimpleNamespace(
            source_id="epub:book.epub:1",
            studied_count=1,
            clear_count=1,
            unclear_count=0,
            max_index=0,
            last_studied_at=datetime(2026, 1, 6, 12, 0, 0),
        ),
    ]
    progress_rows = [
        SimpleNamespace(
            source_id="epub:book.epub:0",
            anchor_kind="sentence",
            anchor_index=3,
            updated_at=datetime(2026, 1, 7, 10, 0, 0),
        ),
        SimpleNamespace(
            source_id="epub:book.epub:1",
            anchor_kind="sentence",
            anchor_index=0,
            updated_at=datetime(2026, 1, 7, 11, 0, 0),
        ),
    ]
    review_rows = [
        SimpleNamespace(
            source_id="epub:book.epub:0",
            highlighted_items=[],
            enrollment_reasons=["legacy"],
        )
    ]

    db = cast(
        Any,
        _FakeDB(
            [
                _ExecResult(study_rows),
                _ExecResult(progress_rows),
                _ExecResult(review_rows),
                _ExecResult([]),
            ]
        ),
    )

    result = await router.get_article_status("book.epub", "u1", db)
    assert len(result["articles"]) == 3
    a = next(x for x in result["articles"] if x["title"] == "A")
    b = next(x for x in result["articles"] if x["title"] == "B")
    c = next(x for x in result["articles"] if x["title"] == "C")
    assert a["status"] == "completed"
    assert a["has_review_items"] is True
    assert b["status"] == "in_progress"
    assert b["has_review_items"] is False
    assert c["status"] == "not_started"
    assert c["content_profile"] == "fixed_layout"
    assert c["progress_unit"] == "page"
    assert c["capabilities"]["supports_sentence_study"] is False

    class _ProviderNotFound:
        def get_articles(self, _filename):
            return []

    _patch_epub_provider(monkeypatch, _ProviderNotFound)
    with pytest.raises(HTTPException) as exc:
        await router.get_article_status("book.epub", "u1", cast(Any, _FakeDB([])))
    assert exc.value.status_code == 404

    class _ProviderErr:
        def get_articles(self, _filename):
            raise RuntimeError("provider boom")

    _patch_epub_provider(monkeypatch, _ProviderErr)
    with pytest.raises(HTTPException) as exc2:
        await router.get_article_status("book.epub", "u1", cast(Any, _FakeDB([])))
    assert exc2.value.status_code == 500


@pytest.mark.asyncio
async def test_epub_catalog_and_units_require_independent_private_entries(
    db_session,
):
    item = await _seed_indexed_epub(db_session, user_id="owner-user")
    item.detail_json = {**item.detail_json, "owner_user_id": "owner-user"}
    await db_session.flush()

    owner_catalog = await router.get_content_catalog("epub", "owner-user", db_session)
    other_catalog = await router.get_content_catalog("epub", "other-user", db_session)
    owner_units = await router.get_content_units(
        "epub", "book-1.epub", "owner-user", db_session
    )
    assert other_catalog["items"] == []
    with pytest.raises(HTTPException) as denied:
        await router.get_content_units("epub", "book-1.epub", "other-user", db_session)
    assert denied.value.status_code == 404
    db_session.add(LibraryEntry(user_id="other-user", source_item_id=item.id))
    await db_session.flush()
    other_units = await router.get_content_units(
        "epub", "book-1.epub", "other-user", db_session
    )
    assert owner_catalog["items"][0]["id"] == item.item_id
    assert owner_units == other_units
    assert owner_units["units"][0]["source_id"] == "epub:stable-book:0"

    status_response = await _request_catalog_router(
        db_session,
        user_id="owner-user",
        path="/api/content/units/epub",
        params={"item_id": "book-1.epub", "include_status": "true"},
    )
    assert status_response.status_code == 200
    assert status_response.headers["cache-control"] == "private, no-store"

    from app.services.content.core.library_entries import remove_library_entry

    await remove_library_entry(db_session, user_id="owner-user", item_id=item.id)
    assert (await router.get_content_catalog("epub", "owner-user", db_session))[
        "items"
    ] == []
    assert (await router.get_content_catalog("epub", "other-user", db_session))[
        "items"
    ] == owner_catalog["items"]
    withdrawn_response = await _request_catalog_router(
        db_session,
        user_id="owner-user",
        path="/api/content/units/epub",
        params={"item_id": "book-1.epub", "include_status": "true"},
    )
    assert withdrawn_response.status_code == 404


@pytest.mark.asyncio
async def test_plain_text_catalog_and_units_remain_owner_private(db_session):
    source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local Books",
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    item = SourceItem(
        source_db_id=source.id,
        item_id="private-notes",
        title="Private Notes",
        item_type="book",
        status="active",
        detail_json={
            "filename": "private-notes.txt",
            "owner_user_id": "owner-user",
            "source_format": "plain_text",
        },
    )
    db_session.add(item)
    await db_session.flush()
    db_session.add(
        SourceItemUnit(
            source_item_id=item.id,
            source_id="plain_text:private-notes:0",
            source_type="plain_text",
            unit_index=0,
            title="Private Notes",
            progress_unit="sentence",
            progress_total=1,
            status="active",
            indexed_generation=1,
        )
    )
    await db_session.flush()

    owner_catalog = await router.get_content_catalog(
        "plain_text", "owner-user", db_session
    )
    other_catalog = await router.get_content_catalog(
        "plain_text", "other-user", db_session
    )

    assert [entry["id"] for entry in owner_catalog["items"]] == ["private-notes"]
    assert other_catalog["items"] == []
    with pytest.raises(HTTPException) as exc:
        await router.get_content_units(
            "plain_text", "private-notes", "other-user", db_session
        )
    assert exc.value.status_code == 404
