import asyncio
from dataclasses import replace
from datetime import timedelta
from threading import Event

from botocore.exceptions import EndpointConnectionError
import pytest
import pytest_asyncio
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core.datetime_utils import utc_now
from app.db.pragmas import install_sqlite_pragmas
from app.models.core.managed_storage_orm import (
    ManagedObject,
    ManagedObjectPublication,
    ManagedObjectReference,
)
from app.services.core.managed_files import ManagedFiles
from app.services.core.managed_storage import (
    FilesystemObjectStore,
    ManagedStorage,
    ObjectReceipt,
    StorageError,
)
from tests.helpers.managed_storage import RestrictedB2, fake_s3
from app.services.core.storage_materialization import (
    DiskBudget,
    StorageMaterializations,
)

pytestmark = pytest.mark.integration


@pytest_asyncio.fixture(params=["local", "s3"], loop_scope="function")
async def runtime(request, tmp_path):
    url = f"sqlite+aiosqlite:///{(tmp_path / 'journal.db').as_posix()}"
    engine = create_async_engine(url, pool_size=1, max_overflow=0, pool_timeout=0.5)
    install_sqlite_pragmas(engine, database_url=url)
    async with engine.begin() as conn:
        for model in [ManagedObject, ManagedObjectPublication, ManagedObjectReference]:
            await conn.run_sync(model.__table__.create)
    factory = async_sessionmaker(engine, expire_on_commit=False, autoflush=False)
    if request.param == "b2":
        s3, provider = fake_s3(
            RestrictedB2(), endpoint_url="https://s3.us-west-004.backblazeb2.com"
        )
    else:
        s3, provider = fake_s3()
    files = ManagedFiles(
        factory,
        ManagedStorage(
            FilesystemObjectStore(tmp_path / "objects"),
            s3=s3,
            default="s3" if request.param == "b2" else request.param,
        ),
    )
    try:
        yield files, factory, engine, provider
    finally:
        await files.aclose()
        await engine.dispose()


async def attach(files, factory, published, operation, owner):
    async with factory() as db:
        await files.attach(
            db,
            published.object_id,
            owner_kind="content_publication",
            owner_id=owner,
            role="source",
        )
        await files.release_publication(db, operation)
        await db.commit()


async def detach(files, factory, object_id, owner, *, now=None):
    async with factory() as db:
        await files.detach(
            db,
            object_id,
            owner_kind="content_publication",
            owner_id=owner,
            role="source",
            now=now,
        )
        await db.commit()


@pytest.mark.asyncio
@pytest.mark.parametrize("other_intake", [False, True])
async def test_abandoned_pending_preparation_never_revives_but_preserves_other_intake(
    runtime, tmp_path, other_intake
):
    from app.services.core.managed_storage import fingerprint

    files, factory, _, _ = runtime
    source = tmp_path / "source"
    source.write_bytes(b"committed bytes, interrupted domain operation")
    identity = fingerprint(source)
    object_id, created, intent = await files._reserve(
        "abandoned", identity, "application/octet-stream"
    )
    assert created
    if other_intake:
        shared_id, shared_created, _ = await files._reserve(
            "independent", identity, "application/octet-stream"
        )
        assert shared_id == object_id and not shared_created
    # Simulate interruption after provider commit, before receipt persistence.
    await files.work.run(files.storage.publish, source, intent)
    async with factory() as db:
        await files.abandon_publication(db, "never-reserved")
        await files.abandon_publication(db, "abandoned")
        await files.abandon_publication(db, "abandoned")
        await db.commit()
    await files.reconcile(object_id)
    async with factory() as db:
        assert (await db.get(ManagedObjectPublication, "abandoned")).state == "failed"
        assert (await db.get(ManagedObject, object_id)).state == (
            "ready" if other_intake else "retired"
        )
        if other_intake:
            assert (
                await db.get(ManagedObjectPublication, "independent")
            ).state == "ready"
    with pytest.raises(StorageError, match="storage.publication_failed"):
        await files.publish(source, operation_key="abandoned")
    if other_intake:
        result = await files.publish(source, operation_key="independent")
        assert result.object_id == object_id


