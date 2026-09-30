# ruff: noqa: F811 -- shared parameterized SQL/storage fixture owners
"""Managed ASR owns one exact native input and publishes only private SQL choices."""

import asyncio
from datetime import timedelta
from threading import Event
from types import SimpleNamespace

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy import func, select

from app.api.routers.content_interfaces import audiobook
from app.core.datetime_utils import utc_now
from app.models.content.audiobook_orm import (
    AudiobookPreparedTranscript,
    AudiobookTranscriptionJob as Job,
)
from app.models.content.audiobook_transcript_orm import (
    AudiobookGeneratedTranscript,
    AudiobookTranscriptDocument,
    AudiobookTranscriptSelection,
    AudiobookTranscriptStagingPart,
)
from app.models.content.audiobook_transcript_schemas import AudiobookTranscriptSegment
from app.services.content.audiobook.managed_audiobook_bundle import (
    resolve_audiobook_bundle,
)
from app.services.content.audiobook.managed_transcription import (
    ManagedAudiobookTranscription,
)
from app.services.content.audiobook.normalized_transcripts import (
    TranscriptIdentity,
    persist_transcript_document,
    publish_normalized_transcript,
    replace_transcript_selection,
)
from app.services.content.audiobook.audiobook_identity import (
    build_local_audiobook_track_id,
)
from app.services.content.audiobook.transcript_document import (
    prepare_transcript_document,
)
from app.services.content.core.library_entries import include_verified_item
from app.services.transcription import (
    BaseTranscriptionEngine,
    TranscriptionResult,
    TranscriptionSegment,
)
from app.services.transcription.job_limiter import BoundedJobLimiter
from tests.integration.test_library_entries import library_database  # noqa: F401
from tests.integration.test_managed_audiobook_upload import audio  # noqa: F401
from tests.integration.test_managed_audiobook_bundle import client_app, route
from tests.integration.test_managed_audiobook_routes import AUTH, assert_private

pytestmark = pytest.mark.integration


class Engine(BaseTranscriptionEngine):
    name = "owned-test-engine"

    def __init__(self, audio, *, text="ASR output", block=False, fail=False):
        self.audio, self.text, self.fail = audio, text, fail
        self.entered, self.release = Event(), Event()
        self.calls = []
        if not block:
            self.release.set()

    def transcribe(self, source):
        assert source.source_url is None
        assert self.audio.engine.pool.checkedout() == 0
        path = source.to_local_path()
        assert path.suffix == ".wav" and path.is_relative_to(
            self.audio.files.workspaces.root
        )
        assert path.read_bytes().startswith(b"RIFF")
        self.calls.append(path)
        self.entered.set()
        assert self.release.wait(30)
        assert (
            path.exists()
        )  # Cancellation/withdrawal must not retire an active worker input.
        if self.fail:
            raise RuntimeError("private-provider-secret-must-not-leak")
        return TranscriptionResult(
            [TranscriptionSegment(0.00125, 0.175125, self.text)], self.text, 0.2, "en"
        )


class ReusableEngine(Engine):
    reuse_fingerprint = "d" * 64


@pytest_asyncio.fixture(loop_scope="function")
async def asr(audio, monkeypatch):
    async with audio.engine.begin() as connection:
        await connection.run_sync(Job.__table__.create)
        await connection.run_sync(AudiobookGeneratedTranscript.__table__.create)
    app = await client_app(audio)
    limiter = BoundedJobLimiter(max_concurrent=1, max_queued=2)
    owner = ManagedAudiobookTranscription(audio.files, audio.sessions, limiter)
    app.state.content_runtime.audiobook_transcription = owner
    ready = await audio.ready(await audio.receive())
    book = ready.item_id
    async with audio.sessions() as db:
        await include_verified_item(db, user_id="bob", item_id=ready.source_item_id)
        await db.commit()
    monkeypatch.setattr(
        audiobook,
        "get_audiobook_provider",
        lambda: pytest.fail("managed ASR discovered a legacy file"),
    )

    async def read(user="alice"):
        async with audio.sessions() as db:
            return await resolve_audiobook_bundle(
                db, user_id=user, book_id=book, track_index=0
            )

    async def idle():
        await asyncio.gather(*tuple(owner._tasks), return_exceptions=True)
        while owner._cleanup:
            await asyncio.gather(*tuple(owner._cleanup), return_exceptions=True)

    async def job(job_id):
        async with audio.sessions() as db:
            value = await db.get(Job, job_id)
            return value.status, value.error_code

    try:
        yield SimpleNamespace(
            audio=audio,
            app=app,
            owner=owner,
            limiter=limiter,
            book=book,
            ready=ready,
            read=read,
            idle=idle,
            job=job,
        )
    finally:
        await owner.aclose()
        assert limiter.reserved_count == 0
        assert audio.budget.used_bytes == 0
        assert not list(audio.files.workspaces.root.iterdir())


