"""Metadata-safe ORM defaults and explicit content loading are read contracts."""

import pytest
from sqlalchemy import inspect, select
from sqlalchemy.exc import InvalidRequestError

from app.models.orm import ContentSource, SourceItem, SourceItemUnit
from app.services.content.core.content_payloads import (
    get_source_item_content,
    source_unit_content_options,
)


@pytest.mark.asyncio
async def test_indexed_payloads_require_explicit_content_reads(db_session):
    source = ContentSource(
        source_id="builtin:read-contract",
        source_type="reading",
        title="Read contract fixture",
    )
    db_session.add(source)
    await db_session.flush()
    body = {"source_format": "epub", "unrelated_payload": "x" * 1024 * 1024}
    item = SourceItem(
        source_db_id=source.id,
        item_id="read-contract",
        item_type="book",
        title="Small title",
        detail_json=body,
        resources_json={"native": [{"resource_id": "fixture-resource"}]},
    )
    db_session.add(item)
    await db_session.flush()
    unit = SourceItemUnit(
        source_item_id=item.id,
        source_id="epub:read-contract:0",
        source_type="epub",
        unit_index=0,
        title="Small chapter",
        progress_unit="sentence",
        progress_total=1,
        detail_json={
            "full_text": "Required content",
            "unrelated_payload": body["unrelated_payload"],
        },
    )
    db_session.add(unit)
    await db_session.flush()
    item_id, unit_id = item.id, unit.id
    db_session.expunge_all()

    item_statement = select(SourceItem).where(SourceItem.id == item_id)
    unit_statement = select(SourceItemUnit).where(SourceItemUnit.id == unit_id)
    assert "source_items.detail_json" not in str(item_statement)
    assert "source_items.resources_json" not in str(item_statement)
    assert "source_item_units.detail_json" not in str(unit_statement)

    metadata_item = await db_session.scalar(item_statement)
    metadata_unit = await db_session.scalar(unit_statement)
    assert metadata_item.title == "Small title"
    assert metadata_unit.title == "Small chapter"
    assert {"detail_json", "resources_json"} <= inspect(metadata_item).unloaded
    assert "detail_json" in inspect(metadata_unit).unloaded
    with pytest.raises(InvalidRequestError, match="raiseload"):
        _ = metadata_item.detail_json
    with pytest.raises(InvalidRequestError, match="raiseload"):
        _ = metadata_item.resources_json
    with pytest.raises(InvalidRequestError, match="raiseload"):
        _ = metadata_unit.detail_json

    content_item = await get_source_item_content(db_session, item_id)
    assert content_item is metadata_item
    assert content_item.detail_json == body
    assert content_item.resources_json == {
        "native": [{"resource_id": "fixture-resource"}]
    }
    content_unit = await db_session.scalar(
        unit_statement.options(source_unit_content_options())
    )
    assert content_unit is metadata_unit
    assert content_unit.detail_json["full_text"] == "Required content"

    # Publication locks refresh metadata. A later writer must deliberately
    # reacquire content rather than relying on a previous identity-map load.
    await db_session.scalar(item_statement.execution_options(populate_existing=True))
    assert "detail_json" in inspect(metadata_item).unloaded
    assert await get_source_item_content(db_session, item_id) is metadata_item
    assert metadata_item.detail_json == body
