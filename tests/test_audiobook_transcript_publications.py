import asyncio
from datetime import timedelta
import hashlib
import os
import threading
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
import pytest_asyncio
from sqlalchemy import select, text
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core.datetime_utils import utc_now
from app.db.pragmas import install_sqlite_pragmas
from app.models.content.audiobook_orm import (
    AudiobookPreparedTranscript,
    AudiobookTranscriptionJob,
)
from app.models.content.audiobook_transcript_orm import AudiobookTranscriptDocument
from app.services.content.audiobook import (
    prepared_transcript_service as transcript_module,
)
from app.services.content.audiobook import rss_transcription
from app.services.content.audiobook.audiobook_transcription_service import (
    AudiobookTranscriptionService,
    TranscriptionLeaseLost,
)
from app.services.content.audiobook.feed_module import RssAudiobookTrackSource
from app.services.content.audiobook.prepared_transcript_service import (
    AudiobookPreparedTranscriptService,
)
from app.services.content.core.resource_paths import ContentResourcePaths
from app.services.transcription.base import BaseTranscriptionEngine
from app.services.transcription.job_limiter import BoundedJobLimiter
from app.services.transcription.schemas import TranscriptionResult, TranscriptionSegment


@pytest_asyncio.fixture(
    loop_scope="function",
    params=[
        "sqlite",
        pytest.param("postgres", marks=[pytest.mark.integration, pytest.mark.external]),
    ],
)
async def publication_runtime(tmp_path, monkeypatch, request):
    admin = None
    schema = "audiobook_transcripts_" + uuid4().hex
    if request.param == "postgres":
        raw = os.environ.get("LUMORA_TEST_POSTGRES_URL", "").strip()
        if not raw:
            pytest.skip("LUMORA_TEST_POSTGRES_URL is not configured")
        url = make_url(raw)
        assert url.get_backend_name() == "postgresql"
        assert url.host in {"localhost", "127.0.0.1", "::1"}
        assert any(
            part in (url.database or "").lower() for part in ("test", "rehearsal")
        )
        url = url.set(drivername="postgresql+asyncpg")
        admin = create_async_engine(url)
        async with admin.begin() as conn:
            await conn.execute(text(f'CREATE SCHEMA "{schema}"'))
        engine = create_async_engine(
            url,
            pool_size=2,
            max_overflow=0,
            connect_args={"server_settings": {"search_path": schema}},
        )
    else:
        url = f"sqlite+aiosqlite:///{(tmp_path / 'transcripts.db').as_posix()}"
        engine = create_async_engine(url, pool_size=2, max_overflow=0)
        install_sqlite_pragmas(engine, database_url=url)
    try:
        async with engine.begin() as conn:
            await conn.run_sync(AudiobookTranscriptDocument.__table__.create)
            await conn.run_sync(AudiobookPreparedTranscript.__table__.create)
            await conn.run_sync(AudiobookTranscriptionJob.__table__.create)
        paths = ContentResourcePaths.from_root(tmp_path / "content")
        monkeypatch.setattr(transcript_module, "content_paths", paths)
        monkeypatch.setattr(rss_transcription, "content_paths", paths)
        yield async_sessionmaker(engine, expire_on_commit=False), paths
    finally:
        await engine.dispose()
        if admin is not None:
            async with admin.begin() as conn:
                await conn.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))
            await admin.dispose()


def candidate(paths, text="First immutable transcript"):
    path = paths.rss_audiobook_transcripts / f"{uuid4().hex}.srt"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(f"1\n00:00:00,000 --> 00:00:01,000\n{text}\n", encoding="utf-8")
    return path


async def publish(service, path, **kwargs):
    return await service.publish(
        book_id="book",
        track_id="track",
        source_revision="a" * 64,
        subtitle_path=path,
        language="en",
        **kwargs,
    )


@pytest.mark.asyncio
async def test_source_bound_publications_do_not_need_an_audio_asset(
    publication_runtime,
):
    sessions, paths = publication_runtime
    service = AudiobookPreparedTranscriptService(sessions)
    path = candidate(paths)
    artifact = await publish(service, path)
    assert artifact.source_revision == "a" * 64
    assert artifact.transcript_revision == hashlib.sha256(path.read_bytes()).hexdigest()
    assert artifact.segment_count == 1
    assert (
        await service.latest_for_source(
            book_id="book", track_id="track", source_revision="b" * 64, language="en"
        )
        is None
    )
    assert (
        await service.latest_for_source(
            book_id="book", track_id="track", source_revision="a" * 64, language="fr"
        )
        is None
    )


