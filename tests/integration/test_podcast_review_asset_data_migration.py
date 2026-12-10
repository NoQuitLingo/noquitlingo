# ruff: noqa: F811 -- shared parameterized SQL/storage fixture
"""Retained audio relocation: real SQL/local/fake S3, bounded native coverage.

Most fault cases control only validation/native admission. The representative
native test uses real quiet AAC and a fresh worker, never an operator file.
PostgreSQL uses the existing isolated opt-in fixture; no external provider calls.
"""

import asyncio
from contextlib import asynccontextmanager, contextmanager
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
import hashlib
import json
import logging
import os
from pathlib import Path
import shutil
import subprocess
from threading import Event
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
import pytest_asyncio
from sqlalchemy import delete, event, func, select

from app.models.content.podcast_orm import PodcastEpisode, PodcastFeed
from app.models.core.managed_storage_orm import (
    ManagedObject,
    ManagedObjectPublication as Publication,
    ManagedObjectReference as Reference,
)
from app.models.learning.podcast_review_orm import (
    PodcastClipPlan,
    PodcastReviewAnswer,
    PodcastReviewClip as Clip,
    PodcastReviewClipAsset as Asset,
    PodcastReviewEvidence,
    PodcastReviewItem,
    PodcastReviewSession,
    PodcastReviewSessionItem,
)
from app.models.learning.review_scheduling_orm import ReviewSchedule, ReviewTransition
from app.services.core.managed_storage import StorageError, fingerprint
from app.services.core.observability import ApplicationError
from app.services.core.process_isolation import run_in_fresh_process
from app.services.learning import podcast_review_asset_migration as migration_module
from app.services.learning.podcast_review_asset_migration import (
    PodcastReviewAssetMigration,
    PodcastReviewAssetMigrationError as MigrationError,
)
from app.services.learning.podcast_review_asset_preparation import ClipPreparationError
from scripts import migrate_podcast_review_assets as command
from tests.integration.test_managed_podcast_review_assets import (
    LOCAL_OWNER,
    MATRIX,
    clean,
    clip,
    runtime,  # noqa: F401 -- shared scoped SQL/storage fixture
)

pytestmark = pytest.mark.integration
STAMP = datetime(2020, 3, 4, 5, 6, 7, 123456, tzinfo=timezone.utc)
HISTORY = (
    PodcastFeed,
    PodcastEpisode,
    PodcastClipPlan,
    Clip,
    PodcastReviewEvidence,
    ReviewSchedule,
    ReviewTransition,
    PodcastReviewItem,
    PodcastReviewSession,
    PodcastReviewSessionItem,
    PodcastReviewAnswer,
)


def sha(payload):
    return hashlib.sha256(payload).hexdigest()


@dataclass
class Conversion:
    migration: PodcastReviewAssetMigration
    runtime: object
    ids: list[int]
    payload: bytes
    puts: list


async def seed_asset(runtime, root, owner, payload, *, duration=5.0, relative=None):
    # This seed resembles historical names. Production migration MUST instead use
    # the recorded path, including perfectly safe nonhistorical names below.
    relative = relative or f"{sha(owner.encode())}/{sha(payload)}.m4a"
    path = root / relative
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(payload)
    async with runtime.sessions() as db:
        asset = Asset(
            owner_user_id=owner,
            source_sha256=sha(b"original-" + payload),
            sha256=sha(payload),
            relative_path=relative,
            mime_type="audio/mp4",
            byte_size=len(payload),
            duration_seconds=duration,
            created_at=STAMP,
        )
        db.add(asset)
        await db.commit()
        return asset.id


@pytest_asyncio.fixture(loop_scope="function")
async def conversion(runtime, tmp_path, monkeypatch):
    root = tmp_path / "retained"
    root.mkdir()
    payload = b"retained-exact-canonical-synthetic-audio"
    ids = [
        await seed_asset(runtime, root, owner, payload)
        for owner in ("alice", LOCAL_OWNER)
    ]
    migration = PodcastReviewAssetMigration(
        runtime.files, runtime.sessions, root, page_size=1
    )
    puts = []
    publish = runtime.files.storage.publish

    def counted(*args, **kwargs):
        assert runtime.engine.pool.checkedout() == 0
        puts.append(True)
        return publish(*args, **kwargs)

    def validate(path, *, expected_duration):
        assert 0 < expected_duration <= 30.5
        if path.read_bytes() == b"malformed-native-audio":
            raise ClipPreparationError("upload_decode_unsupported")
        return fingerprint(path)

    async def native(fn, source_root, asset, destination, **limits):
        assert limits["workspace"].root == destination.parent
        assert limits["workspace"].max_bytes == 64 * 1024**2
        assert limits["max_rss_bytes"] == 768 * 1024**2
        assert limits["timeout_seconds"] == 180
        assert runtime.engine.pool.checkedout() == 0
        return await runtime.files.work.run(fn, source_root, asset, destination)

    monkeypatch.setattr(runtime.files.storage, "publish", counted)
    monkeypatch.setattr(migration_module, "validate_retained_clip", validate)
    monkeypatch.setattr(migration_module, "run_in_fresh_process", native)
    return Conversion(migration, runtime, ids, payload, puts)