@pytest.mark.asyncio
async def test_publish_replay_global_reuse_retire_revive_and_exact_collection(
    runtime, tmp_path
):
    files, factory, _, provider = runtime
    source = tmp_path / "private-source"
    source.write_bytes(b"one shared byte sequence")
    a, b, replay = await asyncio.gather(
        files.publish(source, operation_key="upload-a/source"),
        files.publish(source, operation_key="upload-b/source"),
        files.publish(source, operation_key="upload-a/source"),
    )
    assert a.object_id == b.object_id == replay.object_id
    if files.storage.default == "s3":
        assert len([c for c in provider.calls if c[0] == "put"]) == 1
    async with factory() as db:
        assert await db.scalar(select(func.count()).select_from(ManagedObject)) == 1
        assert (
            await db.scalar(select(func.count()).select_from(ManagedObjectPublication))
            == 2
        )
    await attach(files, factory, a, "upload-a/source", "owner-a")
    await attach(files, factory, b, "upload-b/source", "owner-b")
    now = utc_now()
    await detach(files, factory, a.object_id, "owner-a", now=now)
    assert await files.collect(now=now + timedelta(days=31)) == 0
    assert await files.read_range(a.object_id, start=0, end=2) == b"one"
    await detach(files, factory, b.object_id, "owner-b", now=now)
    assert await files.collect(now=now + timedelta(days=29)) == 0
    async with factory() as db:
        await files.attach(
            db,
            a.object_id,
            owner_kind="content_publication",
            owner_id="owner-c",
            role="source",
        )
        await db.commit()
    assert await files.collect(now=now + timedelta(days=31)) == 0
    await detach(files, factory, a.object_id, "owner-c", now=now)
    assert await files.collect(now=now + timedelta(days=30)) == 1
    async with factory() as db:
        row = await db.get(ManagedObject, a.object_id)
        assert row.state == "deleted"
        assert row.receipt_json == a.receipt.to_dict()
        assert row.dedupe_key is None
    with pytest.raises(StorageError, match="storage.not_ready"):
        await files.read_range(a.object_id, start=0, end=2)
    replacement = await files.publish(source, operation_key="new-upload/source")
    assert replacement.object_id != a.object_id
    assert replacement.receipt.key != a.receipt.key
    with pytest.raises(StorageError, match="storage.publication_failed"):
        await files.publish(source, operation_key="upload-a/source")


@pytest.mark.asyncio
async def test_same_operation_cannot_change_bytes_or_content_type(runtime, tmp_path):
    files, _, _, _ = runtime
    source = tmp_path / "source"
    source.write_bytes(b"first")
    await files.publish(source, operation_key="one")
    with pytest.raises(StorageError, match="storage.operation_conflict"):
        await files.publish(source, operation_key="one", content_type="text/plain")
    source.write_bytes(b"different")
    with pytest.raises(StorageError, match="storage.operation_conflict"):
        await files.publish(source, operation_key="one")


@pytest.mark.asyncio
async def test_read_and_provider_wait_release_database_connection(
    runtime, tmp_path, monkeypatch
):
    files, factory, engine, _ = runtime
    source = tmp_path / "source"
    source.write_bytes(b"retained")
    entered, release = Event(), Event()
    original = files.storage.publish

    def blocked(*args):
        entered.set()
        assert release.wait(10)
        return original(*args)

    monkeypatch.setattr(files.storage, "publish", blocked)
    publishing = asyncio.create_task(files.publish(source, operation_key="pool-test"))
    try:
        assert await asyncio.to_thread(entered.wait, 5)
        assert engine.pool.checkedout() == 0
        async with factory() as db:
            assert await db.scalar(text("SELECT 1")) == 1
    finally:
        release.set()
    published = await publishing
    async with files.stream(published.object_id) as stream:
        assert engine.pool.checkedout() == 0
        async with factory() as db:
            assert await db.scalar(text("SELECT 1")) == 1
        assert await stream.read(3) == b"ret"
        assert await stream.read() == b"ained"
        assert await stream.read() == b""


