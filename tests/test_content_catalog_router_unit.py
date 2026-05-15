from datetime import datetime
from types import SimpleNamespace
from typing import Any, cast

import pytest
from fastapi import HTTPException

from app.api.routers.content_interfaces import content_catalog as router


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


def _patch_epub_provider(monkeypatch, provider_cls):
    import app.services.content_providers.epub_provider as epub_provider_module

    monkeypatch.setattr(epub_provider_module, "EpubProvider", provider_cls)


@pytest.mark.asyncio
async def test_get_content_catalog_and_units_endpoints(monkeypatch):
    monkeypatch.setattr(
        router,
        "list_epub_books",
        lambda allowed_filenames=None: {
            "books": [
                {"id": "book-1", "filename": "book-1.epub", "title": "Book One"},
                {"id": "book-2", "filename": "book-2.epub", "title": "Book Two"},
            ]
        },
    )
    monkeypatch.setattr(
        router,
        "list_epub_articles",
        lambda filename: {
            "total_articles": 1,
            "articles": [{"source_id": f"epub:{filename}:0", "title": "Unit A"}],
            "toc": [{"id": "toc-a", "title": "Unit A", "children": []}],
        },
    )

    async def _list_access(_db, user_id):
        return {"book-1.epub" if user_id == "u1" else "book-2.epub"}

    monkeypatch.setattr(
        router.source_subscription_service,
        "list_accessible_epub_filenames",
        _list_access,
    )

    async def _resolve(_db, user_id=None, item_reference=None, **_kwargs):
        _ = user_id
        return item_reference

    monkeypatch.setattr(
        router.source_subscription_service,
        "resolve_user_accessible_epub_filename",
        _resolve,
    )

    catalog = await router.get_content_catalog("epub", "u1", cast(Any, _FakeDB([])))
    assert catalog["items"][0]["id"] == "book-1"

    units = await router.get_content_units(
        "epub", "book-1", "u1", cast(Any, _FakeDB([]))
    )
    assert units["title"] == "Book One"
    assert units["units"][0]["source_id"] == "epub:book-1:0"
    assert units["toc"] == [{"id": "toc-a", "title": "Unit A", "children": []}]

    with pytest.raises(HTTPException) as exc:
        await router.get_content_catalog("podcast", "u1", cast(Any, _FakeDB([])))
    assert exc.value.status_code == 400


@pytest.mark.asyncio
async def test_get_content_catalog_and_units_supports_comic(monkeypatch):
    class _Provider:
        def list_books(self):
            return [
                {
                    "id": "comic-id",
                    "filename": "comic.cbz",
                    "title": "Comic",
                    "page_count": 2,
                    "cover_asset_path": "pages/0",
                    "thumbnail_url": "/api/content/asset?source_id=comic:comic-id:0&path=pages/0",
                    "metadata": {"title": "Comic"},
                }
            ]

        def resolve_item_reference(self, item_reference):
            return "comic.cbz" if item_reference in {"comic-id", "comic.cbz"} else None

        def get_units(self, filename):
            assert filename == "comic.cbz"
            return {
                "source_type": "comic",
                "item_id": "comic-id",
                "title": "Comic",
                "total_units": 1,
                "toc": [],
                "units": [{"source_id": "comic:comic-id:0", "progress_unit": "page"}],
            }

    monkeypatch.setattr(router, "ComicProvider", _Provider)

    catalog = await router.get_content_catalog(
        "comic", "u1", cast(Any, _FakeDB([_ExecResult([])]))
    )
    assert catalog["items"][0]["id"] == "comic-id"
    assert catalog["items"][0]["source_id"] == "comic:comic-id:0"
    assert catalog["items"][0]["card_state"] == "new"
    assert catalog["items"][0]["progress"] is None

    units = await router.get_content_units("comic", "comic-id", "u1", cast(Any, _FakeDB([])))
    assert units["units"][0]["source_id"] == "comic:comic-id:0"


