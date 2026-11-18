# ruff: noqa: F811 -- shared parameterized pytest fixture
"""Comic history decorates current membership; it never grants membership."""

from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone

from fastapi import FastAPI, Request
from httpx import ASGITransport, AsyncClient
import pytest
import pytest_asyncio
from sqlalchemy import event, inspect, select

from app.api.routers.content_interfaces import content_catalog
from app.models.content.content_orm import ContentSource, SourceItem, SourceItemUnit
from app.models.content.library_entry_orm import LibraryEntry
from app.models.learning.learning_orm import ContentProgress
from app.services.content.core.library_entries import (
    include_verified_item,
    remove_library_entry,
)
from app.services.content.index import content_index_query_service
from app.services.content_providers.comic.library_repository import (
    ComicLibraryRepository,
)
from app.services.content_providers.comic.provider import ComicProvider
from tests.helpers.library_runtime import library_database  # noqa: F401

pytestmark = pytest.mark.integration

READ_AT = datetime(2026, 5, 5, 9, 30, tzinfo=timezone.utc)
CATALOG = "/api/content/catalog/comic"


@pytest.fixture(autouse=True)
def forbid_provider_work(monkeypatch):
    def forbidden(*args, **kwargs):
        pytest.fail("Comic catalog membership must use SQL, not provider/file work")

    for owner, methods in (
        (
            ComicProvider,
            (
                "__init__",
                "list_books",
                "resolve_item_reference",
                "get_units",
                "get_manifest",
            ),
        ),
        (
            ComicLibraryRepository,
            (
                "__init__",
                "list_books",
                "resolve_item_reference",
                "get_manifest",
                "get_manifest_for_item",
            ),
        ),
    ):
        for method in methods:
            monkeypatch.setattr(owner, method, forbidden)


@pytest_asyncio.fixture(loop_scope="function")
async def comic_database(library_database):
    engine, sessions = library_database
    async with engine.begin() as conn:
        for model in (
            ContentSource,
            SourceItem,
            SourceItemUnit,
            LibraryEntry,
            ContentProgress,
        ):
            await conn.run_sync(model.__table__.create)
    return engine, sessions


async def _source(db, **overrides):
    source = ContentSource(
        **{
            "source_id": "builtin:visual-reading:local",
            "source_type": "visual-reading",
            "title": "Comics",
            "status": "active",
            **overrides,
        }
    )
    db.add(source)
    await db.flush()
    return source


async def _comic(db, source, item_id, *, owners=()):
    item = SourceItem(
        source_db_id=source.id,
        item_id=item_id,
        title=f"Title {item_id}",
        item_type="comic_book",
        status="active",
        detail_json={
            "filename": f"{item_id}.cbz",
            "format": "cbz",
            "page_count": 4,
            "document_revision": "sha256:" + "a" * 64,
            "metadata": {"summary": f"Private metadata {item_id}"},
        },
    )
    db.add(item)
    await db.flush()
    unit = SourceItemUnit(
        source_item_id=item.id,
        source_id=f"comic:{item_id}:0",
        source_type="comic",
        unit_index=0,
        title=item.title,
        progress_unit="page",
        progress_total=4,
        content_profile="image_pages",
        status="active",
        detail_json={"document_revision": "sha256:" + "a" * 64},
    )
    db.add(unit)
    await db.flush()
    for user_id in owners:
        await include_verified_item(db, user_id=user_id, item_id=item.id, now=READ_AT)
    return item, unit


def _progress(db, source_id, *, user_id="alice", anchor_index=2, **overrides):
    progress = ContentProgress(
        **{
            "user_id": user_id,
            "source_type": "comic",
            "source_id": source_id,
            "document_revision": "sha256:" + "a" * 64,
            "anchor_kind": "page",
            "anchor_index": anchor_index,
            "is_completed": anchor_index == 3,
            "completed_at": READ_AT if anchor_index == 3 else None,
            "created_at": READ_AT - timedelta(days=1),
            "last_activity_at": READ_AT,
            "updated_at": READ_AT,
            **overrides,
        }
    )
    db.add(progress)
    return progress


async def _history(sessions):
    async with sessions() as db:
        return list(
            (
                await db.execute(
                    select(ContentProgress.__table__).order_by(ContentProgress.id)
                )
            ).mappings()
        )


