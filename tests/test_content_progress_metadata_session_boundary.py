"""Oversized EPUB metadata must not block the loop or the local business writer."""

import asyncio
import threading
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.api.routers.content_interfaces import content_notes, content_progress
from app.core.db import Base, get_async_session_factory, get_db
from app.db.pragmas import build_engine_pool_options, install_sqlite_pragmas
from app.models.content.library_entry_orm import LibraryEntry
from app.models.orm import (
    ContentActivityDaily,
    ContentNote,
    ContentProgress,
    ContentSource,
    DesktopLocalMutation,
    SourceItem,
)
from app.services.content.core import content_progress_service
from app.services.content_providers import epub_provider
from app.services.core.source_id import build_epub_source_id, parse_source_id
from tests.helpers.epub_fixtures import (
    EpubDocument,
    EpubFixtureSpec,
    write_epub_fixture,
)

# Bound deadlocks without making these synchronization checks latency tests.
_DEADLOCK_TIMEOUT_SECONDS = 30


@pytest.mark.asyncio
@pytest.mark.parametrize("lookup_kind", ["indexed", "indexed-byte-alias"])
@pytest.mark.parametrize(
    "operation",
    ["progress-read", "progress-write", "activity", "note-read", "note-create"],
)
@pytest.mark.parametrize(
    "interference",
    [
        "none",
        "remove-item",
        "remove-source",
        "remove-entry",
        "replace-index",
        "replace-file",
        "parse-failure",
        "cancel",
    ],
)
async def test_oversized_epub_metadata_has_no_session_during_parse(
    tmp_path, monkeypatch, operation, interference, lookup_kind
):
    url = f"sqlite+aiosqlite:///{(tmp_path / 'business.sqlite').as_posix()}"
    engine = create_async_engine(url, **build_engine_pool_options(url))
    install_sqlite_pragmas(engine, database_url=url)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    loop = asyncio.get_running_loop()
    loop_thread = threading.get_ident()
    entered = asyncio.Event()
    release = threading.Event()
    book_id = "huge-book-bytes" if lookup_kind == "indexed-byte-alias" else "huge-book"
    source_id = build_epub_source_id(book_id, 0)
    filename_lookups = []

    class Provider:
        parsed = False

        def resolve_filename(self, item_reference):
            assert threading.get_ident() != loop_thread
            assert engine.pool.checkedout() == 0
            assert item_reference == book_id
            filename_lookups.append(item_reference)
            raise AssertionError(
                "Requests must resolve verified DB aliases, not scan providers"
            )

        def get_articles(self, filename):
            loop.call_soon_threadsafe(entered.set)
            assert threading.get_ident() != loop_thread, (
                "EPUB parsing blocks the event loop"
            )
            assert release.wait(_DEADLOCK_TIMEOUT_SECONDS), (
                "test must release its owned parser"
            )
            if interference == "parse-failure":
                raise ValueError("controlled parser failure")
            self.parsed = True
            return [
                {"title": "Huge Chapter", "full_text": "One. Two. Three.", "blocks": []}
            ]

        def get_book_id(self, filename):
            if self.parsed and interference == "replace-file":
                return "replacement-book"
            return book_id

        def get_block_sentence_count(self, article):
            return 3

    def materialize(record, **kwargs):
        assert threading.get_ident() != loop_thread
        assert engine.pool.checkedout() == 0
        return "local-cache/huge-book.epub"

    monkeypatch.setattr(epub_provider, "EpubProvider", Provider)
    monkeypatch.setattr(
        content_progress_service.source_subscription_service,
        "local_book_record_from_metadata",
        lambda **kwargs: object(),
    )
    monkeypatch.setattr(
        content_progress_service.source_subscription_service,
        "ensure_local_book_epub",
        materialize,
    )
    app = FastAPI()
    app.include_router(content_progress.router)
    app.include_router(content_notes.router)

    async def provide_db():
        async with sessions() as db:
            yield db

    app.dependency_overrides[get_db] = provide_db
    app.dependency_overrides[get_async_session_factory] = lambda: sessions
    app.dependency_overrides[content_progress.get_current_user_id] = lambda: (
        "fixture-reader"
    )
    task = None
    try:
        async with engine.begin() as connection:
            await connection.run_sync(Base.metadata.create_all)
        async with sessions() as seed:
            source = ContentSource(
                source_id="builtin:reading:local",
                source_type="reading",
                title="Local Reading",
                detail_json={"provider": "builtin_local"},
                status="active",
            )
            seed.add(source)
            await seed.flush()
            seed.add(
                SourceItem(
                    source_db_id=source.id,
                    item_id="huge-book",
                    title="Huge Book",
                    item_type="book",
                    status="active",
                    detail_json={
                        "local_book_id": "huge-book",
                        "source_format": "epub",
                        "epub_filename": "local-cache/huge-book.epub",
                        "indexed_epub_book_id": book_id,
                        "index_status": "too_many_units",
                    },
                )
            )
            await seed.flush()
            item_id = await seed.scalar(select(SourceItem.id))
            seed.add(LibraryEntry(user_id="fixture-reader", source_item_id=item_id))
            await seed.commit()
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test"
        ) as client:
            identity = {"source_type": "epub", "source_id": source_id}
            if operation == "progress-read":
                request = client.get("/api/content/progress", params=identity)
            elif operation == "progress-write":
                request = client.put(
                    "/api/content/progress",
                    json={**identity, "anchor": {"kind": "sentence", "index": 1}},
                )
            elif operation == "activity":
                request = client.post(
                    "/api/content/activity",
                    json={
                        **identity,
                        "mode": "reading",
                        "local_date": "2026-09-09",
                        "active_seconds_delta": 5,
                        "anchor": {"kind": "sentence", "index": 1},
                    },
                )
            elif operation == "note-read":
                request = client.get("/api/content/notes", params=identity)
            else:
                request = client.post(
                    "/api/content/notes",
                    json={
                        **identity,
                        "body": "Retained user note",
                        "anchor": {"kind": "chapter"},
                    },
                )
            task = asyncio.create_task(request)
            parser_entered = asyncio.create_task(entered.wait())
            try:
                done, _ = await asyncio.wait(
                    (parser_entered, task),
                    timeout=_DEADLOCK_TIMEOUT_SECONDS,
                    return_when=asyncio.FIRST_COMPLETED,
                )
                if task in done:
                    await task
                    pytest.fail("request completed without waiting for the held parser")
                assert parser_entered in done, "request never entered the parser"
            finally:
                parser_entered.cancel()
                await asyncio.gather(parser_entered, return_exceptions=True)
            try:
                assert engine.pool.checkedout() == 0
                async with sessions() as unrelated:
                    assert (
                        await asyncio.wait_for(
                            unrelated.scalar(text("SELECT 1")),
                            timeout=_DEADLOCK_TIMEOUT_SECONDS,
                        )
                        == 1
                    )
                    if interference in {"remove-item", "replace-index"}:
                        item = await unrelated.scalar(select(SourceItem))
                        if interference == "remove-item":
                            item.status = "inactive"
                        else:
                            item.checksum = "changed-indexed-content"
                        await unrelated.commit()
                    elif interference == "remove-entry":
                        from app.services.content.core.library_entries import (
                            remove_library_entry,
                        )

                        await remove_library_entry(
                            unrelated, user_id="fixture-reader", item_id=item_id
                        )
                        await unrelated.commit()
                    elif interference == "remove-source":
                        source = await unrelated.scalar(select(ContentSource))
                        source.status = "inactive"
                        await unrelated.commit()
                if interference == "cancel":
                    task.cancel()
            finally:
                release.set()
            if interference == "cancel":
                with pytest.raises(asyncio.CancelledError):
                    await task
            elif interference == "parse-failure":
                with pytest.raises(ValueError, match="controlled parser failure"):
                    await task
            else:
                response = await task
                expected_status = (
                    404
                    if interference in {"remove-item", "remove-source", "remove-entry"}
                    else 409
                    if interference in {"replace-index", "replace-file"}
                    else 201
                    if operation == "note-create"
                    else 200
                )
                assert response.status_code == expected_status, response.text
        async with sessions() as verification:
            assert filename_lookups == []
            if interference != "none":
                for model in (
                    ContentProgress,
                    ContentNote,
                    ContentActivityDaily,
                    DesktopLocalMutation,
                ):
                    assert (await verification.scalars(select(model))).all() == []
            elif operation == "progress-write":
                assert (
                    await verification.scalars(select(ContentProgress))
                ).one().anchor_index == 1
            elif operation == "note-create":
                assert (
                    await verification.scalars(select(ContentNote))
                ).one().body == "Retained user note"
            elif operation == "activity":
                activity = (
                    await verification.scalars(select(ContentActivityDaily))
                ).one()
                assert activity.active_seconds == 5
            assert await verification.scalar(text("PRAGMA quick_check")) == "ok"
            assert (
                await verification.execute(text("PRAGMA foreign_key_check"))
            ).first() is None
    finally:
        release.set()
        if task is not None:
            if not task.done():
                task.cancel()
            # Keep any test failure instead of replacing it with a cleanup error.
            await asyncio.gather(task, return_exceptions=True)
        await engine.dispose()