@pytest.mark.asyncio
async def test_http_generation_uses_exact_input_and_never_replaces_another_accounts_choice(
    asr, monkeypatch
):
    engine = Engine(asr.audio)
    monkeypatch.setattr(
        audiobook, "_resolve_audiobook_transcription_engine", lambda *_: engine
    )
    async with AsyncClient(
        transport=ASGITransport(app=asr.app), base_url="http://test"
    ) as client:
        root = f"/api/content/audiobook/{asr.book}"
        accepted = await client.post(root + "/transcribe", headers=AUTH, json={})
        assert accepted.status_code == 200, accepted.text
        assert_private(accepted)
        own_job = accepted.json()["job"]["id"]
        await asr.idle()
        assert await asr.job(own_job) == ("completed", None)
        assert len(engine.calls) == 1 and not engine.calls[0].exists()
        bundle = await client.get(route(asr.book), headers=AUTH)
        assert bundle.status_code == 200, bundle.text
        payload = bundle.json()
        assert payload["full_text"] == "ASR output"
        assert payload["blocks"][0]["start_time"] == 0.00125
        assert payload["blocks"][0]["end_time"] == 0.175125
        alice_revision = payload["metadata"]["subtitle_revision"]
        status = await client.get(root + "/transcription", headers=AUTH)
        assert status.json()["job"]["id"] == own_job
        assert status.json()["subtitle_revision"] == alice_revision
        denied_replace = await client.post(root + "/transcribe", headers=AUTH, json={})
        assert denied_replace.status_code == 409
        bob_status = await client.get(
            root + "/transcription", headers={"x-user": "bob"}
        )
        assert bob_status.json() == {"subtitle_revision": "missing", "job": None}
        engine.text = "Bob's explicit result"
        second = await client.post(
            root + "/transcribe", headers={"x-user": "bob"}, json={}
        )
        assert second.status_code == 200, second.text
        await asr.idle()
        alice = await client.get(route(asr.book), headers=AUTH)
        bob = await client.get(route(asr.book), headers={"x-user": "bob"})
        assert alice.json()["metadata"]["subtitle_revision"] == alice_revision
        assert alice.json()["full_text"] == "ASR output"
        assert bob.json()["full_text"] == "Bob's explicit result"
        async with asr.audio.sessions() as db:
            publications = list(await db.scalars(select(AudiobookPreparedTranscript)))
            assert len(publications) == 2 and all(
                p.storage_key is None for p in publications
            )
            assert (
                await db.scalar(
                    select(func.count()).select_from(AudiobookTranscriptSelection)
                )
                == 2
            )
            assert (
                await db.scalar(
                    select(func.count()).select_from(AudiobookTranscriptStagingPart)
                )
                == 0
            )
        await asr.audio.remove(asr.book)
        denied = await client.post(
            root + "/transcribe", headers=AUTH, json={"force": True}
        )
        assert denied.status_code == 404
        assert len(engine.calls) == 2


@pytest.mark.asyncio
async def test_queued_withdrawal_never_starts_engine(asr):
    blocker = asr.limiter.try_reserve()
    await blocker.wait_for_start()
    engine = Engine(asr.audio)
    accepted = await asr.owner.start(await asr.read(), user_id="alice", engine=engine)
    await asr.audio.remove(asr.book)
    await blocker.release()
    await asr.idle()
    assert not engine.calls
    assert await asr.job(accepted.id) == ("failed", "content_unavailable")


@pytest.mark.asyncio
@pytest.mark.parametrize("change", ["withdraw", "selection", "lease"])
async def test_external_wait_holds_no_sql_and_final_publication_rechecks_source_choice_and_lease(
    asr, change
):
    engine = ReusableEngine(asr.audio, block=True)
    read = await asr.read()
    accepted = await asr.owner.start(read, user_id="alice", engine=engine)
    try:
        assert await asyncio.to_thread(engine.entered.wait, 20)
        assert asr.audio.engine.pool.checkedout() == 0
        if change == "withdraw":
            await asyncio.wait_for(asr.audio.remove(asr.book), 5)
        else:
            prepared = prepare_transcript_document(
                [
                    AudiobookTranscriptSegment(
                        start_time=0.0, end_time=0.1, text="Newer explicit choice"
                    )
                ]
            )
            async with asr.audio.sessions() as db:
                if change == "lease":
                    job = await db.get(Job, accepted.id)
                    job.updated_at = utc_now() - timedelta(minutes=5)
                else:
                    document = await persist_transcript_document(db, prepared)
                    publication = await publish_normalized_transcript(
                        db,
                        identity=TranscriptIdentity(
                            asr.book,
                            build_local_audiobook_track_id(asr.book, 0),
                            read.media.directory.revision,
                        ),
                        language="und",
                        document=document,
                    )
                    await replace_transcript_selection(
                        db,
                        user_id="alice",
                        publication=publication,
                        expected_publication_id=None,
                    )
                await db.commit()
        engine.release.set()
        await asr.idle()
        assert await asr.job(accepted.id) == (
            "failed",
            {
                "withdraw": "content_unavailable",
                "selection": "content_changed",
                "lease": "interrupted",
            }[change],
        )
        async with asr.audio.sessions() as db:
            assert await db.scalar(
                select(func.count()).select_from(AudiobookPreparedTranscript)
            ) == (1 if change == "selection" else 0)
            assert await db.scalar(
                select(func.count()).select_from(AudiobookTranscriptSelection)
            ) == (1 if change == "selection" else 0)
            assert (
                await db.scalar(
                    select(func.count()).select_from(AudiobookGeneratedTranscript)
                )
                == 0
            )
    finally:
        engine.release.set()
        await asr.idle()


