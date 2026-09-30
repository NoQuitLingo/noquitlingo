"""Bounded journal recovery; providers are local files or deterministic fake S3."""

import asyncio
from dataclasses import FrozenInstanceError
from datetime import timedelta
from threading import Event

import pytest
import pytest_asyncio
from sqlalchemy import event, select, text
from sqlalchemy.exc import OperationalError
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core.datetime_utils import utc_now
from app.db.pragmas import install_sqlite_pragmas
from app.models.core.managed_storage_orm import (
    ManagedObject,
    ManagedObjectPublication,
    ManagedObjectReference,
)
from app.services.core.managed_files import ManagedFiles, PublishedFile
from app.services.core.managed_storage import (
    FilesystemObjectStore,
    ManagedStorage,
    StorageError,
    fingerprint,
)
from tests.helpers.managed_storage import fake_s3
from tests.integration.test_connection_lifecycle_postgres import (
    _create_isolated_engines,
    _drop_isolated_schema,
)

pytestmark = pytest.mark.integration


@pytest_asyncio.fixture(params=["sqlite", "postgres"], loop_scope="function")
async def journal_engine(request, tmp_path):
    if request.param == "postgres":
        admin, engine, schema, _ = await _create_isolated_engines(pool_size=1)
    else:
        url = f"sqlite+aiosqlite:///{(tmp_path / 'recovery.db').as_posix()}"
        engine = create_async_engine(url, pool_size=1, max_overflow=0, pool_timeout=0.5)
        install_sqlite_pragmas(engine, database_url=url)
    try:
        async with engine.begin() as conn:
            for model in (
                ManagedObject,
                ManagedObjectPublication,
                ManagedObjectReference,
            ):
                await conn.run_sync(model.__table__.create)
        yield engine
    finally:
        if request.param == "postgres":
            await _drop_isolated_schema(admin, engine, schema)
        else:
            await engine.dispose()


@pytest_asyncio.fixture(params=["local", "s3"], loop_scope="function")
async def runtime(request, tmp_path, journal_engine):
    sessions = async_sessionmaker(
        journal_engine, expire_on_commit=False, autoflush=False
    )
    s3, provider = fake_s3()
    files = ManagedFiles(
        sessions,
        ManagedStorage(
            FilesystemObjectStore(tmp_path / "objects"), s3=s3, default=request.param
        ),
    )
    try:
        yield files, sessions, journal_engine, provider
    finally:
        await files.aclose()


async def interrupted(
    runtime, tmp_path, number, *, state="pending", exists=True, recorded=False
):
    """Persist intent, optionally PUT, then simulate a crash before activation."""
    files, sessions, _, _ = runtime
    source = tmp_path / f"source-{number}"
    source.write_bytes(f"immutable bytes {number}".encode())
    identity = fingerprint(source)
    intent = files.storage.prepare(identity, "application/octet-stream")
    object_id = f"{number:032x}"
    async with sessions() as db:
        db.add(
            ManagedObject(
                id=object_id,
                sha256=identity.sha256,
                size_bytes=identity.size_bytes,
                dedupe_key=identity.sha256 if state == "pending" else None,
                backend=intent.backend,
                intent_json=intent.to_dict(),
                state=state,
            )
        )
        await db.flush()
        db.add(
            ManagedObjectPublication(
                operation_key=object_id,
                object_id=object_id,
                content_type=intent.content_type,
                state=state,
            )
        )
        await db.commit()
    receipt = (
        await files.work.run(files.storage.publish, source, intent)
        if exists
        else intent
    )
    if recorded:
        async with sessions() as db:
            (await db.get(ManagedObject, object_id)).receipt_json = receipt.to_dict()
            await db.commit()
    return source, PublishedFile(object_id, receipt)


