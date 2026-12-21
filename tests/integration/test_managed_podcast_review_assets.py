"""Scoped Asset ownership/lifetime integration; no router or migration ownership.

Most assertions control only the native boundary, using real SQL, workspaces and
local/fake-S3 publication. PostgreSQL cases require the existing opt-in test URL.
"""

import asyncio
from contextlib import asynccontextmanager
from dataclasses import dataclass, field, replace
from datetime import timedelta
import hashlib
from io import BytesIO
from threading import Event
from uuid import uuid4
import wave

import pytest

from tests.helpers.postgres import postgres_test_url
import pytest_asyncio
from sqlalchemy import delete, event, func, select, text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import IntegrityError, OperationalError
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core.datetime_utils import utc_now
from app.db.pragmas import install_sqlite_pragmas
from app.models.content.podcast_orm import PodcastEpisode, PodcastFeed
from app.models.core.managed_storage_orm import (
    ManagedObject,
    ManagedObjectPublication as Publication,
    ManagedObjectReference as Reference,
)
from app.models.learning.podcast_review_orm import (
    PodcastClipPlan,
    PodcastReviewClip as Clip,
    PodcastReviewClipAsset as Asset,
)
from app.services.core.managed_files import ManagedFiles
from app.services.core.managed_storage import (
    FileIdentity,
    FilesystemObjectStore,
    ManagedStorage,
    StorageError,
)
from app.services.core.observability import ApplicationError
from app.services.core.storage_materialization import DiskBudget
from app.services.core.storage_workspace import StorageWorkspaces
from app.services.learning import managed_podcast_review_assets as assets
from app.services.learning.podcast_review_asset_preparation import (
    ClipPreparationError,
    PreparedClipAudio,
)
from tests.helpers.managed_storage import fake_s3

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]
MATRIX = [
    "sqlite-local",
    "sqlite-s3",
    pytest.param("postgresql-local", marks=pytest.mark.postgres),
    pytest.param("postgresql-s3", marks=pytest.mark.postgres),
]
LOCAL_OWNER = "local-only:profile-123"


def sha(data):
    return hashlib.sha256(data).hexdigest()


@dataclass
class Native:
    outputs: dict[bytes, tuple[bytes, float]] = field(default_factory=dict)
    calls: int = 0

    def prepare(self, source, destination, duration):
        self.calls += 1
        data = source.read_bytes()
        canonical, actual = self.outputs.get(data, (b"canonical/" + data, duration))
        destination.write_bytes(canonical)
        return PreparedClipAudio(
            destination, FileIdentity(len(canonical), sha(canonical)), actual, False
        )


@dataclass
class Runtime:
    owner: assets.ManagedPodcastReviewAssets
    files: ManagedFiles
    sessions: object
    engine: object
    provider: object
    native: Native


@pytest_asyncio.fixture(loop_scope="function")
async def runtime(request, tmp_path, monkeypatch):
    backend, storage = getattr(request, "param", "sqlite-local").split("-")
    admin = None
    schema = None
    if backend == "postgresql":
        raw = postgres_test_url()
        url = make_url(raw)
        assert url.get_backend_name() == "postgresql"
        assert url.host in {"localhost", "127.0.0.1", "::1"}
        assert any(v in (url.database or "").lower() for v in ("test", "rehearsal"))
        schema = "podcast_asset_test_" + uuid4().hex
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
    else:
        url = f"sqlite+aiosqlite:///{(tmp_path / 'clips.db').as_posix()}"
        engine = create_async_engine(url, pool_size=1, max_overflow=0, pool_timeout=0.5)
        install_sqlite_pragmas(engine, database_url=url)
    files = owner = None
    try:
        async with engine.begin() as conn:
            for model in (
                ManagedObject,
                Publication,
                Reference,
                PodcastFeed,
                PodcastEpisode,
                PodcastClipPlan,
                Asset,
                Clip,
            ):
                await conn.run_sync(model.__table__.create)
        sessions = async_sessionmaker(engine, expire_on_commit=False, autoflush=False)
        s3, provider = fake_s3()
        files = ManagedFiles(
            sessions,
            ManagedStorage(
                FilesystemObjectStore(tmp_path / "objects"), s3=s3, default=storage
            ),
        )
        scratch = tmp_path / "work"
        scratch.mkdir()
        files.workspaces = StorageWorkspaces(
            scratch / "preparation",
            DiskBudget(scratch, total_bytes=128 * 1024**2, min_free_bytes=0),
            files.work,
        )
        owner = assets.ManagedPodcastReviewAssets(files, sessions)
        native = Native()

        async def controlled_native(fn, source, destination, **limits):
            assert limits["workspace"].root == source.parent == destination.parent
            assert limits["workspace"].max_bytes >= 64 * 1024**2
            assert 0 < limits["max_rss_bytes"] <= 1024**3
            assert 0 < limits["timeout_seconds"] <= 180
            assert engine.pool.checkedout() == 0
            return await files.work.run(
                native.prepare, source, destination, fn.keywords["expected_duration"]
            )

        monkeypatch.setattr(assets, "run_in_fresh_process", controlled_native)
        yield Runtime(owner, files, sessions, engine, provider, native)
    finally:
        if owner:
            await owner.aclose()
        if files:
            await files.aclose()
        await engine.dispose()
        if admin:
            async with admin.begin() as conn:
                await conn.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))
            await admin.dispose()


