"""Opt-in PostgreSQL lifecycle and migration checks in an owned schema."""

import asyncio
from datetime import timedelta
import os
from uuid import uuid4

from alembic.migration import MigrationContext
from alembic.operations import Operations
import pytest
import pytest_asyncio
from sqlalchemy import text
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core.datetime_utils import utc_now
from app.services.core.managed_files import ManagedFiles
from app.services.core.managed_storage import FilesystemObjectStore, ManagedStorage
from tests.helpers.managed_storage import fake_s3
from tests.test_managed_storage_migration import load_migration
from tests.integration.test_managed_files import (
    test_publish_replay_global_reuse_retire_revive_and_exact_collection as _reuse_scenario,
    test_read_and_provider_wait_release_database_connection as _pool_scenario,
    test_failed_upload_cannot_be_reactivated_by_orphan_reconciliation as _failure_scenario,
)

pytestmark = pytest.mark.integration


@pytest_asyncio.fixture(params=["local", "s3"], loop_scope="function")
async def postgres_runtime(request, tmp_path):
    raw = os.environ.get("LUMORA_TEST_POSTGRES_URL", "").strip()
    if not raw:
        pytest.skip("LUMORA_TEST_POSTGRES_URL is not configured")
    url = make_url(raw)
    assert url.get_backend_name() == "postgresql"
    assert url.host in {"127.0.0.1", "localhost", "::1"}
    assert any(part in (url.database or "").lower() for part in ("test", "rehearsal"))
    schema = "managed_storage_test_" + uuid4().hex
    admin = create_async_engine(url)
    async with admin.begin() as conn:
        await conn.execute(text(f'CREATE SCHEMA "{schema}"'))
    engine = create_async_engine(
        url,
        pool_size=3,
        max_overflow=0,
        connect_args={
            "server_settings": {"search_path": schema, "statement_timeout": "10000"}
        },
    )
    files = None
    try:

        def upgrade(conn):
            with Operations.context(MigrationContext.configure(conn)):
                load_migration().upgrade()

        async with engine.begin() as conn:
            await conn.run_sync(upgrade)
        sessions = async_sessionmaker(engine, expire_on_commit=False, autoflush=False)
        s3, provider = fake_s3()
        files = ManagedFiles(
            sessions,
            ManagedStorage(
                FilesystemObjectStore(tmp_path / "objects"),
                s3=s3,
                default=request.param,
            ),
        )
        yield files, sessions, engine, provider
    finally:
        if files is not None:
            await files.aclose()
        await engine.dispose()
        async with admin.begin() as conn:
            await conn.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))
        await admin.dispose()


@pytest.mark.asyncio
async def test_postgres_competing_publications_replay_and_reference_liveness(
    postgres_runtime, tmp_path
):
    await _reuse_scenario(postgres_runtime, tmp_path)


@pytest.mark.asyncio
async def test_postgres_provider_wait_releases_transaction(
    postgres_runtime, tmp_path, monkeypatch
):
    await _pool_scenario(postgres_runtime, tmp_path, monkeypatch)


@pytest.mark.asyncio
async def test_postgres_failed_operation_stays_failed_after_recovery(
    postgres_runtime, tmp_path, monkeypatch
):
    await _failure_scenario(postgres_runtime, tmp_path, monkeypatch)


@pytest.mark.asyncio
async def test_postgres_reattach_wins_before_deletion_claim(postgres_runtime, tmp_path):
    files, sessions, _, _ = postgres_runtime
    source = tmp_path / "source"
    source.write_bytes(b"retained during attach/delete race")
    published = await files.publish(source, operation_key="race")
    now = utc_now()
    async with sessions() as db:
        await files.release_publication(db, "race", now=now)
        await db.commit()
    async with sessions() as owner:
        await files.attach(
            owner,
            published.object_id,
            owner_kind="content_publication",
            owner_id="retained",
            role="source",
        )
        collector = asyncio.create_task(files.collect(now=now + timedelta(days=31)))
        await asyncio.sleep(0)
        await owner.commit()
    assert await collector == 0
    assert await files.read_range(published.object_id, start=0, end=7) == b"retained"