async def asset_rows(conversion):
    async with conversion.runtime.sessions() as db:
        rows = (
            (await db.execute(select(Asset.__table__).order_by(Asset.id)))
            .mappings()
            .all()
        )
        return [dict(row) for row in rows]


async def one_asset(conversion):
    async with conversion.runtime.sessions() as db:
        await db.execute(delete(Asset).where(Asset.id.in_(conversion.ids[1:])))
        await db.commit()
    conversion.ids = conversion.ids[:1]


async def apply_reviewed(migration, preview=None):
    preview = preview or await migration.run()
    return await migration.run(
        apply=True,
        expected_fingerprint=preview.fingerprint,
        acknowledge_offline=True,
    )


async def assert_no_holds(conversion):
    runtime = conversion.runtime
    async with runtime.sessions() as db:
        assert (
            await db.scalar(
                select(func.count())
                .select_from(Publication)
                .where(Publication.state.in_(("pending", "ready")))
            )
            == 0
        )
    clean(runtime)
    assert not conversion.migration._running


async def assert_unlinked(conversion):
    async with conversion.runtime.sessions() as db:
        assert await db.scalar(select(func.count()).select_from(Reference)) == 0
        assert (
            await db.scalar(
                select(func.count())
                .select_from(Asset)
                .where(Asset.managed_object_id.is_not(None))
            )
            == 0
        )


async def add_history(conversion):
    runtime = conversion.runtime
    async with runtime.engine.begin() as conn:
        for model in HISTORY[4:]:
            await conn.run_sync(model.__table__.create)
    cid = await clip(runtime)
    async with runtime.sessions() as db:
        row = await db.get(Clip, cid)
        row.asset_id = conversion.ids[0]
        row.source_sha256 = "c" * 64  # Distinct accepted source mapping is retained.
        row.status, row.upload_attempts, row.ready_at = "scheduled", 7, STAMP
        row.upload_error = "historical-code"
        plan = await db.get(PodcastClipPlan, row.plan_id)
        plan.status, plan.confirmed_at = "confirmed", STAMP
        plan.candidate_snapshot = [{"private": "retained"}]
        evidence = PodcastReviewEvidence(
            user_id="alice",
            episode_id=row.episode_id,
            session_key="session",
            evidence_key="evidence",
            kind="manual_clip",
            observed_at=STAMP,
            sentence_text="Retained learning history.",
            metadata_json={"retained": 1},
        )
        schedule = ReviewSchedule(
            due_at=STAMP,
            last_review_at=STAMP,
            fsrs_state="review",
            fsrs_difficulty=4.5,
            fsrs_stability=7.5,
        )
        session = PodcastReviewSession(
            user_id="alice", queue_kind="due", status="completed", completed_at=STAMP
        )
        db.add_all([evidence, schedule, session])
        await db.flush()
        transition = ReviewTransition(
            schedule_id=schedule.id,
            rating="Good",
            answered_at=STAMP,
            rating_mapper_version="retained",
            scheduler_version="retained",
        )
        item = PodcastReviewItem(
            clip_id=row.id, schedule_id=schedule.id, user_id="alice", enrolled_at=STAMP
        )
        db.add_all([transition, item])
        await db.flush()
        session_item = PodcastReviewSessionItem(
            session_id=session.id,
            clip_id=row.id,
            review_item_id=item.id,
            position=1,
            status="answered",
        )
        db.add(session_item)
        await db.flush()
        db.add(
            PodcastReviewAnswer(
                session_item_id=session_item.id,
                review_item_id=item.id,
                transition_id=transition.id,
                outcome="understood",
                assistance={"replay": 2},
                rating="Good",
                rating_mapper_version="retained",
                answered_at=STAMP,
            )
        )
        await db.commit()


async def history_rows(runtime):
    async with runtime.sessions() as db:
        return {
            model.__tablename__: [
                dict(row)
                for row in (
                    await db.execute(select(model.__table__).order_by(model.id))
                ).mappings()
            ]
            for model in HISTORY
        }


