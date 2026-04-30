import os
from pathlib import Path

import pytest

from app.services.content_providers import epub_provider as module
from app.services.content_providers.epub_provider import (
    EpubProvider,
    _compute_book_id,
    _get_cached_epub,
    _set_cached_epub,
)
from tests.helpers.epub_fixtures import EpubDocument, EpubFixtureSpec, write_epub_fixture


def test_module_cache_set_get_and_invalidate_by_mtime(tmp_path):
    module._epub_cache.clear()

    epub_dir = tmp_path
    file_path = epub_dir / "book.epub"
    file_path.write_bytes(b"v1")
    mtime = file_path.stat().st_mtime

    _set_cached_epub("book.epub", {"ok": True}, mtime)
    cached = _get_cached_epub("book.epub", epub_dir)
    assert cached == {"ok": True}

    # Changing mtime should invalidate cache.
    file_path.write_bytes(b"v2")
    os.utime(file_path, (mtime + 2, mtime + 2))
    assert _get_cached_epub("book.epub", epub_dir) is None


def test_compute_book_id_changes_after_file_modification(tmp_path):
    module._book_id_cache.clear()

    file_path = tmp_path / "id.epub"
    file_path.write_bytes(b"first")
    id1 = _compute_book_id(file_path)

    file_path.write_bytes(b"second")
    id2 = _compute_book_id(file_path)

    assert id1 != id2
    assert len(id1) == 16 and len(id2) == 16


def test_resolve_filename_by_name_and_stable_id(monkeypatch, tmp_path):
    provider = EpubProvider()
    provider.EPUB_DIR = tmp_path

    book_file = tmp_path / "sample.epub"
    book_file.write_bytes(b"x")

    assert provider.resolve_filename("sample.epub") == "sample.epub"

    monkeypatch.setattr(
        provider,
        "list_books",
        lambda: [{"id": "book123", "filename": "sample.epub"}],
    )
    assert provider.resolve_filename("book123") == "sample.epub"
    assert provider.resolve_filename("missing") is None


def test_get_image_exact_and_basename_fallback(monkeypatch):
    provider = EpubProvider()
    provider._cached_images = {
        "images/cover.jpg": b"jpg",
        "audio/icon.png": b"png",
    }

    monkeypatch.setattr(provider, "_load_epub", lambda _f: True)

    exact = provider.get_image("x.epub", "images/cover.jpg")
    by_name = provider.get_image("x.epub", "cover.jpg")
    missing = provider.get_image("x.epub", "missing.jpg")

    assert exact == (b"jpg", "image/jpeg")
    assert by_name == (b"jpg", "image/jpeg")
    assert missing is None


def test_get_block_sentence_count_uses_cached_and_fallback_splitter():
    provider = EpubProvider()

    assert provider.get_block_sentence_count({"block_sentence_count": 5}) == 5

    article = {"raw_html": "", "full_text": "One sentence. Two sentence."}
    assert provider.get_block_sentence_count(article) == 2

    assert provider.split_sentences("Alpha. Bravo!") == ["Alpha.", "Bravo!"]


def test_list_books_reuses_cached_catalog_when_library_unchanged(monkeypatch, tmp_path):
    module._book_id_cache.clear()
    module._book_cover_cache.clear()
    if hasattr(module, "_book_list_cache"):
        module._book_list_cache.clear()

    provider = EpubProvider()
    provider.EPUB_DIR = tmp_path
    provider.LOCAL_EPUB_DIR = tmp_path / "local"

    book_file = tmp_path / "sample.epub"
    book_file.write_bytes(b"book-bytes")

    calls = {"id": 0, "cover": 0}

    def fake_book_id(_path):
        calls["id"] += 1
        return "book123"

    def fake_cover_path(_path):
        calls["cover"] += 1
        return "OPS/cover.jpg"

    monkeypatch.setattr(module, "_compute_book_id", fake_book_id)
    monkeypatch.setattr(module, "_compute_book_cover_path", fake_cover_path)

    first = provider.list_books()
    second = provider.list_books()

    assert first == second
    assert calls == {"id": 1, "cover": 1}


def test_get_articles_uses_spine_order(tmp_path):
    module._epub_cache.clear()

    provider = EpubProvider()
    provider.EPUB_DIR = tmp_path
    provider.LOCAL_EPUB_DIR = tmp_path / "local"

    body_a = "<h1>A</h1><p>" + "Alpha chapter sentence. " * 8 + "</p>"
    body_b = "<h1>B</h1><p>" + "Bravo chapter sentence. " * 8 + "</p>"
    write_epub_fixture(
        tmp_path / "spine-order.epub",
        EpubFixtureSpec(
            # Fixture document order is A/B; spine order below is B/A.
            documents=[
                EpubDocument("chap_a", "Text/a.xhtml", "A", body_a),
                EpubDocument("chap_b", "Text/b.xhtml", "B", body_b),
            ],
            spine_ids=["chap_b", "chap_a"],
        ),
    )

    articles = provider.get_articles("spine-order.epub")

    assert [article["title"] for article in articles] == ["B", "A"]


def test_get_articles_skips_non_linear_spine_documents(tmp_path):
    module._epub_cache.clear()

    provider = EpubProvider()
    provider.EPUB_DIR = tmp_path
    provider.LOCAL_EPUB_DIR = tmp_path / "local"

    toc_body = "<h1>TOC</h1><p>" + "Navigation entry sentence. " * 8 + "</p>"
    body_a = "<h1>A</h1><p>" + "Alpha chapter sentence. " * 8 + "</p>"
    body_b = "<h1>B</h1><p>" + "Bravo chapter sentence. " * 8 + "</p>"
    write_epub_fixture(
        tmp_path / "non-linear.epub",
        EpubFixtureSpec(
            documents=[
                EpubDocument("toc", "Text/toc.xhtml", "TOC", toc_body),
                EpubDocument("chap_a", "Text/a.xhtml", "A", body_a),
                EpubDocument("chap_b", "Text/b.xhtml", "B", body_b),
            ],
            spine_ids=["toc", "chap_b", "chap_a"],
            non_linear_spine_ids={"toc"},
        ),
    )

    articles = provider.get_articles("non-linear.epub")

    assert [article["title"] for article in articles] == ["B", "A"]


@pytest.mark.asyncio
async def test_fetch_validates_arguments_and_chapter_range(monkeypatch):
    provider = EpubProvider()

    with pytest.raises(ValueError, match="filename or source_item_id is required"):
        await provider.fetch()

    monkeypatch.setattr(provider, "_load_epub", lambda _f: True)
    provider._cached_articles = []
    with pytest.raises(ValueError, match="No valid articles"):
        await provider.fetch(filename="x.epub")

    provider._cached_articles = [{"title": "t", "full_text": "f", "raw_html": ""}]
    with pytest.raises(IndexError, match="out of range"):
        await provider.fetch(filename="x.epub", chapter_index=3)


@pytest.mark.asyncio
async def test_fetch_builds_content_bundle(monkeypatch):
    provider = EpubProvider()

    monkeypatch.setattr(provider, "_load_epub", lambda _f: True)
    monkeypatch.setattr(provider, "get_book_id", lambda _f: "bookid")

    provider._cached_articles = [
        {
            "title": "Chapter 1",
            "full_text": "Hello world",
            "raw_html": "<body><p>Hello world.</p></body>",
        }
    ]

    bundle = await provider.fetch(filename="x.epub", chapter_index=0)

    assert bundle.id == "epub:bookid:0"
    assert bundle.title == "Chapter 1"
    assert bundle.source_type.value == "epub"
    assert bundle.metadata["source_item_id"] == "bookid"
