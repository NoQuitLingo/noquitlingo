# ruff: noqa: F811 -- shared isolated SQL/storage fixtures
"""RSS normalized cutover on real SQL, local/fake-S3 and synthetic engines only."""

import asyncio
from datetime import timedelta
import json
from threading import Event
from types import SimpleNamespace
from unittest.mock import AsyncMock

from fastapi import HTTPException
from httpx import ASGITransport, AsyncClient
import pytest
import pytest_asyncio
from sqlalchemy import event, func, select

from app.api.routers.content_interfaces import audiobook
from app.config import settings
from app.core.datetime_utils import utc_now
from app.models.content.audiobook_orm import (
    AudiobookFeed,
    AudiobookFeedAlias,
    AudiobookSubscription,
    AudiobookPreparedTranscript as Publication,
    AudiobookTranscriptionJob as Job,
)
from app.models.content.audiobook_transcript_orm import (
    AudiobookGeneratedTranscript as Evidence,
    AudiobookTranscriptSelection as Selection,
    AudiobookTranscriptStagingPart as Part,
)
from app.models.content.audiobook_transcript_schemas import AudiobookTranscriptSegment
from app.models.content.content_orm import SourceItemUnit
from app.services.content.audiobook import (
    rss_transcription,
    rss_transcripts,
    transcription_tasks,
)
from app.services.content.core.content_payloads import source_unit_content_options
from app.services.content.audiobook.audiobook_transcription_service import (
    AudiobookTranscriptionBusy,
)
from app.services.content.audiobook.feed_module import AudiobookFeedModule
from app.services.content.audiobook.normalized_transcripts import (
    persist_transcript_document,
    publish_normalized_transcript,
    replace_transcript_selection,
)
from app.services.content.audiobook.transcript_document import (
    prepare_transcript_document,
)
from app.services.learning.vocabulary_lookup_service import verify_lookup_source
from app.services.transcription import (
    BaseTranscriptionEngine,
    TranscriptionResult,
    TranscriptionSegment,
)
from app.services.transcription.job_limiter import BoundedJobLimiter
from tests.helpers.library_runtime import library_database  # noqa: F401
from tests.integration.test_managed_audiobook_upload import audio  # noqa: F401
from tests.integration.test_managed_audiobook_routes import product_app, assert_private
from tests.test_audiobook_feed_module import MutableFeedFetcher, _feed, _item

pytestmark = pytest.mark.integration


class Engine(BaseTranscriptionEngine):
    name = "rss-fixture"

    def __init__(
        self,
        rss,
        *,
        url=True,
        text=" exact\n text 雪 ",
        block=False,
        fail=False,
        empty=False,
    ):
        self.rss, self.supports_url_input, self.text = rss, url, text
        self.fail, self.empty = fail, empty
        self.calls = []
        self.entered, self.release = Event(), Event()
        if not block:
            self.release.set()

    def transcribe(self, audio):
        assert self.rss.audio.engine.pool.checkedout() == 0
        if self.supports_url_input:
            assert audio.source_url == self.rss.source.enclosure_url
            value = audio.source_url
        else:
            value = audio.to_local_path()
            assert value.read_bytes() == b"synthetic audio"
            assert value.is_relative_to(self.rss.audio.files.workspaces.root)
            assert (
                self.rss.audio.budget.used_bytes
                >= settings.AUDIOBOOK_RSS_AUDIO_MAX_BYTES
            )
        self.calls.append(value)
        self.entered.set()
        assert self.release.wait(20)
        if not self.supports_url_input:
            assert value.exists()
        if self.fail:
            raise RuntimeError("private-provider-path-and-secret")
        segments = (
            [] if self.empty else [TranscriptionSegment(0.00125, 1.125125, self.text)]
        )
        return TranscriptionResult(segments, self.text, 2.0, "en")


