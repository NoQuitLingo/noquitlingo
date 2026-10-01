# ruff: noqa: F811 -- shared SQL/storage fixture owners
"""Offline reviewed journal -> real publication/HTTP -> exact physical rollback."""

import asyncio
from contextlib import asynccontextmanager
import json
import os
from pathlib import Path
import subprocess
import sys

from httpx import ASGITransport, AsyncClient
import pytest
import pytest_asyncio
from sqlalchemy import func, select, update

from app.models.auth.user_orm import User
from app.models.content.content_orm import SourceItem, SourceItemUnit
from app.models.content.content_publication_orm import ContentPublication
from app.models.content.library_entry_orm import LibraryEntry
from app.models.core.managed_storage_orm import ManagedObjectPublication
from app.services.content.core import book_migration as migration_module
from app.services.content.core.book_migration import (
    BookMigration,
    BookMigrationError,
    BookMigrationManifest,
)
from app.services.content.core.book_migration_journal import BookMigrationJournal
from app.services.content.core.content_publications import resolve_content_resource
from app.services.content.core.library_entries import remove_library_entry
from app.services.core.managed_storage import (
    FilesystemObjectStore,
    StorageError,
    fingerprint,
)
from app.services.core.storage_materialization import DiskBudget
from app.services.core.storage_workspace import StorageWorkspaces
from tests.integration.test_content_publications import (
    publications as base_publications,  # noqa: F401
)
from tests.integration.test_library_entries import library_database  # noqa: F401
from tests.integration.test_epub_relocation import retained_book, preserved_rows
from tests.integration.test_managed_pdf_routes import product_app

pytestmark = pytest.mark.integration


@pytest_asyncio.fixture(loop_scope="function")
async def prepared(base_publications, tmp_path):
    files, sessions, ids, _ = base_publications
    files.workspaces = StorageWorkspaces(
        tmp_path / "scratch",
        DiskBudget(tmp_path, total_bytes=4 * 1024**3, min_free_bytes=0),
        files.work,
    )
    async with sessions.kw["bind"].begin() as connection:
        await connection.run_sync(User.__table__.create)
    async with sessions() as db:
        db.add(
            User(
                id=1, email="migration@example.test", hashed_password="not-a-credential"
            )
        )
        await db.commit()
    retained = await retained_book(base_publications, tmp_path)
    source, canonical = retained[:2]
    manifest = BookMigrationManifest.model_validate(
        {
            "version": 1,
            "owner_id": 1,
            "items": [
                {
                    "kind": "epub",
                    "item_id": ids[1],
                    "original": source.name,
                    "render": source.name,
                    "canonical": canonical.name,
                }
            ],
        }
    )
    try:
        yield base_publications, manifest, retained
    finally:
        assert not files.workspaces._owned
        assert files.workspaces.budget.used_bytes == 0
        assert files.read_cache._users == files.read_cache._fills == 0
        assert files.read_cache.used_bytes == files.read_cache._retained


async def dry_run(prepared, tmp_path, *, name="journal"):
    publications, manifest, _ = prepared
    files, sessions, _, _ = publications
    migration = BookMigration(files, sessions)
    with BookMigrationJournal(tmp_path / name, create=True) as journal:
        report = await migration.inventory(tmp_path, manifest, journal)
        assert report["completed"] == report["failed"] == 0
        state = journal.read()
    return migration, tmp_path / name, report["fingerprint"], state


async def run(migration, path, expected, *, rollback=False):
    with BookMigrationJournal(path) as journal:
        try:
            return await migration.run(
                journal,
                expected_fingerprint=expected,
                acknowledge_offline=True,
                rollback=rollback,
            )
        except Exception as error:
            # Retain safe native cause identity despite product error redaction;
            # no paths, provider messages or receipt contents enter test output.
            chain, seen = [], set()
            while error is not None and id(error) not in seen:
                seen.add(id(error))
                chain.append(
                    (
                        type(error).__name__,
                        getattr(error, "errno", None),
                        getattr(error, "winerror", None),
                    )
                )
                error = error.__cause__ or error.__context__
            print("migration_failure_types=" + json.dumps(chain))
            raise


def forbidden(*args, **kwargs):
    raise AssertionError("unexpected provider/worker operation")