@pytest.mark.asyncio
@pytest.mark.parametrize("runtime", MATRIX, indirect=True)
async def test_exact_bytes_private_orphan_owners_and_nonempty_history(
    conversion, tmp_path
):
    migration, rt = conversion.migration, conversion.runtime
    ghost = await seed_asset(
        rt,
        migration.root,
        "orphan owner without account",
        conversion.payload,
        relative="recorded/custom-name.m4a",
    )
    conversion.ids.append(ghost)
    await add_history(conversion)
    before, history = await asset_rows(conversion), await history_rows(rt)
    preview = await migration.run()
    assert (
        preview.counts.candidates
        == preview.counts.verified
        == preview.counts.remaining
        == 3
    )
    assert not preview.complete and not preview.counts.blocked
    migration.page_size = 256
    assert (await migration.run()).fingerprint == preview.fingerprint
    assert not conversion.puts and not rt.provider.calls
    await assert_unlinked(conversion)
    async with rt.sessions() as db:
        assert await db.scalar(select(func.count()).select_from(Publication)) == 0
    result = await apply_reviewed(migration, preview)
    assert (
        result.complete and result.counts.migrated == 3 and result.counts.remaining == 0
    )
    assert await history_rows(rt) == history
    after = await asset_rows(conversion)
    for old, new in zip(before, after, strict=True):
        assert new == {
            **old,
            "relative_path": None,
            "managed_object_id": new["managed_object_id"],
        }
        assert (
            migration.root / old["relative_path"]
        ).read_bytes() == conversion.payload
    assert len(conversion.puts) == 1
    assert len({row["managed_object_id"] for row in after}) == 1
    async with rt.sessions() as db:
        refs = (await db.scalars(select(Reference))).all()
        assert {(r.owner_kind, r.owner_id, r.role) for r in refs} == {
            ("podcast_review_audio", str(aid), "audio") for aid in conversion.ids
        }
    for old in before:
        admitted = await rt.owner.resolve(
            asset_id=old["id"], user_id=old["owner_user_id"]
        )
        assert (
            await rt.files.read_range(
                admitted.object_id, start=0, end=admitted.size_bytes - 1
            )
            == conversion.payload
        )
        with pytest.raises(ApplicationError) as caught:
            await rt.owner.resolve(asset_id=old["id"], user_id="unrelated")
        assert caught.value.status_code == 404
    # New inventory excludes managed Assets; neither history nor references change.
    again = await apply_reviewed(migration)
    assert again.complete and again.counts.candidates == again.counts.migrated == 0
    assert await history_rows(rt) == history and len(conversion.puts) == 1
    text = json.dumps(result.to_dict())
    assert len(text) < 512 and all(
        v not in text
        for v in (str(migration.root), LOCAL_OWNER, "alice", "receipt", "location")
    )
    await assert_no_holds(conversion)


@pytest.mark.asyncio
@pytest.mark.parametrize("runtime", MATRIX, indirect=True)
async def test_equal_other_domain_receipt_mime_and_already_managed_are_not_authority(
    conversion, tmp_path
):
    migration, rt = conversion.migration, conversion.runtime
    path = tmp_path / "other-domain"
    path.write_bytes(conversion.payload)
    published = await rt.files.publish(
        path, operation_key="other-domain", content_type="application/octet-stream"
    )
    async with rt.sessions() as db:
        await rt.files.attach(
            db,
            published.object_id,
            owner_kind="content_publication",
            owner_id="other",
            role="source",
        )
        await rt.files.release_publication(db, "other-domain")
        existing = Asset(
            owner_user_id="incomplete managed owner",
            source_sha256=sha(conversion.payload),
            sha256=sha(conversion.payload),
            relative_path=None,
            managed_object_id=published.object_id,
            mime_type="audio/mp4",
            byte_size=len(conversion.payload),
            duration_seconds=5,
            created_at=STAMP,
        )
        db.add(existing)
        await db.commit()
        incomplete_id = existing.id
    result = await apply_reviewed(migration)
    assert result.complete and result.counts.migrated == 2
    assert len(conversion.puts) == 1
    for aid, owner in zip(conversion.ids, ("alice", LOCAL_OWNER), strict=True):
        admitted = await rt.owner.resolve(asset_id=aid, user_id=owner)
        assert (
            admitted.object_id == published.object_id
            and admitted.media_type == "audio/mp4"
        )
    # Migration skips incomplete managed Assets; it never repairs/grants their link.
    with pytest.raises(ApplicationError) as caught:
        await rt.owner.resolve(
            asset_id=incomplete_id, user_id="incomplete managed owner"
        )
    assert caught.value.status_code == 409
    await assert_no_holds(conversion)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "damage",
    [
        "missing",
        "hash",
        "size",
        "malformed",
        "mime",
        "duration",
        "source_hash",
        "oversized",
        "owner_bound",
        "path_bound",
        "nonregular",
    ],
)
async def test_invalid_legacy_inventory_blocks_all_publication(conversion, damage):
    rt, migration = conversion.runtime, conversion.migration
    row = (await asset_rows(conversion))[0]
    path = migration.root / row["relative_path"]
    changes = {}
    if damage == "missing":
        path.unlink()
    elif damage == "hash":
        path.write_bytes(b"x" * len(conversion.payload))
    elif damage == "size":
        changes["byte_size"] = row["byte_size"] + 1
    elif damage == "malformed":
        data = b"malformed-native-audio"
        path.write_bytes(data)
        changes.update(byte_size=len(data), sha256=sha(data))
    elif damage == "mime":
        changes["mime_type"] = "audio/wav"
    elif damage == "duration":
        changes["duration_seconds"] = float("inf")
    elif damage == "source_hash":
        changes["source_sha256"] = "not-a-canonical-sha"
    elif damage == "oversized":
        with path.open("wb") as stream:
            stream.truncate(16 * 1024**2 + 1)
    elif damage == "owner_bound":
        changes["owner_user_id"] = "x" * 100_000
    elif damage == "path_bound":
        changes["relative_path"] = "x" * 100_000
    else:
        path.unlink()
        path.mkdir()
    async with rt.sessions() as db:
        asset = await db.get(Asset, row["id"])
        for field, value in changes.items():
            setattr(asset, field, value)
        await db.commit()
    before = await asset_rows(conversion)
    preview = await migration.run()
    assert preview.counts.candidates == 2 and preview.counts.verified == 1
    assert preview.counts.blocked and not preview.complete
    assert (
        preview.counts.missing
        if damage == "missing"
        else preview.counts.unsafe
        if damage == "nonregular"
        else preview.counts.invalid
    ) == 1
    assert not (await apply_reviewed(migration, preview)).complete
    assert not conversion.puts and not rt.provider.calls
    assert await asset_rows(conversion) == before
    await assert_unlinked(conversion)
    await assert_no_holds(conversion)


