import os
import threading
from concurrent.futures import ThreadPoolExecutor
from html import escape
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile

import pytest
from cachetools import TTLCache
from bs4 import BeautifulSoup

from app.services.content.reading.epub_index_builder import (
    build_epub_unit_index_entries,
)
from app.services.content_providers import epub_provider as module
from app.services.content_providers.epub_provider import (
    EpubProvider,
    _compute_book_id,
    _get_cached_epub,
    _set_cached_epub,
)
from app.services.content_providers.epub.types import EpubPackage, EpubTocItem
from app.services.core.source_id import EPUB_UNIT_MODEL_VERSION
from tests.helpers.epub_fixtures import (
    EpubDocument,
    EpubFixtureSpec,
    EpubResource,
    write_epub_fixture,
)


def _write_calibre_fragment_epub(path: Path) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    main_body = """
    <a id="filepos100"></a>
    <h1>1. Concepts We Live By</h1>
    <p>Concepts shape ordinary language every day. People use them to reason about time and action. These examples make the pattern visible for readers.</p>
    <a id="filepos200"></a>
    <h1>2. Metaphor Systematicity</h1>
    <p>Metaphors organize related expressions across a conversation. They connect examples that otherwise seem separate. The chapter explains why the pattern is systematic.</p>
    <a id="filepos300"></a>
    <h1>3. Metaphorical Entailments</h1>
    <p>Entailments extend a metaphor into new conclusions. Learners can trace those conclusions through repeated phrases. The final section keeps the same document but starts a new chapter.</p>
    """
    outline_links = "".join(
        f'<p><a href="index_split_000.html#filepos{pos}">{title} link with extra navigation text for a generated document outline page.</a></p>'
        for pos, title in [
            (100, "1. Concepts We Live By"),
            (200, "2. Metaphor Systematicity"),
            (300, "3. Metaphorical Entailments"),
        ]
    )
    contents_links = "".join(
        f'<p><a href="index_split_000.html#filepos{pos}">{title} table of contents entry with enough repeated label text.</a></p>'
        for pos, title in [
            (100, "1. Concepts We Live By"),
            (200, "2. Metaphor Systematicity"),
            (300, "3. Metaphorical Entailments"),
        ]
    )

    with ZipFile(path, "w") as zf:
        zf.writestr("mimetype", "application/epub+zip", compress_type=ZIP_STORED)
        zf.writestr(
            "META-INF/container.xml",
            """<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>
""",
            compress_type=ZIP_DEFLATED,
        )
        for href, title, body in [
            ("titlepage.xhtml", "Title Page", "<h1>Title Page</h1>"),
            ("index_split_000.html", "Main", main_body),
            (
                "index_split_001.html",
                "Document Outline",
                f"<h1>Document Outline</h1>{outline_links}",
            ),
            (
                "index_split_002.html",
                "Contents",
                f"<h1>Contents</h1>{contents_links}",
            ),
        ]:
            zf.writestr(
                f"OEBPS/{href}",
                f"""<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
  <head><title>{title}</title></head>
  <body>{body}</body>
</html>
""",
                compress_type=ZIP_DEFLATED,
            )
        zf.writestr(
            "OEBPS/toc.ncx",
            """<?xml version="1.0" encoding="utf-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head><meta name="dtb:uid" content="fixture"/></head>
  <docTitle><text>Calibre Fragment Fixture</text></docTitle>
  <navMap>
    <navPoint id="chapter-1" playOrder="1">
      <navLabel><text>1. Concepts We Live By</text></navLabel>
      <content src="index_split_000.html#filepos100"/>
    </navPoint>
    <navPoint id="chapter-2" playOrder="2">
      <navLabel><text>2. Metaphor Systematicity</text></navLabel>
      <content src="index_split_000.html#filepos200"/>
    </navPoint>
    <navPoint id="chapter-3" playOrder="3">
      <navLabel><text>3. Metaphorical Entailments</text></navLabel>
      <content src="index_split_000.html#filepos300"/>
    </navPoint>
  </navMap>
</ncx>
""",
            compress_type=ZIP_DEFLATED,
        )
        zf.writestr(
            "OEBPS/content.opf",
            """<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">calibre-fragment-fixture</dc:identifier>
    <dc:title>Calibre Fragment Fixture</dc:title>
  </metadata>
  <manifest>
    <item id="title" href="titlepage.xhtml" media-type="application/xhtml+xml"/>
    <item id="main" href="index_split_000.html" media-type="application/xhtml+xml"/>
    <item id="outline" href="index_split_001.html" media-type="application/xhtml+xml"/>
    <item id="contents" href="index_split_002.html" media-type="application/xhtml+xml"/>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
  </manifest>
  <spine toc="ncx">
    <itemref idref="title"/>
    <itemref idref="main"/>
    <itemref idref="outline"/>
    <itemref idref="contents"/>
  </spine>
</package>
""",
            compress_type=ZIP_DEFLATED,
        )
    return path


def _write_epub_with_ncx(
    path: Path,
    *,
    title: str,
    documents: list[tuple[str, str, str, str]],
    spine_ids: list[str],
    toc_entries: list[tuple[str, str, str]],
) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(path, "w") as zf:
        zf.writestr("mimetype", "application/epub+zip", compress_type=ZIP_STORED)
        zf.writestr(
            "META-INF/container.xml",
            """<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>
""",
            compress_type=ZIP_DEFLATED,
        )
        for _item_id, href, doc_title, body in documents:
            zf.writestr(
                f"OEBPS/{href}",
                f"""<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
  <head><title>{escape(doc_title)}</title></head>
  <body>{body}</body>
</html>
""",
                compress_type=ZIP_DEFLATED,
            )
        nav_points = "".join(
            f"""
    <navPoint id="{escape(item_id)}" playOrder="{index}">
      <navLabel><text>{escape(label)}</text></navLabel>
      <content src="{escape(href)}"/>
    </navPoint>"""
            for index, (item_id, label, href) in enumerate(toc_entries, start=1)
        )
        zf.writestr(
            "OEBPS/toc.ncx",
            f"""<?xml version="1.0" encoding="utf-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head><meta name="dtb:uid" content="fixture"/></head>
  <docTitle><text>{escape(title)}</text></docTitle>
  <navMap>{nav_points}
  </navMap>
</ncx>
""",
            compress_type=ZIP_DEFLATED,
        )
        manifest_items = "".join(
            f'<item id="{escape(item_id)}" href="{escape(href)}" media-type="application/xhtml+xml"/>'
            for item_id, href, _doc_title, _body in documents
        )
        spine_items = "".join(
            f'<itemref idref="{escape(item_id)}"/>' for item_id in spine_ids
        )
        zf.writestr(
            "OEBPS/content.opf",
            f"""<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">{escape(title)}</dc:identifier>
    <dc:title>{escape(title)}</dc:title>
  </metadata>
  <manifest>{manifest_items}<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/></manifest>
  <spine toc="ncx">{spine_items}</spine>
</package>
""",
            compress_type=ZIP_DEFLATED,
        )
    return path


