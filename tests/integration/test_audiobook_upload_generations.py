# ruff: noqa: F811 -- shared parameterized database fixture.
"""Accepted sessions, not matching package fingerprints, own audiobook work."""

import asyncio
from contextlib import asynccontextmanager
from contextvars import ContextVar
from types import SimpleNamespace
import threading

import pytest
import pytest_asyncio
from sqlalchemy import select

from app.config import Settings
from app.models.content.content_orm import ContentSource, SourceItem, SourceItemUnit
from app.models.content.content_upload_orm import (
    ContentUploadAsset,
    ContentUploadClaim,
    ContentUploadSession,
    ContentUploadSessionFile,
)
from app.models.content.library_entry_orm import LibraryEntry
from app.services.content.core.resource_paths import ContentResourcePaths
from app.services.content.upload.adapters import AudiobookUploadAdapter
from app.services.content.upload.audiobook_validation import validate_audiobook_package
from app.services.content.upload import module as upload_module
from app.services.content.upload.module import ContentUploadModule
from app.services.content.upload.store import (
    ContentUploadInsufficientStorageError,
    FilesystemContentUploadStore,
)
from tests.integration.test_library_entries import library_database  # noqa: F401
from tests.test_audiobook_upload_session_unit import (
    _create_request,
    _index_runner,
    _pcm_wav_bytes,
)

pytestmark = pytest.mark.integration


@pytest_asyncio.fixture(loop_scope="function")
async def audio(library_database, tmp_path):
    engine, sessions = library_database
    async with engine.begin() as connection:
        for model in (
            ContentSource,
            SourceItem,
            SourceItemUnit,
            LibraryEntry,
            ContentUploadAsset,
            ContentUploadClaim,
            ContentUploadSession,
            ContentUploadSessionFile,
        ):
            await connection.run_sync(model.__table__.create)
    in_session = ContextVar("in_audio_sql", default=False)

    @asynccontextmanager
    async def factory():
        async with sessions() as db:
            token = in_session.set(True)
            try:
                yield db
            finally:
                in_session.reset(token)

    config = Settings(
        _env_file=None,
        CONTENT_ROOT=str(tmp_path / "content"),
        CONTENT_UPLOAD_MIN_FREE_BYTES=0,
        CONTENT_UPLOAD_MAX_ACTIVE_GLOBAL=8,
        CONTENT_UPLOAD_MAX_ACTIVE_PER_USER=8,
        CONTENT_UPLOAD_RATE_LIMIT_PER_HOUR=100,
    )
    store = FilesystemContentUploadStore(
        ContentResourcePaths.from_root(config.content_root)
    )
    runtime = SimpleNamespace(session_factory=factory, store=store)

    async def validate(files, input_kind, original_name, work_dir, max_bytes):
        assert not in_session.get()
        return await asyncio.to_thread(
            validate_audiobook_package,
            files,
            input_kind=input_kind,
            original_name=original_name,
            work_dir=work_dir,
            max_bytes=max_bytes,
        )

    owners = [
        ContentUploadModule(
            session_factory=factory,
            store=store,
            config=config,
            schedule_background=False,
            audiobook_validation_runner=validate,
            audiobook_index_runner=_index_runner(runtime),
        )
        for _ in range(2)
    ]

    async def receive(user="alice"):
        payload = _pcm_wav_bytes()
        created = await owners[0].create_session(
            user_id=user, request=_create_request("fixture.wav", len(payload))
        )
        await owners[0].append_session_chunk(
            user_id=user,
            session_id=created.session_id,
            file_id=created.files[0].file_id,
            offset=0,
            payload=payload,
        )
        await owners[0].complete_session(user_id=user, session_id=created.session_id)
        return created.session_id

    async def claim(session_id, user="alice", owner=0):
        return await owners[owner]._claim_audiobook_package(
            session_id=session_id,
            user_id=user,
            fingerprint="a" * 64,
            size_bytes=len(_pcm_wav_bytes()),
            title="Audiobook",
            original_name="fixture.wav",
        )

    try:
        yield SimpleNamespace(
            engine=engine,
            sessions=sessions,
            store=store,
            owners=owners,
            receive=receive,
            claim=claim,
            in_session=in_session,
        )
    finally:
        await asyncio.gather(*(owner.shutdown() for owner in owners))


