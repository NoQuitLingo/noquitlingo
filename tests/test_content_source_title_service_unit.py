import pytest

from app.services.content.subscription import source_title_service
from app.services.learning import vocabulary_service, vocabulary_usage_pipeline


class _ForbiddenReadingSessionDB:
    async def execute(self, _stmt):
        raise AssertionError("ReadingSession must not be queried for source titles")


class _FakeEpubProvider:
    def get_book_id(self, filename_or_id):
        _ = filename_or_id
        return "stable-book"

    def get_articles(self, filename_or_id):
        _ = filename_or_id
        return [
            {"title": "Chapter One"},
            {"title": "Chapter Two"},
        ]


def test_derive_source_title_uses_central_source_id_parser_for_structured_ids():
    assert source_title_service.derive_source_title("epub", "epub:stable-book:1") == (
        "stable book"
    )
    assert source_title_service.derive_source_title("audiobook", "audiobook:book_1:2") == (
        "book 1 (Track 2)"
    )
    assert source_title_service.derive_source_title("epub", "epub:book:not-a-number") == (
        "epub:book:not-a-number"
    )


@pytest.mark.asyncio
async def test_resolve_epub_source_title_from_provider_metadata(monkeypatch):
    async def _resolve_filename(db, *, user_id, item_reference):
        _ = (db, user_id, item_reference)
        return "book.epub"

    monkeypatch.setattr(
        source_title_service.source_subscription_service,
        "resolve_user_accessible_epub_filename",
        _resolve_filename,
    )
    monkeypatch.setattr(source_title_service, "EpubProvider", _FakeEpubProvider)

    title = await source_title_service.resolve_source_title(
        db=object(),
        user_id="u1",
        source_type="epub",
        source_id="epub:stable-book:1",
    )

    assert title == "Chapter Two"


@pytest.mark.asyncio
async def test_vocabulary_context_title_does_not_require_reading_session(monkeypatch):
    async def _build_title_map(db, *, user_id, source_keys):
        _ = (db, user_id)
        assert source_keys == {("epub", "epub:stable-book:0")}
        return {("epub", "epub:stable-book:0"): "Chapter One"}

    monkeypatch.setattr(
        vocabulary_service.source_title_service,
        "build_source_title_map",
        _build_title_map,
    )

    title_map, podcast_map = await vocabulary_service._build_source_title_maps(
        db=_ForbiddenReadingSessionDB(),
        user_id="u1",
        source_keys={("epub", "epub:stable-book:0")},
    )

    assert title_map == {("epub", "epub:stable-book:0"): "Chapter One"}
    assert podcast_map == {}


@pytest.mark.asyncio
async def test_vocabulary_usage_title_does_not_require_reading_session(monkeypatch):
    async def _build_title_map(db, *, user_id, source_keys):
        _ = (db, user_id)
        assert source_keys == {("epub", "epub:stable-book:0")}
        return {("epub", "epub:stable-book:0"): "Chapter One"}

    monkeypatch.setattr(
        vocabulary_usage_pipeline.source_title_service,
        "build_source_title_map",
        _build_title_map,
    )

    title_map, podcast_map = await vocabulary_usage_pipeline._build_source_title_maps(
        db=_ForbiddenReadingSessionDB(),
        user_id="u1",
        source_keys={("epub", "epub:stable-book:0")},
    )

    assert title_map == {("epub", "epub:stable-book:0"): "Chapter One"}
    assert podcast_map == {}
