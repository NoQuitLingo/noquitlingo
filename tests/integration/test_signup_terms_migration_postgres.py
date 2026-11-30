from pathlib import Path
from runpy import run_path

import pytest
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy.engine import Connection, make_url
from sqlalchemy.ext.asyncio import create_async_engine

from tests.helpers.postgres import postgres_test_url

pytestmark = [pytest.mark.integration, pytest.mark.postgres]


def upgrade_signup_terms(connection: Connection) -> None:
    path = (
        Path(__file__).parents[2]
        / "alembic"
        / "versions"
        / "31e5cbd770e2_signup_terms_fresh_install.py"
    )
    with Operations.context(MigrationContext.configure(connection)):
        run_path(str(path))["upgrade"]()


@pytest.mark.asyncio
async def test_upgrade_preserves_existing_accounts_and_login_attempts():
    url = make_url(postgres_test_url()).set(drivername="postgresql+asyncpg")
    engine = create_async_engine(url)
    try:
        async with engine.begin() as connection:
            await connection.exec_driver_sql(
                "CREATE TEMP TABLE users (id text PRIMARY KEY, email text NOT NULL) "
                "ON COMMIT DROP"
            )
            await connection.exec_driver_sql(
                "CREATE TEMP TABLE social_login_attempts "
                "(id text PRIMARY KEY, provider text NOT NULL) ON COMMIT DROP"
            )
            await connection.exec_driver_sql(
                "INSERT INTO users VALUES ('legacy-user', 'legacy@example.test')"
            )
            await connection.exec_driver_sql(
                "INSERT INTO social_login_attempts VALUES ('legacy-attempt', 'google')"
            )

            await connection.run_sync(upgrade_signup_terms)

            users = await connection.exec_driver_sql(
                "SELECT id, email, terms_version, terms_accepted_at FROM users"
            )
            assert users.one() == ("legacy-user", "legacy@example.test", None, None)
            attempts = await connection.exec_driver_sql(
                "SELECT id, provider, terms_version FROM social_login_attempts"
            )
            assert attempts.one() == ("legacy-attempt", "google", None)
    finally:
        await engine.dispose()