def test_module_cache_set_get_and_invalidate_by_mtime(tmp_path):
    module._epub_cache.clear()

    epub_dir = tmp_path
    file_path = epub_dir / "book.epub"
    file_path.write_bytes(b"v1")
    mtime = file_path.stat().st_mtime

    _set_cached_epub("book.epub", {"ok": True}, epub_dir)
    cached = _get_cached_epub("book.epub", epub_dir)
    assert cached == {"ok": True}

    # Changing mtime should invalidate cache.
    file_path.write_bytes(b"v2")
    os.utime(file_path, (mtime + 2, mtime + 2))
    assert _get_cached_epub("book.epub", epub_dir) is None


def test_module_cache_uses_library_ttl_cache():
    assert isinstance(module._epub_cache, TTLCache)


def test_module_cache_expires_complete_results_after_ttl(monkeypatch, tmp_path):
    class Clock:
        now = 0.0

        def __call__(self):
            return self.now

    clock = Clock()
    monkeypatch.setattr(module, "_epub_cache", TTLCache(maxsize=5, ttl=5, timer=clock))
    (tmp_path / "book.epub").write_bytes(b"book")

    _set_cached_epub("book.epub", {"ok": True}, tmp_path)
    assert _get_cached_epub("book.epub", tmp_path) == {"ok": True}

    clock.now = 6
    assert _get_cached_epub("book.epub", tmp_path) is None


def test_module_cache_resolves_local_cache_scoped_filenames_from_cache_root(tmp_path):
    module._epub_cache.clear()

    cache_dir = tmp_path / "cache"
    cache_dir.mkdir()
    file_path = cache_dir / "book.epub"
    file_path.write_bytes(b"v1")
    _set_cached_epub("local-cache/book.epub", {"ok": True}, cache_dir)

    assert _get_cached_epub("local-cache/book.epub", cache_dir) == {"ok": True}


def test_module_cache_scopes_same_filename_and_mtime_to_resolved_file(tmp_path):
    module._epub_cache.clear()

    first_dir = tmp_path / "first"
    second_dir = tmp_path / "second"
    first_dir.mkdir()
    second_dir.mkdir()
    first_path = first_dir / "book.epub"
    second_path = second_dir / "book.epub"
    first_path.write_bytes(b"first")
    second_path.write_bytes(b"other")
    shared_mtime = first_path.stat().st_mtime
    os.utime(second_path, (shared_mtime, shared_mtime))

    _set_cached_epub("book.epub", {"root": "first"}, first_dir)
    _set_cached_epub("book.epub", {"root": "second"}, second_dir)

    assert _get_cached_epub("book.epub", first_dir) == {"root": "first"}
    assert _get_cached_epub("book.epub", second_dir) == {"root": "second"}


def test_compute_book_id_changes_after_file_modification(tmp_path):
    module._book_id_cache.clear()

    file_path = tmp_path / "id.epub"
    file_path.write_bytes(b"first")
    id1 = _compute_book_id(file_path)

    file_path.write_bytes(b"second")
    id2 = _compute_book_id(file_path)

    assert id1 != id2
    assert len(id1) == 16 and len(id2) == 16


def test_resolve_filename_by_name_and_stable_id(tmp_path):
    provider = EpubProvider()
    provider.EPUB_DIR = tmp_path

    book_file = tmp_path / "sample.epub"
    book_file.write_bytes(b"x")
    stable_id = _compute_book_id(book_file)

    assert provider.resolve_filename("sample.epub") == "sample.epub"
    assert provider.resolve_filename(stable_id) == "sample.epub"
    assert provider.resolve_filename("missing") is None


def test_resolve_filename_by_stable_id_does_not_extract_covers(monkeypatch, tmp_path):
    module._book_id_cache.clear()
    module._book_list_cache.clear()

    provider = EpubProvider()
    provider.EPUB_DIR = tmp_path
    provider.LOCAL_CACHE_EPUB_DIR = tmp_path / "local-cache"

    book_file = tmp_path / "sample.epub"
    book_file.write_bytes(b"stable-id-content")
    stable_id = _compute_book_id(book_file)

    def _fail_cover_extraction(_path):
        raise AssertionError("stable-id resolution must not extract covers")

    monkeypatch.setattr(module, "_compute_book_cover_path", _fail_cover_extraction)

    assert provider.resolve_filename(stable_id) == "sample.epub"


@pytest.mark.asyncio
async def test_epub_fetch_runs_sync_provider_work_in_threadpool(monkeypatch):
    provider = EpubProvider()
    calls = []

    def _fake_fetch_sync(*args, **kwargs):
        calls.append((args, kwargs))
        return "bundle"

    async def _fake_run_in_threadpool(func, *args, **kwargs):
        calls.append(("threadpool", func.__name__))
        return func(*args, **kwargs)

    monkeypatch.setattr(provider, "fetch_sync", _fake_fetch_sync)
    monkeypatch.setattr(module, "run_in_threadpool", _fake_run_in_threadpool)

    result = await provider.fetch(filename="book.epub", chapter_index=3)

    assert result == "bundle"
    assert calls[0] == ("threadpool", "_fake_fetch_sync")
    assert calls[1] == (("book.epub",), {"chapter_index": 3})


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


