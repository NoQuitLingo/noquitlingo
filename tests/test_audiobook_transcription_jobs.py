import asyncio
from dataclasses import replace
from datetime import timedelta
from types import SimpleNamespace

import pytest
from sqlalchemy import select, update

from app.core.datetime_utils import utc_now
from app.models.content.audiobook_orm import AudiobookTranscriptionJob as Job
from app.services.content.audiobook import audiobook_transcription_service as module
from app.services.content.audiobook.audiobook_subtitles import (
    prepare_transcription_target,
    stage_subtitles,
    subtitle_revision,
)
from app.services.content_providers.audiobook_provider import AudiobookProvider
from tests.helpers.audiobook_access import seed_private_audiobook


@pytest.fixture
async def target(tmp_path, audiobook_transcription_service):
    async with audiobook_transcription_service.session_factory() as db:
        await seed_private_audiobook(
            db,
            book_id="book",
            owners=("u", "u2", "alice", "bob"),
            track_ranges=((0, 1), (1, 2), (2, 3), (3, None)),
        )
        await db.commit()
    book = tmp_path / "book"
    book.mkdir()
    audio = book / "audio.mp3"
    audio.write_bytes(b"original audio")
    return prepare_transcription_target(
        root=tmp_path,
        book_id="book",
        track_index=0,
        audio_path=audio,
        current_subtitle=None,
    )


@pytest.mark.asyncio
async def test_same_physical_resource_joins_without_exposing_another_users_job(
    target, audiobook_transcription_service
):
    service = audiobook_transcription_service
    results = await asyncio.gather(
        service.accept(target, "alice"),
        service.accept(replace(target, track_index=3), "bob"),
    )
    owner_results = [item for item in results if item.job is not None]
    joined_results = [item for item in results if item.job is None]
    assert len(owner_results) == 1
    assert len(joined_results) == 1
    assert owner_results[0].reservation is not None
    assert joined_results[0].reservation is None
    assert service.limiter.reserved_count == 1
    async with service.session_factory() as session:
        jobs = (await session.scalars(select(Job))).all()
        assert len(jobs) == 1
        assert jobs[0].resource_key == target.resource_key
    for item in results:
        if item.reservation:
            await item.reservation.release()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "changed",
    [
        {"book_id": "other-book"},
        {"track_id": "other-track"},
        {"media_revision": "c" * 64},
    ],
)
async def test_managed_physical_recording_job_never_substitutes_for_another_scope(
    audiobook_transcription_service, changed
):
    service = audiobook_transcription_service
    scope = dict(book_id="book", track_id="track", media_revision="b" * 64)
    accepted = await service.accept_identity(
        resource_key="a" * 64,
        user_id="alice",
        track_index=0,
        source_kind="managed",
        **scope,
    )
    try:
        assert (
            await service.latest("a" * 64, user_id="alice", **scope)
        ).id == accepted.job.id
        altered = {**scope, **changed}
        assert await service.latest("a" * 64, user_id="alice", **altered) is None
        blocked = await service.accept_identity(
            resource_key="a" * 64,
            user_id="alice",
            track_index=0,
            source_kind="managed",
            **altered,
        )
        assert blocked.job is None and blocked.reservation is None
        assert service.limiter.reserved_count == 1
    finally:
        await accepted.reservation.release()


@pytest.mark.asyncio
@pytest.mark.parametrize("retryable", [True, False])
async def test_storage_pressure_is_retryable_busy_not_an_unsupported_content_limit(
    audiobook_transcription_service, retryable
):
    from app.services.core.managed_storage import StorageError

    service = audiobook_transcription_service
    accepted = await service.accept_identity(
        resource_key="a" * 64,
        user_id="alice",
        book_id="book",
        track_index=0,
        track_id="track",
        media_revision="b" * 64,
        source_kind="managed",
    )

    async def operation(_assert_current):
        raise StorageError(
            "storage.capacity_exhausted" if retryable else "storage.integrity_failed",
            retryable=retryable,
        )

    assert await service.run_operation(accepted, operation) is False
    job = await service.latest("a" * 64, user_id="alice")
    assert (job.status, job.error_code) == (
        "failed",
        "busy" if retryable else "transcription_failed",
    )
    assert service.limiter.reserved_count == 0


@pytest.mark.asyncio
async def test_queue_limit_releases_on_failure_and_does_not_insert_job(
    target, audiobook_transcription_service
):
    service = audiobook_transcription_service
    a = await service.accept(target, "u")
    b = await service.accept(replace(target, resource_key="b" * 64), "u")
    with pytest.raises(module.AudiobookTranscriptionBusy):
        await service.accept(replace(target, resource_key="c" * 64), "u")
    async with service.session_factory() as session:
        assert len((await session.scalars(select(Job))).all()) == 2
    await a.reservation.release()
    await b.reservation.release()