@pytest.mark.asyncio
@pytest.mark.parametrize("inactive", [False, True])
async def test_dry_run_apply_reopen_and_exact_rollback(
    prepared, tmp_path, monkeypatch, inactive
):
    publications, manifest, retained = prepared
    files, sessions, ids, provider = publications
    source, canonical, original, _, index, _, expected, _ = retained
    if inactive:
        async with sessions() as db:
            await db.execute(
                update(SourceItem)
                .where(SourceItem.id == ids[1])
                .values(status="inactive")
            )
            await db.execute(
                update(SourceItemUnit)
                .where(SourceItemUnit.source_item_id == ids[1])
                .values(status="inactive")
            )
            await db.commit()
    before = await preserved_rows(sessions, ids[1])
    raw = canonical.read_bytes()
    with monkeypatch.context() as patch:
        patch.setattr(files.storage, "publish", forbidden)
        migration, path, expected_fingerprint, reviewed = await dry_run(
            prepared, tmp_path
        )
    assert await preserved_rows(sessions, ids[1]) == before
    assert "location" not in str(migration.report(reviewed))
    put = files.storage.publish

    def sql_free_publish(*args, **kwargs):
        assert sessions.kw["bind"].pool.checkedout() == 0
        return put(*args, **kwargs)

    monkeypatch.setattr(files.storage, "publish", sql_free_publish)
    report = await run(migration, path, expected_fingerprint)
    assert report["complete"] and report["completed"] == 1
    assert report["retained_inactive"] == int(inactive)
    assert await preserved_rows(sessions, ids[1]) == before
    assert canonical.read_bytes() == raw and fingerprint(source) == original
    async with sessions() as db:
        publication = await db.scalar(select(ContentPublication))
        assert publication.state == ("prepared" if inactive else "active")
        entry = await db.get(LibraryEntry, ("1", ids[1]))
        assert (entry is None) == inactive
    with monkeypatch.context() as patch:
        patch.setattr(files.storage, "publish", forbidden)
        patch.setattr(migration_module, "run_in_fresh_process", forbidden)
        assert (await run(migration, path, expected_fingerprint))["complete"]
    if not inactive:
        app = product_app(None, files, sessions)
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test"
        ) as client:
            for entry in index.entries:
                response = await client.get(
                    "/api/content/reading/core",
                    params={"source_id": entry["source_id"]},
                    headers={"x-user": "1"},
                )
                assert response.status_code == 200
                assert response.json() == expected[entry["source_id"]]
            async with sessions() as db:
                read = await resolve_content_resource(
                    db, user_id="1", item_id=ids[1], resource_key="source"
                )
            async with files.lease(read.resource.object_id) as receipt:
                assert (
                    await files.work.run(
                        files.storage.read_range,
                        receipt,
                        start=0,
                        end=receipt.size_bytes - 1,
                    )
                    == source.read_bytes()
                )
    rolled = await run(migration, path, expected_fingerprint, rollback=True)
    assert rolled["rolled_back"] == 1 and not rolled["complete"]
    assert await preserved_rows(sessions, ids[1]) == before
    async with sessions() as db:
        assert (await db.scalar(select(ContentPublication))).state == "retired"
        assert await db.get(LibraryEntry, ("1", ids[1])) is None
    assert canonical.read_bytes() == raw and fingerprint(source) == original
    assert (await run(migration, path, expected_fingerprint, rollback=True))[
        "rolled_back"
    ] == 1
    with pytest.raises(BookMigrationError, match="attempt_rolled_back"):
        await run(migration, path, expected_fingerprint)


@pytest.mark.asyncio
@pytest.mark.parametrize("change", ["sql", "source", "owner", "target", "approval"])
async def test_reviewed_identity_refuses_changes_before_publication(
    prepared, tmp_path, monkeypatch, change
):
    publications, _, retained = prepared
    files, sessions, ids, _ = publications
    migration, path, expected, _ = await dry_run(prepared, tmp_path)
    if change == "sql":
        async with sessions() as db:
            await db.execute(
                update(SourceItem)
                .where(SourceItem.id == ids[1])
                .values(title="changed")
            )
            await db.commit()
    elif change == "source":
        retained[0].write_bytes(b"changed input")
    elif change == "owner":
        async with sessions() as db:
            await db.execute(update(User).where(User.id == 1).values(is_active=False))
            await db.commit()
    elif change == "target":
        monkeypatch.setattr(migration_module, "_target", lambda _: {"changed": True})
    else:
        expected = "f" * 64
    monkeypatch.setattr(files.storage, "publish", forbidden)
    with pytest.raises(BookMigrationError):
        await run(migration, path, expected)
    async with sessions() as db:
        assert not await db.scalar(select(func.count()).select_from(ContentPublication))


@pytest.mark.asyncio
async def test_removed_owner_is_not_revived_by_inventory(prepared, tmp_path):
    publications, _, _ = prepared
    _, sessions, ids, _ = publications
    async with sessions() as db:
        db.add(LibraryEntry(user_id="1", source_item_id=ids[1], status="active"))
        await db.commit()
        await remove_library_entry(db, user_id="1", item_id=ids[1])
        await db.commit()
    with pytest.raises(BookMigrationError, match="owner_withdrawn"):
        await dry_run(prepared, tmp_path)


