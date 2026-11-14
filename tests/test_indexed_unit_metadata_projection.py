import pytest
from sqlalchemy import select

from app.models.orm import ContentSource, SourceItem, SourceItemUnit
from app.services.content.index.content_index_query_service import _unit_metadata_object


@pytest.mark.asyncio
@pytest.mark.parametrize("object_document", [True, False])
async def test_finite_unit_metadata_projection_preserves_json_types_and_presence(
    db_session,
    object_document,
):
    expected = {
        "text": '{"looks_like": "json"}',
        "enabled": True,
        "disabled": False,
        "explicit_null": None,
        "integer": 7,
        "fraction": 1.5,
        "object": {"nested": True},
        "array": [1, False, None, {"nested": "value"}],
    }
    fields = (*expected, "absent")
    document = (
        {**expected, "discarded_payload": "x" * 65536}
        if object_document
        else ["not", "metadata"]
    )
    source = ContentSource(
        source_id="metadata-projection",
        source_type="reading",
        title="Metadata projection",
    )
    db_session.add(source)
    await db_session.flush()
    item = SourceItem(
        source_db_id=source.id,
        item_id="metadata-projection",
        title="Metadata projection",
        item_type="book",
    )
    db_session.add(item)
    await db_session.flush()
    unit = SourceItemUnit(
        source_item_id=item.id,
        source_id="epub:metadata-projection@u5:0",
        source_type="epub",
        unit_index=0,
        title="Metadata projection",
        progress_unit="sentence",
        detail_json=document,
    )
    db_session.add(unit)
    await db_session.flush()

    projected = await db_session.scalar(
        select(_unit_metadata_object(db_session, fields))
        .select_from(SourceItemUnit)
        .where(SourceItemUnit.id == unit.id)
    )

    assert (projected or {}) == (expected if object_document else {})
