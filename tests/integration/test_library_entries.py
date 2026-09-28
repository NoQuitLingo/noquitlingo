"""Real SQL admission/membership transactions on SQLite and opt-in PostgreSQL."""

import asyncio
from datetime import timedelta
import os
from uuid import uuid4

from alembic.migration import MigrationContext
from alembic.operations import Operations
import pytest
import pytest_asyncio
from sqlalchemy import func, select, text
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.orm import aliased

from app.core.datetime_utils import utc_now
from app.db.pragmas import install_sqlite_pragmas
from app.models.content.content_orm import ContentSource, SourceItem, SourceItemUnit
from app.models.content.library_entry_orm import LibraryEntry
from app.services.content.core.library_entries import (
    LibraryEntryError,
    active_library_entry_clause,
    accessible_indexed_item_clause,
    imported_content_clause,
    include_verified_item,
    remove_library_entry,
)
from tests.helpers.library_entries import (
    assert_migrated_entries,
    retained_snapshot,
    seed_legacy_library,
)
from tests.test_library_entry_migration import load_migration

pytestmark = pytest.mark.integration


@pytest_asyncio.fixture(params=["sqlite", "postgresql"], loop_scope="function")
async def library_database(request, tmp_path):
    admin = None
    schema = None
    if request.param == "postgresql":
        raw = os.environ.get("LUMORA_TEST_POSTGRES_URL", "").strip()
        if not raw:
            pytest.skip("LUMORA_TEST_POSTGRES_URL is not configured")
        url = make_url(raw)
        assert url.get_backend_name() == "postgresql"
        assert url.host in {"127.0.0.1", "localhost", "::1"}
        assert any(
            part in (url.database or "").lower() for part in ("test", "rehearsal")
        )
        schema = "library_entry_test_" + uuid4().hex
        admin = create_async_engine(url)
        async with admin.begin() as conn:
            await conn.execute(text(f'CREATE SCHEMA "{schema}"'))
        engine = create_async_engine(
            url,
            pool_size=3,
            max_overflow=0,
            connect_args={
                "server_settings": {"search_path": schema, "statement_timeout": "10000"}
            },
        )
    else:
        url = f"sqlite+aiosqlite:///{tmp_path / 'library.db'}"
        engine = create_async_engine(url, pool_size=3, max_overflow=0)
        install_sqlite_pragmas(engine, database_url=url)
    try:
        yield (
            engine,
            async_sessionmaker(engine, expire_on_commit=False, autoflush=False),
        )
    finally:
        await engine.dispose()
        if admin is not None:
            async with admin.begin() as conn:
                await conn.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))
            await admin.dispose()


async def seed_runtime(engine, sessions):
    async with engine.begin() as conn:
        for table in (
            ContentSource.__table__,
            SourceItem.__table__,
            SourceItemUnit.__table__,
            LibraryEntry.__table__,
        ):
            await conn.run_sync(table.create)
        await conn.execute(
            text(
                "CREATE TABLE retained_learning (user_id TEXT, source_id TEXT, position INTEGER)"
            )
        )
        await conn.execute(
            text(
                "INSERT INTO retained_learning VALUES ('alice', 'epub:stable@u8:0', 12), ('bob', 'epub:stable@u8:0', 45)"
            )
        )
    async with sessions() as db:
        source = ContentSource(
            source_id="builtin:reading:local",
            source_type="reading",
            title="Private library",
            status="active",
        )
        db.add(source)
        await db.flush()
        items = [
            SourceItem(
                source_db_id=source.id,
                item_id=f"stable-{i}",
                title=f"Book {i}",
                item_type="book",
                status="active",
                detail_json={"source_format": "epub"},
            )
            for i in range(3)
        ]
        # Historical metadata cannot substitute for explicit membership.
        items[2].detail_json = {"source_format": "epub", "owner_user_id": "alice"}
        db.add_all(items)
        await db.flush()
        db.add(
            SourceItemUnit(
                source_item_id=items[0].id,
                source_id="epub:stable@u8:0",
                source_type="epub",
                unit_index=0,
                title="Chapter",
                progress_unit="sentence",
            )
        )
        await db.commit()
        return [item.id for item in items]