async def clip(runtime, owner="alice", *, duration=5.0):
    async with runtime.sessions() as db:
        feed = PodcastFeed(rss_url=f"https://example.test/{uuid4().hex}", title="Feed")
        db.add(feed)
        await db.flush()
        episode = PodcastEpisode(
            feed_id=feed.id, guid=uuid4().hex, title="Episode", audio_url="unused"
        )
        db.add(episode)
        await db.flush()
        plan = PodcastClipPlan(
            user_id=owner,
            episode_id=episode.id,
            session_key="session",
            coverage=1,
            algorithm_version="test",
        )
        db.add(plan)
        await db.flush()
        row = Clip(
            user_id=owner,
            episode_id=episode.id,
            plan_id=plan.id,
            clip_key=uuid4().hex,
            candidate_key="one",
            start_seconds=0,
            end_seconds=duration,
            transcript="Synthetic clip.",
            score=1,
        )
        db.add(row)
        await db.commit()
        return row.id


async def save(runtime, clip_id, data=b"source-one", owner="alice", declared=None):
    return await runtime.owner.save_upload(
        clip_id=clip_id,
        user_id=owner,
        source=BytesIO(data),
        declared_source_sha256=sha(data) if declared is None else declared,
    )


async def state(runtime, clip_id):
    async with runtime.sessions() as db:
        row = await db.get(Clip, clip_id)
        return (
            row.asset_id,
            row.source_sha256,
            row.status,
            row.upload_attempts,
            row.ready_at,
            row.upload_error,
        )


def clean(runtime):
    assert runtime.engine.pool.checkedout() == 0
    assert runtime.files.workspaces.budget.used_bytes == 0
    assert not list(runtime.files.workspaces.root.iterdir())
    assert not runtime.files._publications
    assert not runtime.owner._operations


@pytest.mark.parametrize("runtime", MATRIX, indirect=True)
async def test_owner_mappings_reuse_and_asset_outlives_all_clips(runtime):
    a, b, c = await clip(runtime), await clip(runtime), await clip(runtime, LOCAL_OWNER)
    assert await save(runtime, a) is False
    assert await save(runtime, b) is True
    assert await save(runtime, c, owner=LOCAL_OWNER) is False
    a_state, b_state, c_state = [await state(runtime, v) for v in (a, b, c)]
    assert a_state[0] == b_state[0] != c_state[0]
    read_a = await runtime.owner.resolve(asset_id=a_state[0], user_id="alice")
    read_c = await runtime.owner.resolve(asset_id=c_state[0], user_id=LOCAL_OWNER)
    assert read_a.object_id == read_c.object_id and read_a.validator != read_c.validator
    assert read_a.media_type == "audio/mp4"
    assert (
        await runtime.files.read_range(
            read_a.object_id, start=0, end=read_a.size_bytes - 1
        )
        == b"canonical/source-one"
    )
    with pytest.raises(ApplicationError) as caught:
        await runtime.owner.resolve(asset_id=a_state[0], user_id=LOCAL_OWNER)
    assert caught.value.status_code == 404
    async with runtime.sessions() as db:
        await db.execute(delete(PodcastEpisode))  # Cascades Clip/Plan, not Asset.
        await db.commit()
        assert await db.scalar(select(func.count()).select_from(Clip)) == 0
        assert await db.scalar(select(func.count()).select_from(Asset)) == 2
        refs = (await db.scalars(select(Reference))).all()
        assert {(r.owner_kind, r.owner_id, r.role) for r in refs} == {
            ("podcast_review_audio", str(a_state[0]), "audio"),
            ("podcast_review_audio", str(c_state[0]), "audio"),
        }
    assert await runtime.files.collect(now=utc_now() + timedelta(days=60)) == 0
    assert await runtime.owner.resolve(asset_id=a_state[0], user_id="alice") == read_a
    assert (
        await runtime.owner.resolve(asset_id=c_state[0], user_id=LOCAL_OWNER) == read_c
    )
    clean(runtime)


@pytest.mark.parametrize("runtime", MATRIX, indirect=True)
async def test_equal_bytes_from_another_domain_keep_review_media_type(
    runtime, tmp_path
):
    source = tmp_path / "other-domain-canonical"
    source.write_bytes(b"canonical/source-one")
    published = await runtime.files.publish(
        source, operation_key="other-domain", content_type="application/octet-stream"
    )
    async with runtime.sessions() as db:
        await runtime.files.attach(
            db,
            published.object_id,
            owner_kind="content_publication",
            owner_id="other-domain",
            role="source",
        )
        await runtime.files.release_publication(db, "other-domain")
        await db.commit()
    a = await clip(runtime)
    assert await save(runtime, a) is False
    aid = (await state(runtime, a))[0]
    admitted = await runtime.owner.resolve(asset_id=aid, user_id="alice")
    assert admitted.object_id == published.object_id
    assert admitted.media_type == "audio/mp4"
    assert published.receipt.content_type == "application/octet-stream"
    assert (
        await runtime.files.read_range(
            admitted.object_id, start=0, end=admitted.size_bytes - 1
        )
        == source.read_bytes()
    )
    async with runtime.sessions() as db:
        assert await db.scalar(select(func.count()).select_from(ManagedObject)) == 1
        assert await db.scalar(select(func.count()).select_from(Reference)) == 2
    clean(runtime)


