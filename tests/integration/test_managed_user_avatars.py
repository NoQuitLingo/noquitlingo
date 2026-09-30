# ruff: noqa: F811 -- shared parameterized SQL fixture
"""Avatar-domain ownership on real SQL and local/deterministic-S3 bytes.

These service tests are not client, HTTP-auth, or existing-avatar migration gates.
"""

import asyncio
from contextlib import asynccontextmanager
from datetime import timedelta
from io import BytesIO
from threading import Event
from uuid import uuid4

import pytest
import pytest_asyncio
from sqlalchemy import func, select

from app.models.auth.user_orm import User
from app.models.core.managed_storage_orm import (
    ManagedObject,
    ManagedObjectPublication,
    ManagedObjectReference,
)
from app.services.core.avatar_preparation import prepare_avatar
from app.services.core import managed_user_avatar as avatars
from app.services.core.managed_files import ManagedFiles
from app.services.core.managed_storage import (
    FilesystemObjectStore,
    ManagedStorage,
    StorageError,
    fingerprint,
)
from app.services.core.observability import ApplicationError
from app.services.core.storage_materialization import DiskBudget
from app.services.core.storage_workspace import StorageWorkspaces
from tests.helpers.managed_storage import fake_s3
from tests.integration.test_library_entries import library_database  # noqa: F401
from tests.test_avatar_preparation import image_bytes

pytestmark = pytest.mark.integration


@pytest_asyncio.fixture(params=["local", "s3"], loop_scope="function")
async def avatar_runtime(library_database, request, tmp_path, monkeypatch):
    engine, sessions = library_database
    async with engine.begin() as conn:
        for model in (
            ManagedObject,
            ManagedObjectPublication,
            ManagedObjectReference,
            User,
        ):
            await conn.run_sync(model.__table__.create)
    async with sessions() as db:
        db.add_all(
            [
                User(email="alice@example.test", hashed_password="unused"),
                User(email="bob@example.test", hashed_password="unused"),
            ]
        )
        await db.commit()
    s3, provider = fake_s3()
    files = ManagedFiles(
        sessions,
        ManagedStorage(
            FilesystemObjectStore(tmp_path / "objects"), s3=s3, default=request.param
        ),
    )
    scratch = tmp_path / "work"
    scratch.mkdir()
    files.workspaces = StorageWorkspaces(
        scratch / "preparation",
        DiskBudget(scratch, total_bytes=64 * 1024**2, min_free_bytes=0),
        files.work,
    )
    owner = avatars.ManagedUserAvatars(files, sessions)
    original_publish = files.storage.publish

    def checked_publish(*args, **kwargs):
        assert engine.pool.checkedout() == 0
        return original_publish(*args, **kwargs)

    monkeypatch.setattr(files.storage, "publish", checked_publish)
    try:
        yield owner, files, sessions, engine, provider
    finally:
        await owner.aclose()
        await files.aclose()


async def replace(owner, user_id=1, color="red"):
    return await owner.replace(
        user_id=user_id, source=BytesIO(image_bytes(color=color))
    )


def key(profile):
    return profile.avatar_url.rsplit("/", 1)[-1]


def assert_clean(files):
    assert files.workspaces.budget.used_bytes == 0
    assert not list(files.workspaces.root.iterdir())
    assert not files._readers and not files._publications