@pytest.mark.asyncio
async def test_different_sessions_join_one_generation_with_separate_pending_claims(
    audio,
):
    alice, bob = await audio.receive(), await audio.receive("bob")
    claims = await asyncio.gather(audio.claim(alice), audio.claim(bob, "bob", owner=1))
    assert sum(claim.should_publish for claim in claims) == 1
    assert claims[0].asset_id == claims[1].asset_id
    assert claims[0].claim_id != claims[1].claim_id
    winner = alice if claims[0].should_publish else bob
    async with audio.sessions() as db:
        asset = await db.get(ContentUploadAsset, claims[0].asset_id)
        assert (asset.status, asset.processing_id) == ("publishing", winner)
        assert list(await db.scalars(select(ContentUploadClaim.inclusion_pending))) == [
            True,
            True,
        ]


@pytest.mark.asyncio
async def test_same_session_recovery_never_turns_terminal_failure_into_fresh_intake(
    audio,
):
    owner = audio.owners[0]
    session_id = await audio.receive()
    first = await audio.claim(session_id)
    repeated = await audio.claim(session_id)
    assert repeated.should_publish
    assert repeated.asset_id == first.asset_id
    async with audio.sessions() as db:
        claim = await db.get(ContentUploadClaim, first.claim_id)
        intake_at = claim.updated_at
    await owner._mark_failed(
        first.asset_id, "content_upload.storage_failed", retryable=True
    )
    # Crash window: asset failure committed before the finalizing session failed.
    repeated = await audio.claim(session_id)
    assert not repeated.should_publish
    assert repeated.asset_status == "failed"
    async with audio.sessions() as db:
        claim = await db.get(ContentUploadClaim, first.claim_id)
        assert not claim.inclusion_pending
        assert claim.updated_at >= intake_at
    fresh_id = await audio.receive()
    fresh = await audio.claim(fresh_id)
    assert fresh.should_publish
    assert (fresh.asset_id, fresh.claim_id) == (first.asset_id, first.claim_id)
    async with audio.sessions() as db:
        assert (
            await db.get(ContentUploadAsset, first.asset_id)
        ).processing_id == fresh_id
        assert (await db.get(ContentUploadClaim, first.claim_id)).inclusion_pending


@pytest.mark.asyncio
@pytest.mark.parametrize("failure", ["manifest", "capacity", "after_rename"])
async def test_failure_after_claim_fails_owned_asset(audio, monkeypatch, failure):
    session_id = await audio.receive()
    publish = audio.store.publish_audiobook
    expected_error = (
        "content_upload.insufficient_storage"
        if failure == "capacity"
        else "content_upload.storage_failed"
    )

    def fail(*args, **kwargs):
        assert not audio.in_session.get()
        if failure == "capacity":
            raise ContentUploadInsufficientStorageError("private path")
        if failure == "after_rename":
            publish(*args, **kwargs)
        raise OSError("private path must never be product copy")

    monkeypatch.setattr(
        audio.store,
        "publish_audiobook"
        if failure == "after_rename"
        else "finalize_audiobook_manifest",
        fail,
    )
    await audio.owners[0]._finalize_session(session_id)
    async with audio.sessions() as db:
        asset = await db.scalar(select(ContentUploadAsset))
        session = await db.get(ContentUploadSession, session_id)
        assert asset.status == session.status == "failed"
        assert asset.error_code == session.error_code == expected_error
        assert not await db.scalar(select(ContentUploadClaim.inclusion_pending))
    assert not audio.store.session_ids()
    assert audio.store.find_published_audiobook(asset_id=asset.id) is None
    # A terminal session cannot trigger validation or new inclusion on replay.
    await audio.owners[0]._finalize_session(session_id)
    repeated = await audio.owners[0].complete_session(
        user_id="alice", session_id=session_id
    )
    assert repeated.status == "failed"
    async with audio.sessions() as db:
        assert (await db.get(ContentUploadSession, session_id)).status == "failed"
        assert not await db.scalar(select(ContentUploadClaim.inclusion_pending))


