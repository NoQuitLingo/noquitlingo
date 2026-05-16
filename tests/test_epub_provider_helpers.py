import os
from pathlib import Path
from zipfile import ZipFile

import pytest
from bs4 import BeautifulSoup

from app.services.content_providers import epub_provider as module
from app.services.content_providers.epub_provider import (
    EpubProvider,
    _compute_book_id,
    _get_cached_epub,
    _set_cached_epub,
)
from app.services.content_providers.epub.types import EpubPackage, EpubTocItem
from tests.helpers.epub_fixtures import (
    EpubDocument,
    EpubFixtureSpec,
    EpubResource,
    write_epub_fixture,
)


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


def test_module_cache_resolves_local_cache_scoped_filenames_from_cache_root(tmp_path):
    module._epub_cache.clear()

    cache_dir = tmp_path / "cache"
    cache_dir.mkdir()
    file_path = cache_dir / "book.epub"
    file_path.write_bytes(b"v1")
    mtime = file_path.stat().st_mtime

    _set_cached_epub("local-cache/book.epub", {"ok": True}, mtime)

    assert _get_cached_epub("local-cache/book.epub", cache_dir) == {"ok": True}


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


def test_epub_provider_resolves_local_cache_prefix(tmp_path):
    provider = EpubProvider()
    provider.EPUB_DIR = tmp_path / "content" / "downloads" / "reading"
    provider.LOCAL_CACHE_EPUB_DIR = tmp_path / "content" / "cache" / "converted-epub"
    cached = provider.LOCAL_CACHE_EPUB_DIR / "local-book-abc.epub"
    cached.parent.mkdir(parents=True, exist_ok=True)
    cached.write_bytes(b"epub")

    assert (
        provider.resolve_filename("local-cache/local-book-abc.epub")
        == "local-cache/local-book-abc.epub"
    )


def test_epub_provider_lists_local_cache_books(monkeypatch, tmp_path):
    provider = EpubProvider()
    provider.EPUB_DIR = tmp_path / "content" / "downloads" / "reading"
    provider.LOCAL_CACHE_EPUB_DIR = tmp_path / "content" / "cache" / "converted-epub"
    cached = provider.LOCAL_CACHE_EPUB_DIR / "local-book-abc.epub"
    cached.parent.mkdir(parents=True, exist_ok=True)
    cached.write_bytes(b"epub")

    monkeypatch.setattr(module, "_compute_book_id", lambda _path: "abc")
    monkeypatch.setattr(module, "_compute_book_cover_path", lambda _path: None)
    module._book_list_cache.clear()

    books = provider.list_books()

    assert any(book["filename"] == "local-cache/local-book-abc.epub" for book in books)


def test_epub_provider_does_not_list_user_library_books(tmp_path):
    provider = EpubProvider()
    provider.EPUB_DIR = tmp_path / "content" / "downloads" / "reading"
    provider.LOCAL_CACHE_EPUB_DIR = tmp_path / "content" / "cache" / "converted-epub"
    local_book = tmp_path / "content" / "library" / "books" / "book.epub"
    local_book.parent.mkdir(parents=True, exist_ok=True)
    local_book.write_bytes(b"epub")
    module._book_list_cache.clear()

    assert provider.list_books() == []


def test_toc_document_title_map_prefers_exact_descriptive_titles():
    provider = EpubProvider()
    package = EpubPackage(
        epub_path="book.epub",
        opf_path="OEBPS/content.opf",
        opf_dir="OEBPS",
        title="Book",
        layout=None,
        manifest={},
        resources_by_path={},
        spine=[],
        toc=[
            EpubTocItem(
                id="section",
                title="A subheading inside the chapter",
                href="OEBPS/Text/chapter.xhtml#fragment",
            ),
            EpubTocItem(id="number", title="1", href="OEBPS/Text/chapter.xhtml"),
            EpubTocItem(
                id="chapter",
                title="The Real Chapter Title",
                href="OEBPS/Text/chapter.xhtml",
            ),
        ],
    )

    title_map = provider._build_toc_document_title_map(package)

    assert title_map["OEBPS/Text/chapter.xhtml"] == "The Real Chapter Title"
    assert title_map["Text/chapter.xhtml"] == "The Real Chapter Title"


