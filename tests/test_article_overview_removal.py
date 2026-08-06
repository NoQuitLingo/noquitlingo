from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
from types import ModuleType

from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import create_engine, inspect

from app.api.routers.learning import sentence_study
from app.core.db import Base
import app.models.orm  # noqa: F401  # Register all ORM tables with Base.metadata.


_RETIRED_TABLES = {
    "article_analysis_failures",
    "article_overview_cache",
}


def _load_drop_migration() -> ModuleType:
    migration_path = (
        Path(__file__).parents[1]
        / "alembic"
        / "versions"
        / "dc1ff4b63625_drop_article_overview_analysis_tables.py"
    )
    spec = spec_from_file_location(
        "drop_article_overview_analysis_tables", migration_path
    )
    assert spec is not None
    assert spec.loader is not None

    migration = module_from_spec(spec)
    spec.loader.exec_module(migration)
    return migration


def test_retired_article_overview_route_is_not_registered():
    registered_paths = {route.path for route in sentence_study.router.routes}

    assert "/api/sentence-study/overview" not in registered_paths


def test_retired_article_analysis_tables_are_not_in_orm_metadata():
    assert _RETIRED_TABLES.isdisjoint(Base.metadata.tables)


def test_drop_article_analysis_tables_migration_round_trips_on_sqlite():
    migration = _load_drop_migration()
    engine = create_engine("sqlite:///:memory:")

    try:
        with engine.begin() as connection:
            migration.op = Operations(MigrationContext.configure(connection))

            migration.downgrade()
            assert _RETIRED_TABLES <= set(inspect(connection).get_table_names())

            migration.upgrade()
            assert _RETIRED_TABLES.isdisjoint(inspect(connection).get_table_names())
    finally:
        engine.dispose()