async def test_recent_capture_upload_checks_frozen_hash_and_becomes_readable(runtime):
    from app.models.learning.podcast_review_schemas import PodcastRecentClipRequest
    from app.services.learning.podcast_review_service import create_recent_clip

    source = b"frozen-recent-pcm-wav"
    async with runtime.sessions() as db:
        feed = PodcastFeed(rss_url="https://example.test/recent", title="Feed")
        db.add(feed)
        await db.flush()
        episode = PodcastEpisode(
            feed_id=feed.id, guid="recent", title="Episode", audio_url="unused"
        )
        db.add(episode)
        await db.flush()
        row = await create_recent_clip(
            db,
            user_id="alice",
            episode_id=episode.id,
            request=PodcastRecentClipRequest(
                capture_id="recent-upload-test",
                learning_language="en",
                content_language="und",
                start_seconds=30,
                end_seconds=45,
                transcript="This is the frozen capture.",
                source_sha256=sha(source),
            ),
        )
        await db.commit()
        clip_id = row.id
    with pytest.raises(ApplicationError) as caught:
        await save(runtime, clip_id, b"different-capture")
    assert caught.value.code == "podcast.clip.upload.conflict"
    assert (await state(runtime, clip_id))[0] is None
    assert await save(runtime, clip_id, source) is False
    ready = await state(runtime, clip_id)
    assert ready[1:3] == (sha(source), "ready_new")
    assert ready[4] is not None
    admitted = await runtime.owner.resolve(asset_id=ready[0], user_id="alice")
    assert (
        await runtime.files.read_range(
            admitted.object_id, start=0, end=admitted.size_bytes - 1
        )
        == b"canonical/" + source
    )
    assert await save(runtime, clip_id, source) is True
    assert await state(runtime, clip_id) == ready
    clean(runtime)


async def test_source_precedes_canonical_and_second_source_does_not_replace_mapping(
    runtime,
):
    a, b, c, d = [await clip(runtime) for _ in range(4)]
    runtime.native.outputs[b"a"] = (b"canonical-a", 5)
    runtime.native.outputs[b"b"] = (b"canonical-a", 5)
    assert await save(runtime, a, b"a") is False
    assert await save(runtime, b, b"b") is True
    aid = (await state(runtime, a))[0]
    assert (await state(runtime, b))[:2] == (aid, sha(b"b"))
    async with runtime.sessions() as db:
        assert (await db.get(Asset, aid)).source_sha256 == sha(b"a")
    # B was canonical reuse, NOT an owner/source mapping overwrite/alias.
    runtime.native.outputs[b"b"] = (b"canonical-b", 5)
    assert await save(runtime, c, b"b") is False
    bid = (await state(runtime, c))[0]
    assert bid != aid
    # A's verified source still selects original A, even if an encoder changes.
    runtime.native.outputs[b"a"] = (b"canonical-b", 5)
    assert await save(runtime, d, b"a") is True
    assert (await state(runtime, d))[0] == aid
    clean(runtime)


@pytest.mark.parametrize("source_match", [True, False], ids=["source", "canonical"])
async def test_selected_asset_duration_not_discarded_candidate(runtime, source_match):
    a = await clip(runtime, duration=5)
    b = await clip(runtime, duration=10)
    runtime.native.outputs[b"a"] = (b"one-canonical", 5)
    runtime.native.outputs[b"b"] = (b"one-canonical", 10)
    await save(runtime, a, b"a")
    with pytest.raises(ApplicationError) as caught:
        await save(runtime, b, b"a" if source_match else b"b")
    assert caught.value.code == "podcast.clip.upload.duration.mismatch"
    assert caught.value.status_code == 422
    assert (await state(runtime, b))[0] is None
    assert (await state(runtime, b))[5] == "upload_duration_mismatch"
    clean(runtime)


async def test_verified_ready_replay_preserves_review_status_and_attempts(runtime):
    a = await clip(runtime)
    await save(runtime, a)
    async with runtime.sessions() as db:
        (await db.get(Clip, a)).status = "scheduled"
        await db.commit()
    before = await state(runtime, a)
    assert await save(runtime, a) is True
    assert await state(runtime, a) == before
    for data, declared, status in (
        (b"forged", sha(b"source-one"), 422),
        (b"different", sha(b"different"), 409),
        (b"", sha(b""), 422),
    ):
        with pytest.raises(ApplicationError) as caught:
            await save(runtime, a, data, declared=declared)
        assert caught.value.status_code == status
        assert await state(runtime, a) == before
    clean(runtime)


async def test_upload_stages_bounded_reads_before_trusting_declared_hash(
    runtime, monkeypatch
):
    a = await clip(runtime)
    sizes = []

    class Source(BytesIO):
        def read(self, size=-1):
            assert 0 < size <= 64 * 1024
            sizes.append(size)
            return super().read(size)

    data = b"x" * (130 * 1024)
    with pytest.raises(ApplicationError) as caught:
        await runtime.owner.save_upload(
            clip_id=a,
            user_id="alice",
            source=Source(data),
            declared_source_sha256="0" * 64,
        )
    assert caught.value.status_code == 422 and len(sizes) >= 3
    assert runtime.native.calls == 0
    assert (await state(runtime, a))[5] == "upload_hash_mismatch"
    clean(runtime)