def test_select_article_title_uses_toc_for_generated_filename_titles():
    provider = EpubProvider()
    toc_titles = {"index_split_005.html": "The Psychopathology of Everyday Things"}

    assert (
        provider._select_article_title(
            "index_split_005.html",
            "index_split_005.html",
            "index_split_005.html",
            toc_titles,
        )
        == "The Psychopathology of Everyday Things"
    )
    assert (
        provider._select_article_title(
            "Real Heading",
            "index_split_005.html",
            "index_split_005.html",
            toc_titles,
        )
        == "Real Heading"
    )


def test_body_fallback_title_recognizes_contents_page():
    provider = EpubProvider()
    soup = BeautifulSoup(
        "<html><body><p>CONTENTS</p><p>Chapter links follow</p></body></html>",
        "xml",
    )

    assert provider._extract_body_fallback_title(soup) == "Contents"


def test_generated_article_fallback_title_uses_cover_for_image_only_pages():
    provider = EpubProvider()

    assert (
        provider._select_generated_article_fallback_title(
            "titlepage.xhtml",
            "titlepage.xhtml",
            "titlepage.xhtml",
            body_fallback_title=None,
            image_count=1,
            full_text="",
        )
        == "Cover"
    )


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


def test_get_image_allows_basename_fallback_only_when_unambiguous(monkeypatch):
    provider = EpubProvider()
    provider._cached_images = {
        "Images/panel.jpg": b"image-panel",
        "Other/panel.jpg": b"other-panel",
        "Images/cover.jpg": b"cover",
    }

    monkeypatch.setattr(provider, "_load_epub", lambda _f: True)

    assert provider.get_image("x.epub", "Images/panel.jpg") == (
        b"image-panel",
        "image/jpeg",
    )
    assert provider.get_image("x.epub", "Other/panel.jpg") == (
        b"other-panel",
        "image/jpeg",
    )
    assert provider.get_image("x.epub", "cover.jpg") == (b"cover", "image/jpeg")

    assert provider.get_image("x.epub", "panel.jpg") is None


def test_get_image_does_not_serve_manifest_backed_non_image_resources(tmp_path):
    module._epub_cache.clear()

    provider = EpubProvider()
    provider.EPUB_DIR = tmp_path

    body = "<h1>Chapter</h1><p>" + "Alpha chapter sentence. " * 8 + "</p>"
    write_epub_fixture(
        tmp_path / "non-image-resource.epub",
        EpubFixtureSpec(
            documents=[EpubDocument("chapter", "Text/ch1.xhtml", "Chapter", body)],
            resources=[
                EpubResource(
                    "style",
                    "Styles/style.css",
                    b"body { color: red; }",
                    "text/css",
                )
            ],
            spine_ids=["chapter"],
        ),
    )

    assert provider.get_image("non-image-resource.epub", "Styles/style.css") is None


def test_get_image_reads_manifest_backed_image_from_epub_container(tmp_path):
    module._epub_cache.clear()

    provider = EpubProvider()
    provider.EPUB_DIR = tmp_path

    body = '<h1>Chapter</h1><img src="../Images/panel.webp" alt="Panel"/>'
    write_epub_fixture(
        tmp_path / "manifest-image.epub",
        EpubFixtureSpec(
            documents=[EpubDocument("chapter", "Text/ch1.xhtml", "Chapter", body)],
            resources=[
                EpubResource(
                    "panel",
                    "Images/panel.webp",
                    b"panel-bytes",
                    "image/webp",
                )
            ],
            spine_ids=["chapter"],
        ),
    )

    assert provider.get_image("manifest-image.epub", "Images/panel.webp") == (
        b"panel-bytes",
        "image/webp",
    )
    assert provider._cached_images == {}


