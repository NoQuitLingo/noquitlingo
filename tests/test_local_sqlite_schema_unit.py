import json
from contextlib import contextmanager
from pathlib import Path

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

from app.db import local_schema
from app.db.local_schema import (
    DEFAULT_LOCAL_SCHEMA_MARKER,
    LOCAL_SCHEMA_MARKER_TABLE,
    LOCAL_SCHEMA_MIGRATIONS_TABLE,
    ensure_local_sqlite_schema,
    is_desktop_local_sqlite_database,
)
from app.db.pragmas import build_engine_connect_args, install_sqlite_pragmas
from app.db.reading_target_review_v1 import ReadingTargetMigrationBlocked


def _sqlite_url(path: Path) -> str:
    return f"sqlite+aiosqlite:///{path.as_posix()}"


@contextmanager
def _legacy_review_ledger(monkeypatch):
    # These fixtures describe the two historical conversions, not the
    # independently approved migration of populated history to UUID targets.
    with monkeypatch.context() as legacy:
        legacy.setattr(
            local_schema,
            "LOCAL_SCHEMA_REVISIONS",
            local_schema.LOCAL_SCHEMA_REVISIONS[:3],
        )
        yield


async def _create_legacy_baseline(engine):
    """Pre-ledger v4 fixture: tables exist, but migrations have not been recorded.

    Do not manufacture legacy rows after the new runner has already recorded
    their conversion as completed. Domain data/assertions below stay unchanged.
    """
    from app.core.db import Base
    import app.models.orm  # noqa: F401

    from app.db.learning_language_v1 import downgrade_empty_learning_language_v1
    from app.db.sqlite_schema_transaction import sqlite_schema_transaction

    # Frozen legacy writers cannot insert into current language-required tables.
    async with sqlite_schema_transaction(engine) as conn:
        await conn.run_sync(Base.metadata.create_all)
        await conn.run_sync(downgrade_empty_learning_language_v1)
        await conn.execute(
            text(
                f"CREATE TABLE {LOCAL_SCHEMA_MARKER_TABLE} "
                "(key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL)"
            )
        )
        await conn.execute(
            text(
                f"INSERT INTO {LOCAL_SCHEMA_MARKER_TABLE} VALUES "
                "('schema_marker', 'desktop-local-sqlite-v4', '2026-08-01T00:00:00Z')"
            )
        )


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
            clip_columns = {
                row[1]: row
                for row in await conn.execute(
                    text("PRAGMA table_info(podcast_review_clips)")
                )
            }

        assert "content_progress" in tables
        assert "content_annotations" in tables
        assert "content_notes" in tables
        assert "desktop_local_mutations" in tables
        assert "podcast_favorite_episodes" in tables
        assert "podcast_playlists" in tables
        assert clip_columns["timed_spans"][2:5] == ("JSON", 0, None)
        assert "sentence_review_items" in tables
        assert "review_schedules" in tables
        assert "review_transitions" in tables
        assert "reading_review_items" in tables
        assert "reading_review_evidence" in tables
        assert "reading_review_sessions" in tables
        assert "reading_review_session_signals" in tables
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

        assert DEFAULT_LOCAL_SCHEMA_MARKER == "desktop-local-sqlite-v4"
        assert marker == DEFAULT_LOCAL_SCHEMA_MARKER
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_ensure_local_sqlite_schema_migrates_legacy_reading_review_once(
    tmp_path,
    monkeypatch,
):
    database_path = tmp_path / "local-legacy-reading-review.sqlite"
    database_url = _sqlite_url(database_path)
    engine = create_async_engine(
        database_url,
        connect_args=build_engine_connect_args(database_url),
    )
    install_sqlite_pragmas(engine, database_url=database_url)

    try:
        await _create_legacy_baseline(engine)
        async with engine.begin() as conn:
            await conn.execute(
                text(
                    """
                    INSERT INTO content_review_items (
                        id, user_id, review_type, source_type,
                        content_scope_id, title, subtitle, status,
                        current_stage, next_due_at, created_at, updated_at,
                        metadata
                    ) VALUES (
                        41, 'local-user', 'reading_chapter', 'epub',
                        'epub:local-book:0', 'Chapter 1', 'Local Book',
                        'active', 0, '2026-08-01T12:00:00+00:00',
                        '2026-08-01T12:00:00+00:00',
                        '2026-08-01T12:00:00+00:00',
                        '{"total_sentences": 12}'
                    )
                    """
                )
            )
            await conn.execute(
                text(
                    """
                    INSERT INTO content_review_sessions (
                        id, review_item_id, user_id, review_type, status,
                        started_at
                    ) VALUES (
                        51, 41, 'local-user', 'reading_chapter', 'active',
                        '2026-08-04T12:00:00+00:00'
                    )
                    """
                )
            )
            await conn.execute(
                text(
                    """
                    INSERT INTO content_review_signals (
                        id, review_item_id, user_id, signal_type,
                        signal_key, sentence_index, sentence_text,
                        signal_text, mark_count, review_fail_count,
                        last_marked_at, metadata
                    ) VALUES (
                        61, 41, 'local-user', 'reading_review_token',
                        'legacy-key', 3, 'A hard phrase appears.',
                        'Hard  Phrase', 2, 0,
                        '2026-08-03T12:00:00+00:00', '{}'
                    )
                    """
                )
            )

        with _legacy_review_ledger(monkeypatch):
            await ensure_local_sqlite_schema(engine)
            await ensure_local_sqlite_schema(engine)

        # Reopening the populated database on the latest ledger must still
        # refuse to migrate unverifiable history, leaving the old rows intact.
        monkeypatch.delenv("READING_TARGET_REVIEW_V1_APPROVAL_FILE", raising=False)
        with pytest.raises(ReadingTargetMigrationBlocked):
            await ensure_local_sqlite_schema(engine)

        async with engine.connect() as conn:
            item = (
                (
                    await conn.execute(
                        text(
                            """
                            SELECT rri.id, rri.schedule_id, rri.unit_source_id,
                                   rs.status, rs.due_at
                            FROM reading_review_items rri
                            JOIN review_schedules rs ON rs.id = rri.schedule_id
                            """
                        )
                    )
                )
                .mappings()
                .one()
            )
            evidence = (
                (
                    await conn.execute(
                        text(
                            """
                            SELECT query_type, normalized_query,
                                   occurrence_count, sentence_index
                            FROM reading_review_evidence
                            """
                        )
                    )
                )
                .mappings()
                .one()
            )
            session = (
                (
                    await conn.execute(
                        text(
                            """
                            SELECT id, status FROM reading_review_sessions
                            """
                        )
                    )
                )
                .mappings()
                .one()
            )
            legacy_count = (
                await conn.execute(
                    text(
                        """
                        SELECT count(*) FROM content_review_items
                        WHERE review_type = 'reading_chapter'
                        """
                    )
                )
            ).scalar_one()

            recorded_revision = await conn.scalar(
                text(f"SELECT max(revision) FROM {LOCAL_SCHEMA_MIGRATIONS_TABLE}")
            )

        assert recorded_revision == 3
        assert item["id"] == 41
        assert item["unit_source_id"] == "epub:local-book:0"
        assert item["status"] == "active"
        assert str(item["due_at"]).startswith("2026-08-02 12:00:00")
        assert evidence == {
            "query_type": "phrase",
            "normalized_query": "hard phrase",
            "occurrence_count": 2,
            "sentence_index": 3,
        }
        assert session == {"id": 51, "status": "unfinished"}
        assert legacy_count == 0
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_local_reading_migration_pauses_only_when_all_evidence_is_mastered(
    tmp_path,
    monkeypatch,
):
    database_path = tmp_path / "local-mastered-reading-review.sqlite"
    database_url = _sqlite_url(database_path)
    engine = create_async_engine(
        database_url,
        connect_args=build_engine_connect_args(database_url),
    )
    install_sqlite_pragmas(engine, database_url=database_url)

    try:
        await _create_legacy_baseline(engine)
        async with engine.begin() as conn:
            await conn.execute(
                text(
                    """
                    INSERT INTO content_review_items (
                        id, user_id, review_type, source_type,
                        content_scope_id, title, status, current_stage,
                        next_due_at, created_at, updated_at, metadata
                    ) VALUES (
                        42, 'local-user', 'reading_chapter', 'epub',
                        'epub:local-book:1', 'Chapter 2', 'active', 0,
                        '2026-08-02T12:00:00+00:00',
                        '2026-08-01T12:00:00+00:00',
                        '2026-08-01T12:00:00+00:00', '{}'
                    )
                    """
                )
            )
            await conn.execute(
                text(
                    """
                    INSERT INTO content_review_signals (
                        review_item_id, user_id, signal_type, signal_key,
                        sentence_index, sentence_text, signal_text,
                        mark_count, review_fail_count, last_marked_at, metadata
                    ) VALUES (
                        42, 'local-user', 'reading_review_token', 'legacy-known',
                        2, 'A learner’s choice.', 'Learner’s Choice', 1, 0,
                        '2026-08-01T13:00:00+00:00', '{}'
                    )
                    """
                )
            )
            await conn.execute(
                text(
                    """
                    INSERT INTO user_mastered_lexical_items (
                        user_id, item_type, canonical_text
                    ) VALUES ('local-user', 'phrase', 'learner''s choice')
                    """
                )
            )

        with _legacy_review_ledger(monkeypatch):
            await ensure_local_sqlite_schema(engine)

        async with engine.connect() as conn:
            status = (
                await conn.execute(
                    text(
                        """
                        SELECT rs.status
                        FROM reading_review_items rri
                        JOIN review_schedules rs ON rs.id = rri.schedule_id
                        WHERE rri.id = 42
                        """
                    )
                )
            ).scalar_one()

        assert status == "paused"
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_local_reading_migration_replays_completed_sessions_in_order(
    tmp_path, monkeypatch
):
    database_path = tmp_path / "local-reading-history.sqlite"
    database_url = _sqlite_url(database_path)
    engine = create_async_engine(
        database_url,
        connect_args=build_engine_connect_args(database_url),
    )
    install_sqlite_pragmas(engine, database_url=database_url)

    try:
        await _create_legacy_baseline(engine)
        async with engine.begin() as conn:
            await conn.execute(
                text(
                    """
                    INSERT INTO content_review_items (
                        id, user_id, review_type, source_type,
                        content_scope_id, title, status, current_stage,
                        next_due_at, created_at, updated_at, metadata
                    ) VALUES
                    (
                        43, 'local-user', 'reading_chapter', 'epub',
                        'epub:local-book:2', 'Chapter 3', 'active', 4,
                        '2030-01-01T00:00:00+00:00',
                        '2026-08-01T12:00:00+00:00',
                        '2026-08-05T12:00:00+00:00', '{}'
                    ),
                    (
                        44, 'local-user', 'reading_chapter', 'epub',
                        'epub:local-book:3', 'Chapter 4', 'active', 1,
                        '2030-01-02T00:00:00+00:00',
                        '2026-08-01T12:00:00+00:00',
                        '2026-08-05T12:00:00+00:00', '{}'
                    )
                    """
                )
            )
            await conn.execute(
                text(
                    """
                    INSERT INTO content_review_sessions (
                        id, review_item_id, user_id, review_type, status,
                        started_at, ended_at, signal_count, progress_state,
                        progress_updated_at
                    ) VALUES
                        (52, 43, 'local-user', 'reading_chapter', 'completed',
                         '2026-08-02T11:00:00+00:00',
                         '2026-08-02T12:00:00+00:00', 0, NULL, NULL),
                        (53, 43, 'local-user', 'reading_chapter', 'completed',
                         '2026-08-05T11:00:00+00:00',
                         '2026-08-05T12:00:00+00:00', 3, NULL, NULL),
                        (54, 43, 'local-user', 'reading_chapter', 'abandoned',
                         '2026-08-06T11:00:00+00:00',
                         '2026-08-06T12:00:00+00:00', 0,
                         '{"sentence_index": 7}',
                         '2026-08-06T11:30:00+00:00'),
                        (55, 44, 'local-user', 'reading_chapter', 'abandoned',
                         '2026-08-03T11:00:00+00:00',
                         '2026-08-03T12:00:00+00:00', 0,
                         '{"sentence_index": 9}',
                         '2026-08-03T11:30:00+00:00'),
                        (56, 44, 'local-user', 'reading_chapter', 'completed',
                         '2026-08-04T11:00:00+00:00',
                         '2026-08-04T12:00:00+00:00', 1, NULL, NULL)
                    """
                )
            )

        with _legacy_review_ledger(monkeypatch):
            await ensure_local_sqlite_schema(engine)

        async with engine.connect() as conn:
            ratings = list(
                (
                    await conn.execute(
                        text(
                            """
                            SELECT rt.rating
                            FROM reading_review_items rri
                            JOIN review_transitions rt
                              ON rt.schedule_id = rri.schedule_id
                            WHERE rri.id = 43
                            ORDER BY rt.answered_at, rt.id
                            """
                        )
                    )
                ).scalars()
            )
            schedule = (
                (
                    await conn.execute(
                        text(
                            """
                            SELECT rs.last_review_at, rs.due_at
                            FROM reading_review_items rri
                            JOIN review_schedules rs ON rs.id = rri.schedule_id
                            WHERE rri.id = 43
                            """
                        )
                    )
                )
                .mappings()
                .one()
            )
            unfinished_progress = (
                await conn.execute(
                    text(
                        """
                        SELECT progress_state
                        FROM reading_review_sessions
                        WHERE review_item_id = 43 AND status = 'unfinished'
                        """
                    )
                )
            ).scalar_one()
            stale_unfinished_count = (
                await conn.execute(
                    text(
                        """
                        SELECT count(*)
                        FROM reading_review_sessions
                        WHERE review_item_id = 44 AND status = 'unfinished'
                        """
                    )
                )
            ).scalar_one()

        assert ratings == ["Good", "Again"]
        assert str(schedule["last_review_at"]).startswith("2026-08-05 12:00:00")
        assert not str(schedule["due_at"]).startswith("2030-01-01")
        assert json.loads(str(unfinished_progress))["sentence_index"] == 7
        assert stale_unfinished_count == 0
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_ensure_local_sqlite_schema_migrates_legacy_sentence_review_once(
    tmp_path,
    monkeypatch,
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

        with _legacy_review_ledger(monkeypatch):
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
