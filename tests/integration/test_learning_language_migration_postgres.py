"""Opt-in PostgreSQL rehearsal; the entire private schema is rolled back."""

from pathlib import Path
from runpy import run_path
from uuid import uuid4

from alembic.migration import MigrationContext
from alembic.operations import Operations
import pytest
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import create_async_engine

from app.core.db import Base
from app.db.learning_language_v1 import preflight_learning_language_v1
import app.models.orm  # noqa: F401
from tests.helpers.postgres import postgres_test_url
from tests.test_learning_language_migration import (
    check_upgraded_learning,
    seed_legacy_learning,
)

pytestmark = [pytest.mark.integration, pytest.mark.postgres]


def _exercise_revision(connection):
    path = (
        Path(__file__).parents[2] / "alembic/versions/7df106ad9c48_learning_language.py"
    )
    revision = run_path(str(path))
    Base.metadata.create_all(connection)
    with Operations.context(MigrationContext.configure(connection)):
        revision["downgrade"]()
        seed_legacy_learning(connection)
        before = preflight_learning_language_v1(connection)
        savepoint = connection.begin_nested()
        revision["upgrade"]()
        savepoint.rollback()
        assert preflight_learning_language_v1(connection) == before
        revision["upgrade"]()
        check_upgraded_learning(connection, before)


@pytest.mark.asyncio
async def test_postgres_learning_revision_roundtrip_preserves_populated_history():
    url = make_url(postgres_test_url())
    assert url.get_backend_name() == "postgresql"
    assert url.host in {"127.0.0.1", "localhost", "::1"}
    assert any(part in (url.database or "").lower() for part in ("test", "rehearsal"))
    schema = "learning_test_" + uuid4().hex
    engine = create_async_engine(url.set(drivername="postgresql+asyncpg"))
    try:
        async with engine.connect() as connection:
            await connection.exec_driver_sql(f'CREATE SCHEMA "{schema}"')
            await connection.exec_driver_sql(f'SET LOCAL search_path TO "{schema}"')
            assert (
                await connection.exec_driver_sql("SELECT current_schema()")
            ).scalar() == schema
            await connection.run_sync(_exercise_revision)
            await connection.rollback()
    finally:
        await engine.dispose()
