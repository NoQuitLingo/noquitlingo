"""Unit summaries keep progress locators separate from rich indexed content."""

import pytest
from sqlalchemy import select

from app.models.orm import ContentSource, SourceItem, SourceItemUnit
from app.services.content.core.source_unit_reads import (
    source_unit_summary_columns,
    source_unit_summary_from_row,
)


@pytest.mark.asyncio
@pytest.mark.parametrize("include_locator", [False, True])
async def test_unit_summary_projects_only_explicit_progress_fields(
    db_session, include_locator
):
    source = ContentSource(
        source_id="unit-summary", source_type="reading", title="Book"
    )
    db_session.add(source)
    await db_session.flush()
    item = SourceItem(source_db_id=source.id, item_id="book", title="Book")
    db_session.add(item)
    await db_session.flush()
    spans = [
        {
            "document_path": "Text/second.xhtml",
            "logical_start": 3,
            "logical_end": 7,
            "physical_start": 0,
        }
    ]
    unit = SourceItemUnit(
        source_item_id=item.id,
        source_id="epub:book:0",
        source_type="epub",
        unit_index=0,
        title="Chapter",
        progress_unit="sentence",
        progress_total=7,
        indexed_generation=4,
        detail_json={
            "artifact_key": "a" * 64,
            "document_revision": "sha256:" + "b" * 64,
            "document_path": "Text/first.xhtml",
            "physical_sentence_start": 2,
            "document_spans": spans,
            "rich_document": {"blocks": ["unused body"]},
        },
    )
    db_session.add(unit)
    await db_session.flush()

    statement = select(
        *source_unit_summary_columns(
            include_locator=include_locator, include_revision=True
        )
    ).where(SourceItemUnit.id == unit.id)
    row = (await db_session.execute(statement)).mappings().one()
    summary = source_unit_summary_from_row(row)

    assert "detail_json" not in statement.selected_columns
    assert summary.source_id == "epub:book:0"
    assert (
        summary.progress_unit,
        summary.progress_total,
        summary.indexed_generation,
    ) == (
        "sentence",
        7,
        4,
    )
    assert summary.artifact_key == "a" * 64
    assert summary.document_revision == "sha256:" + "b" * 64
    if include_locator:
        assert summary.locator_fields == {
            "document_path": "Text/first.xhtml",
            "href": None,
            "toc_href": None,
            "start_fragment": None,
            "end_fragment": None,
            "physical_sentence_start": 2,
            "document_spans": spans,
        }
    else:
        assert summary.locator_fields == {}
