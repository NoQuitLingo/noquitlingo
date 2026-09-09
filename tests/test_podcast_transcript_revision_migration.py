import importlib.util
from pathlib import Path

from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import create_engine, inspect, text


def test_revision_migration_roundtrip_preserves_legacy_transcripts(monkeypatch):
    path = (
        Path(__file__).parents[1]
        / "alembic/versions/f6b0c3d4a905_add_podcast_transcript_revision.py"
    )
    spec = importlib.util.spec_from_file_location("podcast_revision_migration", path)
    assert spec and spec.loader
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)
    engine = create_engine("sqlite://")
    payloads = [
        None,
        "null",
        "[]",
        "[ ]",
        "{}",
        '"scalar"',
        '[{"text":"My saved transcript"}]',
    ]
    try:
        with engine.begin() as connection:
            connection.execute(
                text(
                    "CREATE TABLE podcast_episodes (id INTEGER PRIMARY KEY, transcript_segments JSON)"
                )
            )
            for index, payload in enumerate(payloads):
                connection.execute(
                    text("INSERT INTO podcast_episodes VALUES (:id, :payload)"),
                    {"id": index, "payload": payload},
                )
            monkeypatch.setattr(
                migration, "op", Operations(MigrationContext.configure(connection))
            )
            migration.upgrade()
            rows = connection.execute(
                text(
                    "SELECT transcript_segments, transcript_revision FROM podcast_episodes ORDER BY id"
                )
            ).all()
            assert [row[0] for row in rows] == payloads
            assert [row[1] for row in rows] == ["missing"] * 6 + ["legacy"]
            migration.downgrade()
            assert {
                column["name"]
                for column in inspect(connection).get_columns("podcast_episodes")
            } == {"id", "transcript_segments"}
            assert (
                list(
                    connection.scalars(
                        text(
                            "SELECT transcript_segments FROM podcast_episodes ORDER BY id"
                        )
                    )
                )
                == payloads
            )
            migration.upgrade()
            assert list(
                connection.scalars(
                    text("SELECT transcript_revision FROM podcast_episodes ORDER BY id")
                )
            ) == ["missing"] * 6 + ["legacy"]
    finally:
        engine.dispose()