@pytest.mark.asyncio
async def test_expired_worker_cannot_publish_after_replacement(
    target, audiobook_transcription_service
):
    service = audiobook_transcription_service
    old = await service.accept(target, "u")
    await service._touch(old.job.id, start=True)
    async with service.session_factory() as session:
        await session.execute(
            update(Job)
            .where(Job.id == old.job.id)
            .values(updated_at=utc_now() - timedelta(seconds=module.LEASE_SECONDS + 1))
        )
        await session.commit()
    # A new service instance represents a process restart, not an in-memory map.
    restarted = module.AudiobookTranscriptionService(
        service.session_factory, service.limiter
    )
    status = await restarted.latest(target.resource_key)
    assert (status.status, status.error_code) == ("failed", "interrupted")
    new = await restarted.accept(target, "u2")
    staged = stage_subtitles(target, "late old output")
    try:
        with pytest.raises(module.TranscriptionLeaseLost):
            await service._publish(old.job.id, target, staged)
        with pytest.raises(module.TranscriptionLeaseLost):
            await service._touch(old.job.id)
        assert not target.subtitle_path.exists()
        assert (await service.latest(target.resource_key)).id == new.job.id
    finally:
        staged.unlink()
        await old.reservation.release()
        await new.reservation.release()


@pytest.mark.asyncio
async def test_peer_work_is_not_expired_or_readmitted_from_a_stale_timestamp(
    target, audiobook_transcription_service, monkeypatch
):
    from app.services.core import deployment_runtime

    service = audiobook_transcription_service
    accepted = await service.accept(target, "u")
    try:
        async with service.session_factory() as db:
            await db.execute(
                update(Job)
                .where(Job.id == accepted.job.id)
                .values(
                    updated_at=utc_now() - timedelta(seconds=module.LEASE_SECONDS + 1)
                )
            )
            await db.commit()
        monkeypatch.setattr(
            deployment_runtime,
            "current",
            lambda: SimpleNamespace(peers=lambda: [{"alive": False}]),
        )
        assert (await service.latest(target.resource_key)).status == "queued"
        joined = await service.accept(target, "u")
        assert joined.job.id == accepted.job.id and joined.reservation is None
    finally:
        await accepted.reservation.release()


@pytest.mark.parametrize("changed", ["audio", "subtitle", "vtt", "lrc"])
@pytest.mark.asyncio
async def test_manual_file_change_is_not_overwritten(
    target, audiobook_transcription_service, changed
):
    service = audiobook_transcription_service
    accepted = await service.accept(target, "u")

    class Engine:
        def transcribe(self, _):
            path = (
                target.audio_path
                if changed == "audio"
                else target.subtitle_path
                if changed == "subtitle"
                else target.audio_path.with_suffix(f".{changed}")
            )
            path.write_text("manual edit", encoding="utf-8")
            return SimpleNamespace(
                segments=[dict(start_time=0, end_time=1, text="generated")]
            )

    await service.run(accepted, target, Engine())
    assert (await service.latest(target.resource_key)).error_code == "content_changed"
    if changed == "subtitle":
        assert target.subtitle_path.read_text() == "manual edit"
    else:
        assert not target.subtitle_path.exists()
    assert not list(target.subtitle_path.parent.glob(".noquitlingo-subtitles-*.tmp"))
    assert service.limiter.reserved_count == 0


@pytest.mark.asyncio
async def test_external_work_and_fsync_do_not_hold_database_connection(
    target, audiobook_transcription_service, monkeypatch
):
    service = audiobook_transcription_service
    pool = service.session_factory.kw["bind"].pool
    accepted = await service.accept(target, "u")
    original_stage, original_publish = module.stage_subtitles, module.publish_subtitles
    observed = []

    class Engine:
        def transcribe(self, _):
            observed.append(("provider", pool.checkedout()))
            return SimpleNamespace(
                segments=[dict(start_time=0, end_time=1, text="hello")]
            )

    def stage(*args):
        observed.append(("stage", pool.checkedout()))
        return original_stage(*args)

    def publish(*args):
        observed.append(("publish", pool.checkedout()))
        return original_publish(*args)

    monkeypatch.setattr(module, "stage_subtitles", stage)
    monkeypatch.setattr(module, "publish_subtitles", publish)
    await service.run(accepted, target, Engine())
    assert observed == [("provider", 0), ("stage", 0), ("publish", 1)]
    assert (await service.latest(target.resource_key)).status == "completed"
    assert pool.checkedout() == 0


@pytest.mark.asyncio
async def test_cancellation_while_queued_is_terminal_and_releases_reservation(
    target, audiobook_transcription_service
):
    service = audiobook_transcription_service
    blocker = service.limiter.try_reserve()
    await blocker.wait_for_start()
    accepted = await service.accept(target, "u")
    task = asyncio.create_task(service.run(accepted, target, None))
    await asyncio.sleep(0)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert (await service.latest(target.resource_key)).error_code == "interrupted"
    assert service.limiter.reserved_count == 1
    await blocker.release()


