"""Fair bounded collection, with real SQL and local/deterministic-S3 receipts."""

import asyncio
from datetime import timedelta
from threading import Event

import pytest
from sqlalchemy import select, text
from sqlalchemy.exc import OperationalError

from app.core.datetime_utils import utc_now
from app.models.core.managed_storage_orm import (
    ManagedObject,
    ManagedObjectPublication,
    ManagedObjectReference,
)
from app.services.core import managed_files as files_module
from app.services.core.managed_files import PublishedFile
from app.services.core.managed_storage import StorageError, fingerprint
from tests.integration.test_managed_files_recovery import (
    journal_engine as journal_engine,
    runtime as runtime,
)

pytestmark = pytest.mark.integration


async def retired(runtime, tmp_path, count, *, deadline, start=1):
    files, sessions, _, _ = runtime
    published = []
    rows = []
    for number in range(start, start + count):
        source = tmp_path / f"collection-source-{number}"
        source.write_bytes(f"exact collection bytes {number}".encode())
        identity = fingerprint(source)
        intent = files.storage.prepare(identity, "application/octet-stream")
        receipt = await files.work.run(files.storage.publish, source, intent)
        object_id = f"{number:032x}"
        published.append(PublishedFile(object_id, receipt))
        rows.append(
            ManagedObject(
                id=object_id,
                sha256=identity.sha256,
                size_bytes=identity.size_bytes,
                dedupe_key=identity.sha256,
                backend=receipt.backend,
                intent_json=intent.to_dict(),
                receipt_json=receipt.to_dict(),
                state="retired",
                retire_after=deadline,
            )
        )
    # No transaction crosses the physical publication above.
    async with sessions() as db:
        db.add_all(rows)
        await db.flush()
        db.add_all(
            ManagedObjectPublication(
                operation_key=item.object_id,
                object_id=item.object_id,
                content_type=item.receipt.content_type,
                state="released",
            )
            for item in published
        )
        await db.commit()
    return published


@pytest.mark.asyncio
async def test_failed_oldest_cohort_cannot_starve_later_receipts(
    runtime, tmp_path, monkeypatch
):
    files, sessions, _, _ = runtime
    now = utc_now()
    items = await retired(runtime, tmp_path, 34, deadline=now)
    failing = {item.receipt.key for item in items[:32]}
    attempts = []
    delete = files.storage.delete

    def controlled(receipt):
        attempts.append(receipt)
        if receipt.key in failing:
            raise StorageError("storage.unavailable", retryable=True)
        return delete(receipt)

    monkeypatch.setattr(files.storage, "delete", controlled)
    assert await files.collect(now=now) == 0
    assert attempts == [item.receipt for item in items[:32]]
    attempts.clear()
    assert await files.collect(now=now) == 2
    assert attempts == [item.receipt for item in items[32:]]
    async with sessions() as db:
        rows = list(
            (await db.scalars(select(ManagedObject).order_by(ManagedObject.id))).all()
        )
        assert [row.state for row in rows] == ["deleting"] * 32 + ["deleted"] * 2
        assert [row.receipt_json for row in rows] == [
            item.receipt.to_dict() for item in items
        ]
        assert all(row.error_code == "storage.unavailable" for row in rows[:32])
    # A fresh sweep retries the exact retained failed receipts, with no new PUT.
    failing.clear()
    attempts.clear()
    assert await files.collect(now=now) == 32
    assert attempts == [item.receipt for item in items[:32]]
    attempts.clear()
    assert await files.collect(now=now) == 0
    assert attempts == []


@pytest.mark.asyncio
async def test_leased_referenced_missing_and_malformed_rows_do_not_block_progress(
    runtime, tmp_path, monkeypatch, caplog
):
    files, sessions, _, _ = runtime
    now = utc_now()
    items = await retired(runtime, tmp_path, 5, deadline=now)
    async with sessions() as db:
        # A stale retirement row must still honor its current liveness reference.
        db.add(
            ManagedObjectReference(
                owner_kind="content_publication",
                owner_id="live",
                role="source",
                object_id=items[1].object_id,
            )
        )
        (await db.get(ManagedObject, items[2].object_id)).receipt_json = {
            "broken": "private-value"
        }
        (await db.get(ManagedObject, items[3].object_id)).receipt_json = None
        await db.commit()
    attempts = []
    delete = files.storage.delete

    def controlled(receipt):
        attempts.append(receipt)
        return delete(receipt)

    monkeypatch.setattr(files.storage, "delete", controlled)
    async with files.lease(items[0].object_id):
        assert await files.collect(now=now, limit=2) == 0
        assert await files.collect(now=now, limit=2) == 0
        assert await files.collect(now=now, limit=2) == 1
        assert attempts == [items[4].receipt]
    async with sessions() as db:
        assert (await db.get(ManagedObject, items[2].object_id)).receipt_json == {
            "broken": "private-value"
        }
        assert (await db.get(ManagedObject, items[3].object_id)).receipt_json is None
        await files.detach(
            db,
            items[1].object_id,
            owner_kind="content_publication",
            owner_id="live",
            role="source",
            now=now,
        )
        for item in items[2:4]:
            (
                await db.get(ManagedObject, item.object_id)
            ).receipt_json = item.receipt.to_dict()
        await db.commit()
    assert await files.collect(now=now, limit=2) == 2
    assert await files.collect(now=now, limit=2) == 2
    assert "private-value" not in caplog.text
    for item in items:
        assert item.object_id not in caplog.text
        assert item.receipt.key not in caplog.text