@pytest.mark.parametrize(
    "path",
    [
        "/outside.m4a",
        "../outside.m4a",
        "a/../b",
        "a//b",
        "./a",
        "a\\b",
        "C:/a",
        "a:stream",
        "//host/share",
        "a/",
        ".",
        "a\x00b",
        "NUL.m4a",
        "a./b",
        "a /b",
    ],
)
def test_recorded_paths_must_be_safe_normalized_relative_names(path):
    with pytest.raises(MigrationError, match="unsafe"):
        migration_module._safe_relative_path(path)


@pytest.mark.asyncio
@pytest.mark.parametrize("position", ["root", "ancestor", "final"])
async def test_symlink_sources_are_not_approved_even_with_equal_bytes(
    conversion, position
):
    migration = conversion.migration
    row = (await asset_rows(conversion))[0]
    source = migration.root / row["relative_path"]
    alias = migration.root.parent / "symlink-alias"
    try:
        if position == "root":
            alias.symlink_to(migration.root, target_is_directory=True)
            migration = PodcastReviewAssetMigration(
                conversion.runtime.files, conversion.runtime.sessions, alias
            )
        elif position == "ancestor":
            parent = source.parent
            parent.rename(alias)
            parent.symlink_to(alias, target_is_directory=True)
        else:
            source.rename(alias)
            source.symlink_to(alias)
    except OSError:
        pytest.skip("Host does not permit synthetic symlinks")
    report = await migration.run()
    assert report.counts.unsafe == (2 if position == "root" else 1)
    assert report.counts.blocked and not conversion.puts
    await assert_unlinked(conversion)
    await assert_no_holds(conversion)


@pytest.mark.asyncio
async def test_windows_junction_root_rejected_without_following_it(
    conversion, monkeypatch
):
    root = conversion.migration.root
    lstat = Path.lstat

    def junction(path, *args, **kwargs):
        info = lstat(path, *args, **kwargs)
        if path == root:
            return SimpleNamespace(st_mode=info.st_mode, st_file_attributes=0x400)
        return info

    monkeypatch.setattr(Path, "lstat", junction)
    preview = await conversion.migration.run()
    assert preview.counts.unsafe == 2 and not conversion.puts
    await assert_no_holds(conversion)


@pytest.mark.asyncio
async def test_inventory_disk_cap_and_sql_metadata_caps_fail_closed(
    conversion, monkeypatch
):
    rt, migration = conversion.runtime, conversion.migration
    upper, _ = await migration._bounds()
    approved = migration_module._metadata((await migration._page(None, upper))[0])
    async with rt.sessions() as db:
        asset = await db.get(Asset, conversion.ids[0])
        # SQLite length(TEXT) reports only the short prefix, not this giant tail.
        asset.owner_user_id = "private\x00" + "private" * 100_000
        await db.commit()
    rows = await migration._page(None, upper)
    assert rows[0].owner_user_id is None  # Not giant TEXT hydrated then rejected.
    with pytest.raises(MigrationError, match="source_changed"):
        await migration._activate(approved, "unused", "unused")
    monkeypatch.setattr(migration_module, "_INVENTORY_BYTES", 1)
    with pytest.raises(MigrationError, match="inventory_too_large"):
        await migration.run()
    assert not conversion.puts
    await assert_unlinked(conversion)
    await assert_no_holds(conversion)


@pytest.mark.asyncio
async def test_snapshot_copy_uses_bounded_reads(conversion, monkeypatch):
    await one_asset(conversion)
    rt, migration = conversion.runtime, conversion.migration
    row = (await asset_rows(conversion))[0]
    payload = b"canonical-synthetic" * 16_384
    (migration.root / row["relative_path"]).write_bytes(payload)
    async with rt.sessions() as db:
        asset = await db.get(Asset, row["id"])
        asset.sha256, asset.byte_size = sha(payload), len(payload)
        await db.commit()
    fdopen = os.fdopen
    reads = []

    @contextmanager
    def bounded(*args, **kwargs):
        with fdopen(*args, **kwargs) as stream:

            class Reader:
                def fileno(self):
                    return stream.fileno()

                def read(self, size):
                    assert 0 < size <= 64 * 1024
                    reads.append(size)
                    return stream.read(size)

            yield Reader()

    # Observe only the migration's source copy. Mutating the shared os module
    # also replaces scratch-marker writers with this deliberately read-only spy.
    monkeypatch.setattr(
        migration_module, "os", SimpleNamespace(**{**vars(os), "fdopen": bounded})
    )
    assert (await apply_reviewed(migration)).complete
    assert len(reads) > 12
    await assert_no_holds(conversion)