@pytest_asyncio.fixture(loop_scope="function")
async def rss(audio, monkeypatch):
    async with audio.engine.begin() as connection:
        for model in (
            AudiobookFeed,
            AudiobookFeedAlias,
            AudiobookSubscription,
            Job,
            Evidence,
        ):
            await connection.run_sync(model.__table__.create)
    url = "https://feeds.example.test/rss.xml"
    fetcher = MutableFeedFetcher(
        _feed(_item("one", "Chapter", "one", 1)), final_url=url
    )
    module = AudiobookFeedModule(audio.sessions, fetcher=fetcher)
    for user in ("alice", "bob"):
        preview = await module.preview(url)
        subscribed = await module.subscribe(
            user_id=user,
            feed_url=url,
            preview_revision=preview.preview_revision,
            preview_token=preview.preview_token,
        )
    book = subscribed.book.id
    track = subscribed.book.chapters[0].track_id
    source = await module.acquire_track_media(
        user_id="alice", book_id=book, track_id=track
    )
    limiter = BoundedJobLimiter(max_concurrent=1, max_queued=2)
    owner = rss_transcription.RssAudiobookTranscription(
        audio.files, audio.sessions, limiter
    )
    app = product_app(audio)
    app.state.content_runtime.rss_audiobook_transcription = owner
    monkeypatch.setattr(rss_transcription, "resolve_podcast_url", AsyncMock())
    monkeypatch.setattr(settings, "AUDIOBOOK_RSS_AUDIO_MAX_BYTES", 1024 * 1024)
    downloads = []

    async def download(**kwargs):
        assert audio.engine.pool.checkedout() == 0
        assert audio.budget.used_bytes >= kwargs["max_bytes"]
        path = kwargs["destination"]
        assert path.is_relative_to(audio.files.workspaces.root)
        path.write_bytes(b"synthetic audio")
        downloads.append(path)
        return SimpleNamespace(path=path)

    monkeypatch.setattr(rss_transcription, "download_remote_audio", download)

    async def read(user="alice"):
        return await owner.read(user_id=user, book_id=book, track_id=track)

    async def idle():
        await asyncio.gather(*tuple(owner._tasks), return_exceptions=True)
        while owner._cleanup:
            await asyncio.gather(*tuple(owner._cleanup), return_exceptions=True)

    async def job(job_id):
        async with audio.sessions() as db:
            result = await db.get(Job, job_id)
            return result.status, result.error_code

    async def counts():
        async with audio.sessions() as db:
            return tuple(
                [
                    await db.scalar(select(func.count()).select_from(model))
                    for model in (Publication, Selection, Part, Evidence)
                ]
            )

    try:
        yield SimpleNamespace(
            audio=audio,
            app=app,
            module=module,
            owner=owner,
            limiter=limiter,
            book=book,
            track=track,
            source=source,
            feed_id=subscribed.feed_id,
            fetcher=fetcher,
            read=read,
            idle=idle,
            job=job,
            counts=counts,
            downloads=downloads,
            root=f"/api/content/audiobook/books/{book}/chapters/{track}",
        )
    finally:
        await owner.aclose()
        assert limiter.reserved_count == 0
        assert audio.budget.used_bytes == 0
        assert not list(audio.files.workspaces.root.iterdir())


async def generate(rss, engine, *, user="alice", force=False):
    job = await rss.owner.start(
        await rss.read(user), user_id=user, engine=engine, force=force
    )
    await rss.idle()
    assert await rss.job(job.id) == ("completed", None)
    return job


async def change_source(rss):
    rss.fetcher.body = _feed(_item("one", "Chapter", "replacement", 1))
    await rss.module.refresh(user_id="bob", feed_id=rss.feed_id)


async def select_new(rss):
    read = await rss.read()
    prepared = prepare_transcript_document(
        [AudiobookTranscriptSegment(start_time=0, end_time=1, text="future selection")]
    )
    async with rss.audio.sessions() as db:
        document = await persist_transcript_document(db, prepared)
        publication = await publish_normalized_transcript(
            db, identity=read.identity, language=read.language, document=document
        )
        await replace_transcript_selection(
            db,
            user_id="alice",
            publication=publication,
            expected_publication_id=read.choice.id if read.choice else None,
        )
        await db.commit()
    return publication


@pytest.mark.asyncio
async def test_rss_lookup_needs_current_subscription_and_personal_selection(rss):
    publication = await select_new(rss)

    async def verify(user):
        async with rss.audio.sessions() as db:
            await verify_lookup_source(
                db,
                user_id=user,
                source_type="audiobook",
                source_id=rss.track,
                content_revision=publication.transcript_revision,
                learning_language="en",
            )

    await verify("alice")
    with pytest.raises(HTTPException, match="learning_source_revision_conflict"):
        await verify("bob")  # Same feed, no selection.
    await rss.module.unsubscribe(user_id="alice", feed_id=rss.feed_id)
    with pytest.raises(HTTPException, match="learning_source_revision_conflict"):
        await verify("alice")