@pytest.mark.asyncio
async def test_keyset_pages_advance_past_unchanged_broken_rows(
    runtime, tmp_path, monkeypatch, caplog
):
    files, sessions, _, provider = runtime
    candidates = [
        await interrupted(runtime, tmp_path, number) for number in range(1, 6)
    ]
    broken_id = candidates[1][1].object_id
    async with sessions() as db:
        # A persisted but malformed receipt must not fall back to a valid intent.
        (await db.get(ManagedObject, broken_id)).receipt_json = {}
        await db.commit()
    puts = [call for call in provider.calls if call[0] == "put"]

    def no_put(*_):
        pytest.fail("Recovery/replay must never repeat PUT")

    monkeypatch.setattr(files.storage, "publish", no_put)
    page = await files.reconcile_batch(limit=2)
    assert (page.scanned, page.failed, page.last_id) == (2, 1, broken_id)
    assert broken_id not in repr(page)
    with pytest.raises(FrozenInstanceError):
        page.scanned = 0
    page = await files.reconcile_batch(after_id=page.last_id, limit=2)
    assert (page.scanned, page.failed, page.last_id) == (
        2,
        0,
        candidates[3][1].object_id,
    )
    page = await files.reconcile_batch(after_id=page.last_id, limit=2)
    assert (page.scanned, page.failed, page.last_id) == (
        1,
        0,
        candidates[4][1].object_id,
    )
    empty = await files.reconcile_batch(after_id=page.last_id, limit=2)
    assert (empty.scanned, empty.failed, empty.last_id) == (0, 0, None)
    again = await files.reconcile_batch(limit=2)
    assert (again.scanned, again.failed, again.last_id) == (1, 1, broken_id)
    for index in (0, 2, 3, 4):
        source, published = candidates[index]
        assert (
            await files.publish(source, operation_key=published.object_id) == published
        )
    async with sessions() as db:
        broken = await db.get(ManagedObject, broken_id)
        assert broken.state == "pending"
        assert broken.receipt_json == {}
        assert broken.error_code is None
    assert [call for call in provider.calls if call[0] == "put"] == puts
    for _, published in candidates:
        assert published.object_id not in caplog.text
        assert published.receipt.key not in caplog.text


@pytest.mark.asyncio
async def test_provider_error_is_counted_without_blocking_later_rows(
    runtime, tmp_path, monkeypatch
):
    files, sessions, _, _ = runtime
    _, first = await interrupted(runtime, tmp_path, 1)
    _, broken = await interrupted(runtime, tmp_path, 2, state="failed")
    _, last = await interrupted(runtime, tmp_path, 3)
    recover = files.storage.recover

    def unavailable(receipt):
        if receipt.key == broken.receipt.key:
            raise StorageError("storage.unavailable", retryable=True)
        return recover(receipt)

    monkeypatch.setattr(files.storage, "recover", unavailable)
    page = await files.reconcile_batch(limit=3)
    assert (page.scanned, page.failed, page.last_id) == (3, 1, last.object_id)
    async with sessions() as db:
        row = await db.get(ManagedObject, broken.object_id)
        assert (row.state, row.receipt_json, row.error_code) == ("failed", None, None)
        assert (await db.get(ManagedObject, first.object_id)).state == "ready"
        assert (await db.get(ManagedObject, last.object_id)).state == "ready"
    retry = await files.reconcile_batch(limit=1)
    assert (retry.scanned, retry.failed, retry.last_id) == (1, 1, broken.object_id)
    assert (await files.reconcile_batch(after_id=retry.last_id)).scanned == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("abandoned", [False, True])
