from datetime import UTC, datetime

import pytest
from sqlalchemy import select

from app.models.orm import ContentProgress, ContentProgressCursor
from app.services.content.reading.epub_unit_migration import (
    build_epub_unit_alias_payload,
    migrate_epub_progress_records,
    resolve_epub_unit_alias,
)


def _unit(
    source_id: str,
    unit_index: int,
    *,
    document_path: str,
    start: int,
    end: int,
    title: str = "Chapter",
) -> dict:
    return {
        "source_id": source_id,
        "source_type": "epub",
        "unit_index": unit_index,
        "title": title,
        "progress_unit": "sentence",
        "progress_total": end - start,
        "detail_json": {
            "document_path": document_path,
            "href": document_path,
            "physical_sentence_start": start,
            "physical_sentence_end": end,
        },
    }


def test_aliases_map_split_and_reordered_units_by_physical_sentence():
    old = [_unit("epub:book@u2:4", 4, document_path="Text/a.xhtml", start=0, end=100)]
    new = [
        _unit("epub:book@u3:9", 9, document_path="Text/a.xhtml", start=40, end=100),
        _unit("epub:book@u3:8", 8, document_path="Text/a.xhtml", start=0, end=40),
    ]

    payload = build_epub_unit_alias_payload(old, new)

    first = resolve_epub_unit_alias(payload, "epub:book@u2:4", 12)
    second = resolve_epub_unit_alias(payload, "epub:book@u2:4", 70)
    default = resolve_epub_unit_alias(payload, "epub:book@u2:4")
    assert first is not None
    assert first.source_id == "epub:book@u3:8"
    assert first.anchor_index == 12
    assert first.physical_sentence_index == 12
    assert second is not None
    assert second.source_id == "epub:book@u3:9"
    assert second.anchor_index == 30
    assert second.physical_sentence_index == 70
    assert default is not None
    assert default.source_id == "epub:book@u3:9"
    assert default.anchor_index == 0
    assert payload["stats"] == {
        "old_units": 1,
        "mapped_units": 1,
        "unmapped_units": 0,
        "mapped_sentence_anchors": 100,
        "total_sentence_anchors": 100,
    }


def test_aliases_never_fall_back_to_same_ordinal_for_different_content():
    old = [_unit("epub:book@u2:0", 0, document_path="Text/a.xhtml", start=0, end=20, title="A")]
    new = [_unit("epub:book@u3:0", 0, document_path="Text/b.xhtml", start=0, end=20, title="B")]

    payload = build_epub_unit_alias_payload(old, new)

    assert resolve_epub_unit_alias(payload, "epub:book@u2:0", 5) is None
    assert payload["unmapped_source_ids"] == ["epub:book@u2:0"]


@pytest.mark.asyncio
async def test_progress_and_cursor_migrate_through_split_unit(db_session):
    old = [_unit("epub:book@u2:4", 4, document_path="Text/a.xhtml", start=0, end=100)]
    new = [
        _unit("epub:book@u3:8", 8, document_path="Text/a.xhtml", start=0, end=40),
        _unit("epub:book@u3:9", 9, document_path="Text/a.xhtml", start=40, end=100),
    ]
    aliases = build_epub_unit_alias_payload(old, new)
    now = datetime(2026, 7, 13, tzinfo=UTC)
    db_session.add(
        ContentProgress(
            user_id="u1",
            source_type="epub",
            source_id="epub:book@u2:4",
            anchor_kind="sentence",
            anchor_index=70,
            word_counted_anchor_index=65,
            word_counted_total=300,
            is_completed=False,
            created_at=now,
            updated_at=now,
        )
    )
    db_session.add(
        ContentProgressCursor(
            user_id="u1",
            source_type="epub",
            content_id="epub:book@u2:4",
            track_index=0,
            position_seconds=71,
            duration_seconds=100,
            is_finished=False,
            last_mode="reading",
            locator={
                "kind": "sentence",
                "source_id": "epub:book@u2:4",
                "sentence_index": 70,
                "total_sentences": 100,
            },
            created_at=now,
            updated_at=now,
        )
    )
    await db_session.flush()

    stats = await migrate_epub_progress_records(db_session, aliases)
    await db_session.flush()

    progress = await db_session.scalar(select(ContentProgress))
    cursor = await db_session.scalar(select(ContentProgressCursor))
    assert stats.migrated_progress == 1
    assert stats.migrated_cursors == 1
    assert stats.unmapped_progress == 0
    assert stats.unmapped_cursors == 0
    assert progress is not None
    assert progress.source_id == "epub:book@u3:9"
    assert progress.anchor_index == 30
    assert progress.word_counted_anchor_index == 25
    assert cursor is not None
    assert cursor.content_id == "epub:book@u3:9"
    assert cursor.position_seconds == 31
    assert cursor.duration_seconds == 60
    assert cursor.locator == {
        "kind": "sentence",
        "source_id": "epub:book@u3:9",
        "sentence_index": 30,
        "total_sentences": 60,
        "document_path": "Text/a.xhtml",
        "href": "Text/a.xhtml",
        "physical_sentence_index": 70,
    }


@pytest.mark.asyncio
async def test_unmapped_progress_is_preserved_and_reported(db_session):
    old = [
        _unit(
            "epub:book@u2:0",
            0,
            document_path="Text/missing.xhtml",
            start=0,
            end=20,
            title="Missing",
        )
    ]
    new = [
        _unit(
            "epub:book@u3:0",
            0,
            document_path="Text/different.xhtml",
            start=0,
            end=20,
            title="Different",
        )
    ]
    aliases = build_epub_unit_alias_payload(old, new)
    db_session.add(
        ContentProgress(
            user_id="u1",
            source_type="epub",
            source_id="epub:book@u2:0",
            anchor_kind="sentence",
            anchor_index=10,
            word_counted_total=0,
            is_completed=False,
        )
    )
    await db_session.flush()

    stats = await migrate_epub_progress_records(db_session, aliases)
    progress = await db_session.scalar(select(ContentProgress))

    assert stats.unmapped_progress == 1
    assert progress is not None
    assert progress.source_id == "epub:book@u2:0"
    assert progress.anchor_index == 10
