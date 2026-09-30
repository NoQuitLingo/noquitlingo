# ruff: noqa: F811 -- shared parameterized SQL fixture
"""Synthetic avatar relocation on SQLite/optional PostgreSQL x local/fake S3.

No operator data, provider credentials, or live migration command is used.
"""

import asyncio
from datetime import datetime, timezone
import hashlib
from io import BytesIO
import json
import logging
from threading import Event
from uuid import UUID, uuid4

from PIL import Image
import pytest
import pytest_asyncio
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.db.pragmas import install_sqlite_pragmas
from app.models.auth.user_orm import User
from app.models.core.managed_storage_orm import (
    ManagedObject,
    ManagedObjectPublication,
    ManagedObjectReference,
)
from app.services.core.avatar_migration import AvatarMigrationError, UserAvatarMigration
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
from scripts import migrate_user_avatars as command
from tests.helpers.managed_storage import fake_s3
from tests.integration.test_library_entries import library_database  # noqa: F401

pytestmark = pytest.mark.integration


def webp(*, color="teal", size=(512, 512)):
    output = BytesIO()
    with Image.new("RGB", size, color=color) as image:
        # Deliberately unlike NEW-input normalization's encoding parameters.
        image.save(output, format="WEBP", lossless=True, method=2)
    return output.getvalue()


@pytest_asyncio.fixture(params=["local", "s3"], loop_scope="function")
async def migration_runtime(library_database, request, tmp_path, monkeypatch):
    engine, sessions = library_database
    own_engine = engine.dialect.name == "sqlite"
    if own_engine:
        engine = create_async_engine(engine.url, pool_size=1, max_overflow=0)
        install_sqlite_pragmas(engine, database_url=str(engine.url))
        sessions = async_sessionmaker(engine, expire_on_commit=False, autoflush=False)
    async with engine.begin() as connection:
        for model in (
            ManagedObject,
            ManagedObjectPublication,
            ManagedObjectReference,
            User,
        ):
            await connection.run_sync(model.__table__.create)
    root = tmp_path / "legacy"
    root.mkdir()
    payload = webp()
    stamp = datetime(2020, 3, 4, 5, 6, 7, 123456, tzinfo=timezone.utc)
    async with sessions() as db:
        for user_id in (1, 2):
            key = str(uuid4())
            (root / f"{key}.webp").write_bytes(payload)
            db.add(
                User(
                    id=user_id,
                    email=f"avatar-{user_id}@example.test",
                    username=f"avatar-{user_id}",
                    hashed_password="retained-hash",
                    avatar_key=key,
                    is_active=user_id == 1,
                    is_verified=True,
                    role="admin" if user_id == 1 else "user",
                    token_version=7,
                    failed_login_attempts=2,
                    locked_until=stamp,
                    created_at=stamp,
                    updated_at=stamp,
                    last_login_at=stamp,
                    deleted_at=stamp if user_id == 2 else None,
                )
            )
        db.add(User(id=3, email="no-avatar@example.test", hashed_password="retained"))
        await db.commit()
    s3, provider = fake_s3()
    files = ManagedFiles(
        sessions,
        ManagedStorage(
            FilesystemObjectStore(tmp_path / "objects"), s3=s3, default=request.param
        ),
    )
    scratch = tmp_path / "scratch"
    scratch.mkdir()
    files.workspaces = StorageWorkspaces(
        scratch / "preparations",
        DiskBudget(scratch, total_bytes=64 * 1024**2, min_free_bytes=0),
        files.work,
    )
    migration = UserAvatarMigration(files, sessions, root, page_size=1)
    puts = []
    publish = files.storage.publish

    def counted(*args, **kwargs):
        assert engine.pool.checkedout() == 0
        puts.append(1)
        return publish(*args, **kwargs)

    monkeypatch.setattr(files.storage, "publish", counted)
    try:
        yield migration, files, sessions, engine, provider, puts, payload
    finally:
        await migration.avatars.aclose()
        await files.aclose()
        if own_engine:
            await engine.dispose()