@pytest.mark.asyncio
async def test_real_nonempty_migration(library_database):
    engine, _ = library_database
    async with engine.begin() as conn:
        metadata = await conn.run_sync(seed_legacy_library)
        before = await conn.run_sync(lambda c: retained_snapshot(c, metadata))

        def upgrade(c):
            with Operations.context(MigrationContext.configure(c)):
                load_migration().upgrade()

        await conn.run_sync(upgrade)
        await conn.run_sync(assert_migrated_entries)
        assert await conn.run_sync(lambda c: retained_snapshot(c, metadata)) == before


@pytest.mark.asyncio
async def test_nonempty_upload_identity_conversion(library_database):
    from app.db.sqlite_schema_transaction import sqlite_schema_transaction
    from tests.test_upload_identity_migration import exercise_conversion

    engine, _ = library_database
    owner = (
        sqlite_schema_transaction(engine)
        if engine.dialect.name == "sqlite"
        else engine.begin()
    )
    async with owner as conn:
        await conn.run_sync(exercise_conversion)


@pytest.mark.asyncio
async def test_complete_owner_to_entry_schema_conversion(library_database):
    from tests.test_library_owner_retirement import exercise_owner_conversion

    engine, _ = library_database
    async with engine.begin() as conn:
        await conn.run_sync(exercise_owner_conversion)


@pytest.mark.asyncio
async def test_owner_sql_counts_aliases_removal_and_reimport(library_database):
    engine, sessions = library_database
    a, b, unassigned = await seed_runtime(engine, sessions)
    now = utc_now()
    async with sessions() as db:
        original = await include_verified_item(db, user_id="alice", item_id=a, now=now)
        await include_verified_item(db, user_id="bob", item_id=b, now=now)
        await db.commit()
    async with sessions() as db:
        for user, expected in [
            (None, []),
            ("", []),
            ("alice", [a]),
            ("bob", [b]),
            ("mallory", []),
        ]:
            stmt = (
                select(SourceItem.id)
                .where(active_library_entry_clause(user))
                .order_by(SourceItem.id)
            )
            assert list((await db.scalars(stmt)).all()) == expected
            assert await db.scalar(
                select(func.count())
                .select_from(SourceItem)
                .where(active_library_entry_clause(user))
            ) == len(expected)
        # Admission works with aliased narrow projections and indexed units.
        item = aliased(SourceItem)
        assert list(
            (
                await db.scalars(
                    select(item.id).where(
                        active_library_entry_clause("alice", item_id=item.id)
                    )
                )
            ).all()
        ) == [a]
        assert (
            await db.scalar(
                select(SourceItemUnit.source_id).where(
                    active_library_entry_clause(
                        "alice", item_id=SourceItemUnit.source_item_id
                    )
                )
            )
            == "epub:stable@u8:0"
        )
        assert (
            await db.scalar(
                select(SourceItemUnit.source_id).where(
                    active_library_entry_clause(
                        "bob", item_id=SourceItemUnit.source_item_id
                    )
                )
            )
            is None
        )
        assert (
            unassigned
            not in (
                await db.scalars(
                    select(SourceItem.id).where(active_library_entry_clause("alice"))
                )
            ).all()
        )
        again = await include_verified_item(
            db, user_id="alice", item_id=a, now=now + timedelta(days=1)
        )
        assert again == original
        await include_verified_item(db, user_id="bob", item_id=a, now=now)
        removed = await remove_library_entry(
            db, user_id="alice", item_id=a, now=now + timedelta(days=2)
        )
        assert (
            await remove_library_entry(
                db, user_id="alice", item_id=a, now=now + timedelta(days=3)
            )
            == removed
        )
        await db.commit()
    async with sessions() as db:
        assert not await db.scalar(
            select(active_library_entry_clause("alice", item_id=a))
        )
        assert await db.scalar(select(active_library_entry_clause("bob", item_id=a)))
        revived = await include_verified_item(
            db, user_id="alice", item_id=a, now=now + timedelta(days=4)
        )
        assert revived.created_at == original.created_at
        assert revived.removed_at is None
        assert revived.updated_at == now + timedelta(days=4)
        await db.commit()
    async with sessions() as db:
        assert list(
            (
                await db.execute(
                    text("SELECT * FROM retained_learning ORDER BY user_id")
                )
            ).all()
        ) == [("alice", "epub:stable@u8:0", 12), ("bob", "epub:stable@u8:0", 45)]
        assert await db.scalar(select(func.count()).select_from(LibraryEntry)) == 3