@pytest.mark.asyncio
async def test_engine_failure_is_private_and_preserves_no_partial_publication(
    asr, caplog
):
    accepted = await asr.owner.start(
        await asr.read(), user_id="alice", engine=Engine(asr.audio, fail=True)
    )
    await asr.idle()
    assert await asr.job(accepted.id) == ("failed", "transcription_failed")
    assert "private-provider-secret" not in caplog.text
    async with asr.audio.sessions() as db:
        assert (
            await db.scalar(
                select(func.count()).select_from(AudiobookTranscriptDocument)
            )
            == 0
        )


@pytest.mark.asyncio
async def test_repeated_shutdown_cancellation_drains_active_engine_and_temporary_inputs(
    asr,
):
    engine = Engine(asr.audio, block=True)
    accepted = await asr.owner.start(await asr.read(), user_id="alice", engine=engine)
    task = None
    try:
        assert await asyncio.to_thread(engine.entered.wait, 20)
        task = asyncio.create_task(asr.owner.aclose())
        await asyncio.sleep(0)
        task.cancel()
        await asyncio.sleep(0)
        task.cancel()
        await asyncio.sleep(0)
        assert not task.done()
        assert engine.calls[0].exists()
        assert asr.audio.budget.used_bytes > 0 and asr.limiter.reserved_count == 1
        engine.release.set()
        with pytest.raises(asyncio.CancelledError):
            await asyncio.wait_for(task, 20)
        assert not engine.calls[0].exists()
        assert await asr.job(accepted.id) == ("failed", "interrupted")
        assert asr.limiter.reserved_count == 0
    finally:
        engine.release.set()
        if task is not None:
            await asyncio.gather(task, return_exceptions=True)


@pytest.mark.asyncio
async def test_cancel_before_job_coroutine_starts_releases_reserved_job(
    asr, monkeypatch
):
    create = asyncio.create_task
    canceled = []
    engine = Engine(asr.audio)

    def cancel_before_first_step(coroutine, *args, **kwargs):
        task = create(coroutine, *args, **kwargs)
        if (
            getattr(coroutine, "cr_code", None)
            is ManagedAudiobookTranscription._run.__code__
        ):
            # create_task does not run this coroutine until the next loop turn.
            # Cancellation here exercises the done-callback-only cleanup owner.
            task.cancel()
            canceled.append(task)
        return task

    monkeypatch.setattr(asyncio, "create_task", cancel_before_first_step)
    accepted = await asr.owner.start(await asr.read(), user_id="alice", engine=engine)
    await asr.idle()
    assert len(canceled) == 1 and canceled[0].cancelled()
    assert engine.calls == []
    assert await asr.job(accepted.id) == ("failed", "interrupted")
    assert asr.limiter.reserved_count == 0


@pytest.mark.asyncio
async def test_shared_physical_work_returns_retryable_busy_without_private_job(
    asr, monkeypatch
):
    engine = Engine(asr.audio, block=True)
    monkeypatch.setattr(
        audiobook, "_resolve_audiobook_transcription_engine", lambda *_: engine
    )
    accepted = await asr.owner.start(await asr.read(), user_id="alice", engine=engine)
    try:
        assert await asyncio.to_thread(engine.entered.wait, 20)
        async with AsyncClient(
            transport=ASGITransport(app=asr.app), base_url="http://test"
        ) as client:
            root = f"/api/content/audiobook/{asr.book}"
            duplicate = await client.post(root + "/transcribe", headers=AUTH, json={})
            assert duplicate.status_code == 200
            assert duplicate.json()["job"]["id"] == accepted.id
            busy = await client.post(
                root + "/transcribe", headers={"x-user": "bob"}, json={}
            )
            assert busy.status_code == 429
            assert_private(busy)
            assert busy.json()["error"] == "audiobook.transcription.busy"
            assert busy.json()["retryable"] is True
            assert accepted.id not in busy.text and "alice" not in busy.text
            status = await client.get(
                root + "/transcription", headers={"x-user": "bob"}
            )
            assert status.json() == {"subtitle_revision": "missing", "job": None}
        assert len(engine.calls) == 1 and asr.limiter.reserved_count == 1
    finally:
        engine.release.set()
        await asr.idle()