async def test_failed_orphan_retires_and_absent_intents_never_revive(
    runtime, tmp_path, abandoned
):
    files, sessions, _, _ = runtime
    source, orphan = await interrupted(
        runtime, tmp_path, 1, state="pending" if abandoned else "failed"
    )
    absent_source, absent = await interrupted(runtime, tmp_path, 2, exists=False)
    if abandoned:
        async with sessions() as db:
            await files.abandon_publication(db, orphan.object_id)
            await db.commit()
    page = await files.reconcile_batch()
    assert (page.scanned, page.failed, page.last_id) == (2, 0, absent.object_id)
    async with sessions() as db:
        row = await db.get(ManagedObject, orphan.object_id)
        assert row.state == "retired"
        assert row.receipt_json == orphan.receipt.to_dict()
        assert row.retire_after > utc_now() + timedelta(days=29)
        missing = await db.get(ManagedObject, absent.object_id)
        assert (missing.state, missing.receipt_json) == ("failed", None)
        assert missing.dedupe_key is None
        for published in (orphan, absent):
            assert (
                await db.get(ManagedObjectPublication, published.object_id)
            ).state == "failed"
    for path, published in ((source, orphan), (absent_source, absent)):
        with pytest.raises(StorageError, match="storage.publication_failed"):
            await files.publish(path, operation_key=published.object_id)
    # The still-absent failed row remains discoverable, not revived or re-uploaded.
    retry = await files.reconcile_batch()
    assert (retry.scanned, retry.failed, retry.last_id) == (1, 0, absent.object_id)
    assert await files.collect(now=utc_now() + timedelta(days=31)) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("state", ["pending", "failed"])
async def test_recorded_receipt_keeps_exact_version_through_recovery_and_collection(
    runtime, tmp_path, state
):
    files, sessions, _, provider = runtime
    _, published = await interrupted(runtime, tmp_path, 1, state=state, recorded=True)
    receipt = published.receipt
    if receipt.backend == "s3":
        # An unrelated newer version must not replace the recorded receipt.
        provider.objects[(receipt.key, "newer")] = {
            **provider.objects[(receipt.key, receipt.version_id)],
            "VersionId": "newer",
            "ETag": '"different-etag"',
        }
        provider.latest[receipt.key] = "newer"
    files.storage.default = "s3" if receipt.backend == "local" else "local"
    page = await files.reconcile_batch()
    assert (page.scanned, page.failed) == (1, 0)
    async with sessions() as db:
        row = await db.get(ManagedObject, published.object_id)
        assert row.receipt_json == receipt.to_dict()
        assert row.state == ("ready" if state == "pending" else "retired")
        await files.release_publication(db, published.object_id)
        await db.commit()
    assert await files.collect(now=utc_now() + timedelta(days=31)) == 1
    if receipt.backend == "s3":
        assert (receipt.key, receipt.version_id) not in provider.objects
        assert (receipt.key, "newer") in provider.objects
        assert provider.latest[receipt.key] == "newer"


@pytest.mark.asyncio
async def test_missing_recorded_object_does_not_fall_back_to_another_version(
    runtime, tmp_path
):
    files, sessions, _, provider = runtime
    _, published = await interrupted(runtime, tmp_path, 1, recorded=True)
    receipt = published.receipt
    if receipt.backend == "s3":
        provider.objects[(receipt.key, "newer")] = {
            **provider.objects[(receipt.key, receipt.version_id)],
            "VersionId": "newer",
        }
        provider.latest[receipt.key] = "newer"
    await files.work.run(files.storage.delete, receipt)
    page = await files.reconcile_batch()
    assert (page.scanned, page.failed) == (1, 0)
    async with sessions() as db:
        row = await db.get(ManagedObject, published.object_id)
        assert row.state == "failed"
        assert row.receipt_json == receipt.to_dict()
        assert (
            await db.get(ManagedObjectPublication, published.object_id)
        ).state == "failed"
    if receipt.backend == "s3":
        assert (receipt.key, "newer") in provider.objects


@pytest.mark.asyncio
@pytest.mark.parametrize("column", ["intent_json", "created_at"])
async def test_invalid_sqlite_values_are_isolated_to_their_row(
    runtime, tmp_path, column
):
    files, sessions, engine, _ = runtime
    if engine.dialect.name != "sqlite":
        pytest.skip("PostgreSQL rejects malformed JSON/timestamps at write time")
    candidates = [
        await interrupted(runtime, tmp_path, number) for number in range(1, 4)
    ]
    async with engine.begin() as conn:
        await conn.execute(
            text(f"UPDATE managed_objects SET {column} = :bad WHERE id = :id"),
            {"bad": "invalid persisted value", "id": candidates[1][1].object_id},
        )
    page = await files.reconcile_batch()
    assert (page.scanned, page.failed, page.last_id) == (
        3,
        1,
        candidates[2][1].object_id,
    )
    async with sessions() as db:
        assert list(
            await db.scalars(select(ManagedObject.state).order_by(ManagedObject.id))
        ) == ["ready", "pending", "ready"]


