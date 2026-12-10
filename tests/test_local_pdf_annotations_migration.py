"""Frozen additive migration preservation on real SQLite historical rows.

These regressions do not qualify Alembic/PostgreSQL production upgrades, row
locking, TIMESTAMPTZ behavior or a latest-production-backup rehearsal.
"""

import importlib.util
import json
from pathlib import Path
from uuid import uuid4

import pytest
import sqlalchemy as sa
from sqlalchemy import event, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import create_async_engine

from app.core.db import Base
from app.db import local_schema
from app.db.local_annotations_v1 import (
    downgrade_local_annotations_v1,
    upgrade_local_annotations_v1,
)
from app.db.pragmas import build_engine_pool_options, install_sqlite_pragmas
from app.models.orm import ContentAnnotation  # Registers the current ORM schema.


INDEX = "uq_content_annotations_user_client_id"
HISTORICAL_COLUMNS = (
    "id",
    "user_id",
    "source_type",
    "source_id",
    "annotation_type",
    "document_revision",
    "page_index",
    "text",
    "rects",
    "color",
    "coordinate_space",
    "page_box",
    "page_x",
    "page_y",
    "page_width",
    "page_height",
    "page_user_unit",
    "page_rotation",
    "pdf_quad_points",
    "selector",
    "created_at",
    "updated_at",
)
HISTORICAL_DDL = """
CREATE TABLE content_annotations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL,
    source_type TEXT NOT NULL,
    source_id TEXT NOT NULL,
    annotation_type TEXT NOT NULL,
    document_revision TEXT,
    page_index INTEGER NOT NULL,
    text TEXT NOT NULL,
    rects JSON NOT NULL,
    color TEXT NOT NULL,
    coordinate_space TEXT,
    page_box TEXT,
    page_x FLOAT,
    page_y FLOAT,
    page_width FLOAT,
    page_height FLOAT,
    page_user_unit FLOAT,
    page_rotation INTEGER,
    pdf_quad_points JSON,
    selector JSON,
    created_at DATETIME NOT NULL,
    updated_at DATETIME NOT NULL
)
"""


def _engine(path):
    url = f"sqlite+aiosqlite:///{path.as_posix()}"
    engine = create_async_engine(url, **build_engine_pool_options(url))
    # Production-owned explicit SQLite transaction policy includes DDL.
    install_sqlite_pragmas(engine, database_url=url)
    return engine


def _migration(entrypoint):
    if entrypoint == "helper":
        return upgrade_local_annotations_v1, downgrade_local_annotations_v1
    path = (
        Path(__file__).resolve().parents[1]
        / "alembic"
        / "versions"
        / "82ebe4f61029_local_pdf_annotations.py"
    )
    spec = importlib.util.spec_from_file_location(
        "annotation_revision_under_test", path
    )
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert module.revision == "82ebe4f61029"
    assert module.down_revision == "71dad3e50918"

    def upgrade(conn):
        with sa_context(conn):
            module.upgrade()

    def downgrade(conn):
        with sa_context(conn):
            module.downgrade()

    return upgrade, downgrade


def sa_context(conn):
    from alembic.migration import MigrationContext
    from alembic.operations import Operations

    return Operations.context(MigrationContext.configure(conn))


