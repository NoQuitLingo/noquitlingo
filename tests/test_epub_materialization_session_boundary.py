"""EPUB read routes must release their database before local conversion waits."""

import asyncio
import threading
from copy import deepcopy
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.api.routers.content_interfaces import content_bundle, content_catalog
from app.app_factory import register_exception_handlers
from app.core.db import Base, get_async_session_factory, get_db
from app.db.pragmas import build_engine_pool_options, install_sqlite_pragmas
from app.models.orm import ContentSource, LibraryEntry, SourceItem
from app.services.content.subscription import (
    source_subscription_service as subscriptions,
)
from app.services.content.core.content_payloads import get_source_item_content
from app.services.core.source_id import build_epub_source_id


@pytest.mark.asyncio
@pytest.mark.parametrize("operation", ["asset", "reading-core", "units"])
@pytest.mark.parametrize("outcome", ["failure", "success"])
@pytest.mark.parametrize(
    "interference",
    [
        "none",
        "replaced",
        "title",
        "size",
        "item-id",
        "detail",
        "cover",
        "deleted",
        "withdrawn",
        "cancel",
    ],
)
async def test_epub_materialization_does_not_hold_business_writer(
    tmp_path, monkeypatch, operation, outcome, interference
):
    paths = SimpleNamespace(
        library=tmp_path / "library", converted_epub_cache=tmp_path / "converted"
    )
    source_file = paths.library / "reading" / "fixture.epub"
    source_file.parent.mkdir(parents=True)
    source_file.write_bytes(b"controlled conversion input")
    monkeypatch.setattr(subscriptions, "content_paths", paths)
    url = f"sqlite+aiosqlite:///{(tmp_path / 'business.sqlite').as_posix()}"
    engine = create_async_engine(url, **build_engine_pool_options(url))
    install_sqlite_pragmas(engine, database_url=url)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    loop = asyncio.get_running_loop()
    loop_thread = threading.get_ident()
    entered = asyncio.Event()
    release = threading.Event()
    version_bumps = []

    def convert(record, **kwargs):
        assert threading.get_ident() != loop_thread
        assert record.primary_path == source_file
        loop.call_soon_threadsafe(entered.set)
        assert release.wait(5)
        if outcome == "failure":
            raise subscriptions.BookConversionError("controlled conversion failure")
        return "local-cache/fixture.epub"

    def cover(record, **kwargs):
        assert threading.get_ident() != loop_thread
        assert engine.pool.checkedout() == 0
        return subscriptions.LocalBookCoverResult(cover_url=None, metadata=None)

    def catalog(filename):
        assert threading.get_ident() != loop_thread
        assert engine.pool.checkedout() == 0
        return (
            filename,
            [
                {
                    "source_id": build_epub_source_id("fixture", 0),
                    "index": 0,
                    "title": "Chapter",
                    "sentence_count": 3,
                }
            ],
            [],
        )

    async def no_cached_body(*args, **kwargs):
        return None

    async def bump(*args, **kwargs):
        version_bumps.append(args)
        return len(version_bumps)

    monkeypatch.setattr(subscriptions, "ensure_local_book_epub", convert)
    monkeypatch.setattr(subscriptions, "prepare_local_book_cover", cover)
    monkeypatch.setattr(
        content_catalog.content_catalog_service, "_prepare_epub_articles", catalog
    )
    monkeypatch.setattr(content_bundle, "_trigger_epub_reindex", no_cached_body)
    monkeypatch.setattr(subscriptions.cache_service, "bump_version", bump)
    app = FastAPI()
    register_exception_handlers(app)
    app.include_router(content_bundle.router)
    app.include_router(content_catalog.router)

    async def provide_db():
        async with sessions() as db:
            yield db

    app.dependency_overrides[get_db] = provide_db
    app.dependency_overrides[get_async_session_factory] = lambda: sessions
    app.dependency_overrides[content_bundle.get_current_user_id] = lambda: (
        "fixture-reader"
    )
    app.dependency_overrides[
        content_bundle.get_current_user_id_with_access_or_refresh
    ] = lambda: "fixture-reader"
    task = None
    try:
        async with engine.begin() as connection:
            await connection.run_sync(Base.metadata.create_all)
        async with sessions() as seed:
            source = ContentSource(
                source_id="builtin:reading:local",
                source_type="reading",
                title="Library",
                status="active",
            )
            seed.add(source)
            await seed.flush()
            seed.add(
                SourceItem(
                    source_db_id=source.id,
                    item_id="fixture",
                    item_type="book",
                    title="Fixture",
                    status="active",
                    detail_json={
                        "local_book_id": "fixture",
                        "source_format": "epub",
                        "library_rel_path": "reading/fixture.epub",
                        "epub_filename": "local-cache/fixture.epub",
                        "index_status": "too_many_units",
                    },
                )
            )
            await seed.flush()
            item_id = await seed.scalar(select(SourceItem.id))
            seed.add(LibraryEntry(user_id="fixture-reader", source_item_id=item_id))
            await seed.commit()
        source_id = build_epub_source_id("fixture", 0)
        if operation == "asset":
            endpoint, params = (
                "/api/content/asset",
                {"source_id": source_id, "path": "cover.jpg"},
            )
        elif operation == "reading-core":
            endpoint, params = "/api/content/reading/core", {"source_id": source_id}
        else:
            endpoint, params = (
                "/api/content/units/epub",
                {"item_id": "fixture", "include_status": "true", "mode": "reading"},
            )
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test"
        ) as client:
            task = asyncio.create_task(client.get(endpoint, params=params))
            await asyncio.wait_for(entered.wait(), 3)
            try:
                assert engine.pool.checkedout() == 0
                async with sessions() as unrelated:
                    assert (
                        await asyncio.wait_for(unrelated.scalar(text("SELECT 1")), 1)
                        == 1
                    )
                    if interference not in {"none", "cancel"}:
                        item = await unrelated.scalar(select(SourceItem))
                        if interference in {"detail", "cover"}:
                            item = await get_source_item_content(unrelated, item.id)
                        if interference == "replaced":
                            item.checksum = "new-content"
                        elif interference == "title":
                            item.title = "Replacement title"
                        elif interference == "size":
                            item.size_bytes = 999
                        elif interference == "item-id":
                            item.item_id = "replacement-item"
                        elif interference == "detail":
                            item.detail_json = {
                                **item.detail_json,
                                "active_artifact_key": "replacement",
                            }
                        elif interference == "cover":
                            item.detail_json = {
                                **item.detail_json,
                                "cover": {"revision": "replacement"},
                            }
                        elif interference == "withdrawn":
                            from app.services.content.core.library_entries import (
                                remove_library_entry,
                            )

                            await remove_library_entry(
                                unrelated, user_id="fixture-reader", item_id=item.id
                            )
                        else:
                            item.status = "inactive"
                        await unrelated.commit()
                if interference == "cancel":
                    task.cancel()
            finally:
                release.set()
            if interference == "cancel":
                with pytest.raises(asyncio.CancelledError):
                    await task
            else:
                response = await task
                expected = (
                    409
                    if interference
                    in {"replaced", "title", "size", "item-id", "detail", "cover"}
                    else 404
                    if interference in {"deleted", "withdrawn"}
                    else (422 if operation == "units" else 404)
                    if outcome == "failure"
                    else (200 if operation == "units" else 409)
                )
                assert response.status_code == expected, response.text
                if interference == "none" and outcome == "success":
                    repeated = await client.get(endpoint, params=params)
                    assert repeated.status_code == expected, repeated.text
            assert len(version_bumps) == (1 if interference == "none" else 0)
        async with sessions() as verification:
            item = await get_source_item_content(verification, item_id)
            assert item.detail_json["index_status"] == (
                "failed"
                if interference == "none" and outcome == "failure"
                else "too_many_units"
            )
            if interference == "none" and outcome == "success":
                assert item.detail_json["metadata_status"] == "ready"
            elif interference != "none":
                assert "metadata_status" not in item.detail_json
            assert await verification.scalar(text("PRAGMA quick_check")) == "ok"
    finally:
        release.set()
        if task and not task.done():
            await task
        await engine.dispose()


