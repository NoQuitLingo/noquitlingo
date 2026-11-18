import asyncio

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.api.deps.auth import get_current_user_id
from app.api.routers.learning import review as review_router
from app.core.db import get_async_session_factory, get_db
from app.models.content.content_schemas import (
    BlockType,
    ContentBlock,
    ContentBundle,
    SourceType,
)
from app.models.content.library_entry_orm import LibraryEntry
from app.models.orm import (
    ContentSource,
    ReviewSchedule,
    SentenceReviewItem,
    SourceItem,
    SourceItemUnit,
)
from app.services.content.core.content_service import content_service
from app.services.core.source_id import build_epub_source_id
from tests.review_test_factory import sentence_review_item

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]


async def test_context_reads_exact_active_artifact_without_holding_connection(
    monkeypatch, tmp_path
):
    engine = create_async_engine(
        f"sqlite+aiosqlite:///{tmp_path / 'review-context.db'}",
        pool_size=1,
        max_overflow=0,
        pool_timeout=0.25,
    )
    factory = async_sessionmaker(engine, expire_on_commit=False)
    source_id = build_epub_source_id("indexed-book", 1)
    artifact_key = "a" * 64
    async with engine.begin() as connection:
        for model in (
            ContentSource,
            SourceItem,
            LibraryEntry,
            SourceItemUnit,
            ReviewSchedule,
            SentenceReviewItem,
        ):
            await connection.run_sync(model.__table__.create)
    async with factory() as db:
        source = ContentSource(
            source_id="builtin:reading:local",
            source_type="reading",
            title="Library",
            status="active",
        )
        db.add(source)
        await db.flush()
        book = SourceItem(
            source_db_id=source.id,
            item_id="local-book",
            title="A book",
            item_type="book",
            status="active",
            active_epub_artifact_key=artifact_key,
            detail_json={
                "local_book_id": "local-book",
                "source_format": "epub",
                "epub_filename": "local-cache/cached-book.epub",
            },
        )
        db.add(book)
        await db.flush()
        db.add(LibraryEntry(user_id="u1", source_item_id=book.id))
        db.add(
            SourceItemUnit(
                source_item_id=book.id,
                source_id=source_id,
                source_type="epub",
                unit_index=1,
                title="A chapter",
                progress_unit="sentence",
                progress_total=3,
                status="active",
            )
        )
        item = sentence_review_item(
            user_id="u1", source_id=source_id, sentence_index=1, sentence_text="Target."
        )
        db.add(item)
        await db.commit()
        item_id = item.id

    started = asyncio.Event()
    release = asyncio.Event()
    requests = []

    async def blocked_content(**kwargs):
        requests.append(kwargs)
        started.set()
        await release.wait()
        return ContentBundle(
            id=source_id,
            source_type=SourceType.EPUB,
            title="A chapter",
            metadata={"artifact_key": artifact_key},
            blocks=[
                ContentBlock(
                    type=BlockType.PARAGRAPH,
                    text="Before. Target. After.",
                    sentences=["Before.", "Target.", "After."],
                )
            ],
        )

    monkeypatch.setattr(content_service, "get_content", blocked_content)
    app = FastAPI()
    app.include_router(review_router.router)
    app.dependency_overrides[get_async_session_factory] = lambda: factory
    app.dependency_overrides[get_current_user_id] = lambda: "u1"

    async def request_db():
        async with factory() as db:
            yield db

    app.dependency_overrides[get_db] = request_db
    pending = None
    try:
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test"
        ) as client:
            pending = asyncio.create_task(client.get(f"/api/review/context/{item_id}"))
            await asyncio.wait_for(started.wait(), timeout=2)
            assert requests == [
                {
                    "source_type": SourceType.EPUB,
                    "filename": "local-cache/cached-book.epub",
                    "chapter_index": 1,
                    "expected_artifact_key": artifact_key,
                }
            ]
            assert engine.pool.checkedout() == 0
            async with factory() as db:
                assert await asyncio.wait_for(db.scalar(select(1)), timeout=0.5) == 1
            release.set()
            response = await asyncio.wait_for(pending, timeout=2)
            assert response.status_code == 200
            assert response.json()["previous_sentence"] == "Before."
            assert response.json()["next_sentence"] == "After."
            assert response.json()["source_title"] == "A book"

            # Ownership and source availability are checked before provider work.
            app.dependency_overrides[get_current_user_id] = lambda: "another-user"
            denied = await client.get(f"/api/review/context/{item_id}")
            assert denied.status_code == 404
            app.dependency_overrides[get_current_user_id] = lambda: "u1"
            async with factory() as db:
                unit = (await db.scalars(select(SourceItemUnit))).one()
                unit.status = "removed"
                await db.commit()
            stale = await client.get(f"/api/review/context/{item_id}")
            assert stale.status_code == 200
            assert stale.json()["previous_sentence"] is None
            assert stale.json()["next_sentence"] is None
            assert len(requests) == 1
    finally:
        release.set()
        if pending is not None:
            await pending
        await engine.dispose()