@pytest.mark.asyncio
async def test_native_normalization_private_links_dedup_replacement_and_retirement(
    avatar_runtime,
):
    owner, files, sessions, engine, _ = avatar_runtime
    a = await replace(owner)
    b = await replace(owner, 2)
    assert key(a) != key(b)
    read_a = await owner.resolve(user_id=1, avatar_key=key(a))
    read_b = await owner.resolve(user_id=2, avatar_key=key(b))
    assert read_a.object_id == read_b.object_id
    assert read_a.validator != read_b.validator
    with pytest.raises(ApplicationError) as caught:
        await owner.resolve(user_id=2, avatar_key=key(a))
    assert caught.value.status_code == 404
    a2 = await replace(owner, color="blue")
    with pytest.raises(ApplicationError) as caught:
        await owner.resolve(user_id=1, avatar_key=key(a))
    assert caught.value.status_code == 404
    async with sessions() as db:
        old = await db.get(ManagedObject, read_a.object_id)
        assert old.state == "ready" and old.retire_after is None  # Bob still owns it.
        assert (
            await db.scalar(select(func.count()).select_from(ManagedObjectReference))
            == 2
        )
    b2 = await replace(owner, 2, "blue")
    assert (await owner.resolve(user_id=1, avatar_key=key(a2))).object_id == (
        await owner.resolve(user_id=2, avatar_key=key(b2))
    ).object_id
    async with sessions() as db:
        old = await db.get(ManagedObject, read_a.object_id)
        assert old.state == "retired"
        deadline = old.retire_after
    assert await files.collect(now=deadline - timedelta(seconds=1)) == 0
    assert await files.collect(now=deadline) == 1
    assert_clean(files)
    assert engine.pool.checkedout() == 0


@pytest.mark.asyncio
async def test_canceled_preflight_drains_session_initialization_before_return(
    avatar_runtime,
):
    owner, files, sessions, engine, _ = avatar_runtime
    entered, release = asyncio.Event(), asyncio.Event()
    acquired = []

    @asynccontextmanager
    async def delayed_session():
        entered.set()
        await release.wait()
        async with sessions() as db:
            acquired.append(True)
            yield db

    owner._sessions = delayed_session
    task = asyncio.create_task(replace(owner))
    try:
        await asyncio.wait_for(entered.wait(), 5)
        task.cancel()
        await asyncio.sleep(0)
        task.cancel()
        await asyncio.sleep(0)
        assert not task.done() and owner._operations
        assert files.workspaces.budget.used_bytes == 0
    finally:
        release.set()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert acquired == [True] and not owner._operations
    assert engine.pool.checkedout() == 0
    assert_clean(files)


@pytest.mark.asyncio
async def test_native_job_admission_and_shutdown_keep_workspace_until_drain(
    avatar_runtime,
    monkeypatch,
):
    owner, files, _, _, _ = avatar_runtime
    entered, draining, release = asyncio.Event(), asyncio.Event(), asyncio.Event()
    active = stopped = 0

    async def blocked_native(*args, **kwargs):
        nonlocal active, stopped
        active += 1
        if active == 2:
            entered.set()
        try:
            await asyncio.Future()
        finally:
            stopped += 1
            if stopped == 2:
                draining.set()
            await release.wait()

    monkeypatch.setattr(avatars, "run_in_fresh_process", blocked_native)
    a, b = asyncio.create_task(replace(owner)), asyncio.create_task(replace(owner, 2))
    close = None
    try:
        await asyncio.wait_for(entered.wait(), 5)
        with pytest.raises(ApplicationError) as caught:
            await replace(owner)
        assert caught.value.status_code == 503 and caught.value.retryable
        close = asyncio.create_task(owner.aclose())
        await asyncio.wait_for(draining.wait(), 5)
        close.cancel()
        await asyncio.sleep(0)
        close.cancel()
        await asyncio.sleep(0)
        assert not close.done()
        assert files.workspaces.budget.used_bytes == 2 * avatars.AVATAR_WORKSPACE_BYTES
    finally:
        release.set()
        await asyncio.gather(a, b, *([close] if close else []), return_exceptions=True)
    await owner.aclose()
    with pytest.raises(ApplicationError):
        await replace(owner)
    assert_clean(files)


