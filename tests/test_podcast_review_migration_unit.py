from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path

from alembic.migration import MigrationContext
from alembic.operations import Operations
import sqlalchemy as sa


TABLES = {
    "podcast_review_evidence",
    "podcast_clip_plans",
    "podcast_review_clip_assets",
    "podcast_review_clips",
    "podcast_review_items",
    "podcast_review_sessions",
    "podcast_review_session_items",
    "podcast_review_answers",
}


def _load_migration(filename):
    path = Path(__file__).parents[1] / "alembic" / "versions" / filename
    spec = spec_from_file_location(path.stem, path)
    assert spec is not None and spec.loader is not None
    module = module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_podcast_review_migration_upgrades_and_downgrades(monkeypatch):
    engine = sa.create_engine("sqlite://")
    migration = _load_migration("a9c4e7f2b6d1_add_podcast_clip_review_v1.py")

    with engine.begin() as connection:
        operations = Operations(MigrationContext.configure(connection))
        monkeypatch.setattr(migration, "op", operations)

        migration.upgrade()
        inspector = sa.inspect(connection)
        assert TABLES <= set(inspector.get_table_names())

        clip_indexes = {
            index["name"]: index
            for index in inspector.get_indexes("podcast_review_clips")
        }
        assert clip_indexes["idx_podcast_review_clips_inventory"]["column_names"] == [
            "user_id",
            "status",
            "created_at",
        ]
        clip_columns = {
            column["name"]: column
            for column in inspector.get_columns("podcast_review_clips")
        }
        assert clip_columns.keys() >= {
            "candidate_key",
            "source_sha256",
            "upload_attempts",
            "upload_error",
        }
        assert "timed_spans" not in clip_columns
        plan_indexes = {
            index["name"]: index
            for index in inspector.get_indexes("podcast_clip_plans")
        }
        assert {
            column["name"] for column in inspector.get_columns("podcast_clip_plans")
        } >= {"selected_candidate_keys"}
        assert plan_indexes["uq_podcast_clip_plan_active_draft"]["unique"] == 1
        session_indexes = {
            index["name"]: index
            for index in inspector.get_indexes("podcast_review_sessions")
        }
        assert session_indexes["uq_podcast_review_active_session"]["unique"] == 1

        migration.downgrade()
        inspector = sa.inspect(connection)
        assert TABLES.isdisjoint(inspector.get_table_names())


def test_clip_timing_migration_preserves_existing_clips(monkeypatch):
    engine = sa.create_engine("sqlite://")
    migration = _load_migration("2e8bc6a439d1_podcast_clip_timed_spans.py")

    with engine.begin() as connection:
        monkeypatch.setattr(
            migration, "op", Operations(MigrationContext.configure(connection))
        )
        connection.exec_driver_sql(
            "CREATE TABLE podcast_review_clips (id INTEGER PRIMARY KEY, transcript TEXT)"
        )
        connection.exec_driver_sql(
            "INSERT INTO podcast_review_clips (id, transcript) VALUES (7, 'Saved text.')"
        )

        migration.upgrade()
        column = next(
            column
            for column in sa.inspect(connection).get_columns("podcast_review_clips")
            if column["name"] == "timed_spans"
        )
        assert isinstance(column["type"], sa.JSON)
        assert column["nullable"]
        assert connection.exec_driver_sql(
            "SELECT id, transcript, timed_spans FROM podcast_review_clips"
        ).one() == (7, "Saved text.", None)

        migration.downgrade()
        assert connection.exec_driver_sql(
            "SELECT * FROM podcast_review_clips"
        ).one() == (
            7,
            "Saved text.",
        )