@pytest.mark.asyncio
async def test_plain_text_keeps_its_private_domain_without_granting_file_access(
    library_database,
):
    engine, sessions = library_database
    plain, file, historical = await seed_runtime(engine, sessions)
    async with sessions() as db:
        item = await db.get(SourceItem, plain)
        item.detail_json = {"source_format": "plain_text", "owner_user_id": "alice"}
        await db.flush()
        for user, expected in (("alice", [plain]), ("bob", []), (None, [])):
            query = (
                select(SourceItem.id)
                .join(ContentSource)
                .where(accessible_indexed_item_clause(user))
                .order_by(SourceItem.id)
            )
            assert list((await db.scalars(query)).all()) == expected
        await include_verified_item(db, user_id="bob", item_id=file)
        assert list(
            (
                await db.scalars(
                    select(SourceItem.id)
                    .join(ContentSource)
                    .where(accessible_indexed_item_clause("bob"))
                )
            ).all()
        ) == [file]
        assert historical != file
        await db.rollback()


@pytest.mark.asyncio
async def test_titles_and_historical_aliases_recheck_membership(library_database):
    from app.services.content.subscription.source_title_service import (
        build_source_title_info_map,
    )

    engine, sessions = library_database
    item_id, *_ = await seed_runtime(engine, sessions)
    direct = ("epub", "epub:64d50c7705d006b6@u8:0")
    historical = ("epub", "epub:64d50c7705d006b6@u7:0")
    async with sessions() as db:
        unit = await db.scalar(select(SourceItemUnit))
        unit.source_id = direct[1]
        await db.flush()
        await include_verified_item(db, user_id="alice", item_id=item_id)
        await db.commit()
    async with sessions() as db:
        for user in ("bob", "mallory"):
            assert (
                await build_source_title_info_map(
                    db, user_id=user, source_keys={direct, historical}
                )
                == {}
            )
        titles = await build_source_title_info_map(
            db, user_id="alice", source_keys={direct, historical}
        )
        assert titles[direct].chapter_title == "Chapter"
        assert titles[historical].source_title == "Book 0"
        assert titles[historical].chapter_title is None
        await remove_library_entry(db, user_id="alice", item_id=item_id)
        await db.commit()
    async with sessions() as db:
        assert (
            await build_source_title_info_map(
                db, user_id="alice", source_keys={direct, historical}
            )
            == {}
        )


