import importlib.util
from pathlib import Path

from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import create_engine, inspect, text


def test_job_revision_migration_preserves_historical_counts_and_unknown_identity(
    monkeypatch,
):
    path = (
        Path(__file__).parents[1]
        / "alembic/versions/a7c1d4e5b906_add_comic_ocr_job_revision.py"
    )
    spec = importlib.util.spec_from_file_location("comic_job_revision_migration", path)
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)
    engine = create_engine("sqlite://")
    try:
        with engine.begin() as connection:
            connection.execute(
                text(
                    "CREATE TABLE content_ocr_jobs (id INTEGER PRIMARY KEY, status TEXT, processed_targets INTEGER)"
                )
            )
            connection.execute(
                text(
                    "INSERT INTO content_ocr_jobs VALUES (1, 'completed', 12), (2, 'failed', 7)"
                )
            )
            monkeypatch.setattr(
                migration, "op", Operations(MigrationContext.configure(connection))
            )
            migration.upgrade()
            assert connection.execute(
                text("SELECT * FROM content_ocr_jobs ORDER BY id")
            ).all() == [(1, "completed", 12, None), (2, "failed", 7, None)]
            migration.downgrade()
            assert "document_revision" not in {
                column["name"]
                for column in inspect(connection).get_columns("content_ocr_jobs")
            }
            migration.upgrade()
            assert connection.execute(
                text("SELECT * FROM content_ocr_jobs ORDER BY id")
            ).all() == [(1, "completed", 12, None), (2, "failed", 7, None)]
    finally:
        engine.dispose()