@pytest.mark.asyncio
@pytest.mark.parametrize("url", [True, False])
async def test_url_or_admitted_file_exact_streamed_segments_and_zero_persistent_srt(
    rss, monkeypatch, url
):
    engine = Engine(rss, url=url)
    monkeypatch.setattr(
        audiobook, "_resolve_audiobook_transcription_engine", lambda *_: engine
    )
    queries = []

    def observe(_connection, _cursor, statement, *_):
        if (
            statement.lstrip().lower().startswith("select")
            and "content_json" in statement
        ):
            queries.append(statement)
            assert "substr(" in statement or " = " in statement

    event.listen(rss.audio.engine.sync_engine, "before_cursor_execute", observe)
    try:
        async with AsyncClient(
            transport=ASGITransport(app=rss.app), base_url="http://test"
        ) as client:
            accepted = await client.post(
                rss.root + "/transcribe", headers={"x-user": "alice"}, json={}
            )
            assert accepted.status_code == 200, accepted.text
            assert_private(accepted)
            await rss.idle()
            assert await rss.job(accepted.json()["job"]["id"]) == ("completed", None)
            response = await client.get(
                rss.root + "/transcription",
                headers={"x-user": "alice", "If-None-Match": "*"},
            )
            assert response.status_code == 200, response.text
            assert_private(response)
            assert response.headers["content-encoding"] == "identity"
            assert int(response.headers["content-length"]) == len(response.content)
            assert response.json()["segments"] == [
                {"start_time": 0.00125, "end_time": 1.125125, "text": engine.text}
            ]
            assert response.json()["status"] == "ready"
            assert response.json()["job"]["id"] == accepted.json()["job"]["id"]
            other = await client.get(
                rss.root + "/transcription", headers={"x-user": "bob"}
            )
            assert (
                other.json()["status"] == "missing" and other.json()["segments"] == []
            )
            assert other.json()["job"] is None
        assert len(engine.calls) == 1
        assert len(rss.downloads) == int(not url)
        assert all(not path.exists() for path in rss.downloads)
        assert await rss.counts() == (1, 1, 0, 0)
        async with rss.audio.sessions() as db:
            publication = await db.scalar(select(Publication))
            assert publication.storage_key is None and publication.document_id
            unit = await db.scalar(
                select(SourceItemUnit).options(source_unit_content_options())
            )
            assert "transcript_status" not in unit.detail_json
            assert not unit.capabilities_json["subtitles"]
        assert queries
        assert not list(rss.audio.store.root.rglob("*.srt"))
        assert (
            not rss.audio.published
        )  # Neither audio nor transcript enters object storage.
    finally:
        event.remove(rss.audio.engine.sync_engine, "before_cursor_execute", observe)


@pytest.mark.asyncio
async def test_private_selection_reuse_force_shelves_and_failed_replacement(
    rss, monkeypatch
):
    engine = Engine(rss, text="Alice's chosen text")
    await generate(rss, engine)
    original = (await rss.read()).selected
    book_b = await rss.module.get_book_for_user(user_id="bob", book_id=rss.book)
    assert (
        not book_b.has_subtitles and book_b.chapters[0].transcript_status == "missing"
    )

    def no_io(*_, **__):
        pytest.fail(
            "explicit reuse read audio, allocated a workspace or initialized ASR"
        )

    with monkeypatch.context() as patch:
        patch.setattr(rss.audio.files.workspaces, "acquire", no_io)
        assert (
            await rss.owner.start(
                await rss.read("bob"), user_id="bob", engine_loader=no_io
            )
            is None
        )
        assert (
            await rss.owner.start(
                await rss.read(), user_id="alice", engine_loader=no_io
            )
            is None
        )
    assert (await rss.read("bob")).selected == original
    assert len(engine.calls) == 1
    engine.text = "Bob regenerated"
    await generate(rss, engine, user="bob", force=True)
    assert (await rss.read()).selected == original
    assert (await rss.read("bob")).selected != original
    assert await rss.counts() == (2, 2, 0, 0)
    failed = await rss.owner.start(
        await rss.read(), user_id="alice", engine=Engine(rss, fail=True), force=True
    )
    await rss.idle()
    assert await rss.job(failed.id) == ("failed", "transcription_failed")
    assert (await rss.read()).selected == original
    for user in ("alice", "bob"):
        books, total = await rss.module.list_subscribed(user_id=user)
        assert total == 1 and books[0].has_subtitles
        assert "job" not in books[0].model_dump()
        book = await rss.module.get_book_for_user(user_id=user, book_id=rss.book)
        assert book.chapters[0].transcript_status == "ready"
    await change_source(rss)
    assert (await rss.read()).selected is None and (
        await rss.read("bob")
    ).selected is None
    engine.text = "Changed source requires generation"
    rss.source = (await rss.read()).source
    await generate(rss, engine, user="bob")
    assert len(engine.calls) == 3