@pytest.mark.parametrize(
    "damage",
    [
        "legacy",
        "missing-ref",
        "wrong-ref",
        "retired",
        "mime",
        "size",
        "hash",
        "receipt",
    ],
)
async def test_known_incomplete_never_falls_back_or_rebinds(
    runtime, damage, monkeypatch
):
    a, b = await clip(runtime), await clip(runtime)
    await save(runtime, a)
    aid = (await state(runtime, a))[0]
    admitted = await runtime.owner.resolve(asset_id=aid, user_id="alice")
    async with runtime.sessions() as db:
        row = await db.get(Asset, aid)
        obj = await db.get(ManagedObject, admitted.object_id)
        if damage == "legacy":
            row.managed_object_id, row.relative_path = None, "do-not-open.m4a"
        elif damage == "missing-ref":
            await db.execute(delete(Reference))
        elif damage == "wrong-ref":
            ref = (await db.scalars(select(Reference))).one()
            ref.owner_id = "not-the-asset-id"
        elif damage == "retired":
            obj.state = "retired"
        elif damage == "mime":
            row.mime_type = "application/octet-stream"
        elif damage == "size":
            row.byte_size += 1
        elif damage == "hash":
            row.sha256 = "0" * 64
        elif damage == "receipt":
            obj.receipt_json = {**obj.receipt_json, "sha256": "0" * 64}
        await db.commit()

    def forbidden(*args, **kwargs):
        pytest.fail("Known incomplete Asset must not invoke byte/path/provider work")

    monkeypatch.setattr(runtime.files.storage, "publish", forbidden)
    monkeypatch.setattr(runtime.files.storage, "open_read", forbidden)
    monkeypatch.setattr(runtime.files.storage, "read_range", forbidden)
    for action in (
        runtime.owner.resolve(asset_id=aid, user_id="alice"),
        save(runtime, b),
        save(runtime, a),
    ):
        with pytest.raises(ApplicationError) as caught:
            await action
        assert caught.value.status_code == 409
    assert (await state(runtime, b))[0] is None
    clean(runtime)


async def test_unknown_and_foreign_clip_do_not_read_upload(runtime):
    a = await clip(runtime)

    class Forbidden(BytesIO):
        def seek(self, *args):
            pytest.fail("Foreign Clip must be rejected before staging")

    for clip_id, user_id in ((a, "other"), (99999, "alice")):
        with pytest.raises(ApplicationError) as caught:
            await runtime.owner.save_upload(
                clip_id=clip_id,
                user_id=user_id,
                source=Forbidden(b"x"),
                declared_source_sha256=sha(b"x"),
            )
        assert caught.value.status_code == 404
    with pytest.raises(ApplicationError) as caught:
        await runtime.owner.resolve(asset_id=99999, user_id="alice")
    assert caught.value.status_code == 404
    clean(runtime)


@pytest.mark.parametrize(
    "ambiguous", [False, True], ids=["rollback", "ambiguous-commit"]
)
async def test_link_reference_release_commit_atomically_and_abandon_preserves_success(
    runtime, monkeypatch, ambiguous
):
    a = await clip(runtime)
    original_sessions = runtime.owner._sessions
    injected = 0

    @asynccontextmanager
    async def faulty_sessions():
        nonlocal injected
        async with original_sessions() as db:
            commit = db.commit

            async def fail_activation():
                nonlocal injected
                if not injected and await db.scalar(
                    select(func.count()).select_from(Asset)
                ):
                    injected += 1
                    if ambiguous:
                        await commit()
                    raise OperationalError(
                        "private SQL", {}, RuntimeError("private path")
                    )
                await commit()

            db.commit = fail_activation
            yield db

    monkeypatch.setattr(runtime.owner, "_sessions", faulty_sessions)
    with pytest.raises(ApplicationError) as caught:
        await save(runtime, a)
    assert caught.value.status_code == 503 and caught.value.retryable
    assert "private" not in str(caught.value)
    assert injected == 1
    actual = await state(runtime, a)
    async with runtime.sessions() as db:
        assert await db.scalar(select(func.count()).select_from(Asset)) == int(
            ambiguous
        )
        assert await db.scalar(select(func.count()).select_from(Reference)) == int(
            ambiguous
        )
        assert set(await db.scalars(select(Publication.state))) == {"released"}
        obj = (await db.scalars(select(ManagedObject))).one()
        assert obj.state == ("ready" if ambiguous else "retired")
    if ambiguous:
        assert actual[2:4] == ("ready_new", 1)
        assert actual[5] is None
        await runtime.owner.resolve(asset_id=actual[0], user_id="alice")
        assert await save(runtime, a) is True
        assert await state(runtime, a) == actual
    else:
        assert actual[0] is None and actual[2:4] == ("upload_failed", 1)
    clean(runtime)


async def test_unrelated_integrity_error_is_not_retried(runtime, monkeypatch):
    a = await clip(runtime)
    calls = 0

    async def fail(*args, **kwargs):
        nonlocal calls
        calls += 1
        raise IntegrityError("SQL", {}, RuntimeError("unrelated private FK failure"))

    monkeypatch.setattr(runtime.files, "attach", fail)
    with pytest.raises(ApplicationError) as caught:
        await save(runtime, a)
    assert calls == 1 and caught.value.status_code == 503
    assert (await state(runtime, a))[0] is None
    clean(runtime)


async def test_pool_one_native_and_provider_phases_release_sql_and_recheck_clip(
    runtime, monkeypatch
):
    a = await clip(runtime)
    entered, release = Event(), Event()
    publish = runtime.files.storage.publish

    def blocked(*args):
        assert runtime.engine.pool.checkedout() == 0
        entered.set()
        assert release.wait(10)
        return publish(*args)

    monkeypatch.setattr(runtime.files.storage, "publish", blocked)
    task = asyncio.create_task(save(runtime, a))
    try:
        assert await asyncio.to_thread(entered.wait, 5)
        assert runtime.engine.pool.checkedout() == 0
        async with runtime.sessions() as db:
            assert await db.scalar(text("SELECT 1")) == 1
            (await db.get(Clip, a)).end_seconds = 10
            await db.commit()
    finally:
        release.set()
    with pytest.raises(ApplicationError) as caught:
        await task
    assert caught.value.code == "podcast.clip.upload.duration.mismatch"
    assert (await state(runtime, a))[0] is None
    clean(runtime)