@pytest.mark.asyncio
async def test_concurrent_include_remove_and_transaction_rollback(library_database):
    engine, sessions = library_database
    item_id, *_ = await seed_runtime(engine, sessions)

    async def include():
        async with sessions() as db:
            result = await include_verified_item(db, user_id="alice", item_id=item_id)
            await db.commit()
            return result

    first, second = await asyncio.gather(include(), include())
    assert first == second
    # The item lock makes removal wait for an already-started reimport.
    async with sessions() as db:
        await include_verified_item(db, user_id="alice", item_id=item_id)
        started = asyncio.Event()

        async def remove():
            started.set()
            async with sessions() as remover:
                result = await remove_library_entry(
                    remover, user_id="alice", item_id=item_id
                )
                await remover.commit()
                return result

        remover = asyncio.create_task(remove())
        await started.wait()
        await asyncio.sleep(0.02)
        assert not remover.done()
        await db.commit()
    assert (await remover).status == "removed"
    async with sessions() as db:
        await include_verified_item(db, user_id="alice", item_id=item_id)
        await db.rollback()
    async with sessions() as db:
        assert not await db.scalar(
            select(active_library_entry_clause("alice", item_id=item_id))
        )
        assert await db.scalar(select(func.count()).select_from(LibraryEntry)) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "source_type,item_type",
    [
        ("reading", "book"),
        ("visual-reading", "comic_book"),
        ("audiobook", "audiobook_book"),
    ],
)
@pytest.mark.parametrize("cache_state", ["fresh", "stale"])
async def test_shelf_projections_and_each_cache_owner_recheck_durable_membership(
    library_database, monkeypatch, source_type, item_type, cache_state
):
    from sqlalchemy import event
    from app.models.orm import (
        ContentIndexState,
        LibraryCollectionIntent,
        UserLibraryCollection,
    )
    from app.services.content.subscription import source_summary_service as service
    from app.services.content.subscription import (
        library_collection_intent_service as intent,
    )
    from app.services.content.subscription import (
        library_collection_service as collections,
    )

    class Cache:
        def __init__(self):
            self.values = {}

        async def get(self, key):
            return (
                (self.values[key], cache_state)
                if key in self.values
                else (None, "miss")
            )

        async def set(self, key, value, **kwargs):
            self.values[key] = value

        async def refresh_in_background(self, *args, **kwargs):
            pass  # Exercise the stale response boundary, not unrelated global sessions.

    engine, sessions = library_database
    own, foreign, unassigned = await seed_runtime(engine, sessions)
    async with engine.begin() as conn:
        for model in (
            ContentIndexState,
            LibraryCollectionIntent,
            UserLibraryCollection,
        ):
            await conn.run_sync(model.__table__.create)
    async with sessions() as db:
        source = await db.scalar(select(ContentSource))
        source.source_id = f"builtin:{source_type}:local"
        source.source_type = source_type
        source.detail_json = {"provider": "builtin_local"}
        for item in await db.scalars(select(SourceItem)):
            item.item_type = item_type
            item.detail_json = {
                **item.detail_json,
                "local_book_id": item.item_id,
                "source_format": "epub",
            }
            if item.id == foreign:
                item.detail_json = {
                    **item.detail_json,
                    "library_folder_key": "Bob private folder",
                }
        await db.flush()
        await include_verified_item(db, user_id="alice", item_id=own)
        await include_verified_item(db, user_id="bob", item_id=foreign)
        await include_verified_item(db, user_id="bob", item_id=own)
        await db.commit()
        source_id = source.source_id

    owners = [Cache(), Cache()]

    async def check_every_cache(expected):
        for cache in owners:
            monkeypatch.setattr(service, "swr_cache", cache)
            async with sessions() as db:
                summary = await service.get_content_source_summary(
                    db, user_id="alice", collection=source_type
                )
                assert summary.collections[source_type].count == expected
                assert len(summary.collections[source_type].previews) == expected

    await check_every_cache(1)
    await check_every_cache(1)  # Hot or stale hit still checks the database.
    loaded = []

    def on_load(item, context):
        loaded.append(item.id)

    event.listen(SourceItem, "load", on_load)
    try:
        async with sessions() as db:
            for args in (
                {"items_limit": 0},
                {"items_limit": 1},
                {"item_id": "stable-1"},
                {"search_query": "Book 1"},
            ):
                shelf = await service.get_local_source_library(
                    db, user_id="alice", source_id=source_id, **args
                )
                assert shelf.sources[0].item_count == (
                    0 if "item_id" in args or "search_query" in args else 1
                )
                assert shelf.sources[0].library_collections == []
            source = await db.scalar(select(ContentSource))
            assert await intent._load_visible_book_ids(
                db, user_id="alice", source=source
            ) == {"stable-0"}
            assert [
                book.id
                for book in await intent._load_visible_books(
                    db, user_id="alice", source=source
                )
            ] == [own]
            assert await collections._load_active_item_folder_keys(
                db, user_id="alice", source=source
            ) == {"stable-0": None}
    finally:
        event.remove(SourceItem, "load", on_load)
    assert loaded and set(loaded) == {own}  # Never hydrate another user's metadata.
    assert foreign not in loaded and unassigned not in loaded
    async with sessions() as db:
        await remove_library_entry(db, user_id="alice", item_id=own)
        await db.commit()
    await check_every_cache(
        0
    )  # No cache_service version bump, including other workers.
    async with sessions() as db:
        summary = await service._build_content_source_summary(
            db, user_id="bob", collection=source_type
        )
        assert summary.collections[source_type].count == 2
        await include_verified_item(db, user_id="alice", item_id=own)
        await db.commit()
    await check_every_cache(1)


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", ["epub", "pdf", "comic", "audiobook"])
@pytest.mark.parametrize("cache_state", ["fresh", "stale"])
async def test_continue_checks_membership_before_projection_and_cross_worker_cache(
    library_database, monkeypatch, kind, cache_state
):
    from sqlalchemy import event
    from app.api.routers.content_interfaces import content_continue as route
    from app.models.orm import ContentProgress, ContentProgressCursor
    from app.models.content.audiobook_orm import AudiobookFeed, AudiobookSubscription
    from app.models.content.podcast_orm import PodcastFeed, PodcastFeedSubscription
    from app.services.content.core import continue_items_service as service

    class Cache:
        def __init__(self):
            self.values = {}

        async def get(self, key):
            return (
                (self.values[key], cache_state)
                if key in self.values
                else (None, "miss")
            )

        async def set(self, key, value, **kwargs):
            self.values[key] = value

        async def refresh_in_background(self, *args, **kwargs):
            pass

    engine, sessions = library_database
    own, foreign, unassigned = await seed_runtime(engine, sessions)
    async with engine.begin() as conn:
        for model in (
            ContentProgress,
            ContentProgressCursor,
            AudiobookFeed,
            AudiobookSubscription,
            PodcastFeed,
            PodcastFeedSubscription,
        ):
            await conn.run_sync(model.__table__.create)
    revision = "sha256:" + "a" * 64
    now = utc_now()
    source_type = {
        "epub": "reading",
        "pdf": "reading",
        "comic": "visual-reading",
        "audiobook": "audiobook",
    }[kind]
    async with sessions() as db:
        source = await db.scalar(select(ContentSource))
        source.source_id = f"builtin:{source_type}:local"
        source.source_type = source_type
        original_unit = await db.scalar(select(SourceItemUnit))
        for index, item in enumerate(
            (await db.scalars(select(SourceItem).order_by(SourceItem.id))).all()
        ):
            item.item_type = {"comic": "comic_book", "audiobook": "audiobook_book"}.get(
                kind, "book"
            )
            item.checksum = revision
            item.detail_json = {
                "source_format": kind,
                "document_revision": revision,
                "indexed_pdf_revision": revision,
            }
            source_id = f"{kind}:{item.item_id}:0"
            unit = (
                original_unit
                if index == 0
                else SourceItemUnit(source_item_id=item.id, unit_index=0, title="Unit")
            )
            unit.source_id = source_id
            unit.source_type = kind
            unit.status = "active"
            unit.progress_unit = "sentence" if kind == "epub" else "page"
            unit.progress_total = 20
            unit.detail_json = {"document_revision": revision}
            db.add(unit)
            # These are Alice's retained history, including books she no longer
            # owns. A cursor or a same-ID file must not grant current admission.
            for account in ("alice", "bob"):
                db.add(
                    ContentProgressCursor(
                        user_id=account,
                        source_type=kind,
                        content_id=item.item_id if kind == "audiobook" else source_id,
                        position_seconds=5,
                        duration_seconds=20,
                        is_finished=False,
                        track_index=0,
                        last_activity_at=now + timedelta(minutes=index),
                    )
                )
                if kind != "audiobook":
                    db.add(
                        ContentProgress(
                            user_id=account,
                            source_type=kind,
                            source_id=source_id,
                            document_revision=revision,
                            anchor_kind="sentence" if kind == "epub" else "page",
                            anchor_index=4,
                            last_activity_at=now + timedelta(minutes=index),
                        )
                    )
        await db.flush()
        await include_verified_item(db, user_id="alice", item_id=own)
        await include_verified_item(db, user_id="bob", item_id=own)
        await include_verified_item(db, user_id="bob", item_id=foreign)
        await db.commit()

    async def domain_items(*, db, user_id, include_device_local):
        if kind == "audiobook":
            item = await service._build_audiobook_continue_item(db, user_id)
            return [item] if item else []
        return await getattr(service, f"_build_{kind}_continue_items")(db, user_id)

    # Retain the real route/cache owner and domain SQL; isolate unrelated domains.
    monkeypatch.setattr(route, "build_continue_items", domain_items)
    caches = [Cache(), Cache()]
    loaded = []

    def on_load(item, context):
        loaded.append(item.id)

    event.listen(SourceItem, "load", on_load)
    try:
        for _ in range(2):
            for cache in caches:
                monkeypatch.setattr(route, "swr_cache", cache)
                async with sessions() as db:
                    response = await route.get_continue_items(user_id="alice", db=db)
                    assert [item["title"] for item in response["items"]] == ["Book 0"]
    finally:
        event.remove(SourceItem, "load", on_load)
    assert loaded and set(loaded) == {own}
    assert foreign not in loaded and unassigned not in loaded
    async with sessions() as db:
        await remove_library_entry(db, user_id="alice", item_id=own)
        await db.commit()
    for cache in caches:
        monkeypatch.setattr(route, "swr_cache", cache)
        async with sessions() as db:
            assert (await route.get_continue_items(user_id="alice", db=db))[
                "items"
            ] == []
            assert await domain_items(db=db, user_id="bob", include_device_local=False)
            # No mutation to history or process-local version bump was necessary.
            assert (
                await db.scalar(select(func.count()).select_from(ContentProgressCursor))
                == 6
            )
    async with sessions() as db:
        await include_verified_item(db, user_id="alice", item_id=own)
        await db.commit()
    async with sessions() as db:
        assert (
            len((await route.get_continue_items(user_id="alice", db=db))["items"]) == 1
        )