@pytest.mark.asyncio
async def test_shelf_readiness_never_hydrates_all_chapters(rss):
    await generate(rss, Engine(rss))
    loaded = []

    def loaded_unit(unit, _context):
        loaded.append(unit.id)

    event.listen(SourceItemUnit, "load", loaded_unit)
    try:
        for user, ready in (("alice", True), ("bob", False)):
            books, total = await rss.module.list_subscribed(user_id=user)
            assert total == 1 and books[0].has_subtitles is ready
    finally:
        event.remove(SourceItemUnit, "load", loaded_unit)
    assert loaded == []


@pytest.mark.asyncio
async def test_foreign_busy_never_claims_acceptance_or_exposes_job(rss, monkeypatch):
    blocker = rss.limiter.try_reserve()
    await blocker.wait_for_start()
    engine = Engine(rss)
    monkeypatch.setattr(
        audiobook, "_resolve_audiobook_transcription_engine", lambda *_: engine
    )
    accepted = await rss.owner.start(await rss.read(), user_id="alice", engine=engine)
    try:
        with pytest.raises(AudiobookTranscriptionBusy):
            await rss.owner.start(await rss.read("bob"), user_id="bob", engine=engine)
        own = await rss.owner.start(await rss.read(), user_id="alice", engine=engine)
        assert own.id == accepted.id
        assert (await rss.owner.status(await rss.read("bob"), user_id="bob"))[1] is None
        async with AsyncClient(
            transport=ASGITransport(app=rss.app), base_url="http://test"
        ) as client:
            bob = await client.get(
                rss.root + "/transcription", headers={"x-user": "bob"}
            )
            assert bob.json()["job"] is None and bob.json()["status"] == "missing"
            busy = await client.post(
                rss.root + "/transcribe", headers={"x-user": "bob"}, json={}
            )
            assert busy.status_code == 429 and accepted.id not in busy.text
            assert_private(busy)
        book = await rss.module.get_book_for_user(user_id="bob", book_id=rss.book)
        assert book.chapters[0].transcript_status == "missing"
        own_book = await rss.module.get_book_for_user(user_id="alice", book_id=rss.book)
        assert own_book.chapters[0].transcript_status == "queued"
    finally:
        await blocker.release()
        await rss.idle()


@pytest.mark.asyncio
@pytest.mark.parametrize("phase", ["queue", "input", "url", "provider", "publication"])
@pytest.mark.parametrize("change", ["unsubscribe", "source"])
async def test_readmission_across_every_slow_barrier(rss, monkeypatch, phase, change):
    entered, release = asyncio.Event(), asyncio.Event()
    engine = Engine(rss, url=phase != "input", block=phase == "provider")
    blocker = None
    if phase == "queue":
        blocker = rss.limiter.try_reserve()
        await blocker.wait_for_start()
    elif phase in {"input", "url", "publication"}:
        target, name = {
            "input": (rss_transcription, "download_remote_audio"),
            "url": (rss_transcription, "resolve_podcast_url"),
            "publication": (rss.owner, "_publish"),
        }[phase]
        original = getattr(target, name)

        async def paused(*args, **kwargs):
            entered.set()
            await release.wait()
            return await original(*args, **kwargs)

        monkeypatch.setattr(target, name, paused)
    accepted = await rss.owner.start(await rss.read(), user_id="alice", engine=engine)
    try:
        if phase == "provider":
            assert await asyncio.to_thread(engine.entered.wait, 10)
        elif phase != "queue":
            await asyncio.wait_for(entered.wait(), 10)
        assert rss.audio.engine.pool.checkedout() == 0
        if change == "unsubscribe":
            await asyncio.wait_for(
                rss.module.unsubscribe(user_id="alice", feed_id=rss.feed_id), 5
            )
        else:
            await asyncio.wait_for(change_source(rss), 5)
        if blocker is not None:
            await blocker.release()
        release.set()
        engine.release.set()
        await rss.idle()
        assert await rss.job(accepted.id) == (
            "failed",
            "content_unavailable" if change == "unsubscribe" else "content_changed",
        )
        assert await rss.counts() == (0, 0, 0, 0)
        assert (
            not engine.calls
            if phase in {"queue", "input", "url"}
            else len(engine.calls) == 1
        )
    finally:
        release.set()
        engine.release.set()
        if blocker is not None:
            await blocker.release()
        await rss.idle()