def test_get_image_exact_non_image_manifest_match_does_not_fall_back_by_basename(
    tmp_path,
):
    module._epub_cache.clear()

    provider = EpubProvider()
    provider.EPUB_DIR = tmp_path

    body = "<h1>Chapter</h1><p>" + "Alpha chapter sentence. " * 8 + "</p>"
    write_epub_fixture(
        tmp_path / "same-basename.epub",
        EpubFixtureSpec(
            documents=[EpubDocument("chapter", "Text/ch1.xhtml", "Chapter", body)],
            resources=[
                EpubResource("style", "Styles/panel.jpg", b"not-image", "text/css"),
                EpubResource("panel", "Images/panel.jpg", b"image", "image/jpeg"),
            ],
            spine_ids=["chapter"],
        ),
    )

    assert provider.get_image("same-basename.epub", "Styles/panel.jpg") is None


def test_get_image_without_package_does_not_direct_read_arbitrary_zip_entries(
    monkeypatch, tmp_path
):
    epub_path = tmp_path / "legacy.epub"
    with ZipFile(epub_path, "w") as zf:
        zf.writestr("META-INF/container.xml", b"<container/>")

    provider = EpubProvider()
    provider._current_package = None
    provider._current_epub_path = epub_path
    provider._cached_images = {"Images/panel.jpg": b"panel"}
    monkeypatch.setattr(provider, "_load_epub", lambda _f: True)

    assert provider.get_image("legacy.epub", "META-INF/container.xml") is None
    assert provider.get_image("legacy.epub", "Images/panel.jpg") == (
        b"panel",
        "image/jpeg",
    )


def test_get_image_uses_legacy_image_cache_when_package_metadata_unavailable(
    monkeypatch, tmp_path
):
    module._epub_cache.clear()

    provider = EpubProvider()
    provider.EPUB_DIR = tmp_path

    body = "<h1>Chapter</h1><p>" + "Alpha chapter sentence. " * 8 + "</p>"
    write_epub_fixture(
        tmp_path / "package-fails.epub",
        EpubFixtureSpec(
            documents=[EpubDocument("chapter", "Text/ch1.xhtml", "Chapter", body)],
            resources=[
                EpubResource(
                    "panel",
                    "Images/panel.jpg",
                    b"panel-bytes",
                    "image/jpeg",
                )
            ],
            spine_ids=["chapter"],
        ),
    )

    def fail_package_read(_path):
        raise ValueError("package parse failed")

    monkeypatch.setattr(module, "read_epub_package", fail_package_read)

    assert provider.get_image("package-fails.epub", "Images/panel.jpg") == (
        b"panel-bytes",
        "image/jpeg",
    )


def test_get_block_sentence_count_uses_cached_and_fallback_splitter():
    provider = EpubProvider()

    assert provider.get_block_sentence_count({"block_sentence_count": 5}) == 5

    article = {"raw_html": "", "full_text": "One sentence. Two sentence."}
    assert provider.get_block_sentence_count(article) == 2

    assert provider.split_sentences("Alpha. Bravo!") == ["Alpha.", "Bravo!"]
    assert provider.split_sentences("This is No. 1 example. Next sentence.") == [
        "This is No. 1 example.",
        "Next sentence.",
    ]
    assert provider.split_sentences(
        "Keep __LUMORA_PROTECTED_DOT__ literal. Next sentence."
    ) == ["Keep __LUMORA_PROTECTED_DOT__ literal.", "Next sentence."]
    assert provider.split_sentences("Mr. Smith arrived. Mrs. Smith stayed.") == [
        "Mr. Smith arrived.",
        "Mrs. Smith stayed.",
    ]
    assert provider.split_sentences("I met Mr. Next sentence.") == [
        "I met Mr.",
        "Next sentence.",
    ]
    assert provider.split_sentences("I met Mr. Later we left.") == [
        "I met Mr.",
        "Later we left.",
    ]
    assert provider.split_sentences("I met Dr. Yesterday he called.") == [
        "I met Dr.",
        "Yesterday he called.",
    ]
    assert provider.split_sentences("I saw Prof. Meanwhile, rain started.") == [
        "I saw Prof.",
        "Meanwhile, rain started.",
    ]
    assert provider.split_sentences("Mr. and Mrs. Smith arrived. Next sentence.") == [
        "Mr. and Mrs. Smith arrived.",
        "Next sentence.",
    ]
    assert provider.split_sentences(
        "Prof. Smith spoke. Rev. King listened. Gen. Grant arrived. "
        "Capt. Jones left. Lt. Clark met Col. Adams. Sgt. Pepper sang. "
        "Mx. Taylor waited. St. John smiled."
    ) == [
        "Prof. Smith spoke.",
        "Rev. King listened.",
        "Gen. Grant arrived.",
        "Capt. Jones left.",
        "Lt. Clark met Col. Adams.",
        "Sgt. Pepper sang.",
        "Mx. Taylor waited.",
        "St. John smiled.",
    ]
    assert provider.split_sentences("We stopped on Main St. It was late.") == [
        "We stopped on Main St.",
        "It was late.",
    ]
    assert provider.split_sentences("I live on Main St. Tomorrow we leave.") == [
        "I live on Main St.",
        "Tomorrow we leave.",
    ]
    assert provider.split_sentences("I live on Main St. John arrived.") == [
        "I live on Main St.",
        "John arrived.",
    ]