async def test_cancel_provider_holds_workspace_and_publication_until_drained(
    runtime, monkeypatch
):
    a = await clip(runtime)
    entered, release = Event(), Event()
    publish = runtime.files.storage.publish

    def blocked(*args):
        entered.set()
        assert release.wait(10)
        return publish(*args)

    monkeypatch.setattr(runtime.files.storage, "publish", blocked)
    task = asyncio.create_task(save(runtime, a))
    try:
        assert await asyncio.to_thread(entered.wait, 5)
        task.cancel()
        await asyncio.sleep(0)
        task.cancel()
        await asyncio.sleep(0)
        assert not task.done()
        assert runtime.files.workspaces.budget.used_bytes == assets.CLIP_WORKSPACE_BYTES
        async with runtime.sessions() as db:
            assert set(await db.scalars(select(Publication.state))) == {"pending"}
    finally:
        release.set()
    with pytest.raises(asyncio.CancelledError):
        await task
    async with runtime.sessions() as db:
        assert set(await db.scalars(select(Publication.state))) == {"released"}
        assert set(await db.scalars(select(ManagedObject.state))) == {"retired"}
        assert await db.scalar(select(func.count()).select_from(Asset)) == 0
    assert (await state(runtime, a))[2:4] == ("awaiting_upload", 0)
    clean(runtime)


async def test_two_native_owners_reject_third_and_shutdown_drains_before_files_close(
    runtime, monkeypatch
):
    a, b, c = [await clip(runtime) for _ in range(3)]
    entered, draining, release = asyncio.Event(), asyncio.Event(), asyncio.Event()
    active = stopped = 0

    async def native(*args, **kwargs):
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

    monkeypatch.setattr(assets, "run_in_fresh_process", native)
    tasks = [asyncio.create_task(save(runtime, value)) for value in (a, b)]
    closing = None
    try:
        await asyncio.wait_for(entered.wait(), 5)
        with pytest.raises(ApplicationError) as caught:
            await save(runtime, c)
        assert caught.value.status_code == 503 and caught.value.retryable
        closing = asyncio.create_task(runtime.owner.aclose())
        await asyncio.wait_for(draining.wait(), 5)
        closing.cancel()
        await asyncio.sleep(0)
        closing.cancel()
        await asyncio.sleep(0)
        assert not closing.done() and not runtime.files._closed
        assert (
            runtime.files.workspaces.budget.used_bytes
            == 2 * assets.CLIP_WORKSPACE_BYTES
        )
    finally:
        release.set()
        await asyncio.gather(
            *tasks, *([closing] if closing else []), return_exceptions=True
        )
    await runtime.owner.aclose()
    clean(runtime)


async def test_cancel_preflight_including_provisional_driver_checkout(
    runtime, monkeypatch
):
    a = await clip(runtime)
    entered, release = asyncio.Event(), asyncio.Event()
    original = runtime.owner._sessions
    exits = []

    @asynccontextmanager
    async def delayed():
        entered.set()
        await release.wait()
        async with original() as db:
            try:
                yield db
            finally:
                exits.append(True)

    monkeypatch.setattr(runtime.owner, "_sessions", delayed)
    task = asyncio.create_task(save(runtime, a))
    try:
        await asyncio.wait_for(entered.wait(), 5)
        task.cancel()
        await asyncio.sleep(0)
        task.cancel()
        await asyncio.sleep(0)
        assert not task.done() and runtime.owner._operations
        assert runtime.files.workspaces.budget.used_bytes == 0
    finally:
        release.set()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert exits == [True]
    clean(runtime)


async def test_receipt_identity_must_match_prepared(runtime, monkeypatch):
    a = await clip(runtime)
    publish = runtime.files.publish

    async def wrong(*args, **kwargs):
        value = await publish(*args, **kwargs)
        return replace(value, receipt=replace(value.receipt, sha256="0" * 64))

    monkeypatch.setattr(runtime.files, "publish", wrong)
    with pytest.raises(ApplicationError) as caught:
        await save(runtime, a)
    assert caught.value.status_code == 503
    async with runtime.sessions() as db:
        assert await db.scalar(select(func.count()).select_from(Reference)) == 0
        assert set(await db.scalars(select(Publication.state))) == {"released"}
    clean(runtime)


@pytest.mark.parametrize(
    "code",
    [
        "ffmpeg_unavailable",
        "ffprobe_unavailable",
        "normalize_failed",
        "upload_decode_unsupported",
    ],
)
async def test_native_errors_are_safe_and_validation_is_not_retryable(
    runtime, monkeypatch, code
):
    a = await clip(runtime)

    async def fail(*args, **kwargs):
        raise ClipPreparationError(code)

    monkeypatch.setattr(assets, "run_in_fresh_process", fail)
    with pytest.raises(ApplicationError) as caught:
        await save(runtime, a)
    validation = code == "upload_decode_unsupported"
    assert caught.value.status_code == (422 if validation else 503)
    assert caught.value.retryable is not validation
    assert (await state(runtime, a))[5] == code
    clean(runtime)


