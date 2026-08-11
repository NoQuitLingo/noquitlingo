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
        assert "sentence_review_items" in tables
        assert "review_schedules" in tables
        assert "review_transitions" in tables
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

        assert DEFAULT_LOCAL_SCHEMA_MARKER == "desktop-local-sqlite-v3"
        assert marker == DEFAULT_LOCAL_SCHEMA_MARKER
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_ensure_local_sqlite_schema_migrates_legacy_sentence_review_once(
    tmp_path,
):
    database_path = tmp_path / "local-legacy-review.sqlite"
    database_url = _sqlite_url(database_path)
    engine = create_async_engine(
        database_url,
        connect_args=build_engine_connect_args(database_url),
    )
    install_sqlite_pragmas(engine, database_url=database_url)

    try:
        async with engine.begin() as conn:
            await conn.execute(
                text(
                    """
                    CREATE TABLE review_items (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        user_id TEXT NOT NULL,
                        source_id TEXT NOT NULL,
                        sentence_index INTEGER NOT NULL,
                        sentence_text TEXT NOT NULL,
                        highlighted_items JSON NOT NULL,
                        difficulty_type TEXT NOT NULL,
                        enrollment_reasons JSON NOT NULL,
                        easiness_factor FLOAT NOT NULL,
                        interval_days FLOAT NOT NULL,
                        repetition INTEGER NOT NULL,
                        next_review_at DATETIME NOT NULL,
                        last_reviewed_at DATETIME,
                        created_at DATETIME NOT NULL
                    )
                    """
                )
            )
            await conn.execute(
                text(
                    """
                    CREATE TABLE review_logs (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        review_item_id INTEGER NOT NULL,
                        quality INTEGER NOT NULL,
                        interval_at_review FLOAT NOT NULL,
                        reviewed_at DATETIME NOT NULL,
                        duration_ms INTEGER NOT NULL
                    )
                    """
                )
            )
            await conn.execute(
                text(
                    """
                    INSERT INTO review_items (
                        id, user_id, source_id, sentence_index, sentence_text,
                        highlighted_items, difficulty_type, enrollment_reasons,
                        easiness_factor, interval_days, repetition,
                        next_review_at, last_reviewed_at, created_at
                    ) VALUES (
                        7, 'local-user', 'epub:local-book:0', 4,
                        'A local sentence survives migration.',
                        '["local", "sentence"]', 'vocabulary', '["lookup"]',
                        2.5, 3.0, 2,
                        '2026-08-08T12:00:00+00:00',
                        '2026-08-05T12:00:00+00:00',
                        '2026-08-01T12:00:00+00:00'
                    )
                    """
                )
            )
            await conn.execute(
                text(
                    """
                    INSERT INTO review_logs (
                        id, review_item_id, quality, interval_at_review,
                        reviewed_at, duration_ms
                    ) VALUES
                        (11, 7, 3, 1.0, '2026-08-03T12:00:00+00:00', 1200),
                        (12, 7, 1, 3.0, '2026-08-05T12:00:00+00:00', 800)
                    """
                )
            )

        await ensure_local_sqlite_schema(engine)
        await ensure_local_sqlite_schema(engine)

        async with engine.connect() as conn:
            tables = {
                row[0]
                for row in (
                    await conn.execute(
                        text("SELECT name FROM sqlite_master WHERE type='table'")
                    )
                )
            }
            item = (
                (
                    await conn.execute(
                        text(
                            """
                        SELECT id, schedule_id, user_id, source_id,
                               sentence_index, highlighted_items,
                               enrollment_reasons, enrolled_at
                        FROM sentence_review_items
                        """
                        )
                    )
                )
                .mappings()
                .one()
            )
            transitions = (
                (
                    await conn.execute(
                        text(
                            """
                        SELECT rating, rating_mapper_version, scheduler_version
                        FROM review_transitions
                        WHERE schedule_id = :schedule_id
                        ORDER BY answered_at, id
                        """
                        ),
                        {"schedule_id": item["schedule_id"]},
                    )
                )
                .mappings()
                .all()
            )
            mutation_event_count = (
                await conn.execute(
                    text(
                        """
                        SELECT count(*) FROM user_action_events
                        WHERE source = 'sentence-review-migration'
                        """
                    )
                )
            ).scalar_one()

        assert "review_items" not in tables
        assert "review_logs" not in tables
        assert item["id"] == 7
        assert item["user_id"] == "local-user"
        assert item["source_id"] == "epub:local-book:0"
        assert item["sentence_index"] == 4
        assert item["highlighted_items"] == '["local", "sentence"]'
        assert item["enrollment_reasons"] == '["lookup"]'
        assert [row["rating"] for row in transitions] == ["Good", "Again"]
        assert all(
            row["rating_mapper_version"] == "sentence-legacy-quality-v1"
            and row["scheduler_version"] == "fsrs-v1"
            for row in transitions
        )
        assert mutation_event_count == 2
    finally:
        await engine.dispose()