@pytest.mark.asyncio
async def test_database_failure_propagates_and_releases_recovery_admission(
    runtime, tmp_path
):
    files, sessions, engine, _ = runtime
    source, published = await interrupted(runtime, tmp_path, 1)

    def unavailable(_conn, _cursor, statement, _parameters, _context, _executemany):
        # The ID-only page succeeds; failure during per-object SQL must escape.
        if "managed_objects.sha256" in statement:
            raise OperationalError(
                "synthetic SELECT", {}, RuntimeError("database unavailable")
            )

    event.listen(engine.sync_engine, "before_cursor_execute", unavailable)
    try:
        with pytest.raises(OperationalError):
            await files.reconcile_batch()
    finally:
        event.remove(engine.sync_engine, "before_cursor_execute", unavailable)
    assert (await files.reconcile_batch()).failed == 0
    assert await files.publish(source, operation_key=published.object_id) == published


@pytest.mark.asyncio
async def test_batch_rejects_nonfinite_or_out_of_range_limits(runtime):
    files, _, _, _ = runtime
    for limit in (0, -1, 257, True, 1.5, float("nan"), float("inf"), "32", None):
        with pytest.raises(StorageError, match="storage.invalid_request"):
            await files.reconcile_batch(limit=limit)
    with pytest.raises(StorageError, match="storage.invalid_request"):
        await files.reconcile_batch(after_id=1)
    for limit in (1, 256):
        page = await files.reconcile_batch(limit=limit)
        assert (page.scanned, page.failed, page.last_id) == (0, 0, None)


@pytest.mark.asyncio
async def test_default_page_is_bounded_to_32_ids(runtime, tmp_path):
    files, _, _, _ = runtime
    candidates = [
        await interrupted(runtime, tmp_path, number, exists=False)
        for number in range(1, 34)
    ]
    page = await files.reconcile_batch()
    assert (page.scanned, page.failed, page.last_id) == (
        32,
        0,
        candidates[31][1].object_id,
    )
    page = await files.reconcile_batch(after_id=page.last_id)
    assert (page.scanned, page.failed, page.last_id) == (
        1,
        0,
        candidates[32][1].object_id,
    )


def pause_provider(monkeypatch, storage, method, *, fail=False):
    entered, release = Event(), Event()
    original = getattr(storage, method)
    seen = []

    def blocked(*args):
        seen.append(args)
        entered.set()
        assert release.wait(10)
        if fail:
            raise StorageError("storage.unavailable", retryable=True)
        return original(*args)

    monkeypatch.setattr(storage, method, blocked)
    return entered, release, seen


@pytest.mark.asyncio
@pytest.mark.parametrize("batch", [False, True])
async def test_recovery_releases_pool_and_excludes_publish_for_entire_provider_wait(
    runtime, tmp_path, monkeypatch, batch
):
    files, sessions, engine, _ = runtime
    source, first = await interrupted(runtime, tmp_path, 1)
    _, second = await interrupted(runtime, tmp_path, 2)
    entered, release, seen = pause_provider(monkeypatch, files.storage, "recover")
    recovering = asyncio.create_task(
        files.reconcile_batch() if batch else files.reconcile(first.object_id)
    )
    try:
        assert await asyncio.to_thread(entered.wait, 5)
        assert engine.pool.checkedout() == 0
        async with sessions() as db:
            assert await db.scalar(text("SELECT 1")) == 1
            assert await db.get(ManagedObjectPublication, "contending") is None
        assert len(seen) == 1  # The next object's provider work has not started.
        with pytest.raises(StorageError, match="storage.busy") as error:
            await files.publish(source, operation_key="contending")
        assert error.value.retryable
        with pytest.raises(StorageError, match="storage.busy"):
            await files.reconcile(first.object_id)
        with pytest.raises(StorageError, match="storage.busy"):
            await files.reconcile_batch()
    finally:
        release.set()
        await recovering
    expected = [first.receipt.key, second.receipt.key] if batch else [first.receipt.key]
    assert [args[0].key for args in seen] == expected
    assert (await files.publish(source, operation_key="after-recovery")) == first