def test_epub_provider_splits_calibre_ncx_fragments_and_skips_generated_toc_pages(
    tmp_path,
):
    module._epub_cache.clear()
    provider = EpubProvider()
    provider.EPUB_DIR = tmp_path
    provider.LOCAL_CACHE_EPUB_DIR = tmp_path / "cache"
    _write_calibre_fragment_epub(tmp_path / "calibre-fragments.epub")

    articles = provider.get_articles("calibre-fragments.epub")

    assert [article["title"] for article in articles] == [
        "1. Concepts We Live By",
        "2. Metaphor Systematicity",
        "3. Metaphorical Entailments",
    ]
    assert [article.get("start_fragment") for article in articles] == [
        "filepos100",
        "filepos200",
        "filepos300",
    ]
    assert [article.get("end_fragment") for article in articles] == [
        "filepos200",
        "filepos300",
        None,
    ]
    assert all(article.get("split_strategy") == "toc_fragment" for article in articles)
    assert all(
        str(article.get("document_path") or "").endswith("index_split_000.html")
        for article in articles
    )
    assert [article.get("physical_sentence_start") for article in articles] == [0, 3, 6]
    assert [article.get("physical_sentence_end") for article in articles] == [3, 6, 9]

    toc_by_title = {
        item["title"]: item for item in provider.get_toc("calibre-fragments.epub")
    }
    assert toc_by_title["1. Concepts We Live By"]["chapter_index"] == 0
    assert toc_by_title["2. Metaphor Systematicity"]["chapter_index"] == 1
    assert toc_by_title["3. Metaphorical Entailments"]["chapter_index"] == 2
    stable_id = provider.get_book_id("calibre-fragments.epub")
    assert (
        toc_by_title["1. Concepts We Live By"]["source_id"]
        == f"epub:{stable_id}@u{EPUB_UNIT_MODEL_VERSION}:0"
    )
    assert (
        toc_by_title["2. Metaphor Systematicity"]["source_id"]
        == f"epub:{stable_id}@u{EPUB_UNIT_MODEL_VERSION}:1"
    )
    assert (
        toc_by_title["3. Metaphorical Entailments"]["source_id"]
        == f"epub:{stable_id}@u{EPUB_UNIT_MODEL_VERSION}:2"
    )


def test_epub_provider_merges_calibre_spine_splits_between_official_toc_entries(
    tmp_path,
):
    module._epub_cache.clear()
    provider = EpubProvider()
    provider.EPUB_DIR = tmp_path
    provider.LOCAL_CACHE_EPUB_DIR = tmp_path / "cache"
    questions = [
        "How do you measure the economy?",
        "Why does unemployment exist?",
        "How do changes in the amount of money affect the entire economy?",
        "What impact does government spending or tax policy have on the economy?",
        "How can you make the economy grow?",
    ]
    question_list = (
        "<ul>" + "".join(f"<li>{question}</li>" for question in questions) + "</ul>"
    )
    prose = (
        "Economists study how people respond to scarcity. "
        "Their choices shape markets and public policy. "
        "The examples make those trade-offs concrete."
    )
    _write_epub_with_ncx(
        tmp_path / "calibre-spine-splits.epub",
        title="Economics 101",
        documents=[
            (
                "what-0",
                "text/part0004_split_000.html",
                "Economics 101",
                f'<h1 id="what">WHAT IS ECONOMICS?</h1><p>{prose}</p>',
            ),
            (
                "what-1",
                "text/part0004_split_001.html",
                "Economics 101",
                f"<h2>MACROECONOMICS</h2><p>{prose}</p>{question_list}",
            ),
            (
                "what-2",
                "text/part0004_split_002.html",
                "Economics 101",
                f"<h2>SCARCITY</h2><p>{prose}</p>",
            ),
            (
                "tradeoffs",
                "text/part0005_split_000.html",
                "Economics 101",
                f'<h1 id="tradeoffs">TRADE-OFFS</h1><p>{prose}</p>',
            ),
        ],
        spine_ids=["what-0", "what-1", "what-2", "tradeoffs"],
        toc_entries=[
            (
                "what",
                "What is Economics?",
                "text/part0004_split_000.html#what",
            ),
            (
                "tradeoffs",
                "Trade-Offs and Opportunity Cost",
                "text/part0005_split_000.html#tradeoffs",
            ),
        ],
    )

    articles = provider.get_articles("calibre-spine-splits.epub")

    assert [article["title"] for article in articles] == [
        "What is Economics?",
        "Trade-Offs and Opportunity Cost",
    ]
    what_text = " ".join(
        str(block.text or "") for block in articles[0].get("blocks") or []
    )
    assert all(question in what_text for question in questions)
    toc = provider.get_toc("calibre-spine-splits.epub")
    assert [item["chapter_index"] for item in toc] == [0, 1]
    assert articles[0]["split_strategy"] == "toc_spine_range"
    assert [span["document_path"] for span in articles[0]["document_spans"]] == [
        "text/part0004_split_000.html",
        "text/part0004_split_001.html",
        "text/part0004_split_002.html",
    ]
    assert len(articles[0]["sentence_anchor_digest"]) == 64
    assert all(
        len(span["sentence_anchor_digest"]) == 64
        for span in articles[0]["document_spans"]
    )
    assert articles[0]["document_spans"][1]["previous_unit_model_version"] == 8
    assert articles[0]["document_spans"][1]["previous_sentence_anchor_map"] == list(
        range(8)
    )
    assert articles[0]["document_spans"][1]["previous_sentence_anchor_pairs"] == [
        [index, index] for index in range(8)
    ]


def test_fragment_on_skipped_short_element_maps_to_next_readable_block(tmp_path):
    module._epub_cache.clear()
    provider = EpubProvider()
    provider.EPUB_DIR = tmp_path
    provider.LOCAL_CACHE_EPUB_DIR = tmp_path / "cache"
    body = """
    <p id="filepos100">1.</p>
    <p>Concepts shape ordinary language every day. People use them to reason about time and action. These examples make the pattern visible for readers.</p>
    <p id="filepos200">2.</p>
    <p>Metaphors organize related expressions across a conversation. They connect examples that otherwise seem separate. The chapter explains why the pattern is systematic.</p>
    <p id="filepos300">3.</p>
    <p>Entailments extend a metaphor into new conclusions. Learners can trace those conclusions through repeated phrases. The final section keeps the same document but starts a new chapter.</p>
    """
    _write_epub_with_ncx(
        tmp_path / "short-fragment-carried.epub",
        title="Short Fragment Fixture",
        documents=[("main", "index_split_000.html", "Main", body)],
        spine_ids=["main"],
        toc_entries=[
            ("chapter-1", "1. Concepts We Live By", "index_split_000.html#filepos100"),
            (
                "chapter-2",
                "2. Metaphor Systematicity",
                "index_split_000.html#filepos200",
            ),
            (
                "chapter-3",
                "3. Metaphorical Entailments",
                "index_split_000.html#filepos300",
            ),
        ],
    )

    articles = provider.get_articles("short-fragment-carried.epub")

    assert [article["title"] for article in articles] == [
        "1. Concepts We Live By",
        "2. Metaphor Systematicity",
        "3. Metaphorical Entailments",
    ]
    assert [article.get("start_fragment") for article in articles] == [
        "filepos100",
        "filepos200",
        "filepos300",
    ]
    assert all(article.get("split_strategy") == "toc_fragment" for article in articles)