def test_list_books_reuses_cached_catalog_when_library_unchanged(monkeypatch, tmp_path):
    module._book_id_cache.clear()
    module._book_cover_cache.clear()
    if hasattr(module, "_book_list_cache"):
        module._book_list_cache.clear()

    provider = EpubProvider()
    provider.EPUB_DIR = tmp_path
    provider.LOCAL_CACHE_EPUB_DIR = tmp_path / "cache"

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


def test_get_articles_falls_back_to_package_spine_when_ebooklib_rejects_missing_nav(
    tmp_path,
):
    module._epub_cache.clear()

    provider = EpubProvider()
    provider.EPUB_DIR = tmp_path
    body = "<h1>Chapter</h1><p>" + "Fallback parser sentence. " * 8 + "</p>"

    with ZipFile(tmp_path / "missing-nav.epub", "w") as zf:
        zf.writestr("mimetype", "application/epub+zip")
        zf.writestr(
            "META-INF/container.xml",
            """<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>
""",
        )
        zf.writestr("OEBPS/Text/chapter.xhtml", f"<html><body>{body}</body></html>")
        zf.writestr(
            "OEBPS/content.opf",
            """<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Missing Nav</dc:title></metadata>
  <manifest>
    <item id="nav" href="nav." media-type="application/xhtml+xml" properties="nav"/>
    <item id="chapter" href="Text/chapter.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="chapter"/></spine>
</package>
""",
        )

    articles = provider.get_articles("missing-nav.epub")

    assert [article["title"] for article in articles] == ["Chapter"]
    assert articles[0]["document_path"] == "OEBPS/Text/chapter.xhtml"


def test_get_toc_maps_nav_items_to_articles(tmp_path):
    module._epub_cache.clear()
    module._book_id_cache.clear()

    provider = EpubProvider()
    provider.EPUB_DIR = tmp_path

    body_a = "<h1>A</h1><p>" + "Alpha chapter sentence. " * 8 + "</p>"
    body_b = "<h1>B</h1><p>" + "Bravo chapter sentence. " * 8 + "</p>"
    nav_body = """
    <nav xmlns:epub="http://www.idpf.org/2007/ops" epub:type="toc">
      <ol>
        <li id="toc-a">
          <a href="a.xhtml#start">A</a>
          <ol>
            <li id="toc-a-section"><a href="a.xhtml#section">Section</a></li>
            <li id="toc-a-inherited"><a href="#inherited">Inherited Section</a></li>
          </ol>
        </li>
        <li id="toc-b"><a href="b.xhtml">B</a></li>
        <li id="toc-missing"><a href="missing.xhtml">Missing</a></li>
      </ol>
    </nav>
    """
    write_epub_fixture(
        tmp_path / "toc-mapping.epub",
        EpubFixtureSpec(
            documents=[
                EpubDocument("nav", "Text/nav.xhtml", "Contents", nav_body),
                EpubDocument("chap_a", "Text/a.xhtml", "A", body_a),
                EpubDocument("chap_b", "Text/b.xhtml", "B", body_b),
            ],
            spine_ids=["chap_a", "chap_b"],
            nav_id="nav",
        ),
    )

    book_id = provider.get_book_id("toc-mapping.epub")
    toc = provider.get_toc("toc-mapping.epub")

    assert toc[0] == {
        "id": "toc-a",
        "title": "A",
        "href": "OEBPS/Text/a.xhtml#start",
        "source_id": f"epub:{book_id}:0",
        "chapter_index": 0,
        "fragment": "start",
        "children": [
                {
                    "id": "toc-a-section",
                    "title": "Section",
                    "href": "OEBPS/Text/a.xhtml#section",
                    "source_id": f"epub:{book_id}:0",
                "chapter_index": 0,
                    "fragment": "section",
                    "children": [],
                },
                {
                    "id": "toc-a-inherited",
                    "title": "Inherited Section",
                    "href": "OEBPS/Text/nav.xhtml#inherited",
                    "source_id": f"epub:{book_id}:0",
                    "chapter_index": 0,
                    "fragment": "inherited",
                    "children": [],
                }
            ],
        }
    assert toc[1]["source_id"] == f"epub:{book_id}:1"
    assert "source_id" not in toc[2]
    assert toc[2]["children"] == []


