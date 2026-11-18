from pathlib import Path
import pytest
from sqlalchemy import event

from tests.review_test_factory import readable_review_source

from app.services.content.subscription import source_title_service
from app.services.learning import vocabulary_usage_pipeline


class _ForbiddenReadingSessionDB:
    async def execute(self, _stmt):
        raise AssertionError("ReadingSession must not be queried for source titles")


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
async def test_indexed_titles_use_exact_admitted_ids_without_content_payloads(
    db_session, db_engine
):
    current_id = "epub:0123456789abcdef@u8:1"
    obsolete_id = "epub:0123456789abcdef@u7:1"
    _source, item, unit = await readable_review_source(
        db_session, source_id=current_id, user_id="u1"
    )
    item.title = "Example Book"
    item.detail_json = {
        "source_format": "epub",
        "owner_user_id": "u2",  # Imported inclusion, not JSON owner, admits u1.
        "irrelevant_alias_graph": "x" * 100_000,
    }
    unit.title = "Chapter Two"
    await db_session.flush()
    statements = []

    def record(_conn, _cursor, statement, _parameters, _context, _many):
        statements.append(statement.lower())

    event.listen(db_engine.sync_engine, "before_cursor_execute", record)
    try:
        titles = await source_title_service.build_source_title_info_map(
            db_session,
            user_id="u1",
            source_keys={("epub", current_id), ("epub", obsolete_id)},
        )
        denied = await source_title_service.build_source_title_info_map(
            db_session, user_id="u2", source_keys={("epub", current_id)}
        )
    finally:
        event.remove(db_engine.sync_engine, "before_cursor_execute", record)

    assert titles == {
        ("epub", current_id): source_title_service.SourceTitleInfo(
            source_title="Example Book",
            chapter_title="Chapter Two",
            canonical_source_id=current_id,
        )
    }
    assert denied == {}
    assert len(statements) == 2, "No artifact-prefix chapter scan for a missing ID"
    assert all(
        "detail_json" not in sql and "resources_json" not in sql for sql in statements
    )


def test_request_title_service_never_parses_epub_files():
    source = Path(
        "app/services/content/subscription/source_title_service.py"
    ).read_text(encoding="utf-8")

    assert "EpubProvider" not in source
    assert "get_articles(" not in source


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
