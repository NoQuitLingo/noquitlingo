from unittest.mock import AsyncMock, MagicMock

import pytest
from fastapi import HTTPException

from app.api.routers.learning.review import get_review_context
from app.models.content.content_schemas import (
    BlockType,
    ContentBlock,
    ContentBundle,
    SourceType,
)
from app.core.datetime_utils import utc_now
from app.models.orm import ContentSource, LibraryEntry, SourceItem, SourceItemUnit
from app.services.content.index.content_index_query_service import (
    IndexedEpubResource,
    resolve_indexed_epub_unit_resource,
)
from app.services.core.observability import ApplicationError
from app.services.core.source_id import build_epub_source_id
from app.services.learning import review_context_service as service

SOURCE_ID = build_epub_source_id("book", 1)
ARTIFACT_KEY = "a" * 64


@pytest.fixture
def context_dependencies(monkeypatch):
    db = AsyncMock()
    result = MagicMock()
    result.one_or_none.return_value = (SOURCE_ID, 1, "Target.")
    db.execute.return_value = result
    db.__aenter__.return_value = db
    resource = AsyncMock(
        return_value=IndexedEpubResource(
            filename="local-cache/book.epub",
            artifact_key=ARTIFACT_KEY,
            chapter_index=1,
            source_title="A book",
            chapter_title="A chapter",
        )
    )
    monkeypatch.setattr(service, "resolve_indexed_epub_unit_resource", resource)
    content = AsyncMock(
        return_value=ContentBundle(
            id=SOURCE_ID,
            source_type=SourceType.EPUB,
            title="A chapter",
            metadata={"artifact_key": ARTIFACT_KEY},
            blocks=[
                ContentBlock(
                    type=BlockType.PARAGRAPH,
                    text="Before. Target. After.",
                    sentences=["Before.", "Target.", "After."],
                )
            ],
        )
    )
    monkeypatch.setattr(service.content_service, "get_content", content)
    return db, result, resource, content


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "invalid",
    [
        None,
        "inactive_book",
        "inactive_source",
        "private_text",
        "missing_key",
        "invalid_key",
        "missing_filename",
        "missing_unit",
        "not_owned",
        "removed_entry",
    ],
)
async def test_exact_index_resource_requires_accessible_active_file(
    db_session, invalid
):
    source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Library",
        status="removed" if invalid == "inactive_source" else "active",
    )
    db_session.add(source)
    await db_session.flush()
    book = SourceItem(
        source_db_id=source.id,
        item_id="local-book",
        title="Book",
        item_type="book",
        status="removed" if invalid == "inactive_book" else "active",
        active_epub_artifact_key=None
        if invalid == "missing_key"
        else "bad"
        if invalid == "invalid_key"
        else ARTIFACT_KEY,
        detail_json={
            "local_book_id": "local-book",
            "source_format": "plain_text" if invalid == "private_text" else "epub",
            **(
                {}
                if invalid == "missing_filename"
                else {"epub_filename": "local-cache/book.epub"}
            ),
        },
    )
    db_session.add(book)
    await db_session.flush()
    if invalid != "not_owned":
        db_session.add(
            LibraryEntry(
                user_id="u1",
                source_item_id=book.id,
                status="removed" if invalid == "removed_entry" else "active",
                removed_at=utc_now() if invalid == "removed_entry" else None,
            )
        )
    db_session.add(
        SourceItemUnit(
            source_item_id=book.id,
            source_id=SOURCE_ID,
            source_type="epub",
            unit_index=1,
            title="Chapter",
            progress_unit="sentence",
            progress_total=3,
            status="active",
        )
    )
    await db_session.flush()
    resource = await resolve_indexed_epub_unit_resource(
        db_session,
        "epub:missing@u8:1" if invalid == "missing_unit" else SOURCE_ID,
        user_id="u1",
    )
    if invalid:
        assert resource is None
    else:
        assert resource == IndexedEpubResource(
            filename="local-cache/book.epub",
            artifact_key=ARTIFACT_KEY,
            chapter_index=1,
            source_title="Book",
            chapter_title="Chapter",
        )


@pytest.mark.asyncio
async def test_get_review_context_epub(context_dependencies):
    db, _, resource, content = context_dependencies
    response = await get_review_context(
        item_id=1, user_id="u1", session_factory=lambda: db
    )
    assert response.target_sentence == "Target."
    assert response.previous_sentence == "Before."
    assert response.next_sentence == "After."
    assert response.source_title == "A book"
    assert response.chapter_title == "A chapter"
    resource.assert_awaited_once_with(db, SOURCE_ID, user_id="u1")
    content.assert_awaited_once_with(
        source_type=SourceType.EPUB,
        filename="local-cache/book.epub",
        chapter_index=1,
        expected_artifact_key=ARTIFACT_KEY,
    )


@pytest.mark.asyncio
async def test_get_review_context_not_found(context_dependencies):
    db, result, resource, content = context_dependencies
    result.one_or_none.return_value = None
    with pytest.raises(HTTPException) as exc:
        await get_review_context(item_id=999, user_id="u1", session_factory=lambda: db)
    assert exc.value.status_code == 404
    statement = str(db.execute.call_args.args[0])
    assert "sentence_review_items.user_id =" in statement
    resource.assert_not_awaited()
    content.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize("source_id", [SOURCE_ID, "manual:sentence"])
async def test_missing_or_unsupported_source_never_loads_unpinned_content(
    context_dependencies, source_id
):
    db, result, resource, content = context_dependencies
    result.one_or_none.return_value = (source_id, 1, "Target.")
    resource.return_value = None
    response = await get_review_context(
        item_id=1, user_id="u1", session_factory=lambda: db
    )
    assert response.target_sentence == "Target."
    assert response.previous_sentence is None
    assert response.next_sentence is None
    content.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "position,sentences,expected",
    [
        (0, ["Before.", "Target.", "After."], ("Before.", "After.")),
        (99, ["Before.", "Target.", "After."], ("Before.", "After.")),
        (0, ["Different.", "Missing.", "Sentence."], (None, None)),
        (0, ["Before.", "Target.", "Target."], (None, None)),
        (1, ["Before.", "Target.", "Target."], ("Before.", "Target.")),
        (0, ["Target.", "After."], (None, "After.")),
        (1, ["Before.", "Target."], ("Before.", None)),
    ],
)
async def test_context_validates_target_before_selecting_neighbors(
    context_dependencies, position, sentences, expected
):
    db, result, _, content = context_dependencies
    result.one_or_none.return_value = (SOURCE_ID, position, "Target.")
    content.return_value.blocks[0].sentences = sentences
    response = await get_review_context(
        item_id=1, user_id="u1", session_factory=lambda: db
    )
    assert (response.previous_sentence, response.next_sentence) == expected


@pytest.mark.asyncio
@pytest.mark.parametrize("failure", ["provider", "source_id", "artifact"])
async def test_content_failure_is_retryable_not_an_empty_success(
    context_dependencies, failure
):
    db, _, _, content = context_dependencies
    if failure == "provider":
        content.side_effect = OSError("private file error")
    elif failure == "source_id":
        content.return_value.id = build_epub_source_id("book", 2)
    else:
        content.return_value.metadata["artifact_key"] = "b" * 64
    with pytest.raises(ApplicationError) as exc:
        await get_review_context(item_id=1, user_id="u1", session_factory=lambda: db)
    assert exc.value.status_code == 503
    assert exc.value.code == "review.context.unavailable"