async def test_recovery_keyset_exact_requests_only_and_never_revives_http_upload(
    runtime, tmp_path
):
    source = tmp_path / "recovery-input"
    source.write_bytes(b"journaled audio")
    published = await runtime.files.publish(
        source, operation_key="operator:keep", content_type="audio/mp4"
    )
    exact = [f"podcast-review-upload:{i:032x}" for i in range(260)]
    invalid = [
        "podcast-review-upload:" + "a" * 31,
        "podcast-review-upload:" + "B" * 32,
        "podcast-review-upload:" + "c" * 32 + "/audio",
        "podcast-review-upload:migration:" + "d" * 32,
        "podcast-review-upload:" + "e" * 32 + "\n",
    ]
    failed, released = [f"podcast-review-upload:{i:032x}" for i in (800, 801)]
    async with runtime.sessions() as db:
        for i, key in enumerate(exact + invalid + [failed, released]):
            db.add(
                Publication(
                    operation_key=key,
                    object_id=published.object_id,
                    content_type="audio/mp4",
                    state="failed"
                    if key == failed
                    else "released"
                    if key == released
                    else "ready"
                    if i % 2
                    else "pending",
                )
            )
        await db.commit()
    assert await runtime.owner.recover() == 260
    assert await runtime.owner.recover() == 0
    async with runtime.sessions() as db:
        states = dict(
            (
                await db.execute(select(Publication.operation_key, Publication.state))
            ).all()
        )
    assert all(
        states[key] == ("released" if i % 2 else "failed")
        for i, key in enumerate(exact)
    )
    assert all(states[key] in {"pending", "ready"} for key in invalid)
    assert states[failed] == "failed" and states[released] == "released"
    with pytest.raises(StorageError):
        await runtime.files.publish(
            source, operation_key=exact[0], content_type="audio/mp4"
        )
    clean(runtime)


@pytest.mark.postgres
@pytest.mark.parametrize(
    "runtime", ["postgresql-local", "postgresql-s3"], indirect=True
)
@pytest.mark.parametrize("collision", ["source", "canonical"])
async def test_postgres_unique_winner_restarts_clip_lock_before_sorted_object_locks(
    runtime, monkeypatch, collision
):
    a, b = await clip(runtime), await clip(runtime)
    native_calls = 0

    async def native(fn, source, destination, **kwargs):
        nonlocal native_calls
        native_calls += 1
        data = (
            b"canonical-common"
            if collision == "canonical"
            else f"canonical-{native_calls}".encode()
        )
        await runtime.files.work.run(destination.write_bytes, data)
        return PreparedClipAudio(
            destination, FileIdentity(len(data), sha(data)), 5, False
        )

    monkeypatch.setattr(assets, "run_in_fresh_process", native)
    publish = runtime.files.publish
    published_count = 0
    both_published, both_selected = asyncio.Event(), asyncio.Event()

    async def published_barrier(*args, **kwargs):
        nonlocal published_count
        result = await publish(*args, **kwargs)
        published_count += 1
        if published_count == 2:
            both_published.set()
        await asyncio.wait_for(both_published.wait(), 8)
        return result

    monkeypatch.setattr(runtime.files, "publish", published_barrier)
    find = runtime.owner._find_asset
    selected = []
    trace = {}
    connection_owners = {}

    async def selected_barrier(*args):
        result = await find(*args)
        if both_published.is_set():
            selected.append(result.id if result is not None else None)
            if len(selected) <= 2:
                assert result is None
                if len(selected) == 2:
                    both_selected.set()
                await asyncio.wait_for(both_selected.wait(), 8)
        return result

    monkeypatch.setattr(runtime.owner, "_find_asset", selected_barrier)

    def record(_conn, _cursor, statement, *_):
        if not both_published.is_set():
            return
        kind = None
        if "FROM podcast_review_clips" in statement and "FOR UPDATE" in statement:
            kind = "clip-lock"
            connection_owners[id(_conn)] = asyncio.current_task()
        elif (
            "FROM managed_objects" in statement
            and "ORDER BY managed_objects.id" in statement
        ):
            kind = "ordered-objects"
        elif statement.startswith("INSERT INTO podcast_review_clip_assets"):
            kind = "insert"
        if kind:
            trace.setdefault(asyncio.current_task(), []).append(kind)

    def rollback(_conn):
        if both_published.is_set():
            owner = connection_owners.get(id(_conn), asyncio.current_task())
            trace.setdefault(owner, []).append("rollback")

    event.listen(runtime.engine.sync_engine, "before_cursor_execute", record)
    event.listen(runtime.engine.sync_engine, "rollback", rollback)
    try:
        results = await asyncio.wait_for(
            asyncio.gather(
                save(runtime, a, b"same" if collision == "source" else b"a"),
                save(runtime, b, b"same" if collision == "source" else b"b"),
            ),
            15,
        )
    finally:
        event.remove(runtime.engine.sync_engine, "before_cursor_execute", record)
        event.remove(runtime.engine.sync_engine, "rollback", rollback)
    assert sorted(results) == [False, True]
    aid = (await state(runtime, a))[0]
    assert aid == (await state(runtime, b))[0]
    assert selected[:2] == [None, None] and selected[2:] == [aid]
    retries = [steps for steps in trace.values() if steps.count("clip-lock") == 2]
    assert len(retries) == 1
    steps = retries[0]
    failed_insert = steps.index("insert")
    rolled_back = steps.index("rollback", failed_insert)
    new_clip_lock = steps.index("clip-lock", rolled_back)
    assert new_clip_lock < steps.index("ordered-objects", new_clip_lock)
    async with runtime.sessions() as db:
        assert await db.scalar(select(func.count()).select_from(Asset)) == 1
        assert await db.scalar(select(func.count()).select_from(Reference)) == 1
        assert set(await db.scalars(select(Publication.state))) == {"released"}
    clean(runtime)


