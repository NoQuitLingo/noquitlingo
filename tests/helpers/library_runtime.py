"""Function-owned real SQL fixtures for content/library integration tests."""

from uuid import uuid4

import pytest

from tests.helpers.postgres import postgres_test_url
import pytest_asyncio
from sqlalchemy import text
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.db.pragmas import install_sqlite_pragmas
from app.models.content.content_orm import ContentSource, SourceItem, SourceItemUnit
from app.models.content.library_entry_orm import LibraryEntry
from app.models.core.preferences_orm import UserPreference


@pytest_asyncio.fixture(
    params=["sqlite", pytest.param("postgresql", marks=pytest.mark.postgres)],
    loop_scope="function",
)
async def library_database(request, tmp_path):
    admin = None
    schema = None
    if request.param == "postgresql":
        raw = postgres_test_url()
        url = make_url(raw)
        assert url.get_backend_name() == "postgresql"
        assert url.host in {"127.0.0.1", "localhost", "::1"}
        assert any(
            part in (url.database or "").lower() for part in ("test", "rehearsal")
        )
        url = url.set(drivername="postgresql+asyncpg")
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
            UserPreference.__table__,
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