@pytest.mark.asyncio
async def test_regeneration_appends_an_artifact_without_overwriting_history(
    publication_runtime,
):
    sessions, paths = publication_runtime
    service = AudiobookPreparedTranscriptService(sessions)
    old_path = candidate(paths)
    before = old_path.read_bytes()
    old = await publish(service, old_path)
    new = await publish(service, candidate(paths, "Regenerated text"))
    assert new.publication_id != old.publication_id
    assert old_path.read_bytes() == before
    latest = await service.latest_for_source(
        book_id="book", track_id="track", source_revision="a" * 64, language="en"
    )
    assert latest.publication_id == new.publication_id
    async with sessions() as session:
        assert (
            len((await session.scalars(select(AudiobookPreparedTranscript))).all()) == 2
        )


@pytest.mark.asyncio
async def test_concurrent_identical_publications_reuse_winner_and_clean_losers(
    publication_runtime,
):
    sessions, paths = publication_runtime
    service = AudiobookPreparedTranscriptService(sessions)
    candidates = [candidate(paths) for _ in range(4)]
    artifacts = await asyncio.wait_for(
        asyncio.gather(*(publish(service, path) for path in candidates)), 10
    )
    assert len({artifact.publication_id for artifact in artifacts}) == 1
    for path in candidates:
        await service.discard_unpublished(path)
    assert [path for path in candidates if path.exists()] == [artifacts[0].path]


@pytest.mark.asyncio
@pytest.mark.parametrize("state", ["failed", "expired", "running"])
async def test_publication_checks_lease_and_completes_job_atomically(
    publication_runtime, state
):
    sessions, paths = publication_runtime
    service = AudiobookPreparedTranscriptService(sessions)
    async with sessions() as session:
        job = AudiobookTranscriptionJob(
            user_id="member",
            book_id="book",
            track_id="track",
            track_index=0,
            media_revision="a" * 64,
            source_kind="rss",
            resource_key="resource",
            status="failed" if state == "failed" else "running",
            updated_at=utc_now() - timedelta(hours=1)
            if state == "expired"
            else utc_now(),
        )
        session.add(job)
        await session.commit()
        job_id = job.id
    path = candidate(paths)
    if state == "running":
        artifact = await publish(service, path, job_id=job_id)
        await service.discard_unpublished(path)
        assert artifact.path.is_file()
        async with sessions() as session:
            assert (
                await session.get(AudiobookTranscriptionJob, job_id)
            ).status == "completed"
    else:
        with pytest.raises(TranscriptionLeaseLost):
            await publish(service, path, job_id=job_id)
        await service.discard_unpublished(path)
        assert not path.exists()


class Engine(BaseTranscriptionEngine):
    name = "fixture"

    def __init__(self, callback, *, url, text="Test transcript"):
        self.supports_url_input = url
        self.callback = callback
        self.text = text

    def transcribe(self, audio):
        self.callback(audio)
        return TranscriptionResult(
            segments=[TranscriptionSegment(start_time=0, end_time=1, text=self.text)],
            full_text=self.text,
            duration=1,
            language="en",
        )


async def job_runtime(sessions, monkeypatch):
    source = RssAudiobookTrackSource(
        book_id="rss-" + "b" * 32,
        track_id="atrk_" + "c" * 32,
        track_index=0,
        title="Chapter",
        enclosure_url="https://media.example.test/chapter.mp3",
        enclosure_identity="https://media.example.test/chapter.mp3",
        media_revision="a" * 64,
        content_length=None,
        content_type="audio/mpeg",
        availability="available",
        language="en",
    )
    monkeypatch.setattr(rss_transcription, "resolve_podcast_url", AsyncMock())
    monkeypatch.setattr(
        rss_transcription,
        "AudiobookFeedModule",
        lambda _factory: SimpleNamespace(set_transcript_status=AsyncMock()),
    )
    service = AudiobookTranscriptionService(
        sessions, BoundedJobLimiter(max_concurrent=1, max_queued=1)
    )
    accepted = await service.accept_identity(
        resource_key=rss_transcription.rss_transcription_resource_key(
            source.track_id, source.media_revision
        ),
        user_id="member",
        book_id=source.book_id,
        track_index=0,
        track_id=source.track_id,
        media_revision=source.media_revision,
        source_kind="rss",
    )
    return source, service, accepted