@pytest.mark.asyncio
async def test_approval_root_target_and_attempt_binding(conversion):
    migration, rt = conversion.migration, conversion.runtime
    preview = await migration.run()
    for args in (
        {"apply": True},
        {"apply": True, "expected_fingerprint": preview.fingerprint},
        {"apply": True, "acknowledge_offline": True},
    ):
        with pytest.raises(MigrationError, match="approval_required"):
            await migration.run(**args)
    with pytest.raises(MigrationError, match="inventory_changed"):
        await migration.run(
            apply=True, acknowledge_offline=True, expected_fingerprint="0" * 64
        )
    changed = PodcastReviewAssetMigration(
        rt.files, rt.sessions, migration.root, attempt_id=str(uuid4())
    )
    assert (await changed.run()).fingerprint != preview.fingerprint
    with pytest.raises(MigrationError, match="inventory_changed"):
        await apply_reviewed(changed, preview)
    digest = migration._inventory_digest().hexdigest()
    other = PodcastReviewAssetMigration(rt.files, rt.sessions, migration.root.parent)
    assert other._inventory_digest().hexdigest() != digest
    default = rt.files.storage.default
    rt.files.storage.default = "s3" if default == "local" else "local"
    assert migration._inventory_digest().hexdigest() != digest
    rt.files.storage.default = default
    assert not conversion.puts and not rt.provider.calls
    await assert_no_holds(conversion)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "field,value",
    [
        ("owner_user_id", "new unrelated owner"),
        ("source_sha256", "b" * 64),
        ("sha256", "c" * 64),
        ("relative_path", "different/recorded.m4a"),
        ("mime_type", "audio/aac"),
        ("byte_size", 900),
        ("duration_seconds", 6.0),
        ("created_at", STAMP + timedelta(microseconds=1)),
    ],
    ids=[
        "owner",
        "source-hash",
        "canonical-hash",
        "path",
        "mime",
        "size",
        "duration",
        "created",
    ],
)
async def test_every_guard_field_is_fingerprint_bound_and_rechecked(
    conversion, monkeypatch, field, value
):
    await one_asset(conversion)
    migration, rt = conversion.migration, conversion.runtime
    preview = await migration.run()
    publish = rt.files.publish

    async def change(*args, **kwargs):
        published = await publish(*args, **kwargs)
        async with rt.sessions() as db:
            row = await db.get(Asset, conversion.ids[0])
            setattr(row, field, value)
            await db.commit()
        return published

    monkeypatch.setattr(rt.files, "publish", change)
    result = await apply_reviewed(migration, preview)
    assert not result.complete and result.counts.failed == 1
    assert (await asset_rows(conversion))[0][field] == value
    await assert_unlinked(conversion)
    fresh = await migration.run()
    assert fresh.fingerprint != preview.fingerprint
    await assert_no_holds(conversion)


@pytest.mark.asyncio
@pytest.mark.parametrize("change", ["bytes", "mtime", "inode", "deleted"])
async def test_source_changes_after_inventory_are_not_published(
    conversion, monkeypatch, change
):
    await one_asset(conversion)
    migration = conversion.migration
    preview = await migration.run()
    relocate = migration._relocate

    async def changed(asset, snapshot):
        path = migration.root / asset.relative_path
        if change == "bytes":
            path.write_bytes(b"x" * asset.byte_size)
        elif change == "mtime":
            info = path.stat()
            os.utime(path, ns=(info.st_atime_ns, info.st_mtime_ns + 1_000_000_000))
        elif change == "inode":
            replacement = path.with_suffix(".replacement")
            replacement.write_bytes(conversion.payload)
            replacement.replace(path)
        else:
            path.unlink()
        return await relocate(asset, snapshot)

    monkeypatch.setattr(migration, "_relocate", changed)
    result = await apply_reviewed(migration, preview)
    assert result.counts.failed == 1 and not result.complete and not conversion.puts
    await assert_unlinked(conversion)
    await assert_no_holds(conversion)


@pytest.mark.asyncio
@pytest.mark.parametrize("change", ["deleted", "managed"])
async def test_changed_or_deleted_asset_never_gets_a_reference(
    conversion, monkeypatch, change
):
    await one_asset(conversion)
    migration, rt = conversion.migration, conversion.runtime
    preview = await migration.run()
    publish = rt.files.publish

    async def changed(*args, **kwargs):
        published = await publish(*args, **kwargs)
        async with rt.sessions() as db:
            row = await db.get(Asset, conversion.ids[0])
            if change == "deleted":
                await db.delete(row)
            else:
                # Even matching bytes/object do not authorize this incomplete link.
                row.relative_path, row.managed_object_id = None, published.object_id
            await db.commit()
        return published

    monkeypatch.setattr(rt.files, "publish", changed)
    result = await apply_reviewed(migration, preview)
    assert result.counts.failed == 1 and not result.complete
    async with rt.sessions() as db:
        assert await db.scalar(select(func.count()).select_from(Reference)) == 0
    await assert_no_holds(conversion)


@pytest.mark.asyncio
@pytest.mark.parametrize("runtime", MATRIX, indirect=True)
async def test_nonterminal_lost_receipt_replays_without_put_or_startup_ownership(
    conversion,
):
    await one_asset(conversion)
    migration, rt = conversion.migration, conversion.runtime
    preview = await migration.run()
    row = (await asset_rows(conversion))[0]
    operation = f"podcast-review-migration:{row['id']}:{row['sha256']}"
    path = migration.root / row["relative_path"]
    oid, created, intent = await rt.files._reserve(
        operation, fingerprint(path), "audio/mp4"
    )
    assert created
    await rt.files.work.run(rt.files.storage.publish, path, intent)
    assert await rt.owner.recover() == 0  # Exact upload prefix only, never migration.
    restarted = PodcastReviewAssetMigration(rt.files, rt.sessions, migration.root)
    result = await apply_reviewed(restarted, preview)
    assert result.complete and result.counts.migrated == 1 and len(conversion.puts) == 1
    assert (await asset_rows(conversion))[0]["managed_object_id"] == oid
    await assert_no_holds(conversion)


