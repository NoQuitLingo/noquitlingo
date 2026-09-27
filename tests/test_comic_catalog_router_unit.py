import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select

from app.models.content.library_entry_orm import LibraryEntry
from app.models.orm import SourceItem

from app.api.routers.content_interfaces import content_bundle, content_catalog
from app.models.content.content_schemas import SourceType
from app.services.content.comic.comic_content_indexer import (
    index_comic_content,
    scan_comic_content,
)
from app.services.content_providers.comic.manifest_cache import comic_manifest_cache
from app.services.content_providers.comic.provider import ComicProvider
from tests.helpers.comic_fixtures import write_comic_zip_fixture
from tests.helpers.epub_fixtures import (
    EpubDocument,
    EpubFixtureSpec,
    EpubResource,
    write_epub_fixture,
)


def _write_image_page_epub_fixture(path):
    return write_epub_fixture(
        path,
        EpubFixtureSpec(
            title="Image Page EPUB",
            documents=[
                EpubDocument(
                    "page1",
                    "Text/page1.xhtml",
                    "Page One",
                    '<img src="../Images/page1.jpg" alt="Page one"/>',
                ),
                EpubDocument(
                    "page2",
                    "Text/page2.xhtml",
                    "Page Two",
                    '<img src="../Images/page2.jpg" alt="Page two"/>',
                ),
            ],
            resources=[
                EpubResource(
                    "page1-img", "Images/page1.jpg", b"epub-page-one", "image/jpeg"
                ),
                EpubResource(
                    "page2-img", "Images/page2.jpg", b"epub-page-two", "image/jpeg"
                ),
            ],
            spine_ids=["page1", "page2"],
        ),
    )


async def _request_content_api(db_session, *, path: str, params: dict | None = None):
    app = FastAPI()
    app.include_router(content_catalog.router)
    app.include_router(content_bundle.router)

    async def override_get_db():
        yield db_session

    async def override_get_current_user_id():
        return "u1"

    app.dependency_overrides[content_catalog.get_db] = override_get_db
    app.dependency_overrides[content_bundle.get_db] = override_get_db
    app.dependency_overrides[content_catalog.get_current_user_id] = (
        override_get_current_user_id
    )
    app.dependency_overrides[content_bundle.get_current_user_id] = (
        override_get_current_user_id
    )
    app.dependency_overrides[
        content_bundle.get_current_user_id_with_access_or_refresh
    ] = override_get_current_user_id

    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
    ) as client:
        return await client.get(path, params=params)


def _patch_comic_provider(monkeypatch, comic_dir):
    provider = ComicProvider(main_dir=comic_dir, local_dir=comic_dir)

    import app.services.content.comic.comic_content_indexer as comic_indexer

    monkeypatch.setattr(comic_indexer, "ComicProvider", lambda: provider)
    monkeypatch.setattr(content_bundle, "ComicProvider", lambda: provider)
    monkeypatch.setitem(
        content_bundle.content_service._providers, SourceType.COMIC, provider
    )
    return provider


@pytest.mark.asyncio
async def test_comic_content_endpoints_serve_indexed_cbz_and_epub_files(
    db_session,
    monkeypatch,
    tmp_path,
):
    comic_manifest_cache.clear()
    comic_dir = tmp_path / "comics"
    write_comic_zip_fixture(comic_dir / "sample.cbz", {"001.jpg": b"cbz-page-one"})
    _write_image_page_epub_fixture(comic_dir / "image-pages.epub")
    _patch_comic_provider(monkeypatch, comic_dir)

    stats = await index_comic_content(
        db_session, generation=100, books=await scan_comic_content()
    )
    for item_id in await db_session.scalars(select(SourceItem.id)):
        db_session.add(LibraryEntry(user_id="u1", source_item_id=item_id))
    await db_session.commit()

    catalog_response = await _request_content_api(
        db_session,
        path="/api/content/catalog/comic",
    )
    assert catalog_response.status_code == 200, catalog_response.text
    catalog = catalog_response.json()
    by_format = {item["format"]: item for item in catalog["items"]}
    assert stats["indexed_items"] == 2
    assert {"cbz", "epub"}.issubset(by_format)
    epub_item = by_format["epub"]
    assert epub_item["source_id"] == f"comic:{epub_item['id']}:0"

    bundle_response = await _request_content_api(
        db_session,
        path="/api/content/bundle",
        params={"source_id": epub_item["source_id"]},
    )
    assert bundle_response.status_code == 200, bundle_response.text
    bundle = bundle_response.json()
    assert bundle["id"] == epub_item["source_id"]
    assert bundle["metadata"]["page_refs"][0]["asset_path"] == "pages/0"
    assert [block["image_path"] for block in bundle["blocks"]] == ["pages/0", "pages/1"]

    asset_response = await _request_content_api(
        db_session,
        path="/api/content/asset",
        params={
            "source_id": epub_item["source_id"],
            "path": "pages/0",
            "document_revision": bundle["metadata"]["document_revision"],
        },
    )
    assert asset_response.status_code == 200, asset_response.text
    assert asset_response.content == b"epub-page-one"
    assert asset_response.headers["content-type"] == "image/jpeg"
    rejected = await _request_content_api(
        db_session,
        path="/api/content/asset",
        params={
            "source_id": epub_item["source_id"],
            "path": "pages/0",
            "document_revision": "sha256:" + "0" * 64,
        },
    )
    assert rejected.status_code == 409
    assert rejected.json()["detail"]["code"] == "comic_revision_changed"


@pytest.mark.asyncio
async def test_comic_catalog_endpoint_returns_problem_item_for_unavailable_rar_backend(
    db_session,
    monkeypatch,
    tmp_path,
):
    comic_manifest_cache.clear()
    comic_dir = tmp_path / "comics"
    comic_dir.mkdir(parents=True)
    (comic_dir / "unavailable.cbr").write_bytes(b"not-a-rar")
    _patch_comic_provider(monkeypatch, comic_dir)

    import app.services.content_providers.comic.library_repository as library_repository

    monkeypatch.setattr(
        library_repository, "resolve_archive_tool", lambda _config: None
    )

    stats = await index_comic_content(
        db_session, generation=101, books=await scan_comic_content()
    )

    item_id = await db_session.scalar(select(SourceItem.id))
    db_session.add(LibraryEntry(user_id="u1", source_item_id=item_id))
    await db_session.flush()
    response = await _request_content_api(
        db_session,
        path="/api/content/catalog/comic",
    )
    assert response.status_code == 200, response.text
    items = response.json()["items"]
    assert stats["indexed_items"] == 1
    assert items[0]["format"] == "cbr"
    assert items[0]["card_state"] == "unreadable"
    assert items[0]["metadata"]["diagnostic_code"] == "rar_backend_unavailable"
    assert items[0]["metadata"]["problem_label"] == "CBR/RAR support unavailable"
    assert "stderr" not in items[0]["metadata"].get("problem_detail", "").lower()
