# ruff: noqa: F811 -- shared parameterized database fixture.
"""Durable completion intent, not HTTP retries, owns processing admission."""

import asyncio
from contextlib import asynccontextmanager
from contextvars import ContextVar

import pytest
import pytest_asyncio
from sqlalchemy import event, select

from app.config import Settings
from app.models.content.content_orm import ContentSource, SourceItem
from app.models.content.content_upload_orm import (
    ContentUploadAsset,
    ContentUploadClaim,
    ContentUploadSession,
    ContentUploadSessionFile,
)
from app.models.content.content_upload_schemas import ContentUploadSessionCreate
from app.services.content.core.resource_paths import ContentResourcePaths
from app.services.content.upload.module import (
    ContentUploadModule,
    ContentUploadModuleError,
)
from app.services.content.upload.store import FilesystemContentUploadStore
from tests.integration.test_library_entries import library_database  # noqa: F401

pytestmark = pytest.mark.integration


@pytest_asyncio.fixture(loop_scope="function")
async def intake(library_database, tmp_path, monkeypatch):
    engine, sessions = library_database
    async with engine.begin() as connection:
        for model in (
            ContentSource,
            SourceItem,
            ContentUploadAsset,
            ContentUploadClaim,
            ContentUploadSession,
            ContentUploadSessionFile,
        ):
            await connection.run_sync(model.__table__.create)
    in_session = ContextVar("in_upload_transaction", default=False)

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
    )
    store = FilesystemContentUploadStore(
        ContentResourcePaths.from_root(config.content_root)
    )
    owners = [
        ContentUploadModule(session_factory=factory, store=store, config=config)
        for _ in range(2)
    ]
    scheduled = []

    def schedule(session_id):
        assert not in_session.get(), "job scheduling retained a database session"
        scheduled.append(session_id)
        return True

    for owner in owners:
        monkeypatch.setattr(owner, "_schedule_session", schedule)
    created = await owners[0].create_session(
        user_id="alice",
        request=ContentUploadSessionCreate.model_validate(
            {
                "content_kind": "audiobook",
                "input_kind": "file",
                "name": "audio.mp3",
                "files": [{"relative_path": "audio.mp3", "size_bytes": 4}],
            }
        ),
    )
    # These are accepted transport bytes, not an assertion of valid audio. The
    # independent existing validator must still accept the package before Ready.
    await owners[0].append_session_chunk(
        user_id="alice",
        session_id=created.session_id,
        file_id=created.files[0].file_id,
        offset=0,
        payload=b"data",
    )
    try:
        yield engine, sessions, store, owners, created, scheduled
    finally:
        await asyncio.gather(*(owner.shutdown() for owner in owners))


@pytest.mark.asyncio
async def test_competing_completion_commits_one_intent_and_repeat_only_reads(intake):
    _, sessions, _, owners, created, scheduled = intake
    results = await asyncio.gather(
        *(
            owners[n % 2].complete_session(
                user_id="alice", session_id=created.session_id
            )
            for n in range(6)
        )
    )
    assert {result.status for result in results} == {"finalizing"}
    assert scheduled == [created.session_id]
    async with sessions() as db:
        saved = await db.get(ContentUploadSession, created.session_id)
        committed_at = saved.updated_at
    scheduled.clear()
    # A different service instance simulates requests arriving after the original
    # scheduling frame is gone; finalizing is not a new HTTP processing trigger.
    repeated = await owners[1].complete_session(
        user_id="alice", session_id=created.session_id
    )
    assert repeated.status == "finalizing"
    assert not scheduled
    async with sessions() as db:
        assert (
            await db.get(ContentUploadSession, created.session_id)
        ).updated_at == committed_at
    # A crash after committing intent but before local task creation is resumed
    # only by explicit startup reconciliation, with the same durable session ID.
    assert await owners[1].resume_pending() == 1
    assert scheduled == [created.session_id]
    assert not owners[0]._session_mutation_locks
    assert not owners[1]._session_mutation_locks


@pytest.mark.asyncio
async def test_completion_transaction_failure_never_schedules_and_preserves_intake(
    intake,
):
    engine, sessions, store, owners, created, scheduled = intake

    def fail(_conn, _cursor, statement, parameters, _context, _many):
        values = parameters.values() if isinstance(parameters, dict) else parameters
        if (
            statement.upper().startswith("UPDATE CONTENT_UPLOAD_SESSIONS")
            and "finalizing" in values
        ):
            raise RuntimeError("injected completion failure")

    event.listen(engine.sync_engine, "before_cursor_execute", fail)
    try:
        with pytest.raises(RuntimeError, match="injected"):
            await owners[0].complete_session(
                user_id="alice", session_id=created.session_id
            )
    finally:
        event.remove(engine.sync_engine, "before_cursor_execute", fail)
    assert not scheduled
    async with sessions() as db:
        assert await db.scalar(select(ContentUploadSession.status)) == "receiving"
    assert (
        store.session_file_path(
            session_id=created.session_id, file_id=created.files[0].file_id
        ).read_bytes()
        == b"data"
    )
    assert (
        await owners[1].complete_session(user_id="alice", session_id=created.session_id)
    ).status == "finalizing"
    assert scheduled == [created.session_id]