async def accounts(sessions):
    async with sessions() as db:
        users = (await db.scalars(select(User).order_by(User.id))).all()
        return [
            {
                column.name: getattr(user, column.name)
                for column in User.__table__.columns
                if column.name != "avatar_object_id"
            }
            for user in users
        ]


async def assert_unlinked(sessions):
    async with sessions() as db:
        assert (
            await db.scalar(select(func.count()).select_from(ManagedObjectReference))
            == 0
        )
        assert (
            await db.scalar(
                select(func.count())
                .select_from(User)
                .where(User.avatar_object_id.is_not(None))
            )
            == 0
        )


async def assert_no_holds(files, sessions):
    async with sessions() as db:
        assert (
            await db.scalar(
                select(func.count())
                .select_from(ManagedObjectPublication)
                .where(ManagedObjectPublication.state.in_(("pending", "ready")))
            )
            == 0
        )
    assert files.workspaces.budget.used_bytes == 0
    assert not list(files.workspaces.root.iterdir())


async def apply_reviewed(migration, preview=None):
    preview = preview or await migration.run()
    return await migration.run(
        apply=True, expected_fingerprint=preview.fingerprint, acknowledge_offline=True
    )


async def single_avatar(sessions):
    async with sessions() as db:
        user = await db.get(User, 2)
        user.avatar_key = None
        await db.commit()


@pytest.mark.asyncio
async def test_exact_bytes_account_history_inactive_identity_and_replay(
    migration_runtime,
):
    migration, files, sessions, _, provider, puts, payload = migration_runtime
    before = await accounts(sessions)
    preview = await migration.run()
    assert (
        preview.counts.candidates
        == preview.counts.verified
        == preview.counts.remaining
        == 2
    )
    assert not preview.complete and not preview.counts.blocked
    migration.page_size = 128
    assert (await migration.run()).fingerprint == preview.fingerprint
    assert not puts and not provider.calls
    await assert_unlinked(sessions)
    async with sessions() as db:
        assert (
            await db.scalar(select(func.count()).select_from(ManagedObjectPublication))
            == 0
        )
        assert await db.scalar(select(func.count()).select_from(ManagedObject)) == 0
    result = await apply_reviewed(migration, preview)
    assert (
        result.complete and result.counts.migrated == 2 and result.counts.remaining == 0
    )
    assert await accounts(sessions) == before
    assert len(puts) == 1  # deduplication does not merge private account identity
    digest = hashlib.sha256(payload).hexdigest()
    async with sessions() as db:
        ids = (
            await db.scalars(select(User.avatar_object_id).where(User.id.in_((1, 2))))
        ).all()
        assert ids[0] == ids[1] and ids[0]
        obj = await db.get(ManagedObject, ids[0])
        assert (obj.sha256, obj.size_bytes) == (digest, len(payload))
        refs = (await db.scalars(select(ManagedObjectReference))).all()
        assert {(ref.owner_kind, ref.owner_id, ref.role) for ref in refs} == {
            ("user_avatar", "1", "avatar"),
            ("user_avatar", "2", "avatar"),
        }
        operations = (
            await db.scalars(select(ManagedObjectPublication.operation_key))
        ).all()
    assert await files.read_range(ids[0], start=0, end=len(payload) - 1) == payload
    for user in before[:2]:
        key = user["avatar_key"]
        assert (migration.root / f"{key}.webp").read_bytes() == payload
        operation = f"user-avatar-migration:{user['id']}:{UUID(key).hex}:{digest}"
        assert operation in operations and len(operation) < 200
    with pytest.raises(ApplicationError) as caught:
        await migration.avatars.resolve(user_id=2, avatar_key=before[1]["avatar_key"])
    assert caught.value.status_code == 404
    again = await apply_reviewed(migration)
    assert again.complete and again.counts.candidates == again.counts.migrated == 0
    assert len(puts) == 1
    text = json.dumps(result.to_dict())
    assert len(text) < 512
    assert all(
        value not in text
        for value in (
            str(migration.root),
            before[0]["avatar_key"],
            "example.test",
            "receipt",
            "location",
        )
    )
    await assert_no_holds(files, sessions)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "damage",
    [
        "missing",
        "corrupt",
        "truncated",
        "oversized",
        "wrong_size",
        "animated",
        "unsafe_key",
        "symlink",
    ],
)
async def test_bad_sources_block_all_publication_and_never_claim_complete(
    migration_runtime, damage
):
    migration, files, sessions, _, provider, puts, payload = migration_runtime
    before = await accounts(sessions)
    path = migration.root / f"{before[1]['avatar_key']}.webp"
    if damage == "missing":
        path.unlink()
    elif damage == "corrupt":
        path.write_bytes(b"not-webp")
    elif damage == "truncated":
        path.write_bytes(payload[:-2])
    elif damage == "oversized":
        path.write_bytes(b"x" * (2 * 1024**2 + 1))
    elif damage == "wrong_size":
        path.write_bytes(webp(size=(256, 512)))
    elif damage == "animated":
        with (
            Image.new("RGB", (512, 512), "red") as first,
            Image.new("RGB", (512, 512), "blue") as second,
        ):
            first.save(
                path, format="WEBP", save_all=True, append_images=[second], duration=100
            )
    elif damage == "unsafe_key":
        async with sessions() as db:
            user = await db.get(User, 2)
            user.avatar_key = "../outside"
            await db.commit()
        before = await accounts(sessions)
    else:
        path.unlink()
        target = migration.root.parent / "outside.webp"
        target.write_bytes(payload)
        try:
            path.symlink_to(target)
        except OSError:
            pytest.skip("Host does not permit synthetic symlink creation")
    preview = await migration.run()
    assert preview.counts.candidates == 2 and preview.counts.verified == 1
    category = (
        "missing"
        if damage == "missing"
        else "unsafe"
        if damage in {"unsafe_key", "symlink"}
        else "invalid"
    )
    assert getattr(preview.counts, category) == 1
    assert preview.counts.blocked and not preview.complete
    result = await apply_reviewed(migration, preview)
    assert result.counts.blocked and not result.complete and result.counts.migrated == 0
    assert not puts and not provider.calls
    assert await accounts(sessions) == before
    await assert_unlinked(sessions)
    await assert_no_holds(files, sessions)