def test_weak_toc_uses_heading_fallback_instead_of_filename_titles(tmp_path):
    module._epub_cache.clear()
    provider = EpubProvider()
    provider.EPUB_DIR = tmp_path
    provider.LOCAL_CACHE_EPUB_DIR = tmp_path / "cache"
    # Keep the weak label in the NCX, not as a body prefix that splitting
    # would have to discard. Incomplete heading plans have separate coverage.
    body = """
    <p>Chapter 1</p>
    <p>Holden starts the story with a direct voice. The opening gives readers a clear scene. The chapter has enough prose to stand alone.</p>
    <p>Chapter 2</p>
    <p>The second chapter shifts into another conversation. It keeps the same narrator but changes the focus. The prose should form a separate unit.</p>
    <p>Chapter 3</p>
    <p>The third chapter continues the book with a new episode. Readers can follow it as a separate section. The heading is plain text rather than an h tag.</p>
    """
    _write_epub_with_ncx(
        tmp_path / "weak-toc-headings.epub",
        title="Weak TOC Fixture",
        documents=[("main", "text/part0000.html", "text/part0000.html", body)],
        spine_ids=["main"],
        toc_entries=[("start", "开始", "text/part0000.html")],
    )

    articles = provider.get_articles("weak-toc-headings.epub")

    assert [article["title"] for article in articles] == [
        "Chapter 1",
        "Chapter 2",
        "Chapter 3",
    ]
    assert all(
        article.get("split_strategy") == "heading_fallback" for article in articles
    )
    assert all(".html" not in article["title"] for article in articles)


def test_generated_front_matter_units_are_filtered_from_visible_units(tmp_path):
    module._epub_cache.clear()
    provider = EpubProvider()
    provider.EPUB_DIR = tmp_path
    provider.LOCAL_CACHE_EPUB_DIR = tmp_path / "cache"
    real_one = (
        "<h1>Chapter One</h1>"
        "<p>Real prose begins here with enough body text for extraction. It has enough sentences for reading and review. It should remain visible as a proper chapter.</p>"
    )
    real_two = (
        "<h1>Chapter Two</h1>"
        "<p>Second chapter prose continues here. It has separate content for learners. It should also remain visible.</p>"
    )
    ad = (
        "<h1>优质App推荐</h1>"
        "<p>Download the companion app today. This promotional page is inserted by the source. It is not part of the book.</p>"
    )
    signup = (
        "<h1>SS_US_adult_signup_front.xhtml</h1>"
        "<p>Sign up for more offers today. This page is source injected front matter. It should not become a reading chapter.</p>"
    )
    chinese_cover = (
        "<h1>封面</h1>"
        "<p>这是电子书封面元数据和出版说明文字，并不是正文阅读章节。它包含足够长的文字，避免只因为长度过短而被跳过。这里继续补充出版来源、封面说明、发行信息和导航提示，确保它会进入解析候选但仍应被前置页规则过滤。</p>"
    )
    write_epub_fixture(
        tmp_path / "front-matter.epub",
        EpubFixtureSpec(
            documents=[
                EpubDocument(
                    "cover",
                    "cover.xhtml",
                    "Cover",
                    '<img src="cover.jpg" alt="Cover"/>',
                ),
                EpubDocument("cover_cn", "cover-cn.xhtml", "封面", chinese_cover),
                EpubDocument("ad", "ad.xhtml", "优质App推荐", ad),
                EpubDocument(
                    "signup",
                    "SS_US_adult_signup_front.xhtml",
                    "SS_US_adult_signup_front.xhtml",
                    signup,
                ),
                EpubDocument("ch1", "ch1.xhtml", "Chapter One", real_one),
                EpubDocument("ch2", "ch2.xhtml", "Chapter Two", real_two),
            ],
            resources=[EpubResource("cover_img", "cover.jpg", b"jpg", "image/jpeg")],
            spine_ids=["cover", "cover_cn", "ad", "signup", "ch1", "ch2"],
        ),
    )

    articles = provider.get_articles("front-matter.epub")

    assert [article["title"] for article in articles] == ["Chapter One", "Chapter Two"]
    assert all(not article.get("is_front_matter") for article in articles)


def test_source_stem_front_matter_title_is_filtered_from_visible_units(tmp_path):
    module._epub_cache.clear()
    provider = EpubProvider()
    provider.EPUB_DIR = tmp_path
    provider.LOCAL_CACHE_EPUB_DIR = tmp_path / "cache"
    issue_page = (
        "<h1>TheEconomist.2026.02.28</h1>"
        "<p>Issue cover metadata for the magazine. It contains publication date and subscription labels. Published this week with navigation text. It is not a real article.</p>"
    )
    article = (
        "<h1>Leaders</h1>"
        "<p>The lead article has enough real prose for parsing. It should be retained as a visible unit. It is not front matter.</p>"
    )
    write_epub_fixture(
        tmp_path / "issue-stem.epub",
        EpubFixtureSpec(
            documents=[
                EpubDocument(
                    "issue",
                    "book_toc.xhtml",
                    "TheEconomist.2026.02.28",
                    issue_page,
                ),
                EpubDocument("leaders", "leaders.xhtml", "Leaders", article),
            ],
            spine_ids=["issue", "leaders"],
        ),
    )

    articles = provider.get_articles("issue-stem.epub")

    assert [article["title"] for article in articles] == ["Leaders"]


def test_candidate_scoring_prefers_spine_over_low_fragment_match_toc():
    provider = EpubProvider()
    toc_candidate = {
        "strategy": "toc_fragment",
        "metrics": {
            "unit_count": 44,
            "useful_unit_count": 44,
            "max_sentence_count": 80,
            "filename_title_count": 0,
            "generated_unit_count": 0,
            "duplicate_title_ratio": 0,
            "fragment_match_rate": 0.25,
        },
        "warnings": ["low_fragment_match_rate"],
    }
    spine_candidate = {
        "strategy": "spine_fallback",
        "metrics": {
            "unit_count": 38,
            "useful_unit_count": 38,
            "max_sentence_count": 149,
            "filename_title_count": 0,
            "generated_unit_count": 1,
            "duplicate_title_ratio": 0,
        },
        "warnings": ["generated_units"],
    }

    assert provider._score_toc_candidate(
        spine_candidate
    ) > provider._score_toc_candidate(toc_candidate)