async def _seed_rows(conn, *, create_table=True):
    if create_table:
        await conn.execute(text(HISTORICAL_DDL))
        await conn.execute(
            text(
                "CREATE INDEX idx_content_annotations_user_source "
                "ON content_annotations(user_id, source_type, source_id)"
            )
        )
    common = {
        "user_id": "owner",
        "source_type": "pdf",
        "source_id": "pdf:retained:0",
        "annotation_type": "highlight",
        "document_revision": "sha256:" + "a" * 64,
        "page_index": 2,
        "text": "Retained crop-box highlight",
        "rects": json.dumps([{"left": 0.1, "top": 0.2, "width": 0.3, "height": 0.04}]),
        "color": "green",
        "coordinate_space": "pdf_user_space_v1",
        "page_box": "cropBox",
        "page_x": 10.5,
        "page_y": 20.25,
        "page_width": 200,
        "page_height": 400,
        "page_user_unit": 2,
        "page_rotation": 90,
        "pdf_quad_points": '[{"x1":20,"y1":360,"x2":70,"y2":360,"x3":20,"y3":280,"x4":70,"y4":280}]',
        "selector": '{"kind":"pdf-text-range","exact":"Retained crop-box highlight"}',
        "created_at": "2026-08-01 12:34:56.123456",
        "updated_at": "2026-08-02 03:04:05.654321",
    }
    rows = [
        {**common, "id": 7},
        {
            **common,
            "id": 91,
            "document_revision": None,
            "page_index": 0,
            "text": "Unversioned historical highlight",
            "coordinate_space": None,
            "page_box": None,
            "pdf_quad_points": None,
            "selector": None,
        },
    ]
    await conn.execute(
        text(
            f"INSERT INTO content_annotations ({', '.join(HISTORICAL_COLUMNS)}) "
            f"VALUES ({', '.join(':' + name for name in HISTORICAL_COLUMNS)})"
        ),
        rows,
    )


async def _rows(conn):
    return [
        tuple(row)
        for row in await conn.execute(
            text(
                f"SELECT {', '.join(HISTORICAL_COLUMNS)} FROM content_annotations ORDER BY id"
            )
        )
    ]


async def _shape(conn):
    def inspect_shape(connection):
        inspector = sa.inspect(connection)
        # Reflection constructs fresh TypeEngine instances. Compare their SQL
        # representations rather than object identity across reopen/rollback.
        columns = [
            {**column, "type": str(column["type"])}
            for column in inspector.get_columns("content_annotations")
        ]
        return columns, inspector.get_indexes("content_annotations")

    return await conn.run_sync(inspect_shape)