@pytest.mark.asyncio
async def test_active_publish_rejects_both_recovery_entries(
    runtime, tmp_path, monkeypatch
):
    files, _, _, _ = runtime
    _, interrupted_file = await interrupted(runtime, tmp_path, 1)
    source = tmp_path / "active-publication"
    source.write_bytes(b"new active publication")
    entered, release, _ = pause_provider(monkeypatch, files.storage, "publish")
    publishing = asyncio.create_task(files.publish(source, operation_key="active"))
    try:
        assert await asyncio.to_thread(entered.wait, 5)
        for recovery in (
            lambda: files.reconcile(interrupted_file.object_id),
            files.reconcile_batch,
        ):
            with pytest.raises(StorageError, match="storage.busy") as error:
                await recovery()
            assert error.value.retryable
    finally:
        release.set()
        await publishing
    assert (await files.reconcile_batch()).scanned == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("batch", [False, True])
@pytest.mark.parametrize("fail", [False, True])
async def test_repeated_cancellation_and_shutdown_drain_recovery(
    runtime, tmp_path, monkeypatch, batch, fail
):
    files, sessions, engine, provider = runtime
    source, published = await interrupted(runtime, tmp_path, 1)
    entered, release, _ = pause_provider(
        monkeypatch, files.storage, "recover", fail=fail
    )
    recovering = asyncio.create_task(
        files.reconcile_batch() if batch else files.reconcile(published.object_id)
    )
    closing = None
    try:
        assert await asyncio.to_thread(entered.wait, 5)
        for _ in range(2):
            recovering.cancel()
            await asyncio.sleep(0)
        assert not recovering.done()
        assert engine.pool.checkedout() == 0
        with pytest.raises(StorageError, match="storage.busy") as error:
            await files.publish(source, operation_key="still-excluded")
        assert error.value.retryable
        with pytest.raises(StorageError, match="storage.busy"):
            await files.reconcile_batch()
        closing = asyncio.create_task(files.aclose())
        await asyncio.sleep(0)
        for _ in range(2):
            closing.cancel()
            await asyncio.sleep(0)
        assert not closing.done()
        assert not provider.closed
    finally:
        release.set()
        results = await asyncio.gather(
            recovering,
            *([closing] if closing is not None else []),
            return_exceptions=True,
        )
    assert all(isinstance(result, asyncio.CancelledError) for result in results)
    assert provider.closed
    async with sessions() as db:
        row = await db.get(ManagedObject, published.object_id)
        assert row.state == ("failed" if fail else "ready")
        assert (row.receipt_json is None) == fail
        assert (
            await db.get(ManagedObjectPublication, published.object_id)
        ).state == row.state


@pytest.mark.asyncio
async def test_collect_does_not_take_the_recovery_publication_guard(
    runtime, tmp_path, monkeypatch
):
    files, sessions, _, _ = runtime
    _, published = await interrupted(runtime, tmp_path, 1)
    await files.reconcile(published.object_id)
    async with sessions() as db:
        await files.release_publication(db, published.object_id)
        await db.commit()
    entered, release, _ = pause_provider(monkeypatch, files.storage, "delete")
    collecting = asyncio.create_task(files.collect(now=utc_now() + timedelta(days=31)))
    try:
        assert await asyncio.to_thread(entered.wait, 5)
        source = tmp_path / "independent-publication"
        source.write_bytes(b"independent publication during collection")
        assert (
            await files.publish(source, operation_key="during-collect")
        ).object_id != published.object_id
    finally:
        release.set()
        assert await collecting == 1