@pytest.mark.asyncio
async def test_root_symlink_is_not_an_approved_legacy_directory(migration_runtime):
    migration, files, sessions, _, provider, puts, _ = migration_runtime
    alias = migration.root.parent / "root-alias"
    try:
        alias.symlink_to(migration.root, target_is_directory=True)
    except OSError:
        pytest.skip("Host does not permit synthetic symlink creation")
    owner = UserAvatarMigration(files, sessions, alias)
    preview = await owner.run()
    assert preview.counts.unsafe == 2 and preview.counts.verified == 0
    assert not (await apply_reviewed(owner, preview)).complete
    assert not puts and not provider.calls
    await assert_unlinked(sessions)
    await assert_no_holds(files, sessions)


@pytest.mark.asyncio
async def test_inventory_capacity_fails_closed_without_unbounded_manifest(
    migration_runtime, monkeypatch
):
    from app.services.core import avatar_migration

    migration, files, sessions, _, provider, puts, _ = migration_runtime
    monkeypatch.setattr(avatar_migration, "_INVENTORY_BYTES", 1)
    with pytest.raises(AvatarMigrationError, match="inventory_too_large"):
        await migration.run()
    assert not puts and not provider.calls
    await assert_unlinked(sessions)
    await assert_no_holds(files, sessions)


@pytest.mark.asyncio
async def test_apply_requires_offline_ack_and_exact_fresh_fingerprint(
    migration_runtime,
):
    migration, _, sessions, _, provider, puts, _ = migration_runtime
    preview = await migration.run()
    with pytest.raises(AvatarMigrationError, match="approval_required"):
        await migration.run(apply=True, expected_fingerprint=preview.fingerprint)
    with pytest.raises(AvatarMigrationError, match="approval_required"):
        await migration.run(apply=True, acknowledge_offline=True)
    before = await accounts(sessions)
    (migration.root / f"{before[0]['avatar_key']}.webp").write_bytes(webp(color="blue"))
    with pytest.raises(AvatarMigrationError, match="inventory_changed"):
        await apply_reviewed(migration, preview)
    assert not puts and not provider.calls
    await assert_unlinked(sessions)


