"""Real PostgreSQL first-visit collection initialization, without provider calls."""

import asyncio

import pytest
from sqlalchemy import select

from app.models.orm import (
    ContentSource,
    LibraryCollectionGenerationState,
    UserLibraryCollection,
)
from app.services.content.subscription import library_collection_service as service
from tests.integration.test_reading_progress_replay_postgres import rehearsal

pytestmark = [pytest.mark.integration, pytest.mark.external, pytest.mark.postgres]


@pytest.mark.asyncio
@pytest.mark.parametrize("initial_state", ["empty", "collections-only", "stale-state"])
async def test_concurrent_first_visits_initialize_once(monkeypatch, initial_state):
    async with rehearsal() as (sessions, _item_id):
        engine = sessions.kw["bind"]
        async with engine.begin() as connection:
            for model in (UserLibraryCollection, LibraryCollectionGenerationState):
                await connection.run_sync(model.__table__.create)
        folders = {"Series/Book One": 1, "Series/Book Two": 1}
        specs = service.build_fallback_library_collection_specs(folders)
        if initial_state != "empty":
            async with sessions() as db:
                source = await db.scalar(select(ContentSource))
                await service._sync_auto_collections(
                    db, user_id="owner", source=source, fingerprint="old", specs=specs
                )
                if initial_state == "stale-state":
                    await service._upsert_generation_state(
                        db,
                        user_id="owner",
                        source_id=source.source_id,
                        fingerprint="old",
                        strategy="fallback",
                        status="fallback",
                        model=None,
                        groups=specs,
                        last_error=None,
                    )
                await db.commit()

        barrier = asyncio.Barrier(2)
        observed = set()
        original = service._get_generation_state

        async def both_observe_stale(db, **kwargs):
            state = await original(db, **kwargs)
            if db not in observed:
                observed.add(db)
                if initial_state == "stale-state":
                    assert state.folder_fingerprint == "old"
                else:
                    assert state is None
                await asyncio.wait_for(barrier.wait(), 3)
            return state

        monkeypatch.setattr(service, "_get_generation_state", both_observe_stale)
        scheduled = []
        monkeypatch.setattr(service.llm_service, "get_async_client", lambda: object())

        async def visit():
            async with sessions() as db:
                source = await db.scalar(select(ContentSource))
                return await service.ensure_source_library_collections(
                    db,
                    user_id="owner",
                    source=source,
                    items=[],
                    folder_counts=folders,
                    item_folder_keys={
                        "one": "Series/Book One",
                        "two": "Series/Book Two",
                    },
                    schedule_generation=lambda *args: scheduled.append(args),
                )

        first, second = await asyncio.wait_for(asyncio.gather(visit(), visit()), 10)
        assert [row.model_dump() for row in first] == [
            row.model_dump() for row in second
        ]
        assert len(first) == 1
        assert first[0].title == "Series"
        assert first[0].item_count == 2
        assert len(scheduled) == 1
        async with sessions() as db:
            assert len((await db.scalars(select(UserLibraryCollection))).all()) == 1
            state = (await db.scalars(select(LibraryCollectionGenerationState))).one()
            assert state.folder_fingerprint == service._folder_fingerprint(
                tuple(sorted(folders))
            )
            assert state.status == "pending_llm"
        assert engine.pool.checkedout() == 0
