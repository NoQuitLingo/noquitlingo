import pytest

from app.services.content.subscription import source_title_service
from app.services.learning import vocabulary_title_backfill_service as service


@pytest.mark.asyncio
async def test_indexed_history_backfill_uses_indexed_metadata():
    indexed = source_title_service.SourceTitleInfo(
        source_title="Example Book",
        chapter_title="Chapter One",
    )

    result = await service.resolve_title_info_for_backfill(
        object(),
        user_id="u1",
        source_type="epub",
        source_id="epub:stable-book:0",
        indexed_info=indexed,
    )

    assert result is indexed


@pytest.mark.asyncio
async def test_unresolved_history_backfill_does_not_persist_derived_id():
    result = await service.resolve_title_info_for_backfill(
        object(),
        user_id="u1",
        source_type="epub",
        source_id="epub:legacy-book:3",
    )

    assert result.source_title is None
    assert result.chapter_title is None
    assert result.canonical_source_id == "epub:legacy-book:3"