def test_candidate_scoring_does_not_over_penalize_filtered_front_matter():
    provider = EpubProvider()
    heading_candidate = {
        "strategy": "heading_fallback",
        "metrics": {
            "unit_count": 2,
            "useful_unit_count": 2,
            "max_sentence_count": 542,
            "filename_title_count": 0,
            "generated_unit_count": 0,
            "visible_generated_title_count": 0,
            "duplicate_title_ratio": 0,
        },
        "warnings": ["heading_fallback_used"],
    }
    spine_candidate = {
        "strategy": "spine_fallback",
        "metrics": {
            "unit_count": 22,
            "useful_unit_count": 22,
            "max_sentence_count": 1080,
            "filename_title_count": 0,
            "generated_unit_count": 4,
            "visible_generated_title_count": 0,
            "duplicate_title_ratio": 0,
        },
        "warnings": ["generated_units"],
    }

    assert provider._score_toc_candidate(
        spine_candidate
    ) > provider._score_toc_candidate(heading_candidate)


def test_high_coverage_toc_beats_low_coverage_heading_fallback(tmp_path):
    module._epub_cache.clear()
    provider = EpubProvider()
    provider.EPUB_DIR = tmp_path
    provider.LOCAL_CACHE_EPUB_DIR = tmp_path / "cache"

    heading_body = "".join(
        f"<h1>Chapter {index}</h1>"
        f"<p>Chapter {index} sentence one. Chapter {index} sentence two. "
        f"Chapter {index} sentence three.</p>"
        for index in range(1, 21)
    )
    toc_body = "".join(
        f'<p id="section-{index}">'
        + " ".join(f"Section {index} sentence {sentence}." for sentence in range(1, 11))
        + "</p>"
        for index in range(1, 21)
    )
    toc_entries = [
        (
            f"section-{index}",
            f"Repeated topic {(index - 1) % 10}",
            f"full.xhtml#section-{index}",
        )
        for index in range(1, 21)
    ]
    _write_epub_with_ncx(
        tmp_path / "toc-coverage.epub",
        title="TOC Coverage Fixture",
        documents=[
            ("headings", "headings.xhtml", "Headings", heading_body),
            ("full", "full.xhtml", "Full Content", toc_body),
        ],
        spine_ids=["headings", "full"],
        toc_entries=toc_entries,
    )

    articles = provider.get_articles("toc-coverage.epub")
    report = provider.get_parse_report("toc-coverage.epub")

    assert report["strategy"] == "toc_fragment"
    assert len(articles) == 20
    assert (
        sum(provider.get_block_sentence_count(article) for article in articles) == 200
    )
    assert all(article["fallback_strategy"] == "toc_fragment" for article in articles)


def test_parse_quality_degrades_tiny_heading_fallback_candidate():
    provider = EpubProvider()
    report = {
        "strategy": "heading_fallback",
        "warnings": ["heading_fallback_used"],
        "metrics": {
            "unit_count": 2,
            "useful_unit_count": 2,
            "max_sentence_count": 7,
        },
    }

    assert provider._classify_parse_quality(report) == "degraded"


def test_parse_quality_degrades_numeric_sequence_anomalies():
    provider = EpubProvider()
    metrics = {
        "unit_count": 22,
        "useful_unit_count": 22,
        "max_sentence_count": 251,
        "filename_title_count": 0,
        "generated_unit_count": 0,
        "numeric_sequence_anomaly_count": 2,
    }

    warnings = provider._candidate_warnings("spine_fallback", metrics, None)

    assert "numeric_sequence_anomaly" in warnings
    assert (
        provider._classify_parse_quality({"warnings": warnings, "metrics": metrics})
        == "degraded"
    )


def test_parse_quality_degrades_single_empty_weak_toc_unit():
    provider = EpubProvider()
    report = {
        "strategy": "spine_fallback",
        "warnings": ["weak_toc"],
        "metrics": {
            "unit_count": 1,
            "useful_unit_count": 1,
            "max_sentence_count": 0,
            "empty_unit_count": 1,
        },
    }

    assert provider._classify_parse_quality(report) == "degraded"


def test_candidate_metrics_use_visible_titles_for_numeric_anomalies():
    provider = EpubProvider()
    labels = ["1", "2", "3", "4", "5", "5", "7"]
    units = [
        {
            "title": f"index_split_{index:03d}.html",
            "blocks": provider._extract_structured_blocks(
                BeautifulSoup(
                    f"""
                    <html><body>
                      <p>{label}</p>
                      <p>This chapter has enough prose. It has another sentence. It has a final sentence.</p>
                    </body></html>
                    """,
                    "html.parser",
                )
            ),
            "block_sentence_count": 3,
            "content_profile": "prose",
        }
        for index, label in enumerate(labels)
    ]

    candidate = provider._make_candidate("spine_fallback", units, None)

    assert candidate["metrics"]["numeric_sequence_anomaly_count"] == 2
    assert candidate["metrics"]["sample_titles"]["last"] == ["3", "4", "5", "5", "7"]
    assert "numeric_sequence_anomaly" in candidate["warnings"]


def test_degraded_numeric_sequence_keeps_prose_content_profile():
    provider = EpubProvider()
    labels = ["1", "2", "3", "4", "5", "5", "7"]
    articles = [
        {
            "title": label,
            "blocks": provider._extract_structured_blocks(
                BeautifulSoup(
                    f"""
                    <html><body>
                      <h1>{label}</h1>
                      <p>This chapter has enough prose. It has another sentence. It has a final sentence.</p>
                    </body></html>
                    """,
                    "html.parser",
                )
            ),
            "block_sentence_count": 3,
            "content_profile": "prose",
        }
        for label in labels
    ]

    logical_articles = provider._build_logical_articles(articles, None)

    assert [article["title"] for article in logical_articles] == labels
    assert (
        logical_articles[0]["parse_report"]["metrics"]["numeric_sequence_anomaly_count"]
        == 2
    )
    assert logical_articles[0]["parse_quality_status"] == "degraded"
    assert {article["content_profile"] for article in logical_articles} == {"prose"}


def test_candidate_metrics_count_filename_titles_once():
    provider = EpubProvider()
    candidate = provider._make_candidate(
        "spine_fallback",
        [
            {
                "title": "index_split_000.html",
                "raw_html": "<html><body><p>Chapter 1</p><p>This chapter has enough prose. It has another sentence. It has a final sentence.</p></body></html>",
                "block_sentence_count": 3,
                "content_profile": "prose",
            }
        ],
        None,
    )

    assert candidate["metrics"]["filename_title_count"] == 1