@asynccontextmanager
async def _catalog_client(sessions):
    app = FastAPI()
    app.include_router(content_catalog.router)

    async def get_db():
        async with sessions() as db:
            yield db

    async def get_user(request: Request):
        return request.headers.get("x-user", "alice")

    app.dependency_overrides[content_catalog.get_db] = get_db
    app.dependency_overrides[content_catalog.get_current_user_id] = get_user
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        yield client


async def _catalog(client, user_id="alice"):
    response = await client.get(CATALOG, headers={"x-user": user_id})
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "private, no-store"
    assert response.json()["source_type"] == "comic"
    return response.json()["items"]


@pytest.mark.asyncio
async def test_remove_then_include_hides_comic_and_restores_same_progress(
    comic_database,
):
    _, sessions = comic_database
    async with sessions() as db:
        source = await _source(db)
        item, unit = await _comic(db, source, "managed-shared", owners=("alice", "bob"))
        _progress(db, unit.source_id, anchor_index=3)
        _progress(db, unit.source_id, user_id="bob", anchor_index=1)
        await db.commit()
        item_id = item.id
    history = await _history(sessions)
    assert len(history) == 2

    async with _catalog_client(sessions) as client:
        alice = await _catalog(client)
        bob = await _catalog(client, "bob")
        assert len(alice) == len(bob) == 1
        assert alice[0]["id"] == bob[0]["id"] == "managed-shared"
        assert alice[0]["card_state"] == "completed"
        assert alice[0]["progress"]["anchor"] == {"kind": "page", "index": 3}
        assert bob[0]["card_state"] == "continue"
        assert bob[0]["native_progress_label"] == "Page 2/4"

        async with sessions() as db:
            removed = await remove_library_entry(
                db, user_id="alice", item_id=item_id, now=READ_AT + timedelta(days=1)
            )
            await db.commit()
        assert removed.status == "removed"
        assert await _catalog(client) == []
        assert await _catalog(client) == []
        assert await _catalog(client, "bob") == bob
        assert await _history(sessions) == history
        async with sessions() as db:
            membership = await db.get(
                LibraryEntry, {"user_id": "bob", "source_item_id": item_id}
            )
            assert membership.status == "active"
            # Explicit verified reimport includes the same indexed identity.
            revived = await include_verified_item(
                db, user_id="alice", item_id=item_id, now=READ_AT + timedelta(days=2)
            )
            await db.commit()
        assert revived.created_at == removed.created_at
        assert revived.removed_at is None
        assert await _catalog(client) == alice
        assert await _catalog(client, "bob") == bob
        assert await _history(sessions) == history


@pytest.mark.asyncio
@pytest.mark.parametrize("position", ["legacy", "replaced", "unit-replaced", "current"])
async def test_available_catalog_uses_current_document_progress_without_changing_history(
    comic_database, position
):
    _, sessions = comic_database
    async with sessions() as db:
        source = await _source(db)
        _, unit = await _comic(db, source, "versioned", owners=("alice",))
        revision = "sha256:" + "a" * 64
        if position == "legacy":
            revision = None
        elif position == "replaced":
            revision = "sha256:" + "b" * 64
        elif position == "unit-replaced":
            unit.detail_json = {"document_revision": "sha256:" + "b" * 64}
        _progress(
            db,
            unit.source_id,
            document_revision=revision,
            is_completed=position != "current",
            completed_at=READ_AT if position != "current" else None,
        )
        await db.commit()
    history = await _history(sessions)
    async with _catalog_client(sessions) as client:
        rows = await _catalog(client)
    assert len(rows) == 1
    card = rows[0]
    assert card["id"] == "versioned"
    if position == "current":
        assert card["progress"]["anchor"] == {"kind": "page", "index": 2}
        assert card["card_state"] == "continue"
        assert card["native_progress_label"] == "Page 3/4"
    else:
        assert card["progress"] is None
        assert card["card_state"] == "new"
        assert card["native_progress_label"] is None
        assert card["progress_percent"] is None
        assert card["last_read_at"] is None
        assert card["is_completed"] is False
        assert card["completed_at"] is None
    assert await _history(sessions) == history