async def test_failed_marking_cannot_downgrade_concurrent_success(runtime, monkeypatch):
    a = await clip(runtime)
    entered, release = asyncio.Event(), asyncio.Event()
    native = assets.run_in_fresh_process

    async def failing(fn, source, destination, **kwargs):
        if source.read_bytes() == b"fail":
            entered.set()
            await release.wait()
            raise ClipPreparationError("upload_decode_unsupported")
        return await native(fn, source, destination, **kwargs)

    monkeypatch.setattr(assets, "run_in_fresh_process", failing)
    loser = asyncio.create_task(save(runtime, a, b"fail"))
    try:
        await asyncio.wait_for(entered.wait(), 5)
        assert await save(runtime, a, b"success") is False
        before = await state(runtime, a)
    finally:
        release.set()
    with pytest.raises(ApplicationError):
        await loser
    assert await state(runtime, a) == before
    assert before[2:4] == ("ready_new", 1)
    clean(runtime)


@pytest.mark.parametrize("mutation", ["delete", "owner", "incomplete"])
async def test_final_activation_rechecks_clip_identity_and_state(
    runtime, monkeypatch, mutation
):
    a = await clip(runtime)
    publish = runtime.files.publish

    async def changed(*args, **kwargs):
        result = await publish(*args, **kwargs)
        async with runtime.sessions() as db:
            row = await db.get(Clip, a)
            if mutation == "delete":
                # Server-side deletion avoids loading unrelated review tables;
                # this fixture deliberately owns only the storage slice.
                await db.execute(delete(Clip).where(Clip.id == a))
            elif mutation == "owner":
                row.user_id = "someone-else"
            else:
                row.source_sha256 = "f" * 64
            await db.commit()
        return result

    monkeypatch.setattr(runtime.files, "publish", changed)
    with pytest.raises(ApplicationError) as caught:
        await save(runtime, a)
    assert caught.value.status_code == (409 if mutation == "incomplete" else 404)
    async with runtime.sessions() as db:
        assert await db.scalar(select(func.count()).select_from(Asset)) == 0
        assert await db.scalar(select(func.count()).select_from(Reference)) == 0
        assert set(await db.scalars(select(Publication.state))) == {"released"}
    clean(runtime)


async def test_cancel_staging_retains_source_and_memory_until_read_finishes(runtime):
    a = await clip(runtime)
    entered, release = Event(), Event()

    class Blocking(BytesIO):
        def read(self, size=-1):
            entered.set()
            assert release.wait(10)
            assert not self.closed
            return super().read(size)

    source = Blocking(b"source")
    task = asyncio.create_task(
        runtime.owner.save_upload(
            clip_id=a,
            user_id="alice",
            source=source,
            declared_source_sha256=sha(b"source"),
        )
    )
    try:
        assert await asyncio.to_thread(entered.wait, 5)
        assert runtime.engine.pool.checkedout() == 0
        task.cancel()
        await asyncio.sleep(0)
        task.cancel()
        await asyncio.sleep(0)
        assert not task.done() and not source.closed
        assert runtime.files.workspaces.budget.used_bytes == assets.CLIP_WORKSPACE_BYTES
        assert runtime.files.read_cache.used_bytes == 3 * 64 * 1024
        async with runtime.sessions() as db:
            assert await db.scalar(text("SELECT 1")) == 1
    finally:
        release.set()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert not source.closed  # The caller, not this service, owns the input.
    source.close()
    clean(runtime)


async def test_workspace_refusal_is_retryable_and_never_stages_input(
    runtime, monkeypatch
):
    a = await clip(runtime)

    def no_disk(*args, **kwargs):
        raise StorageError("storage.capacity_exhausted")

    monkeypatch.setattr(runtime.files.workspaces.budget, "reserve", no_disk)
    with pytest.raises(ApplicationError) as caught:
        await save(runtime, a)
    assert caught.value.status_code == 503 and caught.value.retryable
    assert runtime.native.calls == 0
    assert (await state(runtime, a))[5] == "normalize_failed"
    clean(runtime)


async def test_cancel_final_sql_drains_commit_then_releases_hold(runtime, monkeypatch):
    a = await clip(runtime)
    entered, release = asyncio.Event(), asyncio.Event()
    sessions = runtime.owner._sessions

    @asynccontextmanager
    async def delayed_commit():
        async with sessions() as db:
            commit = db.commit

            async def gated():
                if not entered.is_set() and await db.scalar(
                    select(func.count()).select_from(Asset)
                ):
                    entered.set()
                    await release.wait()
                await commit()

            db.commit = gated
            yield db

    monkeypatch.setattr(runtime.owner, "_sessions", delayed_commit)
    task = asyncio.create_task(save(runtime, a))
    try:
        await asyncio.wait_for(entered.wait(), 5)
        task.cancel()
        await asyncio.sleep(0)
        task.cancel()
        await asyncio.sleep(0)
        assert not task.done()
        assert runtime.files.workspaces.budget.used_bytes == assets.CLIP_WORKSPACE_BYTES
    finally:
        release.set()
    with pytest.raises(asyncio.CancelledError):
        await task
    current = await state(runtime, a)
    assert current[2:4] == ("ready_new", 1)
    await runtime.owner.resolve(asset_id=current[0], user_id="alice")
    async with runtime.sessions() as db:
        assert set(await db.scalars(select(Publication.state))) == {"released"}
        assert set(await db.scalars(select(ManagedObject.state))) == {"ready"}
    clean(runtime)