@pytest.mark.asyncio
async def test_failed_final_link_rolls_back_and_releases_only_candidate(
    avatar_runtime, monkeypatch
):
    owner, files, sessions, _, _ = avatar_runtime
    before = await replace(owner)
    old = await owner.resolve(user_id=1, avatar_key=key(before))
    attach = files.attach

    async def failed(*args, **kwargs):
        await attach(*args, **kwargs)
        raise StorageError("storage.publication_failed")

    monkeypatch.setattr(files, "attach", failed)
    with pytest.raises(ApplicationError) as caught:
        await replace(owner, color="blue")
    assert caught.value.status_code == 503
    assert (
        await owner.resolve(user_id=1, avatar_key=key(before))
    ).object_id == old.object_id
    async with sessions() as db:
        assert (await db.get(User, 1)).avatar_key == key(before)
        assert (
            await db.scalar(select(func.count()).select_from(ManagedObjectReference))
            == 1
        )
        assert not list(
            (
                await db.scalars(
                    select(ManagedObjectPublication).where(
                        ManagedObjectPublication.state.in_(("pending", "ready"))
                    )
                )
            ).all()
        )
        assert list(
            (
                await db.scalars(
                    select(ManagedObject.state).where(ManagedObject.id != old.object_id)
                )
            ).all()
        ) == ["retired"]
    assert_clean(files)


@pytest.mark.asyncio
async def test_cancel_during_put_drains_before_abandoning_and_never_replaces(
    avatar_runtime, monkeypatch
):
    owner, files, sessions, engine, _ = avatar_runtime
    before = await replace(owner)
    entered, release = Event(), Event()
    publish = files.storage.publish

    def blocked(*args, **kwargs):
        entered.set()
        assert release.wait(10), "test did not release provider"
        return publish(*args, **kwargs)

    monkeypatch.setattr(files.storage, "publish", blocked)
    task = asyncio.create_task(replace(owner, color="blue"))
    try:
        assert await asyncio.to_thread(entered.wait, 10)
        assert engine.pool.checkedout() == 0
        task.cancel()
        await asyncio.sleep(0)
        task.cancel()
        await asyncio.sleep(0)
        assert not task.done()
        assert files.workspaces.budget.used_bytes > 0
    finally:
        release.set()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert (await owner.resolve(user_id=1, avatar_key=key(before))).object_id
    async with sessions() as db:
        assert (await db.get(User, 1)).avatar_key == key(before)
        assert not list(
            (
                await db.scalars(
                    select(ManagedObjectPublication).where(
                        ManagedObjectPublication.state.in_(("pending", "ready"))
                    )
                )
            ).all()
        )
    assert_clean(files)


@pytest.mark.asyncio
async def test_repeated_cancel_at_commit_drains_atomic_link_and_reference(
    avatar_runtime, monkeypatch
):
    owner, files, sessions, _, _ = avatar_runtime
    entered, release = asyncio.Event(), asyncio.Event()
    activate = owner._activate

    async def blocked(*args):
        entered.set()
        await release.wait()
        return await activate(*args)

    monkeypatch.setattr(owner, "_activate", blocked)
    task = asyncio.create_task(replace(owner))
    try:
        await asyncio.wait_for(entered.wait(), 10)
        task.cancel()
        await asyncio.sleep(0)
        task.cancel()
        await asyncio.sleep(0)
        assert not task.done()
        assert files.workspaces.budget.used_bytes > 0
    finally:
        release.set()
    with pytest.raises(asyncio.CancelledError):
        await task
    async with sessions() as db:
        user = await db.get(User, 1)
        avatar_key = user.avatar_key
        assert user.avatar_object_id is not None
        reference = await db.get(ManagedObjectReference, ("user_avatar", "1", "avatar"))
        assert reference.object_id == user.avatar_object_id
    await owner.resolve(user_id=1, avatar_key=avatar_key)
    assert_clean(files)


@pytest.mark.asyncio
async def test_account_deactivated_during_provider_work_cannot_activate(
    avatar_runtime, monkeypatch
):
    owner, files, sessions, _, _ = avatar_runtime
    before = await replace(owner)
    publish = files.publish

    async def deactivate(*args, **kwargs):
        result = await publish(*args, **kwargs)
        async with sessions() as db:
            user = await db.get(User, 1)
            user.is_active = False
            await db.commit()
        return result

    monkeypatch.setattr(files, "publish", deactivate)
    with pytest.raises(ApplicationError) as caught:
        await replace(owner, color="blue")
    assert caught.value.status_code == 404
    async with sessions() as db:
        assert (await db.get(User, 1)).avatar_key == key(before)
    with pytest.raises(ApplicationError) as caught:
        await owner.resolve(user_id=1, avatar_key=key(before))
    assert caught.value.status_code == 404
    assert_clean(files)