def test_unreliable_spine_fallback_marks_parse_quality_degraded(tmp_path):
    module._epub_cache.clear()
    provider = EpubProvider()
    provider.EPUB_DIR = tmp_path
    provider.LOCAL_CACHE_EPUB_DIR = tmp_path / "cache"
    body = (
        "<p>"
        + "This collapsed chapter has prose but no reliable headings. " * 80
        + "</p>"
    )
    write_epub_fixture(
        tmp_path / "collapsed-spine.epub",
        EpubFixtureSpec(
            documents=[
                EpubDocument("main", "text/part0000.html", "text/part0000.html", body)
            ],
            spine_ids=["main"],
        ),
    )

    articles = provider.get_articles("collapsed-spine.epub")

    assert len(articles) == 1
    assert articles[0]["title"] == "Reading passage 1"
    assert articles[0]["block_sentence_count"] == 80
    assert articles[0]["parse_quality_status"] == "degraded"
    assert "filename_titles" in articles[0]["parse_report"]["warnings"]
    assert "collapsed_units" in articles[0]["parse_report"]["warnings"]


@pytest.mark.asyncio
async def test_epub_provider_fetch_uses_current_source_ids_for_split_units(tmp_path):
    module._epub_cache.clear()
    provider = EpubProvider()
    provider.EPUB_DIR = tmp_path
    provider.LOCAL_CACHE_EPUB_DIR = tmp_path / "cache"
    _write_calibre_fragment_epub(tmp_path / "calibre-fragments.epub")

    bundle = await provider.fetch("calibre-fragments.epub", chapter_index=1)
    stable_id = provider.get_book_id("calibre-fragments.epub")

    assert bundle.id == f"epub:{stable_id}@u{EPUB_UNIT_MODEL_VERSION}:1"
    assert bundle.metadata["unit_model_version"] == EPUB_UNIT_MODEL_VERSION
    assert bundle.metadata["document_path"].endswith("index_split_000.html")
    assert bundle.metadata["start_fragment"] == "filepos200"
    assert bundle.metadata["end_fragment"] == "filepos300"
    assert bundle.metadata["physical_sentence_start"] == 3
    assert bundle.metadata["physical_sentence_end"] == 6


def test_non_split_epub_with_generated_toc_pages_uses_current_source_ids(tmp_path):
    module._epub_cache.clear()
    provider = EpubProvider()
    provider.EPUB_DIR = tmp_path
    provider.LOCAL_CACHE_EPUB_DIR = tmp_path / "cache"
    chapter_one = (
        "<h1>Chapter One</h1>"
        "<p>First chapter has enough prose for indexing. It keeps a stable paragraph. "
        "Readers can study these sentences.</p>"
    )
    contents = (
        "<h1>Contents</h1>"
        '<p><a href="ch1.xhtml">Chapter One table of contents entry with repeated navigation text.</a></p>'
        '<p><a href="ch2.xhtml">Chapter Two table of contents entry with repeated navigation text.</a></p>'
    )
    chapter_two = (
        "<h1>Chapter Two</h1>"
        "<p>Second chapter also has enough prose for indexing. It appears after a "
        "generated contents page. Existing v1 indexes must not be reused.</p>"
    )
    write_epub_fixture(
        tmp_path / "generated-toc-between-chapters.epub",
        EpubFixtureSpec(
            documents=[
                EpubDocument("ch1", "ch1.xhtml", "Chapter One", chapter_one),
                EpubDocument("toc", "contents.xhtml", "Contents", contents),
                EpubDocument("ch2", "ch2.xhtml", "Chapter Two", chapter_two),
            ],
            spine_ids=["ch1", "toc", "ch2"],
        ),
    )

    articles = provider.get_articles("generated-toc-between-chapters.epub")
    entries = build_epub_unit_index_entries(
        provider, "generated-toc-between-chapters.epub"
    )
    stable_id = provider.get_book_id("generated-toc-between-chapters.epub")

    assert [article["title"] for article in articles] == ["Chapter One", "Chapter Two"]
    assert [article.get("unit_model_version") for article in articles] == [
        EPUB_UNIT_MODEL_VERSION,
        EPUB_UNIT_MODEL_VERSION,
    ]
    assert [entry["source_id"] for entry in entries] == [
        f"epub:{stable_id}@u{EPUB_UNIT_MODEL_VERSION}:0",
        f"epub:{stable_id}@u{EPUB_UNIT_MODEL_VERSION}:1",
    ]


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


def test_get_image_exact_and_basename_fallback(tmp_path):
    module._epub_cache.clear()

    provider = EpubProvider()
    provider.EPUB_DIR = tmp_path
    body = "<h1>Chapter</h1><p>" + "Alpha chapter sentence. " * 8 + "</p>"
    write_epub_fixture(
        tmp_path / "x.epub",
        EpubFixtureSpec(
            documents=[EpubDocument("chapter", "Text/ch1.xhtml", "Chapter", body)],
            resources=[
                EpubResource("cover", "images/cover.jpg", b"jpg", "image/jpeg"),
                EpubResource("icon", "audio/icon.png", b"png", "image/png"),
            ],
            spine_ids=["chapter"],
        ),
    )

    exact = provider.get_image("x.epub", "images/cover.jpg")
    by_name = provider.get_image("x.epub", "cover.jpg")
    missing = provider.get_image("x.epub", "missing.jpg")

    assert exact == (b"jpg", "image/jpeg")
    assert by_name == (b"jpg", "image/jpeg")
    assert missing is None


def test_get_image_allows_basename_fallback_only_when_unambiguous(tmp_path):
    module._epub_cache.clear()

    provider = EpubProvider()
    provider.EPUB_DIR = tmp_path
    body = "<h1>Chapter</h1><p>" + "Alpha chapter sentence. " * 8 + "</p>"
    write_epub_fixture(
        tmp_path / "x.epub",
        EpubFixtureSpec(
            documents=[EpubDocument("chapter", "Text/ch1.xhtml", "Chapter", body)],
            resources=[
                EpubResource(
                    "image-panel", "Images/panel.jpg", b"image-panel", "image/jpeg"
                ),
                EpubResource(
                    "other-panel", "Other/panel.jpg", b"other-panel", "image/jpeg"
                ),
                EpubResource("cover", "Images/cover.jpg", b"cover", "image/jpeg"),
            ],
            spine_ids=["chapter"],
        ),
    )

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
    tmp_path,
):
    epub_path = tmp_path / "legacy.epub"
    with ZipFile(epub_path, "w") as zf:
        zf.writestr("META-INF/container.xml", b"<container/>")

    provider = EpubProvider()
    provider.EPUB_DIR = tmp_path
    provider.LOCAL_CACHE_EPUB_DIR = tmp_path / "cache"

    assert provider.get_image("legacy.epub", "META-INF/container.xml") is None
    assert provider.get_image("legacy.epub", "Images/panel.jpg") is None