@pytest.mark.asyncio
async def test_unadmitted_history_is_filtered_before_hydration(comic_database):
    engine, sessions = comic_database
    async with sessions() as db:
        source = await _source(db)
        visible, visible_unit = await _comic(db, source, "visible", owners=("alice",))
        visible_progress = _progress(db, visible_unit.source_id)
        for item_id, owners in (
            ("removed", ("alice", "bob")),
            ("never-included", ("bob",)),
            ("unassigned", ()),
        ):
            item, unit = await _comic(db, source, item_id, owners=owners)
            _progress(db, unit.source_id)
            if item_id == "removed":
                await remove_library_entry(db, user_id="alice", item_id=item.id)
            if item_id == "unassigned":
                item.detail_json = {**item.detail_json, "owner_user_id": "alice"}
        _progress(db, "comic:orphan-no-entry:0")
        # Sharing a source ID is not sharing another account's progress/type.
        _progress(db, visible_unit.source_id, user_id="bob", anchor_index=3)
        _progress(db, visible_unit.source_id, source_type="pdf", anchor_index=3)
        sentence_item, sentence_unit = await _comic(
            db, source, "sentence-history", owners=("alice",)
        )
        sentence_item.status = "inactive"
        _progress(db, sentence_unit.source_id, anchor_kind="sentence")
        await db.commit()
        visible_item_load = (SourceItem, (visible.id,))
        expected_progress_load = (ContentProgress, (visible_progress.id,))
    history = await _history(sessions)
    loaded = []
    statements = []

    def record_load(_session, instance):
        if isinstance(instance, SourceItem):
            assert {"detail_json", "resources_json"} <= inspect(instance).unloaded
        loaded.append((type(instance), inspect(instance).identity))

    def record_sql(_conn, _cursor, statement, _params, _context, _many):
        if statement.lstrip().upper().startswith("SELECT"):
            statements.append(statement)

    event.listen(engine.sync_engine, "before_cursor_execute", record_sql)
    try:
        async with sessions() as db:
            event.listen(db.sync_session, "loaded_as_persistent", record_load)
            catalog = await content_index_query_service.list_indexed_comic_catalog(
                db, "alice"
            )
    finally:
        event.remove(engine.sync_engine, "before_cursor_execute", record_sql)
    assert [row["id"] for row in catalog] == ["visible"]
    assert catalog[0]["progress"]["anchor"] == {"kind": "page", "index": 2}
    # Scalar catalog projections need not hydrate an Item entity. If one is
    # loaded, only the admitted item is allowed, with its payload still deferred.
    assert set(loaded) - {visible_item_load} == {expected_progress_load}
    # The history read is a semijoin, not hydration of all index metadata or
    # account progress followed by Python filtering. Check actual executed SQL.
    assert len(statements) == 2
    history_sql = statements[0].lower()
    assert "exists (select" in history_sql
    projection = history_sql.split("from", 1)[0]
    assert "content_progress.source_id" in projection
    assert all(
        table not in projection
        for table in (
            "source_item_units",
            "source_items",
            "content_sources",
            "library_entries",
        )
    )
    assert await _history(sessions) == history


@pytest.mark.asyncio
@pytest.mark.parametrize("unavailable", ["item", "item-and-unit", "source", "unit"])
async def test_unavailability_does_not_withdraw_active_membership(
    comic_database, unavailable
):
    _, sessions = comic_database
    async with sessions() as db:
        source = await _source(db)
        item, unit = await _comic(db, source, "unavailable", owners=("alice",))
        progress = _progress(db, unit.source_id)
        if unavailable in {"item", "item-and-unit"}:
            item.status = "inactive"
        if unavailable in {"unit", "item-and-unit"}:
            unit.status = "inactive"
        if unavailable == "source":
            source.status = "inactive"
        await db.commit()
        progress_id = progress.id
    history = await _history(sessions)
    loaded = []

    async with sessions() as db:
        event.listen(
            db.sync_session,
            "loaded_as_persistent",
            lambda _session, instance: loaded.append(
                (type(instance), inspect(instance).identity)
            ),
        )
        catalog = await content_index_query_service.list_indexed_comic_catalog(
            db, "alice"
        )
    assert len(catalog) == 1
    row = catalog[0]
    assert row["source_id"] == "comic:unavailable:0"
    assert row["progress"]["anchor"] == {"kind": "page", "index": 2}
    if unavailable == "unit":
        # Unit readiness does not discard history decorating a listed item.
        assert row["card_state"] == "continue"
        assert row["native_progress_label"] == "Page 3/4"
    else:
        assert row["card_state"] == "unreadable"
        assert row["title"] == "Missing comic"
        assert row["page_count"] == 0
        assert row["filename"] is row["thumbnail_url"] is None
        assert row["metadata"] == {
            "error": "Missing file",
            "problem_reason": "missing_file",
            "problem_label": "Missing file",
        }
        assert loaded == [(ContentProgress, (progress_id,))]
    assert await _history(sessions) == history