@pytest.mark.asyncio
@pytest.mark.parametrize("runtime", MATRIX, indirect=True)
@pytest.mark.parametrize(
    "explicit", [False, True], ids=["default-attempt", "explicit-attempt"]
)
async def test_partial_failure_terminal_replay_and_new_reviewed_attempt(
    conversion, monkeypatch, explicit
):
    rt = conversion.runtime
    migration = conversion.migration
    if explicit:
        migration = PodcastReviewAssetMigration(
            rt.files, rt.sessions, migration.root, attempt_id=str(uuid4())
        )
    # Separate second bytes require a second PUT; no equal-byte dedup masking failure.
    row = (await asset_rows(conversion))[1]
    data = conversion.payload + b"-second"
    (migration.root / row["relative_path"]).write_bytes(data)
    async with rt.sessions() as db:
        asset = await db.get(Asset, row["id"])
        asset.byte_size, asset.sha256 = len(data), sha(data)
        await db.commit()
    before = await asset_rows(conversion)
    preview = await migration.run()
    publish = rt.files.storage.publish

    def ambiguous(*args, **kwargs):
        receipt = publish(*args, **kwargs)
        if len(conversion.puts) == 2:
            raise StorageError("storage.upload_failed")
        return receipt

    monkeypatch.setattr(rt.files.storage, "publish", ambiguous)
    result = await apply_reviewed(migration, preview)
    assert (
        not result.complete
        and result.counts.migrated
        == result.counts.failed
        == result.counts.remaining
        == 1
    )
    monkeypatch.setattr(rt.files.storage, "publish", publish)
    # Even a freshly reviewed remaining inventory cannot revive a failed operation.
    fresh = await migration.run()
    result = await apply_reviewed(migration, fresh)
    assert (
        not result.complete and result.counts.failed == 1 and len(conversion.puts) == 2
    )
    async with rt.sessions() as db:
        failed = await db.scalar(
            select(Publication).where(Publication.state == "failed")
        )
        old = {c.name: getattr(failed, c.name) for c in Publication.__table__.columns}
        assert (await db.get(ManagedObject, failed.object_id)).state == "retired"
    attempt = str(uuid4())
    retry = PodcastReviewAssetMigration(
        rt.files, rt.sessions, migration.root, attempt_id=attempt
    )
    approved = await retry.run()
    assert approved.fingerprint != fresh.fingerprint
    with pytest.raises(MigrationError, match="inventory_changed"):
        await apply_reviewed(retry, fresh)
    assert (await apply_reviewed(retry, approved)).complete and len(
        conversion.puts
    ) == 3
    async with rt.sessions() as db:
        journal = await db.get(Publication, old["operation_key"])
        assert {
            c.name: getattr(journal, c.name) for c in Publication.__table__.columns
        } == old
        new_key = (
            f"podcast-review-migration:{row['id']}:{sha(data)}:{UUID(attempt).hex}"
        )
        assert (await db.get(Publication, new_key)).state == "released"
    for asset in before:
        expected = conversion.payload if asset["id"] == conversion.ids[0] else data
        assert (migration.root / asset["relative_path"]).read_bytes() == expected
    await assert_no_holds(conversion)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "ambiguous", [False, True], ids=["rollback", "committed-but-error"]
)
async def test_activation_failure_or_ambiguous_commit_retains_correct_reference(
    conversion, monkeypatch, ambiguous
):
    await one_asset(conversion)
    migration, rt = conversion.migration, conversion.runtime
    preview = await migration.run()
    original = migration._sessions

    @asynccontextmanager
    async def sessions():
        async with original() as db:
            commit = db.commit

            async def fail_activation():
                if any(
                    isinstance(row, Asset) and row.managed_object_id
                    for row in db.identity_map.values()
                ):
                    if ambiguous:
                        await commit()
                    raise StorageError("storage.publication_failed")
                await commit()

            db.commit = fail_activation
            yield db

    monkeypatch.setattr(migration, "_sessions", sessions)
    result = await apply_reviewed(migration, preview)
    assert not result.complete and result.counts.failed == 1
    async with rt.sessions() as db:
        asset = await db.get(Asset, conversion.ids[0])
        references = list(await db.scalars(select(Reference)))
        assert bool(asset.managed_object_id) == ambiguous
        assert bool(references) == ambiguous
        if ambiguous:
            assert references[0].object_id == asset.managed_object_id
    await assert_no_holds(conversion)
    monkeypatch.setattr(migration, "_sessions", original)
    assert (await apply_reviewed(migration)).complete
    assert len(conversion.puts) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("runtime", ["sqlite-local", "sqlite-s3"], indirect=True)
