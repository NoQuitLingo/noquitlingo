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
