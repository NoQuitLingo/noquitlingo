"""Retained SQLite catalog upgrades roll back and reopen with their references."""

import json

import pytest
import sqlalchemy as sa
from sqlalchemy.ext.asyncio import create_async_engine

from app.db import local_schema
from app.db.pragmas import install_sqlite_pragmas
from app.db.source_item_catalog_v1 import downgrade_source_item_catalog_v1
from app.db.source_item_catalog_v2 import downgrade_source_item_catalog_v2
from app.db.sqlite_schema_transaction import sqlite_schema_transaction


@pytest.mark.asyncio
@pytest.mark.parametrize("retained_revision", [32, 33])
async def test_catalog_revision_rolls_back_then_reopens_with_retained_references(
    tmp_path, monkeypatch, retained_revision
):
    url = f"sqlite+aiosqlite:///{tmp_path / 'desktop.db'}"
    engine = create_async_engine(url)
    install_sqlite_pragmas(engine, database_url=url)
    try:
        with monkeypatch.context() as previous:
            previous.setattr(
                local_schema,
                "LOCAL_SCHEMA_REVISIONS",
                tuple(
                    row
                    for row in local_schema.LOCAL_SCHEMA_REVISIONS
                    if row[0] <= retained_revision
                ),
            )
            await local_schema.ensure_local_sqlite_schema(engine)
        if retained_revision == 33:
            async with sqlite_schema_transaction(engine) as conn:
                await conn.run_sync(downgrade_source_item_catalog_v2)
        async with engine.begin() as conn:
            if retained_revision == 32:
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
                        {
                            "source_format": "epub",
                            "local_book_id": "stable",
                            "book_id": "legacy-stable",
                            "text_hash": ["retained", False],
                        }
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
                == retained_revision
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
                == local_schema.LOCAL_SCHEMA_REVISIONS[-1][0]
            )
            row = (
                (await conn.execute(sa.text("SELECT * FROM source_items")))
                .mappings()
                .one()
            )
            assert {k: v for k, v in row.items() if k != "catalog_metadata_json"} == {
                k: v for k, v in original[0].items() if k != "catalog_metadata_json"
            }
            catalog = json.loads(row["catalog_metadata_json"])
            assert catalog["local_book_id"] == "stable"
            assert catalog["book_id"] == "legacy-stable"
            assert catalog["text_hash"] == ["retained", False]
            assert (
                await conn.execute(sa.text("SELECT * FROM source_item_units"))
            ).all() == children
            assert await conn.scalar(sa.text("PRAGMA foreign_keys")) == 1
            assert not (await conn.execute(sa.text("PRAGMA foreign_key_check"))).first()
    finally:
        await engine.dispose()