async def test_recovery_drains_current_page_on_shutdown_and_excludes_uploads(
    runtime, tmp_path, monkeypatch
):
    a = await clip(runtime)
    source = tmp_path / "recovery"
    source.write_bytes(b"canonical")
    published = await runtime.files.publish(
        source, operation_key="operator:owner", content_type="audio/mp4"
    )
    keys = [f"podcast-review-upload:{i:032x}" for i in range(130)]
    async with runtime.sessions() as db:
        db.add_all(
            [
                Publication(
                    operation_key=k,
                    object_id=published.object_id,
                    content_type="audio/mp4",
                    state="ready",
                )
                for k in keys
            ]
        )
        await db.commit()
    entered, release = asyncio.Event(), asyncio.Event()
    abandon = runtime.files.abandon_publication

    async def blocked(*args, **kwargs):
        if not entered.is_set():
            entered.set()
            await release.wait()
        await abandon(*args, **kwargs)

    monkeypatch.setattr(runtime.files, "abandon_publication", blocked)
    recovering = asyncio.create_task(runtime.owner.recover())
    closing = None
    try:
        await asyncio.wait_for(entered.wait(), 5)
        with pytest.raises(ApplicationError) as caught:
            await save(runtime, a)
        assert caught.value.status_code == 503 and caught.value.retryable
        closing = asyncio.create_task(runtime.owner.aclose())
        await asyncio.sleep(0)
        closing.cancel()
        recovering.cancel()
        await asyncio.sleep(0)
        closing.cancel()
        recovering.cancel()
        await asyncio.sleep(0)
        assert not closing.done() and not recovering.done()
    finally:
        release.set()
        await asyncio.gather(
            recovering, *([closing] if closing else []), return_exceptions=True
        )
    async with runtime.sessions() as db:
        released = await db.scalar(
            select(func.count())
            .select_from(Publication)
            .where(Publication.state == "released")
        )
        assert released == 128
    clean(runtime)


@pytest.mark.parametrize("late_failure", [False, True])
async def test_real_sqlite_driver_initialization_is_drained_on_cancel(
    runtime, late_failure
):
    a = await clip(runtime)
    entered, release = Event(), Event()
    exited = []

    def blocking_function():
        entered.set()
        try:
            assert release.wait(10)
            if late_failure:
                raise RuntimeError("private driver initialization failure")
            return 1
        finally:
            exited.append(True)

    def connect(connection, _record):
        async def initialize(raw):
            await raw.create_function("clip_checkout_gate", 0, blocking_function)
            cursor = await raw.execute("SELECT clip_checkout_gate()")
            await cursor.close()

        connection.run_async(initialize)

    await runtime.engine.dispose()  # Exercise a NEW provisional driver, not pool reuse.
    event.listen(runtime.engine.sync_engine, "connect", connect)
    task = asyncio.create_task(save(runtime, a))
    try:
        assert await asyncio.to_thread(entered.wait, 5)
        task.cancel()
        await asyncio.sleep(0)
        task.cancel()
        await asyncio.sleep(0)
        assert not task.done() and not exited
        assert runtime.files.workspaces.budget.used_bytes == 0
    finally:
        release.set()
        try:
            with pytest.raises(asyncio.CancelledError):
                await task
        finally:
            event.remove(runtime.engine.sync_engine, "connect", connect)
    assert exited == [True]
    clean(runtime)


async def test_single_real_fresh_worker_save_resolve_smoke(runtime, monkeypatch):
    from app.services.core.process_isolation import run_in_fresh_process
    from app.services.learning.podcast_review_asset_preparation import (
        _resolve_media_tools,
    )

    try:
        _resolve_media_tools()
    except ClipPreparationError:
        pytest.skip("FFmpeg/ffprobe unavailable for one native worker smoke")
    monkeypatch.setattr(assets, "run_in_fresh_process", run_in_fresh_process)
    source = BytesIO()
    with wave.open(source, "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(32000)
        wav.writeframes(b"\x00\x00" * 32000)
    a = await clip(runtime, duration=1)
    assert await save(runtime, a, source.getvalue()) is False
    aid = (await state(runtime, a))[0]
    admitted = await runtime.owner.resolve(asset_id=aid, user_id="alice")
    data = await runtime.files.read_range(
        admitted.object_id, start=0, end=admitted.size_bytes - 1
    )
    assert sha(data) == admitted.sha256 and data[4:8] == b"ftyp"
    clean(runtime)


async def test_selected_asset_nonfinite_or_out_of_bounds_duration_fails(runtime):
    a = await clip(runtime)
    await save(runtime, a)
    aid = (await state(runtime, a))[0]
    for duration in (-1, float("inf"), 30.51):
        b = await clip(runtime)
        async with runtime.sessions() as db:
            (await db.get(Asset, aid)).duration_seconds = duration
            await db.commit()
        with pytest.raises(ApplicationError) as caught:
            await save(runtime, b)
        assert caught.value.status_code == 422
        assert caught.value.code == "podcast.clip.upload.duration.invalid"
        assert (await state(runtime, b))[0] is None
    clean(runtime)