@pytest.mark.parametrize("phase", ["native", "provider"])
async def test_repeated_cancel_drains_work_preserves_workspace_and_releases_sql(
    conversion, monkeypatch, phase
):
    await one_asset(conversion)
    migration, rt = conversion.migration, conversion.runtime
    preview = await migration.run()
    entered, release = Event(), Event()
    if phase == "provider":
        target, name = rt.files.storage, "publish"
    else:
        target, name = migration_module, "snapshot_legacy_asset"
    original = getattr(target, name)

    def block(*args, **kwargs):
        entered.set()
        assert release.wait(15), "test did not release controlled work"
        return original(*args, **kwargs)

    monkeypatch.setattr(target, name, block)
    task = asyncio.create_task(apply_reviewed(migration, preview))
    try:
        assert await asyncio.to_thread(entered.wait, 15)
        assert rt.engine.pool.checkedout() == 0
        assert len(await asyncio.wait_for(asset_rows(conversion), 2)) == 1
        task.cancel()
        await asyncio.sleep(0)
        task.cancel()
        await asyncio.sleep(0)
        assert not task.done() and rt.files.workspaces.budget.used_bytes > 0
    finally:
        release.set()
    with pytest.raises(asyncio.CancelledError):
        await task
    await assert_unlinked(conversion)
    await assert_no_holds(conversion)
    monkeypatch.setattr(target, name, original)
    assert (await apply_reviewed(migration, preview)).complete
    assert len(conversion.puts) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("phase", ["inventory", "activation"])
async def test_short_session_checkout_is_shielded_and_drained(
    conversion, monkeypatch, phase
):
    await one_asset(conversion)
    migration, rt = conversion.migration, conversion.runtime
    preview = await migration.run()
    entered, release = asyncio.Event(), asyncio.Event()
    original, publish = migration._sessions, rt.files.publish
    gate = phase == "inventory"
    exits = []

    async def published(*args, **kwargs):
        nonlocal gate
        result = await publish(*args, **kwargs)
        gate = True
        return result

    @asynccontextmanager
    async def sessions():
        nonlocal gate
        delayed = gate
        if delayed:
            gate = False
            entered.set()
            await release.wait()  # Own even provisional checkout, not just execute.
        async with original() as db:
            try:
                yield db
            finally:
                if delayed:
                    exits.append(True)

    monkeypatch.setattr(migration, "_sessions", sessions)
    monkeypatch.setattr(rt.files, "publish", published)
    task = asyncio.create_task(apply_reviewed(migration, preview))
    try:
        await asyncio.wait_for(entered.wait(), 10)
        task.cancel()
        await asyncio.sleep(0)
        task.cancel()
        await asyncio.sleep(0)
        assert not task.done()
    finally:
        release.set()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert exits == [True]
    rows = await asset_rows(conversion)
    assert bool(rows[0]["managed_object_id"]) == (phase == "activation")
    async with rt.sessions() as db:
        assert bool(await db.scalar(select(Reference))) == (phase == "activation")
    await assert_no_holds(conversion)


@pytest.mark.asyncio
async def test_sqlite_activation_begins_writer_before_select(conversion):
    rt = conversion.runtime
    statements = []

    def observe(conn, cursor, statement, parameters, context, executemany):
        statements.append(statement)

    event.listen(rt.engine.sync_engine, "before_cursor_execute", observe)
    try:
        assert (await apply_reviewed(conversion.migration)).complete
    finally:
        event.remove(rt.engine.sync_engine, "before_cursor_execute", observe)
    for index, statement in enumerate(statements):
        if statement.startswith(
            "SELECT podcast_review_clip_assets.id, podcast_review_clip_assets.owner_user_id"
        ):
            assert statements[index - 1] == "BEGIN IMMEDIATE"
    assert any(
        statement.startswith("UPDATE podcast_review_clip_assets")
        for statement in statements
    )
    await assert_no_holds(conversion)


@pytest.mark.asyncio
async def test_real_fresh_worker_preserves_quiet_canonical_m4a_and_rejects_corruption(
    conversion, monkeypatch, tmp_path
):
    ffmpeg, ffprobe = shutil.which("ffmpeg"), shutil.which("ffprobe")
    if not ffmpeg or not ffprobe:
        pytest.skip("Native FFmpeg/ffprobe are unavailable")
    await one_asset(conversion)
    migration, rt = conversion.migration, conversion.runtime
    path = tmp_path / "quiet.m4a"
    completed = subprocess.run(
        [
            ffmpeg,
            "-nostdin",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "anullsrc=r=32000:cl=mono",
            "-t",
            "2",
            "-c:a",
            "aac",
            "-profile:a",
            "aac_low",
            "-b:a",
            "64k",
            "-movflags",
            "+faststart",
            "-n",
            str(path),
        ],
        capture_output=True,
        timeout=30,
    )
    assert completed.returncode == 0
    payload = path.read_bytes()
    row = (await asset_rows(conversion))[0]
    source = migration.root / row["relative_path"]
    source.write_bytes(payload)
    async with rt.sessions() as db:
        asset = await db.get(Asset, row["id"])
        asset.sha256, asset.byte_size, asset.duration_seconds = (
            sha(payload),
            len(payload),
            2,
        )
        await db.commit()
    monkeypatch.setattr(migration_module, "run_in_fresh_process", run_in_fresh_process)
    preview = await migration.run()
    assert preview.counts.verified == 1 and not preview.counts.blocked
    assert (await apply_reviewed(migration, preview)).complete
    oid = (await asset_rows(conversion))[0]["managed_object_id"]
    assert await rt.files.read_range(oid, start=0, end=len(payload) - 1) == payload
    assert source.read_bytes() == payload
    # A new orphan whose stored hash matches corrupt bytes must fail native decode.
    await seed_asset(rt, migration.root, "malformed orphan", payload[:80], duration=2)
    bad = await migration.run()
    assert bad.counts.invalid == 1 and not bad.complete and len(conversion.puts) == 1
    await assert_no_holds(conversion)