@pytest.mark.asyncio
async def test_indexed_audiobook_requests_require_private_entry_and_ready_upload(
    library_database,
):
    from fastapi import HTTPException
    from app.api.routers.content_interfaces import audiobook as route
    from app.models.content.content_upload_orm import ContentUploadAsset
    from app.services.content.audiobook.audiobook_access import (
        list_local_audiobooks,
        get_local_audiobook_tracks,
    )
    from app.services.content.audiobook.audiobook_playback_token_service import (
        create_audiobook_playback_token,
    )
    from tests.helpers.audiobook_access import seed_private_audiobook
    from app.models.content.content_publication_orm import ContentPublication

    engine, sessions = library_database
    async with engine.begin() as conn:
        for model in (
            ContentSource,
            SourceItem,
            SourceItemUnit,
            LibraryEntry,
            ContentUploadAsset,
            ContentPublication,
        ):
            await conn.run_sync(model.__table__.create)
    asset_id = str(uuid4())
    async with sessions() as db:
        item = await seed_private_audiobook(
            db,
            book_id="operator",
            title="A Operator",
            owners=("alice", "bob"),
            track_ranges=((0, 10), (10, 20)),
        )
        managed = await seed_private_audiobook(
            db,
            book_id=f"managed-{asset_id}",
            title="B Upload",
            owners=("alice",),
            asset_id=asset_id,
        )
        await seed_private_audiobook(db, book_id="foreign", owners=("bob",))
        await seed_private_audiobook(db, book_id="unassigned", owners=())
        await db.commit()
        item_id, managed_id = item.id, managed.id
    async with sessions() as db:
        page, total = await list_local_audiobooks(
            db, user_id="alice", limit=1, offset=1
        )
        assert total == 2 and [item["id"] for item in page] == [f"managed-{asset_id}"]
        assert await list_local_audiobooks(db, user_id=None) == ([], 0)
        assert [
            track["end_time"]
            for track in await get_local_audiobook_tracks(
                db, user_id="alice", book_id="operator"
            )
        ] == [10, 20]
    token, _ = create_audiobook_playback_token(
        user_id="alice", book_id="operator", purpose="audio", track_index=1
    )
    args = dict(
        session_factory=sessions,
        book_id="operator",
        user_id=None,
        media_token=token,
        purpose="audio",
        track=1,
    )
    await route._require_media_access(**args)
    async with sessions() as db:
        await remove_library_entry(db, user_id="alice", item_id=item_id)
        await db.commit()
    with pytest.raises(HTTPException) as removed:
        await route._require_media_access(**args)
    assert removed.value.status_code == 404
    await route._require_book_access(
        session_factory=sessions, book_id="operator", user_id="bob", track=1
    )
    with pytest.raises(HTTPException):
        await route._require_book_access(
            session_factory=sessions, book_id="operator", user_id="bob", track=2
        )
    async with sessions() as db:
        asset = await db.get(ContentUploadAsset, asset_id)
        asset.status = "removed"
        await db.commit()
    async with sessions() as db:
        assert await list_local_audiobooks(db, user_id="alice") == ([], 0)
        assert await db.scalar(
            select(active_library_entry_clause("alice", item_id=managed_id))
        )


