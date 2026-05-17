import pytest

from app.models.orm import (
    ContentSource,
    DownloadRecord,
    SourceItem,
    UserSourceSubscription,
)
from app.services.content_providers import epub_provider as epub_provider_module
from app.services.content_providers.epub_provider import EpubProvider
from tests.helpers.epub_fixtures import (
    EpubDocument,
    EpubFixtureSpec,
    EpubResource,
    write_epub_fixture,
)


@pytest.mark.asyncio
async def test_list_epub_books_scopes_to_user_access(client, db_session):
    source = ContentSource(
        source_id="reading:test",
        source_type="reading",
        title="Test Reading",
    )
    db_session.add(source)
    await db_session.flush()
    db_session.add(
        UserSourceSubscription(
            user_id="default_user",
            source_db_id=source.id,
            status="active",
        )
    )
    item = SourceItem(
        source_db_id=source.id,
        item_id="test_book.epub",
        title="Test Book",
        item_type="book",
        size_bytes=1024 * 1024,
        status="active",
        detail_json={"filename": "test_book.epub"},
    )
    db_session.add(item)
    await db_session.flush()
    db_session.add(
        DownloadRecord(
            user_id="default_user",
            source_db_id=source.id,
            item_db_id=item.id,
            storage_backend="server_fs",
            status="completed",
        )
    )
    await db_session.flush()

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
async def test_list_epub_books_empty(client):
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


def test_epub_provider_treats_calibre_div_text_as_prose(tmp_path):
    epub_provider_module._epub_cache.clear()

    provider = EpubProvider()
    provider.EPUB_DIR = tmp_path
    provider.LOCAL_EPUB_DIR = tmp_path / "local"

    write_epub_fixture(
        tmp_path / "calibre-div-prose.epub",
        EpubFixtureSpec(
            documents=[
                EpubDocument(
                    "chapter",
                    "Text/chapter.xhtml",
                    "Chapter One",
                    "<h1>Chapter One</h1>"
                    '<div class="tx1">First sentence has enough prose. '
                    "Second sentence follows clearly. Third sentence closes.</div>"
                    '<div class="tx">Another paragraph should become a prose block.</div>',
                ),
            ],
            spine_ids=["chapter"],
        ),
    )

    [article] = provider.get_articles("calibre-div-prose.epub")

    assert article["content_profile"] == "prose"
    assert article["progress_unit"] == "sentence"
    assert article["block_sentence_count"] >= 3
