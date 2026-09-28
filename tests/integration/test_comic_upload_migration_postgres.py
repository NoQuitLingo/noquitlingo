"""Opt-in PostgreSQL CHECK replacement in an isolated local rehearsal schema."""

import os
from uuid import uuid4

import pytest
from sqlalchemy import event, text
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import create_async_engine

from tests.test_comic_upload_migration import exercise_conversion

pytestmark = pytest.mark.integration


@pytest.mark.asyncio
async def test_nonempty_postgres_comic_domain_conversion_and_guarded_roundtrip():
    raw = os.environ.get("LUMORA_TEST_POSTGRES_URL", "").strip()
    if not raw:
        pytest.skip("LUMORA_TEST_POSTGRES_URL is not configured")
    url = make_url(raw)
    assert url.get_backend_name() == "postgresql"
    assert url.host in {"127.0.0.1", "localhost", "::1"}
    assert any(part in (url.database or "").lower() for part in ("test", "rehearsal"))
    schema = "comic_upload_test_" + uuid4().hex
    admin = create_async_engine(url)
    engine = create_async_engine(
        url,
        connect_args={
            "server_settings": {"search_path": schema, "statement_timeout": "10000"}
        },
    )
    statements = []

    def record(_conn, _cursor, statement, _parameters, _context, _many):
        statements.append(statement)

    event.listen(engine.sync_engine, "before_cursor_execute", record)
    try:
        async with admin.begin() as connection:
            await connection.execute(text(f'CREATE SCHEMA "{schema}"'))
        async with engine.begin() as connection:
            await connection.run_sync(exercise_conversion)
        # PostgreSQL must use native CHECK replacement, never SQLite-style
        # move-and-copy or dropping a parent with populated referencing rows.
        assert not any(
            "_alembic_tmp" in statement or "DROP TABLE" in statement
            for statement in statements
        )
        for table in ("content_upload_assets", "content_upload_sessions"):
            assert any(
                f"ALTER TABLE {table} DROP CONSTRAINT ck_{table}_content_kind"
                in statement
                for statement in statements
            )
    finally:
        await engine.dispose()
        async with admin.begin() as connection:
            await connection.execute(text(f'DROP SCHEMA IF EXISTS "{schema}" CASCADE'))
        await admin.dispose()
