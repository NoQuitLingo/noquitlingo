from pathlib import Path

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

from app.db.local_schema import (
    DEFAULT_LOCAL_SCHEMA_MARKER,
    LOCAL_SCHEMA_MARKER_TABLE,
    ensure_local_sqlite_schema,
    is_desktop_local_sqlite_database,
)
from app.db.pragmas import build_engine_connect_args, install_sqlite_pragmas


def _sqlite_url(path: Path) -> str:
    return f"sqlite+aiosqlite:///{path.as_posix()}"


def test_local_sqlite_schema_detection_requires_desktop_local_path(tmp_path):
    database_url = _sqlite_url(tmp_path / "local.sqlite")

    assert (
        is_desktop_local_sqlite_database(
            database_url=database_url,
            local_database_path=str(tmp_path / "local.sqlite"),
        )
        is True
    )
    assert (
        is_desktop_local_sqlite_database(
            database_url=database_url,
            local_database_path="",
        )
        is False
    )
    assert (
        is_desktop_local_sqlite_database(
            database_url="postgresql+asyncpg://localhost/db",
            local_database_path=str(tmp_path / "local.sqlite"),
        )
        is False
    )


@pytest.mark.asyncio
async def test_ensure_local_sqlite_schema_creates_baseline_and_marker(tmp_path):
    database_path = tmp_path / "local.sqlite"
    database_url = _sqlite_url(database_path)
    engine = create_async_engine(
        database_url,
        connect_args=build_engine_connect_args(database_url),
    )
    install_sqlite_pragmas(engine, database_url=database_url)

    try:
        await ensure_local_sqlite_schema(engine, schema_marker="test-marker")

        async with engine.connect() as conn:
            tables = {
                row[0]
                for row in (
                    await conn.execute(
                        text("SELECT name FROM sqlite_master WHERE type='table'")
                    )
                )
            }
            marker = (
                await conn.execute(
                    text(
                        f"SELECT value FROM {LOCAL_SCHEMA_MARKER_TABLE} "
                        "WHERE key='schema_marker'"
                    )
                )
            ).scalar_one()

        assert "content_progress" in tables
        assert "content_annotations" in tables
        assert "content_notes" in tables
        assert "desktop_local_mutations" in tables
        assert "podcast_favorite_episodes" in tables
        assert "podcast_playlists" in tables
        assert "review_items" in tables
        assert "sentence_learning_records" in tables
        assert "source_items" in tables
        assert "user_wordbooks" in tables
        assert LOCAL_SCHEMA_MARKER_TABLE in tables
        assert marker == "test-marker"
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_ensure_local_sqlite_schema_uses_documented_default_marker(tmp_path):
    database_path = tmp_path / "local-default.sqlite"
    database_url = _sqlite_url(database_path)
    engine = create_async_engine(
        database_url,
        connect_args=build_engine_connect_args(database_url),
    )
    install_sqlite_pragmas(engine, database_url=database_url)

    try:
        await ensure_local_sqlite_schema(engine)

        async with engine.connect() as conn:
            marker = (
                await conn.execute(
                    text(
                        f"SELECT value FROM {LOCAL_SCHEMA_MARKER_TABLE} "
                        "WHERE key='schema_marker'"
                    )
                )
            ).scalar_one()

        assert DEFAULT_LOCAL_SCHEMA_MARKER == "desktop-local-sqlite-v2"
        assert marker == DEFAULT_LOCAL_SCHEMA_MARKER
    finally:
        await engine.dispose()