@pytest.mark.asyncio
@pytest.mark.parametrize("change", ["selection", "lease", "resubscribe"])
async def test_final_fence_keeps_future_choice_and_checks_lease_and_membership_incarnation(
    rss, change
):
    engine = Engine(rss, block=True)
    accepted = await rss.owner.start(await rss.read(), user_id="alice", engine=engine)
    try:
        assert await asyncio.to_thread(engine.entered.wait, 10)
        if change == "selection":
            future = await select_new(rss)
        elif change == "lease":
            async with rss.audio.sessions() as db:
                job = await db.get(Job, accepted.id)
                job.updated_at = utc_now() - timedelta(minutes=10)
                await db.commit()
        else:
            await rss.module.unsubscribe(user_id="alice", feed_id=rss.feed_id)
            async with rss.audio.sessions() as db:
                db.add(AudiobookSubscription(user_id="alice", feed_id=rss.feed_id))
                await db.commit()
        engine.release.set()
        await rss.idle()
        assert await rss.job(accepted.id) == (
            "failed",
            "interrupted" if change == "lease" else "content_changed",
        )
        assert await rss.counts() == (
            (1, 1, 0, 0) if change == "selection" else (0, 0, 0, 0)
        )
        if change == "selection":
            assert (await rss.read()).selected == future
    finally:
        engine.release.set()
        await rss.idle()


@pytest.mark.asyncio
@pytest.mark.parametrize("empty", [True, False])
async def test_present_empty_documents_and_empty_cues_are_ready(rss, empty):
    await generate(rss, Engine(rss, text="", empty=empty))
    async with AsyncClient(
        transport=ASGITransport(app=rss.app), base_url="http://test"
    ) as client:
        result = await client.get(
            rss.root + "/transcription", headers={"x-user": "alice"}
        )
        assert result.status_code == 200
        assert result.json()["status"] == "ready"
        assert result.json()["segments"] == (
            [] if empty else [{"start_time": 0.00125, "end_time": 1.125125, "text": ""}]
        )
        from app.models.content.audiobook_schemas import (
            AudiobookTrackTranscriptResponse,
        )

        assert (
            AudiobookTrackTranscriptResponse.model_validate(result.json()).status
            == "ready"
        )
    book = await rss.module.get_book_for_user(user_id="alice", book_id=rss.book)
    assert book.has_subtitles and book.chapters[0].transcript_status == "ready"


@pytest.mark.asyncio
async def test_retained_historical_paths_are_untouched_but_never_read_or_reused(
    rss, tmp_path, monkeypatch
):
    path = tmp_path / "historical.srt"
    historical = b"1\r\n00:00:00,123 --> 00:00:01,789\r\n  historical  \r\n"
    path.write_bytes(historical)
    async with rss.audio.sessions() as db:
        db.add(
            Publication(
                book_id=rss.book,
                track_id=rss.track,
                source_revision=rss.source.media_revision,
                language="en",
                transcript_revision="e" * 64,
                storage_key=str(path),
                segment_count=1,
            )
        )
        unit = await db.scalar(
            select(SourceItemUnit).options(source_unit_content_options())
        )
        unit.detail_json = {
            **unit.detail_json,
            "transcript_status": "ready",
            "transcript_path": str(path),
            "transcript_source_revision": rss.source.media_revision,
        }
        unit.capabilities_json = {**unit.capabilities_json, "subtitles": True}
        await db.commit()
    book = await rss.module.get_book_for_user(user_id="alice", book_id=rss.book)
    assert not book.has_subtitles and book.chapters[0].transcript_status == "missing"
    assert (await rss.read()).selected is None
    await generate(rss, Engine(rss))
    assert path.read_bytes() == historical
    async with rss.audio.sessions() as db:
        assert (
            await db.scalar(
                select(func.count())
                .select_from(Publication)
                .where(Publication.storage_key == str(path))
            )
            == 1
        )
    await change_source(rss)
    async with rss.audio.sessions() as db:
        unit = await db.scalar(
            select(SourceItemUnit).options(source_unit_content_options())
        )
        assert unit.detail_json["transcript_path"] == str(path)
        assert (
            unit.detail_json["transcript_source_revision"] == rss.source.media_revision
        )
    book = await rss.module.get_book_for_user(user_id="alice", book_id=rss.book)
    assert not book.has_subtitles and book.chapters[0].transcript_status == "missing"
    assert path.read_bytes() == historical


