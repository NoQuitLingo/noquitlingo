import importlib.util
from pathlib import Path

from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import create_engine, text


def _load_migration_module():
    path = (
        Path(__file__).parent.parent
        / "alembic"
        / "versions"
        / "b8d5f1a2c3e4_aggregate_vocab_lookup_records.py"
    )
    spec = importlib.util.spec_from_file_location(
        "vocabulary_lookup_record_migration",
        path,
    )
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_lookup_record_backfill_merges_duplicate_contexts(monkeypatch):
    engine = create_engine("sqlite://")
    migration = _load_migration_module()
    monkeypatch.setattr(migration, "_BATCH_SIZE", 2)

    with engine.begin() as connection:
        connection.execute(
            text(
                """
                CREATE TABLE vocab_learning_logs (
                    id INTEGER PRIMARY KEY,
                    user_id TEXT NOT NULL,
                    word TEXT NOT NULL,
                    source_type TEXT NOT NULL,
                    source_id TEXT,
                    context_sentence TEXT,
                    source_title_snapshot TEXT,
                    chapter_title_snapshot TEXT,
                    audio_timestamp FLOAT,
                    created_at TIMESTAMP NOT NULL,
                    lookup_key TEXT,
                    lookup_count INTEGER NOT NULL DEFAULT 1,
                    first_looked_up_at TIMESTAMP,
                    last_looked_up_at TIMESTAMP
                )
                """
            )
        )
        connection.execute(
            text(
                """
                INSERT INTO vocab_learning_logs (
                    id, user_id, word, source_type, source_id,
                    context_sentence, source_title_snapshot, created_at
                ) VALUES
                    (1, 'u1', 'Resilient', 'browser_extension',
                     'https://example.com/article?utm_source=test#part',
                     'A resilient system recovers.', 'Example article',
                     '2026-07-01 10:00:00'),
                    (2, 'u1', ' resilient ', 'browser_extension',
                     'https://example.com/article/',
                     'A  resilient system recovers.', NULL,
                     '2026-07-01 10:00:30'),
                    (3, 'u1', 'resilient', 'browser_extension',
                     'https://example.com/article/',
                     'A resilient system recovers.', NULL,
                     '2026-07-01 10:01:00'),
                    (4, 'u1', 'resilient', 'browser_extension',
                     'https://example.com/other',
                     'A resilient system recovers.', NULL,
                     '2026-07-01 12:00:00')
                """
            )
        )

        operations = Operations(MigrationContext.configure(connection))
        monkeypatch.setattr(migration, "op", operations)
        migration._backfill_lookup_keys()
        migration._merge_lookup_records()

        rows = connection.execute(
            text(
                """
                SELECT id, source_id, source_title_snapshot, lookup_count,
                       first_looked_up_at, last_looked_up_at
                FROM vocab_learning_logs
                ORDER BY id
                """
            )
        ).mappings().all()

    assert [row["id"] for row in rows] == [3, 4]
    assert rows[0]["source_id"] == "https://example.com/article"
    assert rows[0]["source_title_snapshot"] == "Example article"
    assert rows[0]["lookup_count"] == 2
    assert str(rows[0]["first_looked_up_at"]).startswith("2026-07-01 10:00:00")
    assert str(rows[0]["last_looked_up_at"]).startswith("2026-07-01 10:01:00")
    assert rows[1]["lookup_count"] == 1