@pytest.mark.asyncio
async def test_audiobook_final_publication_rechecks_after_withdrawal_lock_wait(
    library_database,
    tmp_path,
):
    from app.models.content.audiobook_orm import AudiobookTranscriptionJob
    from app.models.content.content_upload_orm import ContentUploadAsset
    from app.services.content.audiobook.audiobook_subtitles import (
        prepare_transcription_target,
        stage_subtitles,
    )
    from app.services.content.audiobook.audiobook_transcription_service import (
        AudiobookTranscriptionService,
        AudiobookAccessRemoved,
    )
    from app.services.transcription.job_limiter import BoundedJobLimiter
    from tests.helpers.audiobook_access import seed_private_audiobook

    engine, sessions = library_database
    async with engine.begin() as conn:
        for model in (
            ContentSource,
            SourceItem,
            SourceItemUnit,
            LibraryEntry,
            ContentUploadAsset,
            AudiobookTranscriptionJob,
        ):
            await conn.run_sync(model.__table__.create)
    async with sessions() as db:
        item = await seed_private_audiobook(db, book_id="book", owners=("alice", "bob"))
        await db.commit()
        item_id = item.id
    audio = tmp_path / "audio.mp3"
    audio.write_bytes(b"test audio")
    target = prepare_transcription_target(
        root=tmp_path,
        book_id="book",
        track_index=0,
        audio_path=audio,
        current_subtitle=None,
    )
    service = AudiobookTranscriptionService(
        sessions, BoundedJobLimiter(max_concurrent=1, max_queued=1)
    )
    accepted = await service.accept(target, "alice")
    await service._touch(accepted.job.id, start=True)
    staged = stage_subtitles(target, "must not publish")
    task = None
    try:
        async with sessions() as db:
            await remove_library_entry(db, user_id="alice", item_id=item_id)
            task = asyncio.create_task(
                service._publish(accepted.job.id, target, staged)
            )
            if engine.dialect.name == "postgresql":
                # Observe a real row-lock wait, not merely a scheduled coroutine.
                async with sessions() as observer:
                    for _ in range(200):
                        waiting = await observer.scalar(
                            text(
                                "SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() "
                                "AND wait_event_type='Lock' AND query LIKE '%source_items%'"
                            )
                        )
                        if waiting:
                            break
                        await observer.rollback()
                        await asyncio.sleep(0.01)
                    assert waiting
            else:
                await asyncio.sleep(0.05)
            assert not task.done()
            await db.commit()
        with pytest.raises(AudiobookAccessRemoved):
            await asyncio.wait_for(task, 5)
        assert not target.subtitle_path.exists()
        assert staged.exists()
        async with sessions() as db:
            assert await db.scalar(
                select(active_library_entry_clause("bob", item_id=item_id))
            )
    finally:
        if task and not task.done():
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        staged.unlink(missing_ok=True)
        await accepted.reservation.release()


