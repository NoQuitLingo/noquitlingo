"""Opt-in real PostgreSQL schema/adoption rehearsal on an owned temporary schema."""

import asyncio
import os
from uuid import uuid4

from alembic.migration import MigrationContext
from alembic.operations import Operations
import pytest
from sqlalchemy import text
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import create_async_engine

from app.db.pragmas import build_engine_connect_args
from app.services.content.core.legacy_ownership import (
    LegacyOwnershipAdoption,
    OwnershipAdoptionError,
)
from tests.helpers.legacy_ownership import seed_inventory, snapshot
from tests.test_source_item_ownership_migration import load_migration

pytestmark = [pytest.mark.integration, pytest.mark.asyncio(loop_scope="session")]


@pytest.fixture
async def postgres_inventory():
    raw = os.environ.get("LUMORA_TEST_POSTGRES_URL", "").strip()
    if not raw:
        pytest.skip("LUMORA_TEST_POSTGRES_URL is not configured")
    url = make_url(raw)
    assert url.get_backend_name() == "postgresql"
    assert url.host in {"127.0.0.1", "localhost", "::1"}
    assert any(part in (url.database or "").lower() for part in ("test", "rehearsal"))
    url = url.set(drivername="postgresql+asyncpg")
    schema = "ownership_rehearsal_" + uuid4().hex
    admin = create_async_engine(url)
    async with admin.begin() as conn:
        await conn.execute(text(f'CREATE SCHEMA "{schema}"'))
    args = build_engine_connect_args(url.render_as_string(hide_password=False))
    args["server_settings"].update(search_path=schema, statement_timeout="10000")
    engine = create_async_engine(url, pool_size=3, max_overflow=0, connect_args=args)
    try:
        sessions = await seed_inventory(engine)
        yield engine, sessions
    finally:
        await engine.dispose()
        async with admin.begin() as conn:
            await conn.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))
        await admin.dispose()


async def test_postgres_additive_upgrade_adoption_and_rerun_preserve_state(
    postgres_inventory,
):
    engine, sessions = postgres_inventory
    migration = load_migration()
    async with engine.begin() as conn:
        await conn.execute(text("DROP INDEX idx_source_items_owner_source"))
        await conn.execute(text("ALTER TABLE source_items DROP COLUMN owner_user_id"))
    before = await snapshot(engine)

    def upgrade(conn):
        with Operations.context(MigrationContext.configure(conn)):
            migration.upgrade()

    async with engine.begin() as conn:
        await conn.run_sync(upgrade)
    module = LegacyOwnershipAdoption(sessions)
    preview = await module.run(owner_user_id=1)
    assert preview.counts.to_assign == 4 and preview.counts.excluded == 6
    assert await snapshot(engine) == before
    result = await module.run(
        owner_user_id=1, apply=True, expected_fingerprint=preview.fingerprint
    )
    assert result.assigned == 4
    assert await snapshot(engine) == before
    again = await module.run(
        owner_user_id=1, apply=True, expected_fingerprint=preview.fingerprint
    )
    assert again.assigned == 0
    assert await snapshot(engine) == before


async def test_postgres_competing_same_owner_applies_converge(postgres_inventory):
    engine, sessions = postgres_inventory
    module = LegacyOwnershipAdoption(sessions)
    preview = await module.run(owner_user_id=1)
    before = await snapshot(engine)
    results = await asyncio.gather(
        *[
            module.run(
                owner_user_id=1, apply=True, expected_fingerprint=preview.fingerprint
            )
            for _ in range(2)
        ]
    )
    assert sorted(result.assigned for result in results) == [0, 4]
    assert await snapshot(engine) == before


async def test_postgres_competing_owners_never_split_the_inventory(postgres_inventory):
    engine, sessions = postgres_inventory
    module = LegacyOwnershipAdoption(sessions)
    previews = [await module.run(owner_user_id=owner) for owner in (1, 2)]
    before = await snapshot(engine)
    results = await asyncio.gather(
        *[
            module.run(
                owner_user_id=owner, apply=True, expected_fingerprint=report.fingerprint
            )
            for owner, report in zip((1, 2), previews)
        ],
        return_exceptions=True,
    )
    successful = [result for result in results if not isinstance(result, Exception)]
    rejected = [
        result for result in results if isinstance(result, OwnershipAdoptionError)
    ]
    assert len(successful) == 1 and successful[0].assigned == 4
    assert len(rejected) == 1 and rejected[0].code == "ownership.conflict"
    async with engine.connect() as conn:
        assert (
            await conn.execute(
                text(
                    "SELECT DISTINCT owner_user_id FROM source_items WHERE owner_user_id IS NOT NULL"
                )
            )
        ).scalars().all() == [successful[0].owner_user_id]
    assert await snapshot(engine) == before