@pytest.mark.asyncio
async def test_final_database_fence_preserves_old_rows(prepared, tmp_path, monkeypatch):
    publications, _, _ = prepared
    _, sessions, ids, _ = publications
    migration, path, expected, _ = await dry_run(prepared, tmp_path)
    original = migration_module.publish_epub_candidate

    @asynccontextmanager
    async def publish(*args, **kwargs):
        async with original(*args, **kwargs) as candidate:
            async with sessions() as db:
                await db.execute(
                    update(SourceItem)
                    .where(SourceItem.id == ids[1])
                    .values(title="late edit")
                )
                await db.commit()
            yield candidate

    monkeypatch.setattr(migration_module, "publish_epub_candidate", publish)
    with pytest.raises(BookMigrationError, match="database_changed"):
        await run(migration, path, expected)
    async with sessions() as db:
        assert not await db.scalar(select(func.count()).select_from(ContentPublication))
        assert (await db.get(SourceItem, ids[1])).title == "late edit"


@pytest.mark.asyncio
async def test_receipt_failure_is_terminal_not_automatic_retry(
    prepared, tmp_path, monkeypatch
):
    publications, _, _ = prepared
    files, _, _, _ = publications
    migration, path, expected, _ = await dry_run(prepared, tmp_path)
    calls = 0

    def fail(*args, **kwargs):
        nonlocal calls
        calls += 1
        raise StorageError("storage.publication_failed")

    monkeypatch.setattr(files.storage, "publish", fail)
    with pytest.raises(StorageError):
        await run(migration, path, expected)
    assert calls == 1
    with pytest.raises(BookMigrationError, match="attempt_failed"):
        await run(migration, path, expected)
    assert calls == 1
    assert (await run(migration, path, expected, rollback=True))["rolled_back"] == 1
    with BookMigrationJournal(path) as journal:
        assert journal.read()["items"][0]["failure"] == "book_migration.item_failed"


@pytest.mark.asyncio
@pytest.mark.parametrize("rollback", [False, True])
async def test_committed_sql_recovers_after_lost_progress_write(
    prepared, tmp_path, monkeypatch, rollback
):
    migration, path, expected, _ = await dry_run(prepared, tmp_path)
    if rollback:
        await run(migration, path, expected)
    with BookMigrationJournal(path) as journal:
        original = journal.write
        failed = False

        def lose_progress(state):
            nonlocal failed
            if not failed and state["items"][0]["phase"] == (
                "rolled_back" if rollback else "completed"
            ):
                failed = True
                raise OSError("synthetic lost journal write")
            return original(state)

        monkeypatch.setattr(journal, "write", lose_progress)
        with pytest.raises(OSError):
            await migration.run(
                journal,
                expected_fingerprint=expected,
                acknowledge_offline=True,
                rollback=rollback,
            )
    monkeypatch.setattr(migration.files.storage, "publish", forbidden)
    monkeypatch.setattr(migration_module, "run_in_fresh_process", forbidden)
    report = await run(migration, path, expected, rollback=rollback)
    assert report["rolled_back" if rollback else "completed"] == 1


class SimulatedProcessExit(BaseException):
    pass


@pytest.mark.asyncio
async def test_prepared_item_rebuild_resumes_receipts_without_second_put(
    prepared, tmp_path, monkeypatch
):
    migration, path, expected, _ = await dry_run(prepared, tmp_path)

    async def stop(*args):
        raise SimulatedProcessExit()

    with monkeypatch.context() as patch:
        patch.setattr(migration, "_activate", stop)
        with pytest.raises(SimulatedProcessExit):
            await run(migration, path, expected)
    with BookMigrationJournal(path) as journal:
        assert journal.read()["items"][0]["phase"] == "prepared"
    monkeypatch.setattr(migration.files.storage, "publish", forbidden)
    assert (await run(migration, path, expected))["complete"]


@pytest.mark.asyncio
async def test_rollback_refuses_new_metadata_or_membership(prepared, tmp_path):
    publications, _, _ = prepared
    _, sessions, ids, _ = publications
    migration, path, expected, _ = await dry_run(prepared, tmp_path)
    await run(migration, path, expected)
    async with sessions() as db:
        await remove_library_entry(db, user_id="1", item_id=ids[1])
        await db.commit()
    with pytest.raises(BookMigrationError, match="database_changed"):
        await run(migration, path, expected, rollback=True)
    async with sessions() as db:
        assert (await db.scalar(select(ContentPublication))).state == "active"
        assert (await db.get(LibraryEntry, ("1", ids[1]))).status == "removed"