@pytest.mark.asyncio
async def test_concurrent_verified_intakes_share_identity_not_private_membership(
    library_database,
    tmp_path,
):
    from app.config import settings
    from app.models.content.content_upload_orm import (
        ContentUploadAsset,
        ContentUploadClaim,
    )
    from app.services.content.core.resource_paths import ContentResourcePaths
    from app.services.content.upload.module import ContentUploadModule
    from app.services.content.upload.store import FilesystemContentUploadStore
    from tests.helpers.content_upload_fixtures import memory_upload

    engine, sessions = library_database
    async with engine.begin() as conn:
        for model in (
            ContentSource,
            SourceItem,
            SourceItemUnit,
            LibraryEntry,
            ContentUploadAsset,
            ContentUploadClaim,
        ):
            await conn.run_sync(model.__table__.create)
    store = FilesystemContentUploadStore(
        ContentResourcePaths.from_root(tmp_path / "content")
    )
    config = settings.model_copy(update={"CONTENT_UPLOAD_MIN_FREE_BYTES": 0})
    owners = [
        ContentUploadModule(
            session_factory=sessions,
            store=store,
            config=config,
            schedule_background=False,
        )
        for _ in range(2)
    ]
    alice, bob = await asyncio.gather(
        *[
            owner.accept(
                user_id=user,
                upload=memory_upload("book.epub", b"identical validated input"),
            )
            for owner, user in zip(owners, ("alice", "bob"))
        ]
    )
    assert alice.asset_id == bob.asset_id
    async with sessions() as db:
        assert await db.scalar(select(func.count()).select_from(LibraryEntry)) == 0
        asset = await db.get(ContentUploadAsset, alice.asset_id)
        source = ContentSource(
            source_id="builtin:reading:local",
            source_type="reading",
            title="Books",
            status="active",
        )
        db.add(source)
        await db.flush()
        item = SourceItem(
            source_db_id=source.id,
            item_id="stable",
            title="Book",
            item_type="book",
            status="processing",
            checksum=f"sha256:{asset.sha256}",
            active_epub_artifact_key="verified-artifact",
            detail_json={
                "source_format": "epub",
                "index_status": "indexed",
                "library_rel_path": store.expected_storage_rel_path(
                    sha256=asset.sha256, format_name="epub"
                ),
            },
        )
        db.add(item)
        await db.flush()
        db.add(
            SourceItemUnit(
                source_item_id=item.id,
                source_id="epub:stable:0",
                source_type="epub",
                unit_index=0,
                title="Chapter",
                progress_unit="sentence",
                status="active",
            )
        )
        asset.status = "indexing"
        await db.commit()
        item_id = item.id
    assert all(
        await asyncio.gather(
            *(owner._complete_if_indexed(alice.asset_id) for owner in owners)
        )
    )
    async with sessions() as db:
        assert set(await db.scalars(select(LibraryEntry.user_id))) == {"alice", "bob"}
        assert not any(await db.scalars(select(ContentUploadClaim.inclusion_pending)))
        await remove_library_entry(db, user_id="alice", item_id=item_id)
        await db.commit()
    assert await owners[0]._complete_if_indexed(alice.asset_id)
    async with sessions() as db:
        assert not await db.scalar(
            select(active_library_entry_clause("alice", item_id=item_id))
        )
        assert await db.scalar(
            select(active_library_entry_clause("bob", item_id=item_id))
        )
    revived = await owners[1].accept(
        user_id="alice", upload=memory_upload("book.epub", b"identical validated input")
    )
    assert revived.status == "ready"
    async with sessions() as db:
        assert await db.scalar(
            select(active_library_entry_clause("alice", item_id=item_id))
        )


@pytest.mark.asyncio
async def test_missing_entry_and_non_imported_domain_fail_closed(library_database):
    engine, sessions = library_database
    item_id, *_ = await seed_runtime(engine, sessions)
    async with sessions() as db:
        with pytest.raises(LibraryEntryError, match="library.not_found"):
            await remove_library_entry(db, user_id="mallory", item_id=item_id)
        item = await db.get(SourceItem, item_id)
        item.detail_json = {"source_format": "plain_text", "owner_user_id": "alice"}
        await db.flush()
        assert not await db.scalar(
            select(SourceItem.id)
            .join(ContentSource)
            .where(imported_content_clause(), SourceItem.id == item_id)
        )
        with pytest.raises(LibraryEntryError, match="library.not_found"):
            await include_verified_item(db, user_id="alice", item_id=item_id)
        with pytest.raises(LibraryEntryError, match="library.account_required"):
            await include_verified_item(db, user_id=" ", item_id=item_id)
        await db.rollback()