@pytest.mark.asyncio
async def test_cancelled_put_records_receipt_before_releasing_source(
    runtime, tmp_path, monkeypatch
):
    files, factory, _, _ = runtime
    source = tmp_path / "source"
    source.write_bytes(b"retained")
    entered, release = Event(), Event()
    original = files.storage.publish

    def blocked(*args):
        entered.set()
        assert release.wait(5)
        return original(*args)

    monkeypatch.setattr(files.storage, "publish", blocked)
    task = asyncio.create_task(files.publish(source, operation_key="cancel-test"))
    assert await asyncio.to_thread(entered.wait, 5)
    task.cancel()
    await asyncio.sleep(0)
    task.cancel()
    await asyncio.sleep(0)
    assert not task.done()
    release.set()
    with pytest.raises(asyncio.CancelledError):
        await task
    async with factory() as db:
        row = (await db.scalars(select(ManagedObject))).one()
        assert row.state == "ready"
        assert row.receipt_json is not None
        assert (await db.get(ManagedObjectPublication, "cancel-test")).state == "ready"


@pytest.mark.asyncio
async def test_foreground_lease_blocks_collection_without_pinning_db(runtime, tmp_path):
    files, factory, engine, _ = runtime
    source = tmp_path / "source"
    source.write_bytes(b"retained")
    published = await files.publish(source, operation_key="lease-test")
    now = utc_now()
    async with factory() as db:
        await files.release_publication(db, "lease-test", now=now)
        await db.commit()
    async with files.stream(published.object_id) as stream:
        assert engine.pool.checkedout() == 0
        assert await files.collect(now=now + timedelta(days=31)) == 0
        assert await stream.read() == b"retained"
    assert await files.collect(now=now + timedelta(days=31)) == 1


@pytest.mark.asyncio
async def test_deletion_intent_blocks_reattach_and_survives_provider_failure(
    runtime, tmp_path, monkeypatch
):
    files, factory, _, _ = runtime
    source = tmp_path / "source"
    source.write_bytes(b"retained")
    published = await files.publish(source, operation_key="delete-test")
    now = utc_now()
    async with factory() as db:
        await files.release_publication(db, "delete-test", now=now)
        await db.commit()
    original = files.storage.delete
    monkeypatch.setattr(
        files.storage,
        "delete",
        lambda *_: (_ for _ in ()).throw(StorageError("storage.unavailable")),
    )
    assert await files.collect(now=now + timedelta(days=31)) == 0
    async with factory() as db:
        row = await db.get(ManagedObject, published.object_id)
        assert row.state == "deleting"
        assert row.receipt_json is not None
        with pytest.raises(StorageError, match="storage.not_ready"):
            await files.attach(
                db,
                published.object_id,
                owner_kind="content_publication",
                owner_id="late",
                role="source",
            )
    monkeypatch.setattr(files.storage, "delete", original)
    assert await files.collect(now=now + timedelta(days=31)) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "runtime,grace_days", [("local", 30), ("s3", 30), ("b2", 0)], indirect=["runtime"]
)
async def test_failed_upload_cannot_be_reactivated_by_orphan_reconciliation(
    runtime, tmp_path, monkeypatch, grace_days
):
    files, factory, _, _ = runtime
    source = tmp_path / "source"
    source.write_bytes(b"retained")
    original = files.storage.publish

    def ambiguous(*args):
        original(*args)
        raise StorageError("storage.unavailable")

    monkeypatch.setattr(files.storage, "publish", ambiguous)
    with pytest.raises(StorageError, match="storage.unavailable"):
        await files.publish(source, operation_key="failed")
    async with factory() as db:
        row = (await db.scalars(select(ManagedObject))).one()
        object_id = row.id
        assert row.state == "failed"
        assert row.receipt_json is None
    before = utc_now()
    await files.reconcile(object_id)
    async with factory() as db:
        row = await db.get(ManagedObject, object_id)
        assert row.state == "retired"
        assert row.receipt_json is not None
        assert before + timedelta(days=grace_days) <= row.retire_after
        assert row.retire_after <= utc_now() + timedelta(days=grace_days)
        receipt = ObjectReceipt.from_dict(row.receipt_json)
        assert (await db.get(ManagedObjectPublication, "failed")).state == "failed"
    with pytest.raises(StorageError, match="storage.publication_failed"):
        await files.publish(source, operation_key="failed")
    assert await files.collect(now=utc_now() + timedelta(days=grace_days)) == 1
    if grace_days == 0:
        assert (
            await files.work.run(files.storage.read_range, receipt, start=0, end=7)
            == b"retained"
        )