@pytest.mark.asyncio
@pytest.mark.parametrize("url_input", [True, False])
@pytest.mark.parametrize("fail", [False, True])
async def test_url_first_or_temporary_file_with_cleanup_and_real_publication(
    publication_runtime, monkeypatch, url_input, fail
):
    sessions, paths = publication_runtime
    source, service, accepted = await job_runtime(sessions, monkeypatch)
    observed_paths = []
    observed_urls = []

    async def download(**kwargs):
        assert not url_input, "URL-capable ASR must not download server audio"
        path = kwargs["destination"]
        path.write_bytes(b"complete audio")
        observed_paths.append(path)
        return SimpleNamespace(path=path)

    def transcribe(audio):
        if url_input:
            observed_urls.append(audio.source_url)
            assert audio.source_url == source.enclosure_url
        else:
            assert audio.to_local_path().read_bytes() == b"complete audio"
        if fail:
            raise RuntimeError("Provider failure must stay private")

    monkeypatch.setattr(rss_transcription, "download_remote_audio", download)
    await rss_transcription.run_rss_transcription(
        service=service,
        accepted=accepted,
        session_factory=sessions,
        source=source,
        engine=Engine(transcribe, url=url_input),
    )
    assert service.limiter.reserved_count == 0
    assert all(not path.parent.exists() for path in observed_paths)
    assert len(observed_urls) == int(url_input)
    async with sessions() as session:
        job = await session.get(AudiobookTranscriptionJob, accepted.job.id)
        assert job.status == ("failed" if fail else "completed")
        assert job.error_code == ("transcription_failed" if fail else None)
        publications = list(
            (await session.scalars(select(AudiobookPreparedTranscript))).all()
        )
        assert len(publications) == (0 if fail else 1)
    assert len(list(paths.rss_audiobook_transcripts.rglob("*.srt"))) == (
        0 if fail else 1
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("force", [False, True])
async def test_ordinary_requests_reuse_but_explicit_regeneration_preserves_previous_artifact(
    publication_runtime, monkeypatch, force
):
    sessions, paths = publication_runtime
    observed = []
    source, service, accepted = await job_runtime(sessions, monkeypatch)
    await rss_transcription.run_rss_transcription(
        service=service,
        accepted=accepted,
        session_factory=sessions,
        source=source,
        engine=Engine(lambda _audio: observed.append("first"), url=True),
    )
    original = next(paths.rss_audiobook_transcripts.rglob("*.srt"))
    original_bytes = original.read_bytes()
    source, service, accepted = await job_runtime(sessions, monkeypatch)
    await rss_transcription.run_rss_transcription(
        service=service,
        accepted=accepted,
        session_factory=sessions,
        source=source,
        engine=Engine(
            lambda _audio: observed.append("second"),
            url=True,
            text="Regenerated transcript",
        ),
        force=force,
    )
    assert observed == (["first", "second"] if force else ["first"])
    assert original.read_bytes() == original_bytes
    assert len(list(paths.rss_audiobook_transcripts.rglob("*.srt"))) == (
        2 if force else 1
    )
    async with sessions() as session:
        assert (
            await session.get(AudiobookTranscriptionJob, accepted.job.id)
        ).status == "completed"


@pytest.mark.asyncio
async def test_cancelled_asr_retains_temp_file_and_slot_until_worker_exits(
    publication_runtime, monkeypatch
):
    sessions, _paths = publication_runtime
    source, service, accepted = await job_runtime(sessions, monkeypatch)
    entered = threading.Event()
    release = threading.Event()
    observed_paths = []

    async def download(**kwargs):
        path = kwargs["destination"]
        path.write_bytes(b"audio")
        observed_paths.append(path)
        return SimpleNamespace(path=path)

    def transcribe(audio):
        entered.set()
        assert release.wait(10)
        assert audio.to_local_path().is_file()

    monkeypatch.setattr(rss_transcription, "download_remote_audio", download)
    task = asyncio.create_task(
        rss_transcription.run_rss_transcription(
            service=service,
            accepted=accepted,
            session_factory=sessions,
            source=source,
            engine=Engine(transcribe, url=False),
        )
    )
    try:
        assert await asyncio.wait_for(asyncio.to_thread(entered.wait, 5), 6)
        task.cancel()
        await asyncio.sleep(0.02)
        assert not task.done()
        assert service.limiter.reserved_count == 1
        assert observed_paths[0].exists()
    finally:
        release.set()
        with pytest.raises(asyncio.CancelledError):
            await task
    assert not observed_paths[0].parent.exists()
    assert service.limiter.reserved_count == 0
    async with sessions() as session:
        assert not list(
            (await session.scalars(select(AudiobookPreparedTranscript))).all()
        )