@pytest.mark.asyncio
async def test_account_key_changed_during_io_preserves_new_avatar(
    migration_runtime, monkeypatch
):
    migration, files, sessions, _, _, _, payload = migration_runtime
    preview = await migration.run()
    before = await accounts(sessions)
    publish = files.publish
    new_key = None

    async def change(*args, **kwargs):
        nonlocal new_key
        published = await publish(*args, **kwargs)
        monkeypatch.setattr(files, "publish", publish)
        response = await migration.avatars.replace(
            user_id=1, source=BytesIO(webp(color="blue"))
        )
        new_key = response.avatar_url.rsplit("/", 1)[-1]
        return published

    monkeypatch.setattr(files, "publish", change)
    result = await apply_reviewed(migration, preview)
    assert result.counts.failed == 1 and result.counts.migrated == 1
    assert not result.complete  # even though no key-only links remain
    assert new_key != before[0]["avatar_key"]
    admitted = await migration.avatars.resolve(user_id=1, avatar_key=new_key)
    async with sessions() as db:
        assert (await db.get(User, 1)).avatar_object_id == admitted.object_id
    assert (migration.root / f"{before[0]['avatar_key']}.webp").read_bytes() == payload
    await assert_no_holds(files, sessions)


@pytest.mark.asyncio
async def test_source_changed_after_review_is_not_published(
    migration_runtime, monkeypatch
):
    migration, files, sessions, _, _, puts, _ = migration_runtime
    await single_avatar(sessions)
    preview = await migration.run()
    relocate = migration._relocate

    async def change(user_id, key, identity):
        (migration.root / f"{key}.webp").write_bytes(webp(color="blue"))
        return await relocate(user_id, key, identity)

    monkeypatch.setattr(migration, "_relocate", change)
    result = await apply_reviewed(migration, preview)
    assert result.counts.failed == 1 and not result.complete and not puts
    await assert_unlinked(sessions)
    await assert_no_holds(files, sessions)


@pytest.mark.asyncio
async def test_activation_rollback_retains_sources_and_reuses_released_operations(
    migration_runtime, monkeypatch
):
    migration, files, sessions, _, _, puts, payload = migration_runtime
    preview = await migration.run()
    before = await accounts(sessions)
    attach = files.attach

    async def fail(*args, **kwargs):
        await attach(*args, **kwargs)
        raise StorageError("storage.publication_failed")

    monkeypatch.setattr(files, "attach", fail)
    result = await apply_reviewed(migration, preview)
    assert result.counts.failed == 2 and not result.complete
    assert await accounts(sessions) == before
    await assert_unlinked(sessions)
    await assert_no_holds(files, sessions)
    monkeypatch.setattr(files, "attach", attach)
    assert (await apply_reviewed(migration, preview)).complete
    assert len(puts) == 1
    for user in before[:2]:
        assert (migration.root / f"{user['avatar_key']}.webp").read_bytes() == payload
    await assert_no_holds(files, sessions)


@pytest.mark.asyncio
async def test_interrupted_put_receipt_is_resumed_without_another_put(
    migration_runtime,
):
    migration, files, sessions, _, _, puts, _ = migration_runtime
    await single_avatar(sessions)
    preview = await migration.run()
    user = (await accounts(sessions))[0]
    path = migration.root / f"{user['avatar_key']}.webp"
    identity = fingerprint(path)
    operation = (
        f"user-avatar-migration:1:{UUID(user['avatar_key']).hex}:{identity.sha256}"
    )
    object_id, created, intent = await files._reserve(operation, identity, "image/webp")
    assert created
    await files.work.run(files.storage.publish, path, intent)
    assert await migration.avatars.recover() == 0  # not a request-operation sweep key
    restarted = UserAvatarMigration(files, sessions, migration.root)
    assert (await apply_reviewed(restarted, preview)).complete
    assert len(puts) == 1
    async with sessions() as db:
        assert (await db.get(User, 1)).avatar_object_id == object_id
    await assert_no_holds(files, sessions)


