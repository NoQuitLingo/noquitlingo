import pytest
from fastapi import HTTPException
from sqlalchemy import inspect, select

from app.models.orm import SourceItem, SourceItemUnit

from app.api.routers.content_interfaces import content_bundle, source_shelf
from app.models.content.content_schemas import ContentAnchor
from app.models.content.source_subscription_schemas import LearningMode, OpenItemRequest
from app.services.content.core import content_progress_service
from app.services.content.index import content_index_query_service
from app.services.content.plain_text_local_service import (
    get_plain_text_bundle,
    import_plain_text_content,
)


@pytest.mark.asyncio
async def test_plain_text_bundle_loads_content_from_metadata_only_identity_map(
    db_session,
):
    imported = await import_plain_text_content(
        db_session,
        user_id="owner",
        title="Notes",
        text="First sentence. Second sentence.",
    )
    db_session.expunge_all()
    item = await db_session.scalar(select(SourceItem))
    unit = await db_session.scalar(select(SourceItemUnit))
    assert "detail_json" in inspect(item).unloaded
    assert "detail_json" in inspect(unit).unloaded

    bundle = await get_plain_text_bundle(
        db_session, user_id="owner", source_id=imported["unit"]["source_id"]
    )
    assert bundle["full_text"] == "First sentence. Second sentence."
    assert [sentence["text"] for sentence in bundle["sentences"]] == [
        "First sentence.",
        "Second sentence.",
    ]
    assert bundle["blocks"][0]["text"] == "First sentence. Second sentence."
    with pytest.raises(HTTPException) as denied:
        await get_plain_text_bundle(
            db_session, user_id="other", source_id=imported["unit"]["source_id"]
        )
    assert denied.value.status_code == 404


@pytest.mark.asyncio
async def test_imported_plain_text_uses_indexed_content_contract(db_session):
    result = await import_plain_text_content(
        db_session,
        user_id="local-user",
        title="Desk Notes",
        text="One sentence. Two sentence.\n\nThird sentence.",
        file_name="desk-notes.txt",
        mime_type="text/plain",
    )

    item_id = result["item"]["id"]
    source_id = result["unit"]["source_id"]
    assert item_id.startswith("plain-text-")
    assert source_id == f"plain_text:{item_id}:0"
    assert result["bundle"]["sentence_count"] == 3
    assert result["unit"]["source_type"] == "plain_text"

    catalog = await content_index_query_service.list_indexed_plain_text_catalog(
        db_session,
        user_id="local-user",
    )
    assert catalog[0]["id"] == item_id
    assert catalog[0]["source_id"] == source_id

    units = await content_index_query_service.list_indexed_units(
        db_session,
        user_id="local-user",
        source_type="plain_text",
        item_id=item_id,
        include_status=True,
    )
    unit = units["units"][0]
    assert unit["source_type"] == "plain_text"
    assert unit["sentence_count"] == 3
    assert unit["status"] == "not_started"

    bundle = await content_bundle.get_content_bundle(
        source_id,
        include_sentences=True,
        user_id="local-user",
        db=db_session,
    )
    assert bundle["id"] == source_id
    assert bundle["source_type"] == "plain_text"
    assert [sentence["text"] for sentence in bundle["sentences"]] == [
        "One sentence.",
        "Two sentence.",
        "Third sentence.",
    ]


@pytest.mark.asyncio
async def test_imported_plain_text_is_scoped_to_owner(db_session):
    result = await import_plain_text_content(
        db_session,
        user_id="owner-user",
        title="Private Notes",
        text="Only the owner can read this.",
    )
    item_id = result["item"]["id"]
    source_id = result["unit"]["source_id"]

    owner_catalog = await content_index_query_service.list_indexed_plain_text_catalog(
        db_session,
        user_id="owner-user",
    )
    other_catalog = await content_index_query_service.list_indexed_plain_text_catalog(
        db_session,
        user_id="other-user",
    )

    assert [item["id"] for item in owner_catalog] == [item_id]
    assert other_catalog == []

    with pytest.raises(Exception):
        await content_index_query_service.list_indexed_units(
            db_session,
            user_id="other-user",
            source_type="plain_text",
            item_id=item_id,
        )

    with pytest.raises(Exception):
        await content_bundle.get_content_bundle(
            source_id,
            include_sentences=True,
            user_id="other-user",
            db=db_session,
        )


@pytest.mark.asyncio
async def test_imported_plain_text_is_not_listed_as_epub_for_other_users(db_session):
    result = await import_plain_text_content(
        db_session,
        user_id="owner-user",
        title="Private Notes",
        text="Only the owner can read this.",
    )

    other_epub_catalog = await content_index_query_service.list_indexed_epub_catalog(
        db_session,
        user_id="other-user",
    )

    assert result["item"]["id"] not in {item["id"] for item in other_epub_catalog}


@pytest.mark.asyncio
async def test_same_plain_text_import_by_different_users_keeps_separate_items(
    db_session,
):
    first = await import_plain_text_content(
        db_session,
        user_id="first-user",
        title="Shared Article",
        text="Everyone can import this same article.",
    )
    second = await import_plain_text_content(
        db_session,
        user_id="second-user",
        title="Shared Article",
        text="Everyone can import this same article.",
    )

    first_catalog = await content_index_query_service.list_indexed_plain_text_catalog(
        db_session,
        user_id="first-user",
    )
    second_catalog = await content_index_query_service.list_indexed_plain_text_catalog(
        db_session,
        user_id="second-user",
    )

    assert first["item"]["id"] != second["item"]["id"]
    assert [item["id"] for item in first_catalog] == [first["item"]["id"]]
    assert [item["id"] for item in second_catalog] == [second["item"]["id"]]


@pytest.mark.asyncio
async def test_plain_text_open_and_progress_are_backend_owned(db_session):
    result = await import_plain_text_content(
        db_session,
        user_id="local-user",
        title="Progress Notes",
        text="First. Second. Third.",
    )
    item_id = result["item"]["id"]
    item_db_id = result["unit"]["item_db_id"]
    source_id = result["unit"]["source_id"]

    opened = await source_shelf.open_item(
        item_db_id,
        OpenItemRequest(mode=LearningMode.READING),
        user_id="local-user",
        db=db_session,
    )
    assert opened.path == "/reading"
    assert opened.query == {"book_id": item_id}

    progress = await content_progress_service.save_content_progress(
        db_session,
        user_id="local-user",
        source_type="plain_text",
        source_id=source_id,
        anchor=ContentAnchor(kind="sentence", index=1),
    )
    assert progress.source_type == "plain_text"
    assert progress.source_id == source_id
    assert progress.anchor_index == 1

    units = await content_index_query_service.list_indexed_units(
        db_session,
        user_id="local-user",
        source_type="plain_text",
        item_id=item_id,
        include_status=True,
    )
    assert units["units"][0]["status"] == "in_progress"
    assert units["units"][0]["content_progress"]["current_index"] == 2