@pytest.mark.asyncio
async def test_competing_finalizers_publish_once_and_http_replay_only_reads(
    audio, monkeypatch
):
    owner = audio.owners[0]
    alice, bob = await audio.receive(), await audio.receive("bob")
    entered, release = threading.Event(), threading.Event()
    publish = audio.store.publish_audiobook
    publications = 0

    def blocked_publish(*args, **kwargs):
        nonlocal publications
        assert not audio.in_session.get()
        publications += 1
        entered.set()
        assert release.wait(10)
        return publish(*args, **kwargs)

    monkeypatch.setattr(audio.store, "publish_audiobook", blocked_publish)
    first = asyncio.create_task(owner._finalize_session(alice))
    replay = None
    try:
        assert await asyncio.to_thread(entered.wait, 5)
        assert audio.engine.pool.checkedout() == 0
        async with audio.sessions() as db:
            asset_id = await db.scalar(select(ContentUploadAsset.id))
        assert (
            await owner.complete_session(user_id="alice", session_id=alice)
        ).status == "finalizing"
        replay = asyncio.create_task(owner._finalize_session(alice))
        await owner._finalize_session(bob)
        assert publications == 1
        async with audio.sessions() as db:
            assert (await db.get(ContentUploadAsset, asset_id)).processing_id == alice
            assert all(await db.scalars(select(ContentUploadClaim.inclusion_pending)))
        release.set()
        await asyncio.wait_for(asyncio.gather(first, replay), 5)
        assert publications == 1
        async with audio.sessions() as db:
            assert (await db.get(ContentUploadAsset, asset_id)).status == "ready"
            assert set(await db.scalars(select(LibraryEntry.user_id))) == {
                "alice",
                "bob",
            }
        assert not owner._audiobook_work_locks
    finally:
        release.set()
        await asyncio.gather(
            first, *([replay] if replay else []), return_exceptions=True
        )


@pytest.mark.asyncio
async def test_fresh_retry_waits_for_failed_cleanup_and_stale_callbacks_are_fenced(
    audio, monkeypatch
):
    owner = audio.owners[0]
    old_session = await audio.receive()
    refresh = owner._domain_adapters["audiobook"].refresh_index
    first_index = True
    second_index, release_index = asyncio.Event(), asyncio.Event()

    async def index():
        nonlocal first_index
        assert not audio.in_session.get()
        if first_index:
            first_index = False
            raise RuntimeError("injected first-index failure")
        second_index.set()
        await release_index.wait()
        return await refresh()

    monkeypatch.setitem(
        owner._domain_adapters, "audiobook", AudiobookUploadAdapter(audio.store, index)
    )
    quarantine = audio.store.quarantine_removed_audiobook
    cleanup_entered, release_cleanup = threading.Event(), threading.Event()

    def draining_cleanup(*args, **kwargs):
        assert not audio.in_session.get()
        cleanup_entered.set()
        assert release_cleanup.wait(10)
        return quarantine(*args, **kwargs)

    monkeypatch.setattr(audio.store, "quarantine_removed_audiobook", draining_cleanup)
    old_task = asyncio.create_task(owner._finalize_session(old_session))
    fresh_task = None
    try:
        assert await asyncio.to_thread(cleanup_entered.wait, 5)
        async with audio.sessions() as db:
            asset = await db.scalar(select(ContentUploadAsset))
            asset_id = asset.id
            assert asset.status == "failed"
            claim_id = await db.scalar(select(ContentUploadClaim.id))
        old_publication = audio.store.find_published_audiobook(asset_id=asset_id)
        fresh_session = await audio.receive()
        claimed = asyncio.Event()
        claim = owner._claim_audiobook_package

        async def announce_claim(**kwargs):
            result = await claim(**kwargs)
            if kwargs["session_id"] == fresh_session:
                claimed.set()
            return result

        monkeypatch.setattr(owner, "_claim_audiobook_package", announce_claim)
        fresh_task = asyncio.create_task(owner._finalize_session(fresh_session))
        await asyncio.wait_for(claimed.wait(), 5)
        assert not second_index.is_set()
        assert audio.engine.pool.checkedout() == 0
        async with audio.sessions() as db:
            asset = await db.get(ContentUploadAsset, asset_id)
            assert (asset.status, asset.processing_id) == ("publishing", fresh_session)
            assert (await db.get(ContentUploadClaim, claim_id)).inclusion_pending
        release_cleanup.set()
        await asyncio.wait_for(second_index.wait(), 5)
        current_publication = audio.store.find_published_audiobook(asset_id=asset_id)
        assert current_publication is not None
        await owner._mark_failed(
            asset_id,
            "content_upload.storage_failed",
            retryable=True,
            processing_id=old_session,
        )
        await owner._mark_session_failed(
            old_session, "content_upload.storage_failed", retryable=True
        )
        assert not await owner._begin_audiobook_indexing(
            session_id=old_session,
            asset_id=asset_id,
            published=old_publication,
            title="stale",
        )
        assert not await owner._complete_audiobook_if_indexed(
            asset_id, processing_id=old_session
        )
        await owner._resume_audiobook_indexing(
            asset_id, old_publication, processing_id=old_session
        )
        await owner._discard_failed_audiobook_publication(
            asset_id, old_publication, processing_id=old_session
        )
        assert current_publication.file_path.is_file()
        async with audio.sessions() as db:
            asset = await db.get(ContentUploadAsset, asset_id)
            assert (asset.status, asset.processing_id) == ("indexing", fresh_session)
            assert (await db.get(ContentUploadClaim, claim_id)).inclusion_pending
        release_index.set()
        await asyncio.wait_for(asyncio.gather(old_task, fresh_task), 5)
        assert not await owner._resume_pending_audiobook_asset(
            SimpleNamespace(id=asset_id, processing_id=old_session)
        )
        # Stale cleanup against the same canonical path cannot delete Ready bytes.
        await owner._discard_failed_audiobook_publication(
            asset_id, old_publication, processing_id=old_session
        )
        async with audio.sessions() as db:
            asset = await db.get(ContentUploadAsset, asset_id)
            assert (asset.status, asset.processing_id) == ("ready", fresh_session)
            assert (await db.get(ContentUploadClaim, claim_id)).id == claim_id
            assert list(await db.scalars(select(LibraryEntry.user_id))) == ["alice"]
        assert current_publication.file_path.is_file()
    finally:
        release_cleanup.set()
        release_index.set()
        await asyncio.gather(
            old_task, *([fresh_task] if fresh_task else []), return_exceptions=True
        )


