"""The same preview/apply workflow serves each indexed local shelf."""

import json
from contextlib import asynccontextmanager

import pytest
from sqlalchemy import event, select

from app.core.db import get_async_session_factory
from app.main import app
from app.models.core.preferences_orm import UserPreference
from app.services.core import ai_consent
from app.models.orm import (
    ContentSource,
    LibraryEntry,
    SourceItem,
    UserLibraryCollection,
)
from app.services.content.subscription import (
    library_collection_intent_service as service,
)

pytestmark = pytest.mark.integration

SHELVES = [
    ("reading", "book"),
    ("visual-reading", "comic_book"),
    ("audiobook", "audiobook_book"),
]


class MetadataClassifier:
    model_name = "fixture"

    def __init__(self):
        self.calls = []

    def get_async_client(self):
        return self

    async def create_primary_json_completion(self, **kwargs):
        self.calls.append(kwargs)
        assert kwargs["log_message_content"] is False
        payload = json.loads(kwargs["messages"][1]["content"])
        if "available_collections" in payload:
            key = payload["available_collections"][0]["collection_key"]
            return json.dumps(
                {
                    "assignments": [
                        {
                            "i": item["item_id"],
                            "c": [] if item["title"] == "Uncertain" else [key],
                        }
                        for item in payload["books"]
                    ]
                }
            )
        if "confirmed_collections" in payload:
            return json.dumps({"collections": []})
        return json.dumps(
            {"collections": [{"title": "Adventure", "summary": "Adventure stories."}]}
        )


@pytest.fixture
async def collection_client(client, db_session, monkeypatch):
    @asynccontextmanager
    async def sessions():
        yield db_session

    classifier = MetadataClassifier()
    monkeypatch.setattr(service, "llm_service", classifier)
    disclosure = ai_consent.Disclosure("library-fixture", ("Fixture provider",), ())
    monkeypatch.setattr(
        ai_consent, "current_disclosures", lambda: {"library": disclosure}
    )
    db_session.add(
        UserPreference(
            user_id="default_user",
            namespace="ai_consent",
            preferences_json={
                "library": {
                    "enabled": True,
                    "version": disclosure.version,
                    "decided_at": "2026-01-01T00:00:00Z",
                },
            },
        )
    )
    await db_session.flush()
    app.dependency_overrides[get_async_session_factory] = lambda: sessions
    yield client, classifier
    app.dependency_overrides.pop(get_async_session_factory, None)


async def seed_source(db, source_type):
    source = ContentSource(
        source_id=f"builtin:{source_type}:local",
        source_type=source_type,
        title="Fixture shelf",
        status="active",
        detail_json={"provider": "builtin_local"},
    )
    db.add(source)
    await db.flush()
    return source


def item(source, item_type, item_id, title="Adventure", status="active"):
    return SourceItem(
        source_db_id=source.id,
        item_id=item_id,
        item_type=item_type,
        title=title,
        summary="PRIVATE diagnostic /secrets/archive.cbz",
        status=status,
        capabilities_json={},
        resources_json={"secret": "PRIVATE resources"},
        detail_json={
            "local_book_id": item_id,
            "source_format": "epub",
            "format": "cbz",
            "author": "A. Writer",
            "description": "An adventure",
            "narrator": "N. Voice",
            "source_path": "PRIVATE absolute path",
            "full_text": "PRIVATE body",
            "transcript": "PRIVATE transcript",
            "metadata": {
                "series": "Adventure Series",
                "volume": "2",
                "number": "3",
                "writers": ["Comic Writer"],
                "genres": ["Adventure"],
                "tags": ["Space"],
                "language": "en",
                "summary": "An illustrated adventure",
                "error": "PRIVATE archive error",
                "path": "PRIVATE nested path",
            },
        },
    )


def apply_payload(preview):
    return {
        key: preview[key]
        for key in ("source_id", "instruction", "inventory_fingerprint")
    } | {
        "collections": [
            {key: row[key] for key in ("title", "summary", "item_ids")}
            for row in preview["collections"]
        ],
    }