@pytest.mark.asyncio
async def test_repeated_cancel_and_shutdown_drain_engine_input_slot_and_workspaces(rss):
    engine = Engine(rss, url=False, block=True)
    accepted = await rss.owner.start(await rss.read(), user_id="alice", engine=engine)
    close = None
    try:
        assert await asyncio.to_thread(engine.entered.wait, 10)
        close = asyncio.create_task(rss.owner.aclose())
        await asyncio.sleep(0)
        close.cancel()
        await asyncio.sleep(0)
        close.cancel()
        await asyncio.sleep(0)
        assert not close.done() and engine.calls[0].exists()
        assert rss.limiter.reserved_count == 1 and rss.audio.budget.used_bytes > 0
        engine.release.set()
        with pytest.raises(asyncio.CancelledError):
            await asyncio.wait_for(close, 15)
        assert await rss.job(accepted.id) == ("failed", "interrupted")
        assert not engine.calls[0].exists() and rss.limiter.reserved_count == 0
        assert await rss.counts() == (0, 0, 0, 0)
    finally:
        engine.release.set()
        if close is not None:
            await asyncio.gather(close, return_exceptions=True)


@pytest.mark.asyncio
async def test_cancel_before_coroutine_starts_terminalizes_accepted_job(
    rss, monkeypatch
):
    create = asyncio.create_task

    def cancel_run(coroutine, *args, **kwargs):
        task = create(coroutine, *args, **kwargs)
        if coroutine.cr_code.co_name == "_run":
            task.cancel()
        return task

    monkeypatch.setattr(transcription_tasks.asyncio, "create_task", cancel_run)
    engine = Engine(rss)
    accepted = await rss.owner.start(await rss.read(), user_id="alice", engine=engine)
    await rss.idle()
    assert await rss.job(accepted.id) == ("failed", "interrupted")
    assert not engine.calls and rss.limiter.reserved_count == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("change", ["unsubscribe", "source", "selection"])
async def test_stream_read_rechecks_after_file_work_before_any_headers(
    rss, monkeypatch, change
):
    await generate(rss, Engine(rss))
    entered, release = Event(), Event()
    validate = rss_transcripts._validate

    def paused(prepared):
        assert rss.audio.engine.pool.checkedout() == 0
        entered.set()
        assert release.wait(20)
        return validate(prepared)

    monkeypatch.setattr(rss_transcripts, "_validate", paused)
    sent = []
    read = await rss.read()
    response = rss_transcripts.rss_transcript_response(
        rss.owner, read, None, user_id="alice"
    )

    async def send(message):
        sent.append(message)

    task = asyncio.create_task(response.stream_response(send))
    try:
        assert await asyncio.to_thread(entered.wait, 10)
        if change == "unsubscribe":
            await rss.module.unsubscribe(user_id="alice", feed_id=rss.feed_id)
        elif change == "source":
            await change_source(rss)
        else:
            await select_new(rss)
        release.set()
        with pytest.raises(Exception) as error:
            await task
        assert error.value.status_code == (404 if change == "unsubscribe" else 409)
        assert sent == []
        assert rss.audio.budget.used_bytes == 0
    finally:
        release.set()
        await asyncio.gather(task, return_exceptions=True)