@pytest.mark.asyncio
async def test_get_comic_catalog_includes_progress_and_missing_file_history(monkeypatch):
    updated_at = datetime(2026, 5, 5, 9, 30)

    class _Provider:
        def list_books(self):
            return [
                {
                    "id": "comic-id",
                    "filename": "comic.cbz",
                    "title": "Comic",
                    "format": "cbz",
                    "page_count": 4,
                    "cover_asset_path": "pages/0",
                    "thumbnail_url": "/api/content/asset?source_id=comic:comic-id:0&path=pages/0",
                    "metadata": {},
                }
            ]

    monkeypatch.setattr(router, "ComicProvider", _Provider)

    db = _FakeDB(
        [
            _ExecResult(
                [
                    SimpleNamespace(
                        source_id="comic:comic-id:0",
                        anchor_kind="page",
                        anchor_index=1,
                        is_completed=False,
                        completed_at=None,
                        updated_at=updated_at,
                    ),
                    SimpleNamespace(
                        source_id="comic:missing-id:0",
                        anchor_kind="page",
                        anchor_index=2,
                        is_completed=False,
                        completed_at=None,
                        updated_at=updated_at,
                    ),
                ]
            )
        ]
    )

    catalog = await router.get_content_catalog("comic", "u1", cast(Any, db))

    assert catalog["items"][0]["card_state"] == "continue"
    assert catalog["items"][0]["native_progress_label"] == "Page 2/4"
    missing = catalog["items"][1]
    assert missing["id"] == "missing-id"
    assert missing["card_state"] == "unreadable"
    assert missing["metadata"]["problem_reason"] == "missing_file"
    assert missing["progress"]["anchor"] == {"kind": "page", "index": 2}


@pytest.mark.asyncio
async def test_get_content_units_requires_access(monkeypatch):
    async def _resolve(_db, user_id=None, item_reference=None, **_kwargs):
        _ = (user_id, item_reference)
        return None

    monkeypatch.setattr(
        router.source_subscription_service,
        "resolve_user_accessible_epub_filename",
        _resolve,
    )

    with pytest.raises(HTTPException) as exc:
        await router.get_content_units("epub", "book-1", "u1", cast(Any, _FakeDB([])))
    assert exc.value.status_code == 404


@pytest.mark.asyncio
async def test_get_content_units_with_status_requires_access(monkeypatch):
    async def _resolve(_db, user_id=None, item_reference=None, **_kwargs):
        _ = (user_id, item_reference)
        return None

    monkeypatch.setattr(
        router.source_subscription_service,
        "resolve_user_accessible_epub_filename",
        _resolve,
    )

    with pytest.raises(HTTPException) as exc:
        await router.get_content_units_with_status(
            "epub", "book-1", "u1", cast(Any, _FakeDB([]))
        )
    assert exc.value.status_code == 404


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

    import app.services.content.content_analysis as analysis_module

    class _AnalysisService:
        async def get_cached_overviews(self, _titles):
            import hashlib

            h = hashlib.md5("B".encode("utf-8")).hexdigest()
            return {h: {"key_topics": ["topic-b"], "difficulty_hint": "medium"}}

    monkeypatch.setattr(analysis_module, "content_analysis_service", _AnalysisService())

    study_rows = [
        SimpleNamespace(
            source_id="epub:book-1:1",
            studied_count=2,
            clear_count=1,
            unclear_count=1,
            max_index=2,
            last_studied_at=datetime(2026, 1, 2, 9, 0, 0),
        ),
        SimpleNamespace(
            source_id="epub:book-1:3",
            studied_count=6,
            clear_count=6,
            unclear_count=0,
            max_index=6,
            last_studied_at=datetime(2026, 1, 3, 9, 0, 0),
        ),
    ]
    progress_rows = [
        SimpleNamespace(
            source_id="epub:book-1:2",
            anchor_kind="sentence",
            anchor_index=3,
            updated_at=datetime(2026, 1, 4, 9, 0, 0),
        ),
        SimpleNamespace(
            source_id="epub:book-1:3",
            anchor_kind="sentence",
            anchor_index=1,
            updated_at=datetime(2026, 1, 5, 9, 0, 0),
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
    assert b["topics"] == ["topic-b"]
    assert b["difficulty_hint"] == "medium"
    assert "reading_sessions" not in b

    c = next(a for a in result["articles"] if a["title"] == "C")
    assert c["content_progress"] == {
        "anchor": {"kind": "sentence", "index": 3},
        "current_index": 4,
        "total": 4,
        "updated_at": "2026-01-04T09:00:00",
    }
    assert c["topics"] == []
    assert c["difficulty_hint"] == ""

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

    import app.services.content.content_analysis as analysis_module

    class _AnalysisService:
        async def get_cached_overviews(self, _titles):
            return {}

    monkeypatch.setattr(analysis_module, "content_analysis_service", _AnalysisService())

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

    import app.services.content.content_analysis as analysis_module

    class _AnalysisService:
        async def get_cached_overviews(self, _titles):
            return {}

    monkeypatch.setattr(analysis_module, "content_analysis_service", _AnalysisService())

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
    review_rows = [SimpleNamespace(source_id="epub:book.epub:0", review_count=3)]

    db = cast(
        Any,
        _FakeDB(
            [
                _ExecResult(study_rows),
                _ExecResult(progress_rows),
                _ExecResult(review_rows),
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