@pytest.mark.parametrize("source_type,item_type", SHELVES)
async def test_preview_apply_filter_and_pending_review(
    collection_client, db_session, source_type, item_type
):
    client, classifier = collection_client
    source = await seed_source(db_session, source_type)
    first = item(source, item_type, "first")
    # Reading already has its established summary mapping.
    first.summary = "An adventure"
    uncertain = item(source, item_type, "uncertain", "Uncertain")
    uncertain.summary = "Insufficient metadata"
    admitted = [
        first,
        uncertain,
        item(source, item_type, "upload", status="processing"),
        item(source, "track", "not-a-shelf-item"),
        item(source, item_type, "removed", status="inactive"),
    ]
    db_session.add_all(admitted)
    await db_session.flush()
    db_session.add_all(
        LibraryEntry(user_id="default_user", source_item_id=book.id)
        for book in admitted
    )
    await db_session.flush()
    endpoint = "/api/content/library-collections/ai"
    response = await client.post(
        f"{endpoint}/preview",
        json={"source_id": source.source_id, "instruction": "Group by topic"},
    )
    assert response.status_code == 200, response.text
    preview = response.json()
    assert preview["collections"][0]["item_ids"] == ["first"]
    assert [row["item_id"] for row in preview["unclassified_items"]] == ["uncertain"]
    assert not list((await db_session.scalars(select(UserLibraryCollection))).all())
    outbound = json.dumps(classifier.calls)
    assert "PRIVATE" not in outbound
    if source_type == "visual-reading":
        assert all(
            value in outbound for value in ("Adventure Series", "Comic Writer", "Space")
        )
        assert preview["collections"][0]["items"][0]["series"] == "Adventure Series"
    if source_type == "audiobook":
        assert "N. Voice" in outbound
        assert preview["collections"][0]["items"][0]["narrator"] == "N. Voice"
    applied = await client.post(f"{endpoint}/apply", json=apply_payload(preview))
    assert applied.status_code == 200, applied.text
    collection_key = applied.json()["collections"][0]["collection_key"]
    shelf_params = {
        "source_id": source.source_id,
        "collection_key": collection_key,
        "items_limit": 1,
    }
    shelf = await client.get("/api/content/local-source-library", params=shelf_params)
    assert shelf.status_code == 200
    assert shelf.headers["cache-control"] == "private, no-store"
    assert [row["item_id"] for row in shelf.json()["sources"][0]["items"]] == ["first"]
    assert shelf.json()["sources"][0]["item_count"] == 1
    new_item = item(source, item_type, "new")
    new_item.summary = "New adventure"
    db_session.add(new_item)
    await db_session.flush()
    db_session.add(LibraryEntry(user_id="default_user", source_item_id=new_item.id))
    await db_session.flush()
    before_get = len(classifier.calls)
    shelf = await client.get(
        "/api/content/local-source-library",
        params={"source_id": source.source_id, "items_limit": 0},
    )
    assert (
        shelf.json()["sources"][0]["classification_status"]["pending_item_count"] == 1
    )
    assert len(classifier.calls) == before_get  # GET never schedules AI.
    pending_response = await client.post(
        f"{endpoint}/pending/preview", json={"source_id": source.source_id}
    )
    assert pending_response.status_code == 200, pending_response.text
    pending = pending_response.json()
    assert pending["existing_collections"][0]["item_ids"] == ["new"]
    pending_apply = await client.post(
        f"{endpoint}/pending/apply",
        json={
            **{
                key: pending[key]
                for key in (
                    "source_id",
                    "inventory_fingerprint",
                    "collection_fingerprint",
                )
            },
            "pending_item_ids": ["new"],
            "proposed_collections": [],
            "existing_assignments": [
                {"collection_key": collection_key, "item_ids": ["new"]}
            ],
        },
    )
    assert pending_apply.status_code == 200, pending_apply.text
    shelf = await client.get(
        "/api/content/local-source-library",
        params={**shelf_params, "search_query": "New", "items_offset": 0},
    )
    assert [row["item_id"] for row in shelf.json()["sources"][0]["items"]] == ["new"]
    assert pending_apply.json()["collections"][0]["item_count"] == 2
    assert pending_apply.json()["unclassified_item_count"] == 1
    rows = list((await db_session.scalars(select(UserLibraryCollection))).all())
    assert all(
        row.user_id == "default_user" and row.source_id == source.source_id
        for row in rows
    )


@pytest.mark.parametrize("source_type,item_type", SHELVES[1:])
async def test_stale_preview_and_foreign_items_cannot_apply(
    collection_client, db_session, source_type, item_type
):
    client, _ = collection_client
    source = await seed_source(db_session, source_type)
    first = item(source, item_type, "first")
    db_session.add(first)
    await db_session.flush()
    db_session.add(LibraryEntry(user_id="default_user", source_item_id=first.id))
    await db_session.flush()
    endpoint = "/api/content/library-collections/ai"
    preview = (
        await client.post(
            f"{endpoint}/preview",
            json={"source_id": source.source_id, "instruction": "Group by topic"},
        )
    ).json()
    forged = apply_payload(preview)
    forged["collections"][0]["item_ids"] = ["not-on-this-shelf"]
    assert (await client.post(f"{endpoint}/apply", json=forged)).status_code == 400
    first.title = "Changed metadata"
    await db_session.flush()
    assert (
        await client.post(f"{endpoint}/apply", json=apply_payload(preview))
    ).status_code == 409
    assert not list((await db_session.scalars(select(UserLibraryCollection))).all())