@pytest.mark.asyncio
async def test_index_completion_rechecks_generation_after_manifest_wait(
    audio, monkeypatch
):
    owner = audio.owners[0]
    old_session = await audio.receive()
    entered, release = threading.Event(), threading.Event()
    read = upload_module._read_managed_audiobook_manifest
    reads = 0

    def paused_read(path):
        nonlocal reads
        assert not audio.in_session.get()
        manifest = read(path)
        reads += 1
        if reads == 2:  # The real test indexer has now published its item/units.
            entered.set()
            assert release.wait(10)
        return manifest

    monkeypatch.setattr(upload_module, "_read_managed_audiobook_manifest", paused_read)
    task = asyncio.create_task(owner._finalize_session(old_session))
    try:
        assert await asyncio.to_thread(entered.wait, 5)
        assert audio.engine.pool.checkedout() == 0
        async with audio.sessions() as db:
            asset = await db.scalar(select(ContentUploadAsset))
            asset_id, fingerprint, size = asset.id, asset.sha256, asset.size_bytes
            item_id = await db.scalar(select(SourceItem.id))
        await owner._mark_failed(
            asset_id,
            "content_upload.index_failed",
            retryable=True,
            processing_id=old_session,
        )
        fresh_session = await audio.receive("bob")
        await owner._claim_audiobook_package(
            session_id=fresh_session,
            user_id="bob",
            fingerprint=fingerprint,
            size_bytes=size,
            title="Audiobook",
            original_name="fixture.wav",
        )
        release.set()
        await asyncio.wait_for(task, 5)
        async with audio.sessions() as db:
            asset = await db.get(ContentUploadAsset, asset_id)
            assert (asset.status, asset.processing_id) == ("publishing", fresh_session)
            assert (await db.get(SourceItem, item_id)).status == "failed"
            assert not list(await db.scalars(select(LibraryEntry.user_id)))
            claims = dict(
                (
                    await db.execute(
                        select(
                            ContentUploadClaim.user_id,
                            ContentUploadClaim.inclusion_pending,
                        )
                    )
                ).all()
            )
            assert claims == {"alice": False, "bob": True}
        await owner._finalize_session(fresh_session)
        async with audio.sessions() as db:
            asset = await db.get(ContentUploadAsset, asset_id)
            assert (asset.status, asset.source_item_id) == ("ready", item_id)
            assert list(await db.scalars(select(LibraryEntry.user_id))) == ["bob"]
        publication = audio.store.find_published_audiobook(asset_id=asset_id)
        await owner._mark_session_failed(
            old_session, "content_upload.storage_failed", retryable=True
        )
        await owner._mark_failed(
            asset_id,
            "content_upload.storage_failed",
            retryable=True,
            processing_id=fresh_session,
        )
        await owner._discard_failed_audiobook_publication(
            asset_id, publication, processing_id=fresh_session
        )
        assert publication.file_path.is_file()
        async with audio.sessions() as db:
            assert (await db.get(ContentUploadAsset, asset_id)).status == "ready"
    finally:
        release.set()
        await asyncio.gather(task, return_exceptions=True)