@pytest.mark.asyncio
async def test_terminal_ambiguous_put_is_cleanup_only_never_retried(
    migration_runtime, monkeypatch
):
    migration, files, sessions, _, _, puts, payload = migration_runtime
    await single_avatar(sessions)
    preview = await migration.run()
    before = await accounts(sessions)
    publish = files.storage.publish

    def ambiguous(*args, **kwargs):
        publish(*args, **kwargs)
        raise StorageError("storage.upload_failed")

    monkeypatch.setattr(files.storage, "publish", ambiguous)
    assert not (await apply_reviewed(migration, preview)).complete
    monkeypatch.setattr(files.storage, "publish", publish)
    result = await apply_reviewed(migration, preview)
    assert not result.complete and result.counts.failed == 1 and len(puts) == 1
    async with sessions() as db:
        assert (await db.scalar(select(ManagedObjectPublication))).state == "failed"
        assert (await db.scalar(select(ManagedObject))).state == "retired"
    assert await accounts(sessions) == before
    assert (migration.root / f"{before[0]['avatar_key']}.webp").read_bytes() == payload
    await assert_unlinked(sessions)
    await assert_no_holds(files, sessions)


@pytest.mark.asyncio
async def test_explicit_attempt_recovers_failed_default_without_reviving_journal(
    migration_runtime, monkeypatch
):
    migration, files, sessions, _, _, puts, payload = migration_runtime
    await single_avatar(sessions)
    before = await accounts(sessions)
    preview = await migration.run()
    publish = files.storage.publish

    def ambiguous(*args, **kwargs):
        publish(*args, **kwargs)
        raise StorageError("storage.upload_failed")

    monkeypatch.setattr(files.storage, "publish", ambiguous)
    assert not (await apply_reviewed(migration, preview)).complete
    monkeypatch.setattr(files.storage, "publish", publish)
    async with sessions() as db:
        failed = await db.scalar(select(ManagedObjectPublication))
        original = {
            column.name: getattr(failed, column.name)
            for column in ManagedObjectPublication.__table__.columns
        }
    assert original["state"] == "failed" and len(puts) == 1

    attempt_id = str(uuid4())
    recovery = UserAvatarMigration(
        files, sessions, migration.root, attempt_id=attempt_id
    )
    approved = await recovery.run()
    assert approved.fingerprint != preview.fingerprint and len(puts) == 1
    with pytest.raises(AvatarMigrationError, match="inventory_changed"):
        await apply_reviewed(recovery, preview)
    assert len(puts) == 1
    result = await apply_reviewed(recovery, approved)
    assert result.complete and result.counts.migrated == 1 and len(puts) == 2
    assert await accounts(sessions) == before
    operation = original["operation_key"] + ":" + UUID(attempt_id).hex
    assert len(operation) < 200
    async with sessions() as db:
        old = await db.get(ManagedObjectPublication, original["operation_key"])
        assert {
            column.name: getattr(old, column.name)
            for column in ManagedObjectPublication.__table__.columns
        } == original
        new = await db.get(ManagedObjectPublication, operation)
        assert new.state == "released" and new.object_id != original["object_id"]
        object_id = (await db.get(User, 1)).avatar_object_id
        assert object_id == new.object_id
        assert (
            await db.scalar(select(func.count()).select_from(ManagedObjectPublication))
            == 2
        )
    assert await files.read_range(object_id, start=0, end=len(payload) - 1) == payload
    assert (migration.root / f"{before[0]['avatar_key']}.webp").read_bytes() == payload

    # The same explicit attempt, reconstructed after success, excludes linked
    # accounts. A fresh review of remaining inventory is an idempotent no-op.
    replay = UserAvatarMigration(files, sessions, migration.root, attempt_id=attempt_id)
    again = await apply_reviewed(replay)
    assert again.complete and again.counts.candidates == again.counts.migrated == 0
    assert len(puts) == 2
    await assert_no_holds(files, sessions)