@pytest.mark.asyncio
async def test_reattachment_after_page_selection_still_wins_before_delete(
    runtime, tmp_path, monkeypatch
):
    files, sessions, _, _ = runtime
    now = utc_now()
    first, second = await retired(runtime, tmp_path, 2, deadline=now)
    page = files._collection_page

    async def reattached(**kwargs):
        candidates = await page(**kwargs)
        async with sessions() as db:
            await files.attach(
                db,
                first.object_id,
                owner_kind="content_publication",
                owner_id="reattached",
                role="source",
            )
            await db.commit()
        return candidates

    monkeypatch.setattr(files, "_collection_page", reattached)
    assert await files.collect(now=now) == 1
    async with sessions() as db:
        assert (await db.get(ManagedObject, first.object_id)).state == "ready"
        assert (await db.get(ManagedObject, second.object_id)).state == "deleted"
    assert await files.read_range(first.object_id, start=0, end=4) == b"exact"


@pytest.mark.asyncio
async def test_sweep_cutoff_retries_old_failures_before_chasing_newly_due_rows(
    runtime, tmp_path, monkeypatch
):
    files, _, _, _ = runtime
    now = utc_now()
    first, second = await retired(runtime, tmp_path, 2, deadline=now)
    future = (
        await retired(runtime, tmp_path, 1, start=3, deadline=now + timedelta(hours=1))
    )[0]
    attempts = []
    delete = files.storage.delete

    def controlled(receipt):
        attempts.append(receipt)
        if receipt.key == first.receipt.key:
            raise StorageError("storage.unavailable")
        return delete(receipt)

    monkeypatch.setattr(files.storage, "delete", controlled)
    assert await files.collect(now=now, limit=1) == 0
    later = now + timedelta(hours=2)
    assert await files.collect(now=later, limit=1) == 1
    # Reaching the end of the frozen sweep wraps within this bounded call.
    assert await files.collect(now=later, limit=1) == 0
    assert attempts == [first.receipt, second.receipt, first.receipt]
    assert await files.collect(now=later, limit=1) == 1
    assert attempts[-1] == future.receipt


@pytest.mark.asyncio
async def test_database_failure_propagates_without_skipping_the_failed_candidate(
    runtime, tmp_path, monkeypatch
):
    files, sessions, _, _ = runtime
    now = utc_now()
    items = await retired(runtime, tmp_path, 3, deadline=now)
    locked = files_module._locked_object
    fail = True

    async def controlled(db, object_id):
        nonlocal fail
        if object_id == items[1].object_id and fail:
            fail = False
            raise OperationalError(
                "synthetic collection query", {}, RuntimeError("unavailable")
            )
        return await locked(db, object_id)

    monkeypatch.setattr(files_module, "_locked_object", controlled)
    with pytest.raises(OperationalError):
        await files.collect(now=now, limit=3)
    async with sessions() as db:
        assert (await db.get(ManagedObject, items[0].object_id)).state == "deleted"
        assert (await db.get(ManagedObject, items[1].object_id)).state == "retired"
    assert await files.collect(now=now, limit=3) == 2


@pytest.mark.asyncio
async def test_cancel_and_shutdown_drain_the_bounded_selected_batch_without_sql_leases(
    runtime, tmp_path, monkeypatch
):
    files, sessions, engine, _ = runtime
    now = utc_now()
    items = await retired(runtime, tmp_path, 3, deadline=now)
    entered, release = Event(), Event()
    attempts = []
    delete = files.storage.delete

    def controlled(receipt):
        attempts.append(receipt)
        if receipt.key == items[0].receipt.key:
            entered.set()
            assert release.wait(10)
        return delete(receipt)

    monkeypatch.setattr(files.storage, "delete", controlled)
    collecting = asyncio.create_task(files.collect(now=now, limit=2))
    close = None
    try:
        assert await asyncio.to_thread(entered.wait, 5)
        assert engine.pool.checkedout() == 0
        async with sessions() as db:
            assert await db.scalar(text("SELECT 1")) == 1
        collecting.cancel()
        await asyncio.sleep(0)
        collecting.cancel()
        await asyncio.sleep(0)
        assert not collecting.done()
        with pytest.raises(StorageError, match="storage.busy"):
            await files.collect(now=now)
        close = asyncio.create_task(files.aclose())
        await asyncio.sleep(0)
        assert not close.done()
        assert attempts == [items[0].receipt]
    finally:
        release.set()
        with pytest.raises(asyncio.CancelledError):
            await collecting
        if close is not None:
            await close
    assert attempts == [item.receipt for item in items[:2]]
    async with sessions() as db:
        assert (await db.get(ManagedObject, items[2].object_id)).state == "retired"
    with pytest.raises(StorageError, match="storage.closed"):
        await files.collect(now=now)


@pytest.mark.asyncio
@pytest.mark.parametrize("limit", [True, 1.5, "2", None, 0, 257])
async def test_collection_limit_is_a_strict_bounded_integer(runtime, limit):
    with pytest.raises(StorageError, match="storage.invalid_request"):
        await runtime[0].collect(limit=limit)