async def test_collection_memberships_are_isolated_by_source_and_user(
    collection_client, db_session
):
    from app.models.content.source_subscription_schemas import (
        LibraryCollectionAICollection,
    )
    from app.services.content.subscription.source_summary_service import (
        get_local_source_library,
    )

    client, _ = collection_client
    comic = await seed_source(db_session, "visual-reading")
    audio = await seed_source(db_session, "audiobook")
    books = [
        item(comic, "comic_book", "same-id"),
        item(audio, "audiobook_book", "same-id"),
    ]
    db_session.add_all(books)
    await db_session.flush()
    db_session.add_all(
        LibraryEntry(user_id="default_user", source_item_id=book.id) for book in books
    )
    await db_session.flush()
    previews = []
    for source in (comic, audio):
        response = await client.post(
            "/api/content/library-collections/ai/preview",
            json={"source_id": source.source_id, "instruction": "Group by topic"},
        )
        assert response.status_code == 200
        previews.append(response.json())
    assert previews[0]["inventory_fingerprint"] != previews[1]["inventory_fingerprint"]
    result = await client.post(
        "/api/content/library-collections/ai/apply", json=apply_payload(previews[0])
    )
    assert result.status_code == 200
    other_shelf = await get_local_source_library(
        db_session, user_id="default_user", source_id=audio.source_id
    )
    assert other_shelf.sources[0].classification_status is None
    other_user = await get_local_source_library(
        db_session, user_id="second-user", source_id=comic.source_id
    )
    assert other_user.sources[0].classification_status is None
    assert other_user.sources[0].library_collections == []
    assert other_user.sources[0].item_count == 0
    with pytest.raises(service.LibraryCollectionPreviewConflictError):
        await service.apply_library_collection_preview(
            db_session,
            user_id="second-user",
            source_id=comic.source_id,
            instruction="My own grouping",
            inventory_fingerprint=previews[0]["inventory_fingerprint"],
            collections=[
                LibraryCollectionAICollection(
                    title="My Comics", summary="My selection", item_ids=["same-id"]
                )
            ],
        )
    # A separate verified inclusion may reuse bytes, but not the first account's collection state.
    db_session.add(LibraryEntry(user_id="second-user", source_item_id=books[0].id))
    await db_session.flush()
    await service.apply_library_collection_preview(
        db_session,
        user_id="second-user",
        source_id=comic.source_id,
        instruction="My own grouping",
        inventory_fingerprint=previews[0]["inventory_fingerprint"],
        collections=[
            LibraryCollectionAICollection(
                title="My Comics", summary="My selection", item_ids=["same-id"]
            )
        ],
    )
    original = await get_local_source_library(
        db_session, user_id="default_user", source_id=comic.source_id
    )
    assert any(
        row.title == "Adventure" for row in original.sources[0].library_collections
    )
    assert not any(
        row.title == "My Comics" for row in original.sources[0].library_collections
    )


@pytest.mark.parametrize("source_type,item_type", SHELVES)
async def test_metadata_projection_is_bounded_and_diagnostic_free(
    db_session, db_engine, source_type, item_type
):
    source = await seed_source(db_session, source_type)
    book = item(source, item_type, "book")
    book.detail_json["metadata"]["tags"] = ["x" * 500] * 100
    book.detail_json["full_text"] = "PRIVATE" * 20_000
    # Ordinary book summaries remain valid classification copy.
    book.summary = "An adventure"
    db_session.add(book)
    await db_session.flush()
    db_session.add(LibraryEntry(user_id="u1", source_item_id=book.id))
    await db_session.flush()
    selected_columns = []

    def record(_conn, _cursor, _statement, _parameters, context, _many):
        selected_columns.extend(context.compiled.statement.selected_columns)

    event.listen(db_engine.sync_engine, "before_cursor_execute", record)
    try:
        [metadata] = await service._load_visible_books(
            db_session, user_id="u1", source=source
        )
    finally:
        event.remove(db_engine.sync_engine, "before_cursor_execute", record)
    context = service._book_context(metadata).to_prompt_dict()
    assert "PRIVATE" not in json.dumps(context)
    assert context["author"] == (
        "Comic Writer" if source_type == "visual-reading" else "A. Writer"
    )
    if source_type == "visual-reading":
        assert context["tags"] == ["x" * 80]
    assert selected_columns
    assert not any(
        getattr(column, "element", column).compare(payload)
        for column in selected_columns
        for payload in (
            SourceItem.__table__.c.detail_json,
            SourceItem.__table__.c.resources_json,
        )
    )
    assert service._inventory_fingerprint(
        [service._book_context(metadata)], source_id="a"
    ) != service._inventory_fingerprint(
        [service._book_context(metadata)], source_id="b"
    )