@pytest.mark.asyncio
@pytest.mark.parametrize("default_root", [False, True])
async def test_cli_uses_configured_root_and_outputs_aggregate_only(
    conversion, monkeypatch, capsys, default_root
):
    from app import config
    from app.core import db
    from app.services.core import configured_managed_files

    migration, rt = conversion.migration, conversion.runtime
    monkeypatch.setattr(
        config.settings,
        "DATABASE_URL",
        rt.engine.url.render_as_string(hide_password=False),
    )
    monkeypatch.setattr(db, "engine", rt.engine)
    monkeypatch.setattr(db, "get_async_session_factory", lambda: rt.sessions)

    async def configured(*_):
        return rt.files

    monkeypatch.setattr(configured_managed_files, "create_managed_files", configured)
    argv = ["--attempt-id", "8de1a6bf-65d1-40d0-bd15-c3a947024a9f"]
    if default_root:
        configured_root = migration.root.parent / "configured-content"
        target = configured_root / "review" / "podcast-clips"
        shutil.copytree(migration.root, target)
        monkeypatch.setattr(config.settings, "CONTENT_ROOT", str(configured_root))
    else:
        argv.extend(["--legacy-root", str(migration.root)])
    assert await command.run(command.parse_args(argv)) == 0
    output = capsys.readouterr().out
    report = json.loads(output)
    assert report["counts"]["verified"] == 2 and not report["complete"]
    assert all(
        value not in output
        for value in (str(migration.root), LOCAL_OWNER, "alice", argv[1])
    )
    assert not conversion.puts and not rt.provider.calls
    await assert_unlinked(conversion)


@pytest.mark.asyncio
async def test_cli_schema_check_refuses_without_upgrade_and_closes(
    conversion, monkeypatch, capsys
):
    import sqlalchemy
    from app import config
    from app.core import db

    rt = conversion.runtime
    monkeypatch.setattr(
        config.settings,
        "DATABASE_URL",
        rt.engine.url.render_as_string(hide_password=False),
    )
    monkeypatch.setattr(db, "engine", rt.engine)
    monkeypatch.setattr(
        sqlalchemy, "inspect", lambda _: SimpleNamespace(get_table_names=lambda: [])
    )
    assert await command.run(command.parse_args([])) == 1
    assert json.loads(capsys.readouterr().out) == {
        "code": "podcast_review_migration.schema_upgrade_required"
    }
    assert not conversion.puts
    await assert_unlinked(conversion)


@pytest.mark.parametrize(
    "value",
    [
        "private invalid input",
        "8DE1A6BF-65D1-40D0-BD15-C3A947024A9F",
        "8de1a6bf65d140d0bd15c3a947024a9f",
        "{8de1a6bf-65d1-40d0-bd15-c3a947024a9f}",
        "",
    ],
)
def test_cli_and_service_reject_noncanonical_attempt_without_echo(
    value, tmp_path, capsys
):
    with pytest.raises(MigrationError, match="invalid_attempt_id"):
        PodcastReviewAssetMigration(None, None, tmp_path, attempt_id=value)
    with pytest.raises(SystemExit):
        command.parse_args(["--attempt-id", value])
    assert capsys.readouterr().err == "podcast_review_migration.invalid_arguments\n"


def test_cli_defaults_and_errors_are_private(monkeypatch, capsys):
    args = command.parse_args([])
    assert not args.apply and args.page_size == 128 and args.attempt_id is None
    for argv in (
        ["--apply"],
        ["--apply", "--expected-fingerprint", "0" * 64],
        ["--page-size", "/private/path"],
        ["--page-size", "257"],
        ["--dry-run", "--acknowledge-offline"],
    ):
        with pytest.raises(SystemExit) as caught:
            command.parse_args(argv)
        assert caught.value.code == 2
        assert capsys.readouterr().err == "podcast_review_migration.invalid_arguments\n"
    attempt = str(uuid4())
    assert (
        command.parse_args(
            [
                "--apply",
                "--expected-fingerprint",
                "0" * 64,
                "--acknowledge-offline",
                "--attempt-id",
                attempt,
            ]
        ).attempt_id
        == attempt
    )

    async def failed(_, *, local_profile_only):
        assert not local_profile_only
        raise OSError("private path /private/path native text and secret provider URL")

    previous = logging.root.manager.disable
    monkeypatch.setattr(command, "run", failed)
    try:
        assert command.main([]) == 1
    finally:
        logging.disable(previous)
    assert json.loads(capsys.readouterr().out) == {
        "code": "podcast_review_migration.operation_failed"
    }