@pytest.mark.asyncio
async def test_history_membership_uses_indexed_identity_not_item_or_ordinal_guessing(
    comic_database,
):
    _, sessions = comic_database
    async with sessions() as db:
        source = await _source(db)
        item, unit = await _comic(db, source, "indexed-member", owners=("alice",))
        item.status = unit.status = "inactive"
        unit.source_id = "comic:retained-alias:7"
        unit.unit_index = 12
        _progress(db, unit.source_id)
        # The same item's guessed canonical identity has no matching unit.
        _progress(db, "comic:indexed-member:0")
        await db.commit()
    history = await _history(sessions)
    async with _catalog_client(sessions) as client:
        rows = await _catalog(client)
    assert len(rows) == 1
    assert rows[0]["source_id"] == "comic:retained-alias:7"
    assert rows[0]["card_state"] == "unreadable"
    assert rows[0]["progress"]["anchor"] == {"kind": "page", "index": 2}
    assert await _history(sessions) == history


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "collision",
    [
        "unit-id",
        "unit-type",
        "item-type",
        "source-id",
        "source-type",
        "item-membership",
    ],
)
async def test_colliding_identities_cannot_supply_comic_membership(
    comic_database, collision
):
    _, sessions = comic_database
    async with sessions() as db:
        source = await _source(db)
        item, unit = await _comic(db, source, "collision", owners=("alice",))
        item.status = unit.status = "inactive"
        _progress(db, unit.source_id)
        if collision == "unit-id":
            unit.source_id = "comic:collision:1"
        elif collision == "unit-type":
            unit.source_type = "pdf"
        elif collision == "item-type":
            item.item_type = "book"
        elif collision == "source-id":
            # Accessible plain text must not become a Comic history grant.
            source.source_id = "builtin:reading:local"
            source.source_type = "reading"
            item.item_type = "book"
            item.detail_json = {"source_format": "plain_text", "owner_user_id": "alice"}
        elif collision == "source-type":
            source.source_type = "reading"
        elif collision == "item-membership":
            foreign, foreign_unit = await _comic(db, source, "foreign", owners=("bob",))
            foreign.status = "inactive"
            unit.source_id, foreign_unit.source_id = (
                foreign_unit.source_id,
                unit.source_id,
            )
        await db.commit()
    history = await _history(sessions)
    async with _catalog_client(sessions) as client:
        assert await _catalog(client) == []
    assert await _history(sessions) == history


@pytest.mark.asyncio
async def test_duplicate_unit_source_id_cannot_combine_foreign_type_and_own_entry(
    comic_database,
):
    _, sessions = comic_database
    async with sessions() as db:
        source = await _source(db)
        foreign, foreign_unit = await _comic(
            db, source, "duplicate-identity", owners=("bob",)
        )
        decoy, decoy_unit = await _comic(db, source, "owned-decoy", owners=("alice",))
        foreign.status = decoy.status = "inactive"
        decoy_unit.source_id = foreign_unit.source_id
        decoy_unit.source_type = "pdf"
        _progress(db, foreign_unit.source_id)
        await db.commit()
        foreign_id = foreign.id
    history = await _history(sessions)
    async with _catalog_client(sessions) as client:
        assert await _catalog(client) == []
        async with sessions() as db:
            await include_verified_item(db, user_id="alice", item_id=foreign_id)
            await db.commit()
        rows = await _catalog(client)
        assert len(rows) == 1
        assert rows[0]["source_id"] == "comic:duplicate-identity:0"
        assert rows[0]["progress"]["anchor"] == {"kind": "page", "index": 2}
    assert await _history(sessions) == history