@pytest.mark.asyncio
async def test_stream_workspace_survives_final_send_and_cancel(rss):
    await generate(rss, Engine(rss, text="雪" * 100_000))
    read = await rss.read()
    response = rss_transcripts.rss_transcript_response(
        rss.owner, read, None, user_id="alice"
    )
    entered, release = asyncio.Event(), asyncio.Event()
    chunks = []

    async def send(message):
        if message["type"] == "http.response.body":
            chunks.append(message.get("body", b""))
            assert len(chunks[-1]) <= 64 * 1024
            if not message.get("more_body", False):
                assert rss.audio.budget.used_bytes > 0
                entered.set()
                await release.wait()

    task = asyncio.create_task(response.stream_response(send))
    try:
        await asyncio.wait_for(entered.wait(), 20)
        assert rss.audio.engine.pool.checkedout() == 0
        assert json.loads(b"".join(chunks))["segments"][0]["text"] == "雪" * 100_000
        task.cancel()
        await asyncio.sleep(0)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        assert rss.audio.budget.used_bytes == 0
    finally:
        release.set()
        await asyncio.gather(task, return_exceptions=True)


@pytest.mark.asyncio
async def test_download_cancellation_drains_transfer_before_releasing_workspace(
    rss, monkeypatch
):
    entered, release = asyncio.Event(), asyncio.Event()
    download = rss_transcription.download_remote_audio

    async def paused(**kwargs):
        entered.set()
        await release.wait()
        assert kwargs["destination"].parent.exists()
        assert rss.audio.budget.used_bytes >= kwargs["max_bytes"]
        return await download(**kwargs)

    monkeypatch.setattr(rss_transcription, "download_remote_audio", paused)
    engine = Engine(rss, url=False)
    accepted = await rss.owner.start(await rss.read(), user_id="alice", engine=engine)
    close = None
    try:
        await asyncio.wait_for(entered.wait(), 10)
        close = asyncio.create_task(rss.owner.aclose())
        await asyncio.sleep(0)
        close.cancel()
        await asyncio.sleep(0)
        close.cancel()
        await asyncio.sleep(0)
        assert not close.done() and rss.limiter.reserved_count == 1
        assert rss.audio.budget.used_bytes > 0
        release.set()
        with pytest.raises(asyncio.CancelledError):
            await asyncio.wait_for(close, 10)
        assert await rss.job(accepted.id) == ("failed", "interrupted")
        assert not engine.calls and not rss.downloads[0].exists()
    finally:
        release.set()
        if close is not None:
            await asyncio.gather(close, return_exceptions=True)


@pytest.mark.asyncio
async def test_file_engine_never_exceeds_two_gib_reservation(rss, monkeypatch):
    monkeypatch.setattr(settings, "AUDIOBOOK_RSS_AUDIO_MAX_BYTES", 3 * 1024**3)
    acquire = rss.audio.files.workspaces.acquire
    requests = []

    def checked(maximum):
        requests.append(maximum)
        assert maximum == 2 * 1024**3
        return acquire(maximum)  # The deliberately small fixture budget refuses.

    monkeypatch.setattr(rss.audio.files.workspaces, "acquire", checked)
    engine = Engine(rss, url=False)
    accepted = await rss.owner.start(await rss.read(), user_id="alice", engine=engine)
    await rss.idle()
    assert await rss.job(accepted.id) == ("failed", "busy")
    assert requests == [2 * 1024**3] and not rss.downloads and not engine.calls


@pytest.mark.asyncio
async def test_contextual_reuse_cannot_cross_language_or_chapter(rss):
    engine = Engine(rss)
    await generate(rss, engine)
    first = (await rss.read()).selected
    rss.fetcher.body = _feed(
        _item("one", "Chapter", "one", 1), _item("two", "Second chapter", "one", 2)
    ).replace(b"<language>en</language>", b"<language>fr</language>")
    await rss.module.refresh(user_id="bob", feed_id=rss.feed_id)
    assert (await rss.read()).selected is None
    assert (await rss.read()).choice == first
    await generate(rss, engine, user="bob")
    book = await rss.module.get_book_for_user(user_id="bob", book_id=rss.book)
    other = book.chapters[1].track_id
    read = await rss.owner.read(user_id="bob", book_id=rss.book, track_id=other)
    assert (
        read.selected is None
        and read.source.media_revision == first.identity.source_revision
    )
    job = await rss.owner.start(read, user_id="bob", engine=engine)
    await rss.idle()
    assert await rss.job(job.id) == ("completed", None)
    assert len(engine.calls) == 3
    assert await rss.counts() == (3, 3, 0, 0)
