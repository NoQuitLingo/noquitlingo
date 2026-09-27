import asyncio
import json

import pytest
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core.db import Base
from app.db.pragmas import install_sqlite_pragmas
from app.models.orm import (
    ContentSource,
    LibraryCollectionIntent,
    LibraryEntry,
    SourceItem,
    UserLibraryCollection,
)
from app.models.content.source_subscription_schemas import LibraryCollectionAICollection
from app.services.content.subscription import (
    library_collection_intent_service as service,
)


@pytest.mark.asyncio
@pytest.mark.parametrize("pending", [False, True])
async def test_collection_previews_release_single_connection_before_ai(
    tmp_path, monkeypatch, pending
):
    url = f"sqlite+aiosqlite:///{(tmp_path / 'collections.db').as_posix()}"
    engine = create_async_engine(url, pool_size=1, max_overflow=0)
    install_sqlite_pragmas(engine, database_url=url)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    entered, release = asyncio.Event(), asyncio.Event()

    class SlowClassifier:
        model_name = "fixture"

        def get_async_client(self):
            return self

        async def create_primary_json_completion(self, **kwargs):
            entered.set()
            await release.wait()
            payload = json.loads(kwargs["messages"][1]["content"])
            if "available_collections" in payload:
                key = payload["available_collections"][0]["collection_key"]
                return json.dumps({"assignments": [{"i": "new", "c": [key]}]})
            if "confirmed_collections" in payload:
                return '{"collections": []}'
            return '{"collections": [{"title": "Adventure", "summary": "Adventure comics"}]}'

    monkeypatch.setattr(service, "llm_service", SlowClassifier())
    task = None
    try:
        async with engine.begin() as connection:
            await connection.run_sync(Base.metadata.create_all)
        async with sessions() as db:
            source = ContentSource(
                source_id="builtin:visual-reading:local",
                source_type="visual-reading",
                title="Comics",
                status="active",
            )
            db.add(source)
            await db.flush()
            db.add(
                SourceItem(
                    source_db_id=source.id,
                    item_id="new",
                    item_type="comic_book",
                    title="Adventure",
                    status="active",
                    detail_json={},
                )
            )
            await db.flush()
            item_id = await db.scalar(select(SourceItem.id))
            db.add(LibraryEntry(user_id="user", source_item_id=item_id))
            if pending:
                db.add(
                    LibraryCollectionIntent(
                        user_id="user",
                        source_db_id=source.id,
                        source_id=source.source_id,
                        instruction="Group by genre",
                        inventory_fingerprint="old",
                        status="completed",
                        pending_item_ids_json=[],
                    )
                )
                db.add(
                    UserLibraryCollection(
                        user_id="user",
                        source_db_id=source.id,
                        source_id=source.source_id,
                        collection_key="intent:one",
                        title="Adventure",
                        summary="Adventure comics",
                        origin="intent_llm",
                        status="active",
                        match_rules_json={"item_ids": []},
                    )
                )
            await db.commit()
        preview_method = (
            service.preview_pending_library_collections
            if pending
            else service.preview_library_collections
        )
        task = asyncio.create_task(
            preview_method(
                sessions,
                user_id="user",
                source_id="builtin:visual-reading:local",
                **({} if pending else {"instruction": "Group by genre"}),
            )
        )
        await asyncio.wait_for(entered.wait(), 5)
        assert engine.pool.checkedout() == 0
        async with sessions() as other:
            assert await asyncio.wait_for(other.scalar(text("SELECT 1")), 1) == 1
        release.set()
        preview = await asyncio.wait_for(task, 5)
        async with sessions() as db:
            if pending:
                from app.models.content.source_subscription_schemas import (
                    LibraryCollectionAIExistingAssignment,
                )

                applied = await service.apply_pending_library_collection_preview(
                    db,
                    user_id="user",
                    source_id=preview.source_id,
                    inventory_fingerprint=preview.inventory_fingerprint,
                    collection_fingerprint=preview.collection_fingerprint,
                    pending_item_ids=["new"],
                    existing_assignments=[
                        LibraryCollectionAIExistingAssignment(
                            collection_key="intent:one", item_ids=["new"]
                        )
                    ],
                    proposed_collections=[],
                )
            else:
                applied = await service.apply_library_collection_preview(
                    db,
                    user_id="user",
                    source_id=preview.source_id,
                    instruction=preview.instruction,
                    inventory_fingerprint=preview.inventory_fingerprint,
                    collections=[
                        LibraryCollectionAICollection(
                            title=row.title, summary=row.summary, item_ids=row.item_ids
                        )
                        for row in preview.collections
                    ],
                )
            assert applied.collections[0].item_count == 1
    finally:
        release.set()
        if task and not task.done():
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        await engine.dispose()
