import pytest
from sqlalchemy import func, select

from app.models.orm import ContentIndexState, ContentSource, SourceItem, SourceItemUnit
from app.services.content.index.content_index_repository import (
    allocate_generation,
    cleanup_stale_units,
    finish_generation,
    upsert_source_item_unit,
)


async def _source_item(db_session) -> SourceItem:
    source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local Reading",
    )
    db_session.add(source)
    await db_session.flush()
    item = SourceItem(
        source_db_id=source.id,
        item_id="book.epub",
        title="Book",
        item_type="book",
        status="active",
    )
    db_session.add(item)
    await db_session.flush()
    return item


@pytest.mark.asyncio
async def test_allocate_generation_creates_state_and_increments(db_session):
    first = await allocate_generation(db_session, "reading", "startup")
    second = await allocate_generation(db_session, "reading", "manual")

    assert first == 1
    assert second == 2

    state = await db_session.scalar(
        select(ContentIndexState).where(ContentIndexState.scope == "reading")
    )
    assert state is not None
    assert state.generation == 2
    assert state.status == "running"
    assert state.rerun_requested is False
    assert state.last_reason == "manual"


@pytest.mark.asyncio
async def test_upsert_source_item_unit_is_idempotent_for_item_and_index(db_session):
    item = await _source_item(db_session)
    payload = {
        "source_id": "epub:stable-book:0",
        "source_type": "epub",
        "title": "Chapter 1",
        "preview": "Hello",
        "progress_unit": "sentence",
        "progress_total": 12,
        "word_count": 1200,
        "content_profile": "prose",
        "capabilities_json": {"sentence_study": True},
        "detail_json": {"filename": "book.epub"},
        "status": "active",
    }

    first = await upsert_source_item_unit(
        db_session,
        source_item_id=item.id,
        unit_index=0,
        payload=payload,
        generation=1,
    )
    second = await upsert_source_item_unit(
        db_session,
        source_item_id=item.id,
        unit_index=0,
        payload={
            **payload,
            "title": "Chapter One",
            "progress_total": 14,
            "word_count": 1400,
        },
        generation=2,
    )

    count = await db_session.scalar(select(func.count(SourceItemUnit.id)))
    assert count == 1
    assert second.id == first.id
    assert second.title == "Chapter One"
    assert second.progress_total == 14
    assert second.word_count == 1400
    assert second.indexed_generation == 2


@pytest.mark.asyncio
async def test_cleanup_stale_units_marks_missing_units_inactive_when_generation_matches(
    db_session,
):
    item = await _source_item(db_session)
    generation = await allocate_generation(db_session, "reading", "scan")
    await finish_generation(db_session, "reading", generation, {"ok": True})
    current = await upsert_source_item_unit(
        db_session,
        source_item_id=item.id,
        unit_index=0,
        payload={
            "source_id": "epub:stable-book:0",
            "source_type": "epub",
            "title": "Chapter 1",
            "progress_unit": "sentence",
            "progress_total": 10,
        },
        generation=generation,
    )
    stale = await upsert_source_item_unit(
        db_session,
        source_item_id=item.id,
        unit_index=1,
        payload={
            "source_id": "epub:stable-book:1",
            "source_type": "epub",
            "title": "Old Chapter",
            "progress_unit": "sentence",
            "progress_total": 8,
        },
        generation=generation - 1,
    )

    changed = await cleanup_stale_units(
        db_session,
        scope="reading",
        source_item_ids=[item.id],
        generation=generation,
    )

    await db_session.refresh(current)
    await db_session.refresh(stale)
    assert changed == 1
    assert current.status == "active"
    assert stale.status == "inactive"


@pytest.mark.asyncio
async def test_cleanup_stale_units_skips_when_state_has_newer_generation(db_session):
    item = await _source_item(db_session)
    generation = await allocate_generation(db_session, "reading", "scan")
    await finish_generation(db_session, "reading", generation + 1, {"ok": True})
    stale = await upsert_source_item_unit(
        db_session,
        source_item_id=item.id,
        unit_index=1,
        payload={
            "source_id": "epub:stable-book:1",
            "source_type": "epub",
            "title": "Old Chapter",
            "progress_unit": "sentence",
            "progress_total": 8,
        },
        generation=generation - 1,
    )

    changed = await cleanup_stale_units(
        db_session,
        scope="reading",
        source_item_ids=[item.id],
        generation=generation,
    )

    await db_session.refresh(stale)
    assert changed == 0
    assert stale.status == "active"