def test_get_image_rejects_epub_when_package_metadata_is_unavailable(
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

    assert provider.get_image("package-fails.epub", "Images/panel.jpg") is None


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
    assert provider.split_sentences(
        "They came to the corner of St. Peter and Bourbon Street."
    ) == ["They came to the corner of St. Peter and Bourbon Street."]
    assert provider.split_sentences(
        "She waited outside of St. Anne’s Residence another minute."
    ) == ["She waited outside of St. Anne’s Residence another minute."]
    assert provider.split_sentences(
        "It reads: Me in front of Mike’s on 6th St. 1971."
    ) == ["It reads: Me in front of Mike’s on 6th St. 1971."]
    assert provider.split_sentences(
        "Apart from NYC Ferry's St. George route, it is the only direct link."
    ) == ["Apart from NYC Ferry's St. George route, it is the only direct link."]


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


def test_parallel_book_loads_keep_articles_bound_to_their_package(
    monkeypatch, tmp_path
):
    module._epub_cache.clear()

    provider = EpubProvider()
    provider.EPUB_DIR = tmp_path
    provider.LOCAL_CACHE_EPUB_DIR = tmp_path / "cache"
    body = "<h1>{title}</h1><p>" + "Readable chapter sentence. " * 8 + "</p>"
    for name, title, image_bytes in (
        ("alpha", "Alpha", b"alpha-image"),
        ("beta", "Beta", b"beta-image"),
    ):
        write_epub_fixture(
            tmp_path / f"{name}.epub",
            EpubFixtureSpec(
                documents=[
                    EpubDocument(
                        "chapter",
                        f"Text/{name}.xhtml",
                        title,
                        body.format(title=title),
                    )
                ],
                resources=[
                    EpubResource(
                        f"{name}-image",
                        f"Images/{name}.jpg",
                        image_bytes,
                        "image/jpeg",
                    )
                ],
                spine_ids=["chapter"],
            ),
        )

    original_read_resource_bytes = module.read_resource_bytes
    alpha_read_started = threading.Event()
    release_alpha_read = threading.Event()

    def controlled_read_resource_bytes(epub_path, resource_path):
        if Path(epub_path).name == "alpha.epub" and str(resource_path).endswith(
            "alpha.xhtml"
        ):
            alpha_read_started.set()
            assert release_alpha_read.wait(timeout=5)
        return original_read_resource_bytes(epub_path, resource_path)

    monkeypatch.setattr(module, "read_resource_bytes", controlled_read_resource_bytes)

    with ThreadPoolExecutor(max_workers=2) as executor:
        alpha_future = executor.submit(provider.get_articles, "alpha.epub")
        assert alpha_read_started.wait(timeout=5)
        beta_articles = provider.get_articles("beta.epub")
        release_alpha_read.set()
        alpha_articles = alpha_future.result(timeout=5)

    assert [article["title"] for article in alpha_articles] == ["Alpha"]
    assert [article["title"] for article in beta_articles] == ["Beta"]

    fresh_provider = EpubProvider()
    fresh_provider.EPUB_DIR = tmp_path
    fresh_provider.LOCAL_CACHE_EPUB_DIR = tmp_path / "cache"
    assert fresh_provider.get_image("alpha.epub", "Images/alpha.jpg") == (
        b"alpha-image",
        "image/jpeg",
    )


def test_concurrent_cache_miss_for_same_book_parses_once(monkeypatch, tmp_path):
    module._epub_cache.clear()

    provider = EpubProvider()
    provider.EPUB_DIR = tmp_path
    provider.LOCAL_CACHE_EPUB_DIR = tmp_path / "cache"
    body = "<h1>Once</h1><p>" + "Single flight sentence. " * 8 + "</p>"
    write_epub_fixture(
        tmp_path / "once.epub",
        EpubFixtureSpec(
            documents=[EpubDocument("chapter", "Text/once.xhtml", "Once", body)],
            spine_ids=["chapter"],
        ),
    )

    original_read_epub_package = module.read_epub_package
    workers_ready = threading.Barrier(3)
    first_reader_started = threading.Event()
    release_reader = threading.Event()
    parse_call_lock = threading.Lock()
    parse_calls = 0

    def controlled_read_epub_package(epub_path):
        nonlocal parse_calls
        with parse_call_lock:
            parse_calls += 1
        first_reader_started.set()
        assert release_reader.wait(timeout=5)
        return original_read_epub_package(epub_path)

    def load_articles():
        workers_ready.wait(timeout=5)
        return provider.get_articles("once.epub")

    monkeypatch.setattr(module, "read_epub_package", controlled_read_epub_package)

    with ThreadPoolExecutor(max_workers=2) as executor:
        futures = [executor.submit(load_articles) for _ in range(2)]
        workers_ready.wait(timeout=5)
        assert first_reader_started.wait(timeout=5)
        # The first parser is blocked above, giving a duplicate miss enough time to
        # enter the reader when no per-book single-flight boundary exists.
        threading.Event().wait(0.2)
        release_reader.set()
        results = [future.result(timeout=5) for future in futures]

    assert parse_calls == 1
    assert [[article["title"] for article in result] for result in results] == [
        ["Once"],
        ["Once"],
    ]


def test_failed_parse_retries_same_file_without_stale_fast_path(monkeypatch, tmp_path):
    module._epub_cache.clear()

    provider = EpubProvider()
    provider.EPUB_DIR = tmp_path
    provider.LOCAL_CACHE_EPUB_DIR = tmp_path / "cache"
    body = "<h1>Retry</h1><p>" + "Retryable chapter sentence. " * 8 + "</p>"
    write_epub_fixture(
        tmp_path / "retry.epub",
        EpubFixtureSpec(
            documents=[EpubDocument("chapter", "Text/retry.xhtml", "Retry", body)],
            spine_ids=["chapter"],
        ),
    )

    original_read_resource_bytes = module.read_resource_bytes
    failed_once = False

    def flaky_read_resource_bytes(epub_path, resource_path):
        nonlocal failed_once
        if str(resource_path).endswith("retry.xhtml") and not failed_once:
            failed_once = True
            raise OSError("transient read failure")
        return original_read_resource_bytes(epub_path, resource_path)

    monkeypatch.setattr(module, "read_resource_bytes", flaky_read_resource_bytes)

    assert provider.get_articles("retry.epub") == []
    assert [article["title"] for article in provider.get_articles("retry.epub")] == [
        "Retry"
    ]


def test_catalog_signature_and_payload_are_published_atomically(monkeypatch, tmp_path):
    class CoordinatedCatalogCache(dict):
        def __init__(self):
            super().__init__()
            self.first_publisher = None
            self.first_publish_started = threading.Event()
            self.second_publish_finished = threading.Event()
            self.guard = threading.Lock()

        def __setitem__(self, key, value):
            publisher = threading.get_ident()
            wait_for_second = False
            signal_second = False
            with self.guard:
                if key in {"signature", "snapshot"} and self.first_publisher is None:
                    self.first_publisher = publisher
                    dict.__setitem__(self, key, value)
                    self.first_publish_started.set()
                    wait_for_second = key == "signature"
                else:
                    dict.__setitem__(self, key, value)
                    signal_second = publisher != self.first_publisher and key in {
                        "books",
                        "snapshot",
                    }
            if signal_second:
                self.second_publish_finished.set()
            if wait_for_second:
                assert self.second_publish_finished.wait(timeout=5)

    coordinated_cache = CoordinatedCatalogCache()
    monkeypatch.setattr(module, "_book_list_cache", coordinated_cache)

    first_root = tmp_path / "first"
    second_root = tmp_path / "second"
    first_root.mkdir()
    second_root.mkdir()
    (first_root / "alpha.epub").write_bytes(b"alpha")
    (second_root / "beta.epub").write_bytes(b"beta")

    first_provider = EpubProvider()
    first_provider.EPUB_DIR = first_root
    first_provider.LOCAL_CACHE_EPUB_DIR = first_root / "cache"
    second_provider = EpubProvider()
    second_provider.EPUB_DIR = second_root
    second_provider.LOCAL_CACHE_EPUB_DIR = second_root / "cache"

    with ThreadPoolExecutor(max_workers=2) as executor:
        first_future = executor.submit(first_provider.list_books)
        assert coordinated_cache.first_publish_started.wait(timeout=5)
        second_books = second_provider.list_books()
        first_books = first_future.result(timeout=5)

    assert [book["filename"] for book in first_books] == ["alpha.epub"]
    assert [book["filename"] for book in second_books] == ["beta.epub"]
    assert [book["filename"] for book in second_provider.list_books()] == ["beta.epub"]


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


def test_get_articles_uses_package_spine_when_nav_document_is_missing(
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
    assert articles[0]["document_path"] == "Text/chapter.xhtml"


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
        "source_id": f"epub:{book_id}@u{EPUB_UNIT_MODEL_VERSION}:0",
        "chapter_index": 0,
        "fragment": "start",
        "children": [
            {
                "id": "toc-a-section",
                "title": "Section",
                "href": "OEBPS/Text/a.xhtml#section",
                "source_id": f"epub:{book_id}@u{EPUB_UNIT_MODEL_VERSION}:0",
                "chapter_index": 0,
                "fragment": "section",
                "children": [],
            },
            {
                "id": "toc-a-inherited",
                "title": "Inherited Section",
                "href": "OEBPS/Text/nav.xhtml#inherited",
                "source_id": f"epub:{book_id}@u{EPUB_UNIT_MODEL_VERSION}:0",
                "chapter_index": 0,
                "fragment": "inherited",
                "children": [],
            },
        ],
    }
    assert toc[1]["source_id"] == f"epub:{book_id}@u{EPUB_UNIT_MODEL_VERSION}:1"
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
            "source_id": f"epub:{book_id}@u{EPUB_UNIT_MODEL_VERSION}:0",
            "chapter_index": 0,
            "children": [],
        },
        {
            "id": "chapter-1",
            "title": "B",
            "href": "Text/b.xhtml",
            "source_id": f"epub:{book_id}@u{EPUB_UNIT_MODEL_VERSION}:1",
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
        "<p>" + "Alpha chapter sentence with enough prose for extraction. " * 4 + "</p>"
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


def _completed_load_result(filename, articles):
    return module.EpubLoadResult(
        filename=filename,
        package=EpubPackage(
            epub_path=filename,
            opf_path="content.opf",
            opf_dir="",
            title=None,
            layout=None,
            manifest={},
            resources_by_path={},
            spine=[],
        ),
        articles=tuple(articles),
        parse_report={},
    )


@pytest.mark.asyncio
async def test_fetch_validates_arguments_and_chapter_range(monkeypatch):
    provider = EpubProvider()

    with pytest.raises(ValueError, match="filename or source_item_id is required"):
        await provider.fetch()

    load_result = _completed_load_result("x.epub", [])
    monkeypatch.setattr(provider, "_load_epub", lambda _f, **_kwargs: load_result)
    with pytest.raises(ValueError, match="No valid articles"):
        await provider.fetch(filename="x.epub")

    load_result = _completed_load_result(
        "x.epub", [{"title": "t", "full_text": "f", "raw_html": ""}]
    )
    with pytest.raises(IndexError, match="out of range"):
        await provider.fetch(filename="x.epub", chapter_index=3)


@pytest.mark.asyncio
async def test_fetch_builds_content_bundle(monkeypatch):
    provider = EpubProvider()

    blocks = provider._extract_structured_blocks(
        BeautifulSoup(
            "<body><section id='intro'><h1>Intro</h1><p>Hello world.</p></section></body>",
            "html.parser",
        )
    )
    load_result = _completed_load_result(
        "x.epub",
        [
            {
                "title": "Chapter 1",
                "full_text": "Hello world",
                "blocks": blocks,
            }
        ],
    )
    monkeypatch.setattr(provider, "_load_epub", lambda _f, **_kwargs: load_result)
    monkeypatch.setattr(provider, "get_book_id", lambda _f: "bookid")

    bundle = await provider.fetch(filename="x.epub", chapter_index=0)

    assert bundle.id == f"epub:bookid@u{EPUB_UNIT_MODEL_VERSION}:0"
    assert bundle.title == "Chapter 1"
    assert bundle.source_type.value == "epub"
    assert getattr(bundle.blocks[0], "source_fragment", None) == "intro"
    assert bundle.metadata["source_item_id"] == "bookid"
    assert bundle.metadata["toc"] == [
        {
            "id": "chapter-0",
            "title": "Chapter 1",
            "href": None,
            "source_id": f"epub:bookid@u{EPUB_UNIT_MODEL_VERSION}:0",
            "chapter_index": 0,
            "children": [],
        }
    ]
