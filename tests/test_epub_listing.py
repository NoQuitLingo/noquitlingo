import pytest

from app.api.routers.content_interfaces import content_catalog as content_catalog_router
from app.services.content_providers import epub_provider as epub_provider_module
from app.services.content_providers.epub_provider import EpubProvider
from tests.helpers.epub_fixtures import (
    EpubDocument,
    EpubFixtureSpec,
    EpubResource,
    write_epub_fixture,
)


@pytest.mark.asyncio
async def test_list_epub_books_scopes_to_user_access(client, monkeypatch):
    async def _list_access(_db, user_id):
        return {"test_book.epub"} if user_id == "default_user" else set()

    monkeypatch.setattr(
        content_catalog_router.source_subscription_service,
        "list_accessible_epub_filenames",
        _list_access,
    )

    monkeypatch.setattr(
        content_catalog_router,
        "list_epub_books",
        lambda allowed_filenames=None: {
            "books": [
                {
                    "id": "book_test_id",
                    "filename": "test_book.epub",
                    "title": "Test Book",
                    "size_bytes": 1024 * 1024,
                }
            ]
            if allowed_filenames and "test_book.epub" in allowed_filenames
            else []
        },
    )

    response = await client.get("/api/content/catalog/epub")

    assert response.status_code == 200
    data = response.json()

    assert "items" in data
    assert len(data["items"]) == 1
    book = data["items"][0]
    assert "id" in book
    assert book["filename"] == "test_book.epub"
    assert book["title"] == "Test Book"
    assert book["size_bytes"] == 1048576


@pytest.mark.asyncio
async def test_list_epub_books_empty(client, monkeypatch):
    async def _list_access(_db, user_id):
        _ = user_id
        return set()

    monkeypatch.setattr(
        content_catalog_router.source_subscription_service,
        "list_accessible_epub_filenames",
        _list_access,
    )
    monkeypatch.setattr(
        content_catalog_router,
        "list_epub_books",
        lambda allowed_filenames=None: {"books": []},
    )

    response = await client.get("/api/content/catalog/epub")
    assert response.status_code == 200
    data = response.json()
    assert data["items"] == []


def test_epub_provider_lists_image_heavy_unit_with_profile(tmp_path):
    epub_provider_module._epub_cache.clear()

    provider = EpubProvider()
    provider.EPUB_DIR = tmp_path
    provider.LOCAL_EPUB_DIR = tmp_path / "local"

    write_epub_fixture(
        tmp_path / "image-heavy.epub",
        EpubFixtureSpec(
            documents=[
                EpubDocument(
                    "prose",
                    "Text/chapter.xhtml",
                    "Prose Chapter",
                    "<h1>Prose Chapter</h1><p>"
                    + "This prose chapter has enough sentence-study material. " * 4
                    + "</p>",
                ),
                EpubDocument(
                    "page",
                    "Text/page.xhtml",
                    "Image Page",
                    '<h1>Image Page</h1><img src="../Images/panel.jpg" alt="Panel"/>',
                ),
            ],
            resources=[
                EpubResource("panel", "Images/panel.jpg", b"panel", "image/jpeg")
            ],
            spine_ids=["prose", "page"],
        ),
    )

    articles = provider.get_articles("image-heavy.epub")

    assert len(articles) == 2
    prose, image_page = articles
    assert prose["content_profile"] == "prose"
    assert prose["progress_unit"] == "sentence"
    assert prose["block_sentence_count"] >= 3
    assert image_page["block_sentence_count"] == 0
    assert image_page["content_profile"] == "image_pages"
    assert image_page["progress_unit"] == "page"
