from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from unittest.mock import AsyncMock
import pytest

from app.models.orm import (
    ContentSource,
    LibraryCollectionGenerationState,
    LibraryEntry,
    SourceItem,
    UserLibraryCollection,
)
from app.services.content.subscription import library_collection_service


@pytest.mark.asyncio
async def test_commit_collection_sync_rolls_back_integrity_errors():
    class FakeSession:
        def __init__(self):
            self.rolled_back = False

        async def commit(self):
            raise IntegrityError("insert", {}, Exception("duplicate key"))

        async def rollback(self):
            self.rolled_back = True

    session = FakeSession()

    committed = await library_collection_service.commit_collection_sync(session)

    assert committed is False
    assert session.rolled_back is True


@pytest.mark.asyncio
async def test_ensure_collections_without_scheduler_does_not_leave_pending_llm(
    db_session,
    monkeypatch,
):
    class FakeLlmService:
        model_name = "local-test-model"

        def get_async_client(self):
            return object()

    monkeypatch.setattr(library_collection_service, "llm_service", FakeLlmService())
    source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local EPUB Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    items = [
        SourceItem(
            source_db_id=source.id,
            item_id="book-one",
            title="Book One",
            item_type="book",
            status="active",
            detail_json={
                "library_folder_key": "Series/Book One",
                "local_book_id": "book-one",
                "source_format": "epub",
            },
        ),
        SourceItem(
            source_db_id=source.id,
            item_id="book-two",
            title="Book Two",
            item_type="book",
            status="active",
            detail_json={
                "library_folder_key": "Series/Book Two",
                "local_book_id": "book-two",
                "source_format": "epub",
            },
        ),
    ]
    db_session.add_all(items)
    await db_session.flush()
    db_session.add_all(
        LibraryEntry(user_id="default_user", source_item_id=item.id) for item in items
    )
    await db_session.flush()

    collections = await library_collection_service.ensure_source_library_collections(
        db_session,
        user_id="default_user",
        source=source,
        items=items,
        schedule_generation=None,
    )

    state = (
        (
            await db_session.execute(
                select(LibraryCollectionGenerationState).where(
                    LibraryCollectionGenerationState.user_id == "default_user",
                    LibraryCollectionGenerationState.source_id == source.source_id,
                )
            )
        )
        .scalars()
        .one()
    )
    assert collections[0].title == "Series"
    assert state.status == "fallback"
    assert state.last_error == "LLM generation scheduler is not available."

    commit = AsyncMock(wraps=db_session.commit)
    monkeypatch.setattr(db_session, "commit", commit)
    repeated = await library_collection_service.ensure_source_library_collections(
        db_session, user_id="default_user", source=source, items=items
    )
    assert repeated == collections
    commit.assert_not_awaited()


@pytest.mark.asyncio
async def test_folder_sync_does_not_overwrite_confirmed_intent_scheme(db_session):
    source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local EPUB Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    intent_collection = UserLibraryCollection(
        user_id="default_user",
        source_db_id=source.id,
        source_id=source.source_id,
        collection_key="intent:confirmed:1",
        title="Science Fiction",
        summary="Speculative fiction.",
        match_rules_json={"item_ids": ["dune"]},
        origin=library_collection_service.INTENT_COLLECTION_ORIGIN,
        status="active",
    )
    db_session.add(intent_collection)
    await db_session.flush()

    await library_collection_service._sync_auto_collections(
        db_session,
        user_id="default_user",
        source=source,
        fingerprint="folder-fingerprint",
        specs=library_collection_service.build_fallback_library_collection_specs(
            {"Series/Book One": 1}
        ),
    )

    collections = list(
        (
            await db_session.execute(
                select(UserLibraryCollection).where(
                    UserLibraryCollection.user_id == "default_user"
                )
            )
        )
        .scalars()
        .all()
    )
    assert collections == [intent_collection]