@pytest.mark.asyncio
async def test_oversized_epub_real_provider_regenerates_cache_and_serves_notes(
    tmp_path, monkeypatch
):
    """Real file materialization/parser + real HTTP/SQL; only storage roots vary."""
    from app.services.content.reading.local_book_cache_names import (
        build_local_book_cache_filename,
    )
    from app.services.content.reading import local_book_cover_service
    from app.services.content_providers.epub import artifact_store

    paths = SimpleNamespace(
        library=tmp_path / "library",
        converted_epub_cache=tmp_path / "converted",
        cover_cache=tmp_path / "covers",
        local_books=tmp_path / "library",
    )
    subscriptions = content_progress_service.source_subscription_service
    monkeypatch.setattr(subscriptions, "content_paths", paths)
    monkeypatch.setattr(epub_provider, "content_paths", paths)
    monkeypatch.setattr(local_book_cover_service, "content_paths", paths)
    store = artifact_store.FilesystemEpubArtifactStore(tmp_path / "artifacts")
    monkeypatch.setattr(epub_provider, "get_default_epub_artifact_store", lambda: store)
    source_file = write_epub_fixture(
        paths.library / "reading" / "fixture.epub",
        EpubFixtureSpec(
            documents=[
                EpubDocument(
                    item_id="chapter",
                    href="chapter.xhtml",
                    title="Actual chapter",
                    body="<p>Readers can remember this first sentence clearly. The second sentence provides another meaningful idea. This final sentence completes the example for our readers.</p>",
                )
            ],
        ),
    )
    detail = {
        "local_book_id": "local-book-1234567890abcdef",
        "source_format": "epub",
        "library_rel_path": "reading/fixture.epub",
        "index_status": "too_many_units",
        # Explicit intake persists the verified identity, never a request-time scan.
        "indexed_epub_book_id": epub_provider._compute_book_id(source_file),
    }
    record = subscriptions.local_book_record_from_metadata(
        detail=detail, title="Fixture", size_bytes=source_file.stat().st_size
    )
    detail["epub_filename"] = build_local_book_cache_filename(record)
    source_id = build_epub_source_id(record.id, 0)
    url = f"sqlite+aiosqlite:///{(tmp_path / 'real-provider.sqlite').as_posix()}"
    engine = create_async_engine(url, **build_engine_pool_options(url))
    install_sqlite_pragmas(engine, database_url=url)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    app = FastAPI()
    app.include_router(content_progress.router)
    app.include_router(content_notes.router)

    async def provide_db():
        async with sessions() as db:
            yield db

    app.dependency_overrides[get_db] = provide_db
    app.dependency_overrides[get_async_session_factory] = lambda: sessions
    app.dependency_overrides[content_progress.get_current_user_id] = lambda: (
        "fixture-reader"
    )
    try:
        async with engine.begin() as connection:
            await connection.run_sync(Base.metadata.create_all)
        async with sessions() as seed:
            source = ContentSource(
                source_id="builtin:reading:local",
                source_type="reading",
                title="Local Reading",
                status="active",
                detail_json={"provider": "builtin_local"},
            )
            seed.add(source)
            await seed.flush()
            seed.add(
                SourceItem(
                    source_db_id=source.id,
                    item_id=record.id,
                    title="Fixture",
                    item_type="book",
                    status="active",
                    detail_json=detail,
                )
            )
            await seed.flush()
            item_id = await seed.scalar(select(SourceItem.id))
            seed.add(LibraryEntry(user_id="fixture-reader", source_item_id=item_id))
            await seed.commit()
        assert not paths.converted_epub_cache.exists()
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test"
        ) as client:
            identity = {"source_type": "epub", "source_id": source_id}
            written = await client.put(
                "/api/content/progress",
                json={
                    **identity,
                    "anchor": {"kind": "sentence", "index": 1},
                },
            )
            assert written.status_code == 200, written.text
            canonical = written.json()["source_id"]
            assert canonical != source_id
            bumps = []

            async def bump(domain, user_id):
                bumps.append((domain, user_id))
                return len(bumps)

            with monkeypatch.context() as owned_cache_spy:
                owned_cache_spy.setattr(
                    subscriptions.cache_service, "bump_version", bump
                )
                canonical_identity = parse_source_id(canonical)
                assert canonical_identity is not None
                for _ in range(2):
                    resolved = (
                        await subscriptions.resolve_user_accessible_epub_filename(
                            sessions,
                            "fixture-reader",
                            canonical_identity.item_id,
                            source_id=canonical,
                        )
                    )
                    assert resolved == detail["epub_filename"]
                assert bumps == [("content", "fixture-reader")]
            # Units use byte-derived IDs. The verified intake alias must resolve
            # them without scanning or hashing other users' files.
            identity = {"source_type": "epub", "source_id": canonical}
            created = await client.post(
                "/api/content/notes",
                json={
                    **identity,
                    "body": "Real parser note",
                    "anchor": {"kind": "chapter"},
                },
            )
            assert created.status_code == 201, created.text
            assert created.json()["source_id"] == canonical
            listed = await client.get("/api/content/notes", params=identity)
            assert listed.status_code == 200, listed.text
            assert listed.json()["items"][0]["body"] == "Real parser note"
            progress = await client.get("/api/content/progress", params=identity)
            assert progress.status_code == 200, progress.text
            assert progress.json()["anchor"]["index"] == 1
            activity = await client.post(
                "/api/content/activity",
                json={
                    **identity,
                    "mode": "reading",
                    "local_date": "2026-09-09",
                    "active_seconds_delta": 5,
                    "anchor": {"kind": "sentence", "index": 1},
                },
            )
            assert activity.status_code == 200, activity.text
        assert (
            paths.converted_epub_cache / detail["epub_filename"].split("/")[-1]
        ).is_file()
    finally:
        await engine.dispose()