@pytest.mark.asyncio
async def test_same_failed_explicit_attempt_never_repeats_put(
    migration_runtime, monkeypatch
):
    migration, files, sessions, _, _, puts, _ = migration_runtime
    await single_avatar(sessions)
    attempt_id = str(uuid4())
    owner = UserAvatarMigration(files, sessions, migration.root, attempt_id=attempt_id)
    preview = await owner.run()
    publish = files.storage.publish

    def ambiguous(*args, **kwargs):
        publish(*args, **kwargs)
        raise StorageError("storage.upload_failed")

    monkeypatch.setattr(files.storage, "publish", ambiguous)
    assert not (await apply_reviewed(owner, preview)).complete
    monkeypatch.setattr(files.storage, "publish", publish)
    replay = UserAvatarMigration(files, sessions, migration.root, attempt_id=attempt_id)
    fresh_review = await replay.run()
    assert fresh_review.fingerprint == preview.fingerprint
    result = await apply_reviewed(replay, fresh_review)
    assert not result.complete and result.counts.failed == 1 and len(puts) == 1
    async with sessions() as db:
        journals = (await db.scalars(select(ManagedObjectPublication))).all()
        assert len(journals) == 1 and journals[0].state == "failed"
        assert journals[0].operation_key.endswith(":" + UUID(attempt_id).hex)
        assert (await db.scalar(select(ManagedObject))).state == "retired"
    await assert_unlinked(sessions)
    await assert_no_holds(files, sessions)


@pytest.mark.asyncio
async def test_attempt_changes_reject_prior_approval_before_any_publication(
    migration_runtime,
):
    migration, files, sessions, _, provider, puts, _ = migration_runtime
    await single_avatar(sessions)
    first = UserAvatarMigration(
        files, sessions, migration.root, attempt_id=str(uuid4())
    )
    second = UserAvatarMigration(
        files, sessions, migration.root, attempt_id=str(uuid4())
    )
    default_review, first_review, second_review = (
        await migration.run(),
        await first.run(),
        await second.run(),
    )
    assert (
        len(
            {
                default_review.fingerprint,
                first_review.fingerprint,
                second_review.fingerprint,
            }
        )
        == 3
    )
    for owner, previous in (
        (second, default_review),
        (second, first_review),
        (migration, first_review),
    ):
        with pytest.raises(AvatarMigrationError, match="inventory_changed"):
            await apply_reviewed(owner, previous)
    with pytest.raises(AvatarMigrationError, match="approval_required"):
        await second.run(apply=True, expected_fingerprint=second_review.fingerprint)
    assert not puts and not provider.calls
    async with sessions() as db:
        assert (
            await db.scalar(select(func.count()).select_from(ManagedObjectPublication))
            == 0
        )
        assert await db.scalar(select(func.count()).select_from(ManagedObject)) == 0
    await assert_unlinked(sessions)
    await assert_no_holds(files, sessions)


@pytest.mark.asyncio
async def test_repeated_cancel_drains_put_releases_hold_and_keeps_pool_free(
    migration_runtime, monkeypatch
):
    migration, files, sessions, engine, _, puts, payload = migration_runtime
    await single_avatar(sessions)
    preview = await migration.run()
    before = await accounts(sessions)
    entered, release = Event(), Event()
    publish = files.storage.publish

    def block(*args, **kwargs):
        entered.set()
        assert release.wait(20), "test did not release synthetic provider"
        return publish(*args, **kwargs)

    monkeypatch.setattr(files.storage, "publish", block)
    task = asyncio.create_task(apply_reviewed(migration, preview))
    try:
        assert await asyncio.to_thread(entered.wait, 20)
        assert engine.pool.checkedout() == 0
        # SQLite uses the production pool_size=1 / max_overflow=0 boundary.
        assert await asyncio.wait_for(accounts(sessions), 2) == before
        task.cancel()
        await asyncio.sleep(0)
        task.cancel()
        await asyncio.sleep(0)
        assert not task.done() and files.workspaces.budget.used_bytes > 0
    finally:
        release.set()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert await accounts(sessions) == before
    assert (migration.root / f"{before[0]['avatar_key']}.webp").read_bytes() == payload
    await assert_unlinked(sessions)
    await assert_no_holds(files, sessions)
    monkeypatch.setattr(files.storage, "publish", publish)
    assert (await apply_reviewed(migration, preview)).complete
    assert len(puts) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("attempt_id", [None, "8de1a6bf-65d1-40d0-bd15-c3a947024a9f"])