@pytest.mark.asyncio
@pytest.mark.parametrize("stop_at", ["claim", "publication", "indexing"])
async def test_restart_recovers_only_same_nonterminal_session(
    audio, monkeypatch, stop_at
):
    owner, restarted = audio.owners
    session_id = await audio.receive()
    entered = asyncio.Event()
    release = asyncio.Event()
    if stop_at == "claim":
        original = owner._claim_audiobook_package

        async def pause(**kwargs):
            result = await original(**kwargs)
            entered.set()
            await release.wait()
            return result

        monkeypatch.setattr(owner, "_claim_audiobook_package", pause)
    elif stop_at == "publication":
        original = owner._begin_audiobook_indexing

        async def pause(**kwargs):
            entered.set()
            await release.wait()
            return await original(**kwargs)

        monkeypatch.setattr(owner, "_begin_audiobook_indexing", pause)
    else:

        async def pause():
            entered.set()
            await release.wait()

        monkeypatch.setitem(
            owner._domain_adapters,
            "audiobook",
            AudiobookUploadAdapter(audio.store, pause),
        )
    owner._schedule_background = True
    owner._schedule_session(session_id)
    await asyncio.wait_for(entered.wait(), 5)
    async with audio.sessions() as db:
        asset_id = await db.scalar(select(ContentUploadAsset.id))
        claim_id = await db.scalar(select(ContentUploadClaim.id))
        intake_at = (await db.get(ContentUploadClaim, claim_id)).updated_at
    await owner.shutdown()
    restarted._schedule_background = True
    finished = asyncio.Event()
    complete = restarted._complete_audiobook_if_indexed

    async def announce_complete(*args, **kwargs):
        result = await complete(*args, **kwargs)
        if result:
            finished.set()
        return result

    monkeypatch.setattr(restarted, "_complete_audiobook_if_indexed", announce_complete)
    await restarted.resume_pending()
    await asyncio.wait_for(finished.wait(), 5)
    async with audio.sessions() as db:
        asset = await db.get(ContentUploadAsset, asset_id)
        assert (asset.status, asset.processing_id) == ("ready", session_id)
        assert (await db.get(ContentUploadSession, session_id)).claim_id == claim_id
        claim = await db.get(ContentUploadClaim, claim_id)
        assert not claim.inclusion_pending
        assert claim.updated_at >= intake_at
        assert list(await db.scalars(select(LibraryEntry.user_id))) == ["alice"]


@pytest.mark.asyncio
@pytest.mark.parametrize("terminal_row", ["asset", "session"])
async def test_failed_generation_restart_never_republishes_or_grants_old_claim(
    audio, monkeypatch, terminal_row
):
    owner, restarted = audio.owners
    session_id = await audio.receive()
    outcome = await audio.claim(session_id)
    if terminal_row == "asset":
        await owner._mark_failed(
            outcome.asset_id,
            "content_upload.storage_failed",
            retryable=True,
            processing_id=session_id,
        )
    else:
        async with audio.sessions() as db:
            (await db.get(ContentUploadSession, session_id)).status = "failed"
            await db.commit()
    validations = []

    async def unexpected(*args):
        validations.append(args)
        raise AssertionError("terminal intake was validated again")

    monkeypatch.setattr(restarted, "_audiobook_validation_runner", unexpected)
    assert await restarted.resume_pending() == 0
    await restarted._finalize_session(session_id)
    await restarted._finalize_session(session_id)
    assert not validations
    async with audio.sessions() as db:
        assert (await db.get(ContentUploadSession, session_id)).status == "failed"
        assert (
            await db.get(ContentUploadAsset, outcome.asset_id)
        ).processing_id == session_id
        assert not (
            await db.get(ContentUploadClaim, outcome.claim_id)
        ).inclusion_pending
        assert not list(await db.scalars(select(LibraryEntry.user_id)))
