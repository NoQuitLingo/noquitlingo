import pytest

from app.api.routers.content_interfaces import content_catalog as content_catalog_router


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
