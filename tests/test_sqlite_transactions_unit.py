import asyncio
import sqlite3

import pytest
from sqlalchemy import create_engine, event, text
from sqlalchemy.exc import OperationalError
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.db.pragmas import (
    begin_sqlite_write,
    build_engine_connect_args,
    build_engine_pool_options,
    install_sqlite_pragmas,
    is_sqlite_memory_url,
)
from app.db.sqlite_runtime import is_wal_reset_fixed


@pytest.mark.parametrize("version", ["3.51.3", "3.53.4", "3.50.7", "3.50.8", "3.44.6"])
def test_fixed_wal_versions(version):
    assert is_wal_reset_fixed(version)


@pytest.mark.parametrize(
    "version", ["3.50.4", "3.51.2", "3.49.9", "3.44.5", "", "3.51.3-custom"]
)
def test_unsupported_wal_versions(version):
    assert not is_wal_reset_fixed(version)


def test_pool_policy_is_only_for_file_sqlite():
    assert build_engine_pool_options("sqlite+aiosqlite:///local.db") == {
        "pool_size": 1,
        "max_overflow": 0,
        "pool_timeout": 5,
    }
    for url in (
        "sqlite://",
        "sqlite+aiosqlite:///:memory:",
        "sqlite:///file:memory?mode=memory&uri=true",
    ):
        assert is_sqlite_memory_url(url)
        assert build_engine_pool_options(url) == {}
    assert build_engine_pool_options("postgresql+asyncpg://localhost/db") == {}
    assert not is_sqlite_memory_url("sqlite:///directory-mode=memory/local.db")


def test_real_runtime_durability_and_journal_policy(tmp_path):
    url = f"sqlite:///{tmp_path / 'policy.db'}"
    engine = create_engine(url, **build_engine_pool_options(url))
    install_sqlite_pragmas(engine, database_url=url)
    # Calling setup twice must not install a duplicate BEGIN handler.
    install_sqlite_pragmas(engine, database_url=url)
    try:
        with engine.connect() as conn:
            assert conn.scalar(text("PRAGMA journal_mode")) == (
                "wal" if is_wal_reset_fixed(sqlite3.sqlite_version) else "delete"
            )
            assert conn.scalar(text("PRAGMA synchronous")) == 2
            assert conn.scalar(text("PRAGMA foreign_keys")) == 1
            assert conn.scalar(text("PRAGMA busy_timeout")) == 5000
            assert conn.info["sqlite_runtime"]["version"] == sqlite3.sqlite_version
    finally:
        engine.dispose()


def _async_engine(path, **kwargs):
    url = f"sqlite+aiosqlite:///{path.as_posix()}"
    engine = create_async_engine(
        url,
        connect_args=build_engine_connect_args(url),
        **build_engine_pool_options(url),
    )
    install_sqlite_pragmas(engine, database_url=url, **kwargs)
    return engine


@pytest.mark.asyncio
async def test_ddl_and_released_savepoint_roll_back_with_outer_transaction(tmp_path):
    engine = _async_engine(tmp_path / "rollback.db")
    try:
        async with engine.begin() as conn:
            await conn.execute(text("CREATE TABLE facts (id INTEGER PRIMARY KEY)"))
        async with engine.connect() as conn:
            outer = await conn.begin()
            await conn.execute(text("CREATE TABLE must_rollback (id INTEGER)"))
            nested = await conn.begin_nested()
            await conn.execute(text("INSERT INTO facts VALUES (1)"))
            await nested.commit()
            await outer.rollback()
        await engine.dispose()  # Read back from a new physical connection.
        async with engine.connect() as conn:
            assert await conn.scalar(text("SELECT count(*) FROM facts")) == 0
            assert (
                await conn.scalar(
                    text(
                        "SELECT count(*) FROM sqlite_master WHERE name='must_rollback'"
                    )
                )
                == 0
            )
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_writer_helper_does_not_double_begin_and_supports_legacy_engine(tmp_path):
    modern = _async_engine(tmp_path / "modern.db")
    legacy = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'legacy.db'}")
    try:
        for engine in (modern, legacy):
            factory = async_sessionmaker(engine)
            async with factory() as db:
                await begin_sqlite_write(db)
                assert db.in_transaction()
                await db.execute(text("CREATE TABLE writer (id INTEGER)"))
                await db.commit()
                await begin_sqlite_write(db)
                await db.execute(text("INSERT INTO writer VALUES (1)"))
                await db.rollback()
                assert await db.scalar(text("SELECT count(*) FROM writer")) == 0
    finally:
        await modern.dispose()
        await legacy.dispose()


@pytest.mark.asyncio
async def test_competing_coroutines_serialize_read_modify_write_without_lost_updates(
    tmp_path,
):
    engine = _async_engine(tmp_path / "counter.db")
    physical_connections = 0

    @event.listens_for(engine.sync_engine, "connect")
    def connected(*_):
        nonlocal physical_connections
        physical_connections += 1

    try:
        async with engine.begin() as conn:
            await conn.execute(text("CREATE TABLE counter (value INTEGER NOT NULL)"))
            await conn.execute(text("INSERT INTO counter VALUES (0)"))

        async def increment():
            for _ in range(8):
                async with engine.begin() as conn:
                    value = await conn.scalar(text("SELECT value FROM counter"))
                    await asyncio.sleep(0)
                    await conn.execute(
                        text("UPDATE counter SET value=:next"), {"next": value + 1}
                    )

        await asyncio.gather(*(increment() for _ in range(8)))
        async with engine.connect() as conn:
            assert await conn.scalar(text("SELECT value FROM counter")) == 64
            assert await conn.scalar(text("PRAGMA quick_check")) == "ok"
        assert physical_connections == 1
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_busy_at_begin_never_runs_command_body_and_releases_connection(tmp_path):
    path = tmp_path / "busy.db"
    owner = _async_engine(path)
    contender = _async_engine(path, busy_timeout_ms=25)
    try:
        # Configure both connections before intentionally holding the writer.
        async with contender.begin():
            pass
        async with owner.begin() as conn:
            await conn.execute(text("CREATE TABLE counter (value INTEGER)"))
        entered = False
        async with owner.begin():
            with pytest.raises(OperationalError, match="locked"):
                async with contender.begin():
                    entered = True
        assert not entered
        async with contender.begin() as conn:
            await conn.execute(text("INSERT INTO counter VALUES (1)"))
        async with owner.connect() as conn:
            assert await conn.scalar(text("SELECT count(*) FROM counter")) == 1
    finally:
        await owner.dispose()
        await contender.dispose()