@pytest.mark.asyncio
async def test_cancellation_drains_one_item_and_records_commit(
    prepared, tmp_path, monkeypatch
):
    migration, path, expected, _ = await dry_run(prepared, tmp_path)
    entered, release = asyncio.Event(), asyncio.Event()
    original = migration._activate

    async def delayed(*args):
        entered.set()
        await release.wait()
        return await original(*args)

    monkeypatch.setattr(migration, "_activate", delayed)
    with BookMigrationJournal(path) as journal:
        task = asyncio.create_task(
            migration.run(
                journal, expected_fingerprint=expected, acknowledge_offline=True
            )
        )
        try:
            await asyncio.wait_for(entered.wait(), 60)
            task.cancel()
            await asyncio.sleep(0)
            task.cancel()
            assert not task.done()
        finally:
            release.set()
            with pytest.raises(asyncio.CancelledError):
                await task
        assert journal.read()["items"][0]["phase"] == "completed"


@pytest.mark.asyncio
async def test_unrelated_failed_operation_is_never_reconciled(
    prepared, tmp_path, monkeypatch
):
    migration, path, expected, _ = await dry_run(prepared, tmp_path)
    files = migration.files
    unrelated = tmp_path / "unrelated"
    unrelated.write_bytes(b"unrelated retained bytes")
    published = await files.publish(unrelated, operation_key="other-owner")
    async with migration.sessions() as db:
        await db.execute(
            update(ManagedObjectPublication)
            .where(ManagedObjectPublication.operation_key == "other-owner")
            .values(state="failed")
        )
        await db.commit()
    monkeypatch.setattr(files, "reconcile", forbidden)
    assert (await run(migration, path, expected))["complete"]
    async with migration.sessions() as db:
        operation = await db.get(ManagedObjectPublication, "other-owner")
        assert (
            operation.state == "failed" and operation.object_id == published.object_id
        )


@pytest.mark.asyncio
@pytest.mark.parametrize("library_database", ["sqlite"], indirect=True)
@pytest.mark.parametrize("base_publications", ["local"], indirect=True)
async def test_real_offline_cli_reopens_journal_across_processes(prepared, tmp_path):
    publications, manifest, _ = prepared
    files, sessions, ids, _ = publications
    before = await preserved_rows(sessions, ids[1])
    inventory = tmp_path / "inventory.json"
    inventory.write_text(manifest.model_dump_json(), encoding="utf-8")
    home = tmp_path / "home"
    home.mkdir()
    runtime = tmp_path / "runtime"
    script = (
        Path(__file__).resolve().parents[2] / "scripts" / "migrate_retained_books.py"
    )
    env = {
        key: value
        for key, value in os.environ.items()
        if key.upper()
        in {
            "PATH",
            "SYSTEMROOT",
            "WINDIR",
            "COMSPEC",
            "PATHEXT",
            "USERPROFILE",
            "TEMP",
            "TMP",
        }
    }
    env.update(
        {
            "PYTHON_DOTENV_DISABLED": "1",
            "PYTHONUTF8": "1",
            "PYTHONDONTWRITEBYTECODE": "1",
            "HOME": str(home),
            "USER_HOME": str(home),
            "CONTENT_ROOT": str(runtime),
            "DATABASE_URL": str(sessions.kw["bind"].url),
            "CONTENT_STORAGE_BACKEND": "local",
            "CONTENT_STORAGE_MIN_FREE_BYTES": "0",
            "CONTENT_INDEX_STARTUP_PREWARM_ENABLED": "false",
        }
    )

    async def command(*arguments):
        assert sessions.kw["bind"].pool.checkedout() == 0
        result = await asyncio.to_thread(
            subprocess.run,
            [
                sys.executable,
                str(script),
                "--journal",
                str(tmp_path / "cli-journal"),
                *arguments,
            ],
            cwd=tmp_path,
            env=env,
            capture_output=True,
            text=True,
            timeout=90,
        )
        assert result.returncode == 0, (result.stdout, result.stderr)
        value = json.loads(result.stdout)
        assert not any(
            name in result.stdout
            for name in ("retained.epub", "location", "bucket", "secret")
        )
        return value

    reviewed = await command(
        "--manifest", str(inventory), "--source-root", str(tmp_path)
    )
    approved = (
        "--expected-fingerprint",
        reviewed["fingerprint"],
        "--acknowledge-offline",
    )
    assert (await command("--apply", *approved))["complete"]
    assert (await command("--apply", *approved))["complete"]
    assert await preserved_rows(sessions, ids[1]) == before
    files.storage.local.close()
    files.storage.local = FilesystemObjectStore(runtime / ".managed-objects")
    app = product_app(None, files, sessions)
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        async with sessions() as db:
            source_id = await db.scalar(
                select(SourceItemUnit.source_id)
                .where(SourceItemUnit.source_item_id == ids[1])
                .order_by(SourceItemUnit.unit_index)
            )
        response = await client.get(
            "/api/content/reading/core",
            params={"source_id": source_id},
            headers={"x-user": "1"},
        )
        assert response.status_code == 200
    assert (await command("--rollback", *approved))["rolled_back"] == 1
    assert await preserved_rows(sessions, ids[1]) == before