async def test_command_dry_run_uses_synthetic_schema_and_only_sanitized_output(
    migration_runtime, monkeypatch, capsys, attempt_id
):
    migration, files, sessions, engine, provider, puts, _ = migration_runtime
    from app import config
    from app.core import db
    from app.services.core import configured_managed_files

    async def configured(*_):
        return files

    monkeypatch.setattr(
        config.settings,
        "DATABASE_URL",
        engine.url.render_as_string(hide_password=False),
    )
    monkeypatch.setattr(db, "engine", engine)
    monkeypatch.setattr(db, "get_async_session_factory", lambda: sessions)
    monkeypatch.setattr(configured_managed_files, "create_managed_files", configured)
    expected = await UserAvatarMigration(
        files, sessions, migration.root, attempt_id=attempt_id
    ).run()
    argv = ["--legacy-root", str(migration.root), "--page-size", "1"]
    if attempt_id is not None:
        argv.extend(["--attempt-id", attempt_id])
    args = command.parse_args(argv)
    assert await command.run(args) == 0
    report = json.loads(capsys.readouterr().out)
    assert report["counts"]["verified"] == 2 and not report["complete"]
    assert report["fingerprint"] == expected.fingerprint
    if attempt_id is not None:
        assert attempt_id not in json.dumps(report)
    assert not puts and not provider.calls
    await assert_unlinked(sessions)


@pytest.mark.parametrize(
    "attempt_id",
    [
        "private invalid input",
        "8DE1A6BF-65D1-40D0-BD15-C3A947024A9F",
        "8de1a6bf65d140d0bd15c3a947024a9f",
        "{8de1a6bf-65d1-40d0-bd15-c3a947024a9f}",
        " 8de1a6bf-65d1-40d0-bd15-c3a947024a9f ",
        "",
    ],
    ids=["invalid", "uppercase", "unhyphenated", "braced", "spaced", "empty"],
)
def test_invalid_attempt_is_rejected_without_echoing_input(
    attempt_id, tmp_path, capsys
):
    with pytest.raises(AvatarMigrationError) as caught:
        UserAvatarMigration(None, None, tmp_path, attempt_id=attempt_id)
    assert str(caught.value) == "avatar_migration.invalid_attempt_id"
    with pytest.raises(SystemExit) as caught:
        command.parse_args(["--attempt-id", attempt_id])
    assert caught.value.code == 2
    captured = capsys.readouterr()
    assert captured.out == "" and captured.err == "avatar_migration.invalid_arguments\n"


def test_attempt_cli_accepts_same_explicit_uuid_for_review_and_apply():
    attempt_id = "8de1a6bf-65d1-40d0-bd15-c3a947024a9f"
    preview = command.parse_args(["--attempt-id", attempt_id])
    apply = command.parse_args(
        [
            "--attempt-id",
            attempt_id,
            "--apply",
            "--expected-fingerprint",
            "0" * 64,
            "--acknowledge-offline",
        ]
    )
    assert preview.attempt_id == apply.attempt_id == attempt_id
    assert not preview.apply and apply.apply
    assert command.parse_args([]).attempt_id is None


def test_command_requires_both_approvals_and_never_prints_raw_failures(
    monkeypatch, capsys
):
    assert not command.parse_args([]).apply
    for args in (
        ["--apply"],
        ["--apply", "--expected-fingerprint", "0" * 64],
        ["--page-size", "/private/path"],
    ):
        with pytest.raises(SystemExit):
            command.parse_args(args)
        assert "/private/path" not in capsys.readouterr().err

    async def failed(_):
        raise OSError("private path /private/path and secret provider URL")

    previous = logging.root.manager.disable
    monkeypatch.setattr(command, "run", failed)
    try:
        assert command.main([]) == 1
    finally:
        logging.disable(previous)
    assert json.loads(capsys.readouterr().out) == {
        "code": "avatar_migration.operation_failed"
    }