async def _history(conn):
    return [
        tuple(row)
        for row in await conn.execute(
            text(
                "SELECT revision, name, applied_at FROM local_schema_migrations ORDER BY revision"
            )
        )
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize("entrypoint", ["helper", "alembic"])
async def test_upgrade_is_additive_idempotent_and_downgrade_preserves_historical_rows(
    tmp_path, entrypoint
):
    upgrade, downgrade = _migration(entrypoint)
    engine = _engine(tmp_path / f"historical-{entrypoint}.db")
    try:
        async with engine.begin() as conn:
            await _seed_rows(conn)
            before = await _rows(conn)
            before_columns, before_indexes = await _shape(conn)
            await conn.run_sync(upgrade)
            await conn.run_sync(upgrade)
            assert await _rows(conn) == before
            columns, indexes = await _shape(conn)
            additions = {
                column["name"]: column
                for column in columns
                if column["name"] not in HISTORICAL_COLUMNS
            }
            assert set(additions) == {"client_id", "deleted_at"}
            assert all(column["nullable"] for column in additions.values())
            assert additions["client_id"]["type"] == "VARCHAR(36)"
            assert [
                column for column in columns if column["name"] in HISTORICAL_COLUMNS
            ] == before_columns
            assert [
                index for index in indexes if index["name"] != INDEX
            ] == before_indexes
            unique = [index for index in indexes if index["name"] == INDEX]
            assert len(unique) == 1
            assert unique[0]["unique"]
            assert unique[0]["column_names"] == ["user_id", "client_id"]
            assert (
                await conn.execute(
                    text(
                        "SELECT id, client_id, deleted_at FROM content_annotations ORDER BY id"
                    )
                )
            ).all() == [(7, None, None), (91, None, None)]
        await engine.dispose()
        async with engine.begin() as conn:
            assert await _rows(conn) == before
            await conn.run_sync(downgrade)
            await conn.run_sync(downgrade)
            assert await _rows(conn) == before
            columns, indexes = await _shape(conn)
            assert columns == before_columns
            assert indexes == before_indexes
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_current_create_all_is_compatible_with_frozen_upgrade_and_account_unique_index(
    tmp_path,
):
    engine = _engine(tmp_path / "current-schema.db")
    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
            await _seed_rows(conn, create_table=False)
            before = await _rows(conn)
            await conn.run_sync(upgrade_local_annotations_v1)
            await conn.run_sync(Base.metadata.create_all)
            assert await _rows(conn) == before
            assert ContentAnnotation.__table__.c.client_id.nullable
            assert ContentAnnotation.__table__.c.deleted_at.nullable
            _, indexes = await _shape(conn)
            assert sum(index["name"] == INDEX for index in indexes) == 1
            client_id = str(uuid4())
            await conn.execute(
                text("UPDATE content_annotations SET client_id=:client_id WHERE id=7"),
                {"client_id": client_id},
            )
            with pytest.raises(IntegrityError):
                async with conn.begin_nested():
                    await conn.execute(
                        text(
                            "UPDATE content_annotations SET client_id=:client_id WHERE id=91"
                        ),
                        {"client_id": client_id},
                    )
            assert (
                await conn.scalar(
                    text("SELECT client_id FROM content_annotations WHERE id=91")
                )
                is None
            )
            await conn.execute(
                text(
                    "UPDATE content_annotations SET user_id='another', client_id=:client_id WHERE id=91"
                ),
                {"client_id": client_id},
            )
            assert (
                await conn.scalar(
                    text(
                        "SELECT COUNT(*) FROM content_annotations WHERE client_id=:client_id"
                    ),
                    {"client_id": client_id},
                )
                == 2
            )
    finally:
        await engine.dispose()


@pytest.mark.asyncio
@pytest.mark.parametrize("entrypoint", ["helper", "alembic"])
@pytest.mark.parametrize("populated", ["client_id", "deleted_at"])
async def test_downgrade_refuses_client_identity_or_tombstone_without_changing_data(
    tmp_path, entrypoint, populated
):
    upgrade, downgrade = _migration(entrypoint)
    engine = _engine(tmp_path / f"refuse-{entrypoint}-{populated}.db")
    try:
        async with engine.begin() as conn:
            await _seed_rows(conn)
            await conn.run_sync(upgrade)
            value = (
                str(uuid4())
                if populated == "client_id"
                else "2026-09-01 00:00:00.123456"
            )
            await conn.execute(
                text(f"UPDATE content_annotations SET {populated}=:value WHERE id=7"),
                {"value": value},
            )
            before = await _rows(conn)
            before_shape = await _shape(conn)
        with pytest.raises(RuntimeError, match="preserve replay semantics"):
            async with engine.begin() as conn:
                await conn.run_sync(downgrade)
        await engine.dispose()
        async with engine.connect() as conn:
            assert await _rows(conn) == before
            assert await _shape(conn) == before_shape
            assert (
                await conn.scalar(
                    text(f"SELECT {populated} FROM content_annotations WHERE id=7")
                )
                == value
            )
    finally:
        await engine.dispose()


@pytest.mark.asyncio
@pytest.mark.parametrize("failure_at", ["deleted_at", INDEX])
async def test_partial_upgrade_ddl_failure_rolls_back_and_reopens_cleanly(
    tmp_path, failure_at
):
    engine = _engine(tmp_path / f"partial-{failure_at}.db")
    try:
        async with engine.begin() as conn:
            await _seed_rows(conn)
            before = await _rows(conn)
            before_shape = await _shape(conn)

        def reject_statement(_conn, _cursor, statement, _params, _context, _many):
            if failure_at in statement and (
                "ALTER TABLE" in statement or "CREATE UNIQUE INDEX" in statement
            ):
                raise RuntimeError("injected additive migration failure")

        event.listen(engine.sync_engine, "before_cursor_execute", reject_statement)
        try:
            with pytest.raises(RuntimeError, match="additive migration failure"):
                async with engine.begin() as conn:
                    await conn.run_sync(upgrade_local_annotations_v1)
        finally:
            event.remove(engine.sync_engine, "before_cursor_execute", reject_statement)
        await engine.dispose()
        async with engine.begin() as conn:
            assert await _shape(conn) == before_shape
            assert await _rows(conn) == before
            await conn.run_sync(upgrade_local_annotations_v1)
            await conn.run_sync(upgrade_local_annotations_v1)
            assert await _rows(conn) == before
            columns, indexes = await _shape(conn)
            assert {column["name"] for column in columns} == set(HISTORICAL_COLUMNS) | {
                "client_id",
                "deleted_at",
            }
            assert sum(index["name"] == INDEX for index in indexes) == 1
    finally:
        await engine.dispose()


@pytest.mark.asyncio
@pytest.mark.parametrize("failure_at", ["index", "ledger"])
async def test_local_revision_26_schema_and_ledger_rollback_then_retry_without_rewriting_history(
    tmp_path, monkeypatch, failure_at
):
    revisions = tuple(
        row for row in local_schema.LOCAL_SCHEMA_REVISIONS if row[0] <= 26
    )
    assert revisions[-1] == (26, "local-pdf-annotations-v1")
    monkeypatch.setattr(local_schema, "LOCAL_SCHEMA_REVISIONS", revisions)
    engine = _engine(tmp_path / f"ledger-{failure_at}.db")
    try:
        async with engine.begin() as conn:
            await _seed_rows(conn)
            await conn.execute(
                text(
                    "CREATE TABLE local_schema_migrations "
                    "(revision INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, applied_at TEXT NOT NULL)"
                )
            )
            await conn.execute(
                text(
                    "INSERT INTO local_schema_migrations (revision, name, applied_at) "
                    "VALUES (:revision, :name, :applied_at)"
                ),
                [
                    {
                        "revision": revision,
                        "name": name,
                        "applied_at": "retained-history",
                    }
                    for revision, name in revisions[:-1]
                ],
            )
            # Only revision 26 applies to this minimal historical table. This
            # intentionally does not claim qualification of revisions 1..25.
            original_history = await _history(conn)
            before = await _rows(conn)
            before_shape = await _shape(conn)

        def reject_statement(_conn, _cursor, statement, _params, _context, _many):
            target = (
                "CREATE UNIQUE INDEX" in statement and INDEX in statement
                if failure_at == "index"
                else "INSERT INTO local_schema_migrations" in statement
            )
            if target:
                raise RuntimeError("injected annotation ledger failure")

        event.listen(engine.sync_engine, "before_cursor_execute", reject_statement)
        try:
            with pytest.raises(RuntimeError, match="annotation ledger failure"):
                await local_schema.ensure_local_sqlite_schema(engine)
        finally:
            event.remove(engine.sync_engine, "before_cursor_execute", reject_statement)
        await engine.dispose()
        async with engine.connect() as conn:
            assert await _history(conn) == original_history
            assert await _rows(conn) == before
            assert await _shape(conn) == before_shape
            assert (
                await conn.scalar(
                    text(
                        "SELECT COUNT(*) FROM sqlite_master WHERE name='local_schema_metadata'"
                    )
                )
                == 0
            )

        await local_schema.ensure_local_sqlite_schema(engine)
        async with engine.connect() as conn:
            final_history = await _history(conn)
            assert final_history[:-1] == original_history
            assert final_history[-1][:2] == revisions[-1]
            assert await _rows(conn) == before
        await engine.dispose()
        await local_schema.ensure_local_sqlite_schema(engine)
        async with engine.connect() as conn:
            assert await _history(conn) == final_history
            assert await _rows(conn) == before
            _, indexes = await _shape(conn)
            assert sum(index["name"] == INDEX for index in indexes) == 1
    finally:
        await engine.dispose()