def test_get_toc_falls_back_to_article_titles(tmp_path):
    module._epub_cache.clear()
    module._book_id_cache.clear()

    provider = EpubProvider()
    provider.EPUB_DIR = tmp_path

    body_a = "<h1>A</h1><p>" + "Alpha chapter sentence. " * 8 + "</p>"
    body_b = "<h1>B</h1><p>" + "Bravo chapter sentence. " * 8 + "</p>"
    write_epub_fixture(
        tmp_path / "toc-fallback.epub",
        EpubFixtureSpec(
            documents=[
                EpubDocument("chap_a", "Text/a.xhtml", "A", body_a),
                EpubDocument("chap_b", "Text/b.xhtml", "B", body_b),
            ],
            spine_ids=["chap_a", "chap_b"],
        ),
    )

    book_id = provider.get_book_id("toc-fallback.epub")
    toc = provider.get_toc("toc-fallback.epub")

    assert toc == [
        {
            "id": "chapter-0",
            "title": "A",
            "href": "Text/a.xhtml",
            "source_id": f"epub:{book_id}:0",
            "chapter_index": 0,
            "children": [],
        },
        {
            "id": "chapter-1",
            "title": "B",
            "href": "Text/b.xhtml",
            "source_id": f"epub:{book_id}:1",
            "chapter_index": 1,
            "children": [],
        },
    ]


def test_get_articles_resolves_image_paths_against_document_path(tmp_path):
    module._epub_cache.clear()

    provider = EpubProvider()
    provider.EPUB_DIR = tmp_path

    body = (
        '<h1>Chapter</h1><img src="../Images/panel.jpg" alt="Panel"/>'
        "<p>"
        + "Alpha chapter sentence with enough prose for extraction. " * 4
        + "</p>"
    )
    write_epub_fixture(
        tmp_path / "relative-image.epub",
        EpubFixtureSpec(
            documents=[
                EpubDocument("chapter", "Text/chapters/ch1.xhtml", "Chapter", body)
            ],
            resources=[
                EpubResource(
                    "panel",
                    "Text/Images/panel.jpg",
                    b"panel-bytes",
                    "image/jpeg",
                )
            ],
            spine_ids=["chapter"],
        ),
    )

    articles = provider.get_articles("relative-image.epub")

    assert articles[0]["raw_images"][0]["path"] == "Text/Images/panel.jpg"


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
            "raw_html": "<body><section id='intro'><h1>Intro</h1><p>Hello world.</p></section></body>",
        }
    ]

    bundle = await provider.fetch(filename="x.epub", chapter_index=0)

    assert bundle.id == "epub:bookid:0"
    assert bundle.title == "Chapter 1"
    assert bundle.source_type.value == "epub"
    assert getattr(bundle.blocks[0], "source_fragment", None) == "intro"
    assert bundle.metadata["source_item_id"] == "bookid"
    assert bundle.metadata["toc"] == [
        {
            "id": "chapter-0",
            "title": "Chapter 1",
            "href": None,
            "source_id": "epub:bookid:0",
            "chapter_index": 0,
            "children": [],
        }
    ]
