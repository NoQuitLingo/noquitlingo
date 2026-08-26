from pathlib import Path
from types import SimpleNamespace

import pytest

from app.services.content.subscription import source_title_service
from app.services.learning import vocabulary_service, vocabulary_usage_pipeline


class _ForbiddenReadingSessionDB:
    async def execute(self, _stmt):
        raise AssertionError("ReadingSession must not be queried for source titles")


class _RowsResult:
    def __init__(self, rows):
        self._rows = rows

    def all(self):
        return list(self._rows)


class _IndexedTitleDb:
    def __init__(self, *, owner_user_id=None):
        detail_json = {
            "local_book_id": "stable-book",
            "source_format": "epub",
        }
        if owner_user_id is not None:
            detail_json["owner_user_id"] = owner_user_id
        self._item = SimpleNamespace(
            id=10,
            title="Example Book",
            item_type="book",
            detail_json=detail_json,
        )
        self._source = SimpleNamespace(
            source_id="builtin:reading:local",
            source_type="reading",
            detail_json={"provider": "builtin_local"},
        )

    async def execute(self, _stmt):
        return _RowsResult(
            [
                (
                    "epub:stable-book:1",
                    "epub",
                    "Chapter Two",
                    self._item,
                    self._source,
                )
            ]
        )


def test_derive_source_title_uses_central_source_id_parser_for_structured_ids():
    assert source_title_service.derive_source_title("epub", "epub:stable-book:1") == (
        "stable book"
    )
    assert source_title_service.derive_source_title(
        "audiobook", "audiobook:book_1:2"
    ) == ("book 1 (Track 2)")
    assert source_title_service.derive_source_title(
        "epub", "epub:book:not-a-number"
    ) == ("epub:book:not-a-number")


@pytest.mark.asyncio
async def test_resolve_epub_source_title_from_persisted_index():
    title = await source_title_service.resolve_source_title(
        db=_IndexedTitleDb(),
        user_id="u1",
        source_type="epub",
        source_id="epub:stable-book:1",
    )

    assert title == "Chapter Two"


@pytest.mark.asyncio
async def test_resolve_epub_source_title_ignores_legacy_instance_book_owner():
    title = await source_title_service.resolve_source_title(
        db=_IndexedTitleDb(owner_user_id="u2"),
        user_id="u1",
        source_type="epub",
        source_id="epub:stable-book:1",
    )

    assert title == "Chapter Two"


def test_request_title_service_never_parses_epub_files():
    source = Path(
        "app/services/content/subscription/source_title_service.py"
    ).read_text(encoding="utf-8")

    assert "EpubProvider" not in source
    assert "get_articles(" not in source


@pytest.mark.asyncio
async def test_vocabulary_context_title_does_not_require_reading_session(monkeypatch):
    async def _build_title_map(db, *, user_id, source_keys):
        _ = (db, user_id)
        assert source_keys == {("epub", "epub:stable-book:0")}
        return {
            ("epub", "epub:stable-book:0"): source_title_service.SourceTitleInfo(
                source_title="Example Book",
                chapter_title="Chapter One",
            )
        }

    monkeypatch.setattr(
        vocabulary_service.source_title_service,
        "build_source_title_info_map",
        _build_title_map,
    )

    title_map, podcast_map = await vocabulary_service._build_source_title_maps(
        db=_ForbiddenReadingSessionDB(),
        user_id="u1",
        source_keys={("epub", "epub:stable-book:0")},
    )

    assert title_map[("epub", "epub:stable-book:0")].chapter_title == ("Chapter One")
    assert podcast_map == {}


@pytest.mark.asyncio
async def test_vocabulary_usage_title_does_not_require_reading_session(monkeypatch):
    async def _build_title_map(db, *, user_id, source_keys):
        _ = (db, user_id)
        assert source_keys == {("epub", "epub:stable-book:0")}
        return {
            ("epub", "epub:stable-book:0"): source_title_service.SourceTitleInfo(
                source_title="Example Book",
                chapter_title="Chapter One",
            )
        }

    monkeypatch.setattr(
        vocabulary_usage_pipeline.source_title_service,
        "build_source_title_info_map",
        _build_title_map,
    )

    title_map, podcast_map = await vocabulary_usage_pipeline._build_source_title_maps(
        db=_ForbiddenReadingSessionDB(),
        user_id="u1",
        source_keys={("epub", "epub:stable-book:0")},
    )

    assert title_map[("epub", "epub:stable-book:0")].chapter_title == "Chapter One"
    assert podcast_map == {}
