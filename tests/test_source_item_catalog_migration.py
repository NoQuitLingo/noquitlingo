"""Revision-32 SQLite restart and rollback with an actual retained schema."""

import json

import pytest
import sqlalchemy as sa
from sqlalchemy.ext.asyncio import create_async_engine

from app.db import local_schema
from app.db.pragmas import install_sqlite_pragmas
from app.db.source_item_catalog_v1 import downgrade_source_item_catalog_v1


@pytest.mark.asyncio
async def test_catalog_revision_rolls_back_then_reopens_with_retained_references(
    tmp_path, monkeypatch
):
    url = f"sqlite+aiosqlite:///{tmp_path / 'desktop.db'}"
    engine = create_async_engine(url)
    install_sqlite_pragmas(engine, database_url=url)
    try:
        with monkeypatch.context() as previous:
            previous.setattr(
                local_schema,
                "LOCAL_SCHEMA_REVISIONS",
                local_schema.LOCAL_SCHEMA_REVISIONS[:32],
            )
            await local_schema.ensure_local_sqlite_schema(engine)
        async with engine.begin() as conn:
            await conn.run_sync(downgrade_source_item_catalog_v1)
            await conn.execute(
                sa.text(
                    "INSERT INTO content_sources (id, source_id, source_type, title, status, detail_json) "
                    "VALUES (17, 'builtin:reading:local', 'reading', 'Books', 'active', '{}')"
                )
            )
            await conn.execute(
                sa.text(
                    "INSERT INTO source_items (id, source_db_id, item_id, item_type, title, status, "
                    "capabilities_json, resources_json, detail_json) "
                    "VALUES (23, 17, 'stable', 'book', 'Book', 'active', '{}', '{}', :detail)"
                ),
                {
                    "detail": json.dumps(
                        {"source_format": "epub", "local_book_id": "stable"}
                    )
                },
            )
            await conn.execute(
                sa.text(
                    "INSERT INTO source_item_units (id, source_item_id, source_id, source_type, "
                    "unit_index, title, progress_unit, progress_total, word_count, capabilities_json, "
                    "detail_json, status, indexed_generation) "
                    "VALUES (31, 23, 'epub:stable:0', 'epub', 0, 'Chapter', 'sentence', 20, 100, "
                    "'{}', '{}', 'active', 1)"
                )
            )
            original = (
                (await conn.execute(sa.text("SELECT * FROM source_items")))
                .mappings()
                .all()
            )
            children = (
                await conn.execute(sa.text("SELECT * FROM source_item_units"))
            ).all()

        def interrupt(_conn, _cursor, statement, _parameters, _context, _many):
            if "INSERT INTO local_schema_migrations" in statement:
                raise RuntimeError("injected ledger failure")

        sa.event.listen(engine.sync_engine, "before_cursor_execute", interrupt)
        try:
            with pytest.raises(RuntimeError, match="injected ledger failure"):
                await local_schema.ensure_local_sqlite_schema(engine)
        finally:
            sa.event.remove(engine.sync_engine, "before_cursor_execute", interrupt)
        await engine.dispose()
        async with engine.connect() as conn:
            assert (
                await conn.scalar(
                    sa.text("SELECT max(revision) FROM local_schema_migrations")
                )
                == 32
            )
            assert (
                await conn.execute(sa.text("SELECT * FROM source_items"))
            ).mappings().all() == original
            assert (
                await conn.execute(sa.text("SELECT * FROM source_item_units"))
            ).all() == children
            assert await conn.scalar(sa.text("PRAGMA foreign_keys")) == 1
            assert not (await conn.execute(sa.text("PRAGMA foreign_key_check"))).first()
            assert "_alembic_tmp_source_items" not in await conn.run_sync(
                lambda c: sa.inspect(c).get_table_names()
            )
        await local_schema.ensure_local_sqlite_schema(engine)
        await engine.dispose()
        await local_schema.ensure_local_sqlite_schema(engine)
        async with engine.connect() as conn:
            assert (
                await conn.scalar(
                    sa.text("SELECT max(revision) FROM local_schema_migrations")
                )
                == 33
            )
            row = (
                (await conn.execute(sa.text("SELECT * FROM source_items")))
                .mappings()
                .one()
            )
            assert {
                k: v for k, v in row.items() if k != "catalog_metadata_json"
            } == original[0]
            assert json.loads(row["catalog_metadata_json"])["local_book_id"] == "stable"
            assert (
                await conn.execute(sa.text("SELECT * FROM source_item_units"))
            ).all() == children
            assert await conn.scalar(sa.text("PRAGMA foreign_keys")) == 1
            assert not (await conn.execute(sa.text("PRAGMA foreign_key_check"))).first()
    finally:
        await engine.dispose()