@pytest.mark.asyncio
async def test_queued_job_has_a_deadline_and_releases_its_reservation(
    target,
    audiobook_transcription_service,
    monkeypatch,
):
    service = audiobook_transcription_service
    monkeypatch.setattr(module, "LEASE_SECONDS", 0.05)
    blocker = service.limiter.try_reserve()
    await blocker.wait_for_start()
    accepted = await service.accept(target, "u")
    try:
        assert not await service.run(accepted, target, None)
        assert (await service.latest(target.resource_key)).error_code == "busy"
        assert service.limiter.reserved_count == 1
    finally:
        await blocker.release()


@pytest.mark.asyncio
async def test_heartbeat_keeps_queued_job_live(
    target, audiobook_transcription_service, monkeypatch
):
    service = audiobook_transcription_service
    monkeypatch.setattr(module, "HEARTBEAT_SECONDS", 0.01)
    blocker = service.limiter.try_reserve()
    await blocker.wait_for_start()
    accepted = await service.accept(target, "u")
    tick = asyncio.Event()
    original_touch = service._touch

    async def touch(*args, **kwargs):
        await original_touch(*args, **kwargs)
        tick.set()

    monkeypatch.setattr(service, "_touch", touch)
    task = asyncio.create_task(service.run(accepted, target, None))
    try:
        await asyncio.wait_for(tick.wait(), 2)
        status = await service.latest(target.resource_key)
        assert status.status == "queued"
        assert status.updated_at > accepted.job.updated_at
    finally:
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        await blocker.release()


@pytest.mark.asyncio
@pytest.mark.parametrize("phase", ["queued", "in_flight"])
async def test_withdrawal_stops_queued_or_in_flight_asr_publication(
    target,
    audiobook_transcription_service,
    phase,
):
    from threading import Event
    from app.models.content.content_orm import SourceItem
    from app.services.content.core.library_entries import remove_library_entry

    service = audiobook_transcription_service
    started, finish = Event(), Event()
    calls = []

    class Engine:
        def transcribe(self, _):
            calls.append(True)
            started.set()
            assert finish.wait(5)
            return SimpleNamespace(
                segments=[dict(start_time=0, end_time=1, text="new")]
            )

    blocker = service.limiter.try_reserve() if phase == "queued" else None
    if blocker:
        await blocker.wait_for_start()
    accepted = await service.accept(target, "alice")
    task = asyncio.create_task(service.run(accepted, target, Engine()))
    try:
        if phase == "in_flight":
            assert await asyncio.to_thread(started.wait, 5)
        async with service.session_factory() as db:
            item_id = await db.scalar(
                select(SourceItem.id).where(SourceItem.item_id == "book")
            )
            await remove_library_entry(db, user_id="alice", item_id=item_id)
            await db.commit()
        if blocker:
            await blocker.release()
        finish.set()
        assert not await asyncio.wait_for(task, 5)
        status = await service.latest(target.resource_key, user_id="alice")
        assert (status.status, status.error_code) == ("failed", "content_unavailable")
        assert len(calls) == (phase == "in_flight")
        assert not target.subtitle_path.exists()
        assert not list(
            target.subtitle_path.parent.glob(".noquitlingo-subtitles-*.tmp")
        )
        assert service.limiter.reserved_count == 0
        # Another legitimate inclusion remains usable; no global revocation.
        replacement = await service.accept(target, "bob")
        assert await service.run(replacement, target, Engine())
        assert "new" in target.subtitle_path.read_text()
    finally:
        finish.set()
        if blocker:
            await blocker.release()
        if not task.done():
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task


def test_provider_revision_changes_and_generated_srt_has_priority(
    target, tmp_path, monkeypatch
):
    provider = AudiobookProvider()
    monkeypatch.setattr(provider, "AUDIOBOOK_DIR", tmp_path)
    target.audio_path.with_suffix(".vtt").write_text(
        "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nold", encoding="utf-8"
    )
    before = provider._fetch_sync(book_id="book", track_index=0)
    target.subtitle_path.write_text(
        "1\n00:00:00,000 --> 00:00:01,000\nnew\n", encoding="utf-8"
    )
    after = provider._fetch_sync(book_id="book", track_index=0)
    assert before.blocks[0].text == "old"
    assert after.blocks[0].text == "new"
    assert after.metadata["subtitle_revision"] != before.metadata["subtitle_revision"]
    assert after.metadata["subtitle_revision"] == subtitle_revision(
        target.subtitle_path
    )
    assert (
        provider.get_transcription_target("book", 0).subtitle_revision
        == after.metadata["subtitle_revision"]
    )
    for book_id in ("..", "../book", "..\\book"):
        with pytest.raises(FileNotFoundError):
            provider.get_transcription_target(book_id, 0)