@pytest.mark.asyncio
async def test_parallel_epub_reads_accept_identical_materialization_publication(
    tmp_path, monkeypatch
):
    """Two first reads may publish the same derived metadata, not replace content."""
    url = f"sqlite+aiosqlite:///{(tmp_path / 'parallel.sqlite').as_posix()}"
    engine = create_async_engine(url, **build_engine_pool_options(url))
    install_sqlite_pragmas(engine, database_url=url)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    loop = asyncio.get_running_loop()
    loop_thread = threading.get_ident()
    both_preparing = asyncio.Event()
    release = threading.Event()
    counter_lock = threading.Lock()
    plans = []
    bumps = []
    cover = subscriptions.LocalBookCoverResult(
        cover_url="/api/content/asset?source_id=local-book:fixture:0&path=cover.jpg",
        metadata={"revision": "same-source", "asset_path": "cover.jpg"},
    )

    def prepare(plan):
        assert threading.get_ident() != loop_thread
        with counter_lock:
            plans.append(plan)
            if len(plans) == 2:
                loop.call_soon_threadsafe(both_preparing.set)
        assert release.wait(5)
        return subscriptions.PreparedLocalBookEpub(
            filename="local-cache/fixture.epub", cover=cover
        )

    async def bump(*args):
        bumps.append(args)
        return len(bumps)

    monkeypatch.setattr(subscriptions, "prepare_local_book_epub", prepare)
    monkeypatch.setattr(subscriptions.cache_service, "bump_version", bump)
    app = FastAPI()
    register_exception_handlers(app)

    @app.get("/read")
    async def read():
        filename = await subscriptions.resolve_user_accessible_epub_filename(
            sessions,
            user_id="reader",
            item_reference="fixture",
            source_id=build_epub_source_id("fixture", 0),
        )
        return {"filename": filename}

    tasks = []
    try:
        async with engine.begin() as connection:
            await connection.run_sync(Base.metadata.create_all)
        async with sessions() as db:
            source = ContentSource(
                source_id="builtin:reading:local",
                source_type="reading",
                title="Library",
                status="active",
            )
            db.add(source)
            await db.flush()
            original_detail = {
                "local_book_id": "fixture",
                "source_format": "epub",
                "library_rel_path": "reading/fixture.epub",
                "index_status": "too_many_units",
            }
            db.add(
                SourceItem(
                    source_db_id=source.id,
                    item_id="fixture",
                    item_type="book",
                    title="Fixture",
                    status="active",
                    checksum="same-bytes",
                    size_bytes=42,
                    detail_json=deepcopy(original_detail),
                )
            )
            await db.flush()
            item_id = await db.scalar(select(SourceItem.id))
            db.add(LibraryEntry(user_id="reader", source_item_id=item_id))
            await db.commit()
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test"
        ) as client:
            tasks = [asyncio.create_task(client.get("/read")) for _ in range(2)]
            await asyncio.wait_for(both_preparing.wait(), 3)
            assert plans[0] == plans[1]
            assert engine.pool.checkedout() == 0
            async with sessions() as unrelated:
                assert (
                    await asyncio.wait_for(unrelated.scalar(text("SELECT 1")), 1) == 1
                )
            release.set()
            responses = await asyncio.wait_for(asyncio.gather(*tasks), 5)
            assert [r.status_code for r in responses] == [200, 200]
            assert [r.json() for r in responses] == [
                {"filename": "local-cache/fixture.epub"}
            ] * 2
        assert bumps == [("content", "reader")]
        async with sessions() as db:
            item = await get_source_item_content(db, item_id)
            assert item.checksum == "same-bytes"
            assert item.detail_json == {
                **original_detail,
                "epub_filename": "local-cache/fixture.epub",
                "metadata_status": "ready",
                "metadata_message": None,
                "cover": cover.metadata,
            }
            assert item.cover_url == cover.cover_url
            assert await db.scalar(text("PRAGMA quick_check")) == "ok"
    finally:
        release.set()
        await asyncio.gather(*tasks, return_exceptions=True)
        await engine.dispose()