@pytest.mark.asyncio
async def test_same_account_concurrent_replacements_keep_one_exact_reference(
    avatar_runtime,
    monkeypatch,
):
    owner, files, sessions, _, _ = avatar_runtime
    # The fixture's *global* pool-empty assertion is valid only with one writer.
    # Here another legitimate command can hold SQL while this one publishes.
    monkeypatch.setattr(
        files.storage, "publish", ManagedStorage.publish.__get__(files.storage)
    )
    responses = await asyncio.gather(replace(owner), replace(owner, color="blue"))
    async with sessions() as db:
        user = await db.get(User, 1)
        assert user.avatar_key in {key(response) for response in responses}
        current = user.avatar_key
        reference = await db.get(ManagedObjectReference, ("user_avatar", "1", "avatar"))
        assert reference.object_id == user.avatar_object_id
        assert (
            await db.scalar(select(func.count()).select_from(ManagedObjectReference))
            == 1
        )
    await owner.resolve(user_id=1, avatar_key=current)
    assert_clean(files)


@pytest.mark.asyncio
async def test_known_legacy_or_broken_link_never_falls_back_to_files(avatar_runtime):
    owner, files, sessions, _, _ = avatar_runtime
    legacy_key = str(uuid4())
    async with sessions() as db:
        user = await db.get(User, 1)
        user.avatar_key = legacy_key
        await db.commit()
    with pytest.raises(ApplicationError) as caught:
        await owner.resolve(user_id=1, avatar_key=legacy_key)
    assert caught.value.status_code == 409
    with pytest.raises(ApplicationError) as caught:
        await owner.resolve(user_id=2, avatar_key=legacy_key)
    assert caught.value.status_code == 404
    current = await replace(owner)
    async with sessions() as db:
        user = await db.get(User, 1)
        await files.detach(
            db,
            user.avatar_object_id,
            owner_kind="user_avatar",
            owner_id="1",
            role="avatar",
        )
        await db.commit()
    with pytest.raises(ApplicationError) as caught:
        await owner.resolve(user_id=1, avatar_key=key(current))
    assert caught.value.status_code == 409
    assert_clean(files)


@pytest.mark.asyncio
async def test_startup_abandons_only_request_operations_before_journal_recovery(
    avatar_runtime, tmp_path
):
    owner, files, sessions, _, _ = avatar_runtime
    source = tmp_path / "input"
    source.write_bytes(image_bytes())
    normalized = tmp_path / "normalized.webp"
    prepare_avatar(source, normalized)
    operation = "user-avatar:" + uuid4().hex
    object_id, created, intent = await files._reserve(
        operation, fingerprint(normalized), "image/webp"
    )
    assert created
    # Interrupted after actual byte PUT, before SQL receipt/typed-link activation.
    await files.work.run(files.storage.publish, normalized, intent)
    preserved_key = "user-avatar:unknown-owner"
    await files._reserve(preserved_key, fingerprint(normalized), "image/webp")
    assert await owner.recover() == 1
    assert await owner.recover() == 0
    await files.reconcile(object_id)
    async with sessions() as db:
        assert (await db.get(ManagedObjectPublication, operation)).state == "failed"
        assert (await db.get(ManagedObjectPublication, preserved_key)).state == "ready"
        assert (await db.get(User, 1)).avatar_key is None
        assert (await db.get(ManagedObject, object_id)).state == "ready"
    with pytest.raises(StorageError):
        await files.publish(
            normalized, operation_key=operation, content_type="image/webp"
        )
    assert_clean(files)