@pytest.mark.asyncio
async def test_cancel_and_complete_have_one_canonical_winner(intake):
    _, sessions, store, owners, created, scheduled = intake
    results = await asyncio.gather(
        owners[0].complete_session(user_id="alice", session_id=created.session_id),
        owners[1].cancel_session(user_id="alice", session_id=created.session_id),
        return_exceptions=True,
    )
    errors = [result for result in results if isinstance(result, Exception)]
    assert len(errors) == 1
    assert isinstance(errors[0], ContentUploadModuleError)
    assert errors[0].status_code == 409
    async with sessions() as db:
        status = await db.scalar(select(ContentUploadSession.status))
    assert status in {"canceled", "finalizing"}
    assert scheduled == ([created.session_id] if status == "finalizing" else [])
    path = store.session_file_path(
        session_id=created.session_id, file_id=created.files[0].file_id
    )
    assert path.exists() is (status == "finalizing")


@pytest.mark.asyncio
async def test_reading_generation_owns_immutable_staging_and_one_validation_claim(
    intake,
):
    from app.services.content.upload.validation import UploadValidationResult
    from tests.helpers.content_upload_fixtures import memory_upload

    _, sessions, store, owners, _, _ = intake
    for owner in owners:
        owner._schedule_background = False
    first = await owners[0].accept(
        user_id="alice", upload=memory_upload("book.epub", b"book")
    )
    claimed = await asyncio.gather(
        *(
            owner._begin_validation(first.asset_id, processing_id=first.asset_id)
            for owner in owners
        )
    )
    assert sum(result is not None for result in claimed) == 1
    await owners[0]._mark_failed(
        first.asset_id,
        "content_upload.storage_failed",
        retryable=True,
        processing_id=first.asset_id,
    )
    old_path = store.staged_path(first.asset_id)
    assert old_path.read_bytes() == b"book"
    repeated = await asyncio.gather(
        *(
            owner.accept(user_id="alice", upload=memory_upload("again.epub", b"book"))
            for owner in owners
        )
    )
    assert {result.asset_id for result in repeated} == {first.asset_id}
    async with sessions() as db:
        current = (await db.get(ContentUploadAsset, first.asset_id)).processing_id
    assert current != first.asset_id
    new_path = store.staged_path(current)
    assert new_path != old_path
    assert new_path.read_bytes() == old_path.read_bytes() == b"book"
    assert len(list(store.incoming_root.glob("*.part"))) == 2
    assert not await owners[0]._set_asset_status(
        first.asset_id, "publishing", processing_id=first.asset_id
    )
    await owners[0]._mark_failed(
        first.asset_id,
        "content_upload.storage_failed",
        retryable=True,
        processing_id=first.asset_id,
    )
    await owners[0]._discard_failed_publication(
        first.asset_id, None, processing_id=first.asset_id
    )
    assert not old_path.exists()
    assert new_path.read_bytes() == b"book"
    async with sessions() as db:
        asset = await db.get(ContentUploadAsset, first.asset_id)
        assert (asset.status, asset.processing_id) == ("queued", current)
        assert await db.scalar(select(ContentUploadClaim.inclusion_pending)) is True

    async def reject(*args):
        return UploadValidationResult(error_code="content_upload.invalid_epub")

    owners[1]._validation_runner = reject
    await owners[1]._process_asset(first.asset_id, processing_id=current)
    assert not new_path.exists()
    async with sessions() as db:
        assert (await db.get(ContentUploadAsset, first.asset_id)).status == "failed"


@pytest.mark.asyncio
async def test_new_received_generation_waits_for_failed_worker_to_drain(
    intake, monkeypatch
):
    from app.services.content.upload.validation import UploadValidationResult
    from tests.helpers.content_upload_fixtures import memory_upload

    _, sessions, store, owners, _, _ = intake
    owner = owners[0]
    failed, release, finished = (asyncio.Event() for _ in range(3))
    paths = []

    async def reject(path, filename):
        paths.append(path)
        return UploadValidationResult(error_code="content_upload.invalid_epub")

    mark_failed = owner._mark_failed
    failures = 0

    async def delayed_failure(*args, **kwargs):
        nonlocal failures
        await mark_failed(*args, **kwargs)
        failures += 1
        if failures == 1:
            failed.set()
            await release.wait()
        else:
            finished.set()

    monkeypatch.setattr(owner, "_validation_runner", reject)
    monkeypatch.setattr(owner, "_mark_failed", delayed_failure)
    first = await owner.accept(
        user_id="alice", upload=memory_upload("book.epub", b"book")
    )
    try:
        await asyncio.wait_for(failed.wait(), 5)
        again = await owner.accept(
            user_id="alice", upload=memory_upload("again.epub", b"book")
        )
        assert again.status == "queued"
        assert again.asset_id == first.asset_id
        assert len(paths) == 1
        async with sessions() as db:
            current = (await db.get(ContentUploadAsset, first.asset_id)).processing_id
        assert store.staged_path(current).read_bytes() == b"book"
        release.set()
        await asyncio.wait_for(finished.wait(), 5)
        assert len(paths) == 2 and paths[0] != paths[1]
        assert not paths[0].exists() and not paths[1].exists()
    finally:
        release.set()


@pytest.mark.asyncio
async def test_nonempty_processing_identity_conversion(library_database):
    from app.db.sqlite_schema_transaction import sqlite_schema_transaction
    from tests.test_upload_processing_migration import exercise_conversion

    engine, _ = library_database
    owner = (
        sqlite_schema_transaction(engine)
        if engine.dialect.name == "sqlite"
        else engine.begin()
    )
    async with owner as connection:
        await connection.run_sync(exercise_conversion)


@pytest.mark.asyncio
async def test_foreign_completion_never_observes_or_schedules_intake(intake):
    _, sessions, _, owners, created, scheduled = intake
    with pytest.raises(ContentUploadModuleError) as error:
        await owners[1].complete_session(user_id="bob", session_id=created.session_id)
    assert error.value.status_code == 404
    assert not scheduled
    async with sessions() as db:
        assert await db.scalar(select(ContentUploadSession.status)) == "receiving"