@pytest.mark.asyncio
@pytest.mark.parametrize("runtime", ["b2"], indirect=True)
async def test_b2_cleanup_waits_for_shared_owners_and_readers_then_hides(
    runtime, tmp_path
):
    files, factory, _, _ = runtime
    source = tmp_path / "source"
    source.write_bytes(b"protected B2 bytes")
    published = await files.publish(source, operation_key="b2-shared")
    await attach(files, factory, published, "b2-shared", "first")
    await attach(files, factory, published, "b2-shared", "second")
    now = utc_now()
    await detach(files, factory, published.object_id, "first", now=now)
    assert await files.collect(now=now + timedelta(days=31)) == 0
    await detach(files, factory, published.object_id, "second", now=now)
    async with factory() as db:
        assert (await db.get(ManagedObject, published.object_id)).retire_after == now
    # Receipt policy remains B2 even when new writes default to local storage.
    files.storage.default = "local"
    async with files.stream(published.object_id) as stream:
        assert await files.collect(now=now) == 0
        assert await stream.read() == b"protected B2 bytes"
    assert await files.collect(now=now) == 1
    async with factory() as db:
        row = await db.get(ManagedObject, published.object_id)
        assert row.state == "deleted"
        assert row.receipt_json == published.receipt.to_dict()
        assert row.dedupe_key is None
    with pytest.raises(StorageError, match="storage.not_ready"):
        await files.read_range(published.object_id, start=0, end=8)
    with pytest.raises(StorageError, match="storage.not_found"):
        await files.work.run(
            files.storage.verify, replace(published.receipt, version_id=None)
        )
    # Trusted recovery can still read the exact old receipt, not a new grant.
    assert (
        await files.work.run(
            files.storage.read_range, published.receipt, start=0, end=17
        )
        == b"protected B2 bytes"
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("runtime", ["b2"], indirect=True)
async def test_b2_cleanup_retries_an_ambiguous_hide_without_erasing_the_version(
    runtime, tmp_path
):
    files, factory, engine, provider = runtime
    source = tmp_path / "source"
    source.write_bytes(b"recoverable")
    published = await files.publish(source, operation_key="b2-hide-retry")
    now = utc_now()
    async with factory() as db:
        await files.release_publication(db, "b2-hide-retry", now=now)
        await db.commit()

    def lost_response():
        assert engine.pool.checkedout() == 0
        provider.latest.pop(published.receipt.key, None)
        raise EndpointConnectionError(endpoint_url="https://private.invalid")

    provider.before_delete = lost_response
    assert await files.collect(now=now) == 0
    async with factory() as db:
        row = await db.get(ManagedObject, published.object_id)
        assert row.state == "deleting"
        assert row.error_code == "storage.unavailable"
        assert row.receipt_json == published.receipt.to_dict()
        with pytest.raises(StorageError, match="storage.not_ready"):
            await files.attach(
                db,
                published.object_id,
                owner_kind="content_publication",
                owner_id="late",
                role="source",
            )
    provider.before_delete = None
    assert await files.collect(now=now) == 1
    assert (
        await files.work.run(
            files.storage.read_range, published.receipt, start=0, end=10
        )
        == b"recoverable"
    )


@pytest.mark.asyncio
async def test_bad_receipt_does_not_block_releasing_an_unused_preparation(
    runtime, tmp_path
):
    files, factory, _, _ = runtime
    source = tmp_path / "source"
    source.write_bytes(b"preserved")
    published = await files.publish(source, operation_key="bad-receipt-release")
    now = utc_now()
    async with factory() as db:
        row = await db.get(ManagedObject, published.object_id)
        row.receipt_json = {"broken": "private-value"}
        await files.release_publication(db, "bad-receipt-release", now=now)
        await db.commit()
        assert row.state == "retired"
        assert row.retire_after == now + timedelta(days=30)


@pytest.mark.asyncio
async def test_file_only_jobs_use_leases_and_cache_eviction_is_not_content_removal(
    runtime, tmp_path
):
    files, _, engine, _ = runtime
    budget = DiskBudget(tmp_path, total_bytes=1024, min_free_bytes=0)
    files.materializations = StorageMaterializations(
        tmp_path / "cache",
        budget,
        files.storage,
        files.work,
    )
    source = tmp_path / "source"
    source.write_bytes(b"immutable file-only input")
    published = await files.publish(source, operation_key="materialize-test")
    source.unlink()
    async with files.materialize(published.object_id) as path:
        assert engine.pool.checkedout() == 0
        assert path.read_bytes() == b"immutable file-only input"
        assert await files.materializations.evict_idle() == 0
    if files.storage.default == "s3":
        assert await files.materializations.evict_idle() == 1
        assert not path.exists()
    else:
        assert budget.used_bytes == 0  # No redundant copy of a managed local file.
    async with files.materialize(published.object_id) as again:
        assert again.read_bytes() == b"immutable file-only input"


@pytest.mark.asyncio
async def test_shared_read_cache_does_not_outlive_object_admission(runtime, tmp_path):
    files, factory, _, provider = runtime
    source = tmp_path / "source"
    source.write_bytes(b"one shared byte sequence")
    published = await files.publish(source, operation_key="cache-test")
    source.unlink()
    before = len([call for call in provider.calls if call[0] == "get"])
    for _ in range(2):
        async with files.cached_range(published.object_id, start=0, end=2) as payload:
            assert payload == b"one"
    if files.storage.default == "s3":
        assert len([call for call in provider.calls if call[0] == "get"]) == before + 1
    now = utc_now()
    async with factory() as db:
        await files.release_publication(db, "cache-test", now=now)
        await db.commit()
    assert await files.collect(now=now + timedelta(days=31)) == 1
    with pytest.raises(StorageError, match="storage.not_ready"):
        async with files.cached_range(published.object_id, start=0, end=2):
            pytest.fail("Deleted object was served from cache")


@pytest.mark.asyncio
async def test_borrowed_subranges_share_bytes_but_keep_current_object_leases(
    runtime, tmp_path, monkeypatch
):
    files, factory, engine, _ = runtime
    source = tmp_path / "packed"
    source.write_bytes(b"first--second--third")
    published = await files.publish(source, operation_key="borrow-test")
    source.unlink()
    now = utc_now()
    async with factory() as db:
        await files.release_publication(db, "borrow-test", now=now)
        await db.commit()
    calls = []
    original = files.storage.read_range

    def read(receipt, *, start, end):
        assert engine.pool.checkedout() == 0
        calls.append((start, end))
        return original(receipt, start=start, end=end)

    monkeypatch.setattr(files.storage, "read_range", read)
    async with files.borrow_range(
        published.object_id, start=0, end=4, batch_end=18
    ) as first:
        assert first.readonly and first == b"first"
        assert engine.pool.checkedout() == 0
        async with files.borrow_range(published.object_id, start=7, end=12) as second:
            assert second == b"second" and first.obj is second.obj
            assert calls == [(0, 18)]
            assert files._readers[published.object_id] == 2
            assert await files.collect(now=now + timedelta(days=31)) == 0
        with pytest.raises(ValueError, match="released memoryview"):
            _ = second.obj
        assert first == b"first"
    with pytest.raises(ValueError, match="released memoryview"):
        _ = first.obj
    # Cached immutable bytes never bypass fresh object state or live domain auth.
    assert await files.collect(now=now + timedelta(days=31)) == 1
    with pytest.raises(StorageError, match="storage.not_ready"):
        async with files.borrow_range(published.object_id, start=7, end=12):
            pytest.fail("Deleted object served from a retained compressed parent")
    assert calls == [(0, 18)]


@pytest.mark.asyncio
@pytest.mark.parametrize("batch_end", [-1, 2, 99, True, "9"])
async def test_unserviceable_batch_hint_keeps_exact_foreground_read(
    runtime, tmp_path, monkeypatch, batch_end
):
    files, _, _, _ = runtime
    source = tmp_path / "source"
    source.write_bytes(b"first-second")
    published = await files.publish(source, operation_key="invalid-batch")
    calls = []
    original = files.storage.read_range

    def read(receipt, *, start, end):
        calls.append((start, end))
        return original(receipt, start=start, end=end)

    monkeypatch.setattr(files.storage, "read_range", read)
    async with files.borrow_range(
        published.object_id, start=0, end=4, batch_end=batch_end
    ) as value:
        assert value == b"first"
    assert calls == [(0, 4)]


@pytest.mark.asyncio
async def test_borrowed_demand_bounds_and_ordinary_bytes_contract(
    runtime, tmp_path, monkeypatch
):
    files, _, _, _ = runtime
    source = tmp_path / "source"
    source.write_bytes(b"first-second")
    published = await files.publish(source, operation_key="exact-bounds")
    async with files.cached_range(published.object_id, start=0, end=4) as value:
        assert isinstance(value, bytes) and value == b"first"

    def forbidden(*args, **kwargs):
        pytest.fail("No provider read for an exact cached hit or invalid demand")

    monkeypatch.setattr(files.storage, "read_range", forbidden)
    async with files.borrow_range(
        published.object_id, start=0, end=4, batch_end=11
    ) as view:
        assert view == b"first" and view.obj is value
    for start, end in [(-1, 4), (0, 12), (5, 4), (False, 4), (0, "4")]:
        with pytest.raises(StorageError, match="storage.invalid_range"):
            async with files.borrow_range(published.object_id, start=start, end=end):
                pytest.fail("Invalid mandatory bounds escaped")
    assert not files._readers


@pytest.mark.asyncio
async def test_recovery_never_activates_a_receipt_with_different_intended_bytes(
    runtime, tmp_path
):
    files, factory, _, _ = runtime
    source = tmp_path / "source"
    source.write_bytes(b"actual uploaded bytes")
    published = await files.publish(source, operation_key="changed-input")
    async with factory() as db:
        row = await db.get(ManagedObject, published.object_id)
        row.state = "pending"
        row.sha256 = "0" * 64
        row.dedupe_key = "0" * 64
        row.intent_json = {**row.intent_json, "sha256": "0" * 64}
        (await db.get(ManagedObjectPublication, "changed-input")).state = "pending"
        await db.commit()
    with pytest.raises(StorageError, match="storage.integrity_failed"):
        await files.reconcile(published.object_id)
    async with factory() as db:
        row = await db.get(ManagedObject, published.object_id)
        assert row.state == "failed"
        assert row.receipt_json == published.receipt.to_dict()
        assert (
            await db.get(ManagedObjectPublication, "changed-input")
        ).state == "failed"


@pytest.mark.asyncio
async def test_crash_after_put_reconciles_only_the_recorded_key(runtime, tmp_path):
    files, factory, _, provider = runtime
    source = tmp_path / "source"
    source.write_bytes(b"retained")
    published = await files.publish(source, operation_key="interrupted")
    async with factory() as db:
        row = await db.get(ManagedObject, published.object_id)
        row.state = "pending"
        row.receipt_json = None
        (await db.get(ManagedObjectPublication, "interrupted")).state = "pending"
        await db.commit()
    before = [c for c in provider.calls if c[0] == "put"]
    await files.reconcile(published.object_id)
    replay = await files.publish(source, operation_key="interrupted")
    assert replay == published
    assert [c for c in provider.calls if c[0] == "put"] == before
