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


def _load_migration():
    path = (
        Path(__file__).parents[1]
        / "alembic"
        / "versions"
        / "a9c4e7f2b6d1_add_podcast_clip_review_v1.py"
    )
    spec = spec_from_file_location("podcast_review_v1_migration", path)
    assert spec is not None and spec.loader is not None
    module = module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_podcast_review_migration_upgrades_and_downgrades(monkeypatch):
    engine = sa.create_engine("sqlite://")
    migration = _load_migration()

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
        assert isinstance(clip_columns["timed_spans"]["type"], sa.JSON)
        assert clip_columns["timed_spans"]["nullable"]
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
