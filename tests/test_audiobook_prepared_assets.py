import asyncio
from dataclasses import replace
from datetime import timedelta
import hashlib
import os
from uuid import uuid4
from types import SimpleNamespace
from unittest.mock import AsyncMock

from fastapi import BackgroundTasks, Request, Response

import pytest
import pytest_asyncio
from sqlalchemy import select, text
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core.datetime_utils import utc_now
from app.db.pragmas import install_sqlite_pragmas
from app.models.content.audiobook_orm import (
    AudiobookAudioAsset,
    AudiobookAudioSource,
    AudiobookPreparedTranscript,
    AudiobookTranscriptionJob,
)
from app.services.content.audiobook import audio_asset_service as asset_module
from app.services.content.audiobook import (
    prepared_transcript_service as transcript_module,
)
from app.services.content.audiobook.audio_asset_service import (
    AudiobookAudioAssetError,
    AudiobookAudioAssetService,
    PreparedAudiobookAudio,
)
from app.services.content.audiobook.audiobook_subtitles import subtitle_revision
from app.services.content.audiobook.prepared_transcript_service import (
    AudiobookPreparedTranscriptService,
)
from app.services.content.core.resource_paths import ContentResourcePaths
from app.services.content.audiobook.feed_module import RssAudiobookTrackSource
from app.services.content.audiobook.remote_media import DownloadedRemoteAudio
from app.services.transcription.job_limiter import BoundedJobLimiter


@pytest_asyncio.fixture(
    loop_scope="function",
    params=[
        "sqlite",
        pytest.param("postgres", marks=[pytest.mark.integration, pytest.mark.external]),
    ],
)
async def prepared_asset_runtime(tmp_path, monkeypatch, request):
    admin = None
    schema = "audiobook_assets_" + uuid4().hex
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
        async with admin.begin() as connection:
            await connection.execute(text(f'CREATE SCHEMA "{schema}"'))
        engine = create_async_engine(
            url, connect_args={"server_settings": {"search_path": schema}}
        )
    else:
        database_url = f"sqlite+aiosqlite:///{(tmp_path / 'assets.db').as_posix()}"
        engine = create_async_engine(database_url)
        install_sqlite_pragmas(engine, database_url=database_url)
    try:
        async with engine.begin() as connection:
            await connection.run_sync(AudiobookAudioAsset.__table__.create)
            await connection.run_sync(AudiobookAudioSource.__table__.create)
            await connection.run_sync(AudiobookPreparedTranscript.__table__.create)
            await connection.run_sync(AudiobookTranscriptionJob.__table__.create)
        session_factory = async_sessionmaker(engine, expire_on_commit=False)
        paths = ContentResourcePaths.from_root(tmp_path / "content")
        monkeypatch.setattr(asset_module, "content_paths", paths)
        monkeypatch.setattr(transcript_module, "content_paths", paths)
        yield session_factory, paths
    finally:
        await engine.dispose()
        if admin:
            async with admin.begin() as connection:
                await connection.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))
            await admin.dispose()


@pytest.mark.asyncio
async def test_lru_reclaim_skips_assets_with_published_transcripts(
    prepared_asset_runtime, monkeypatch
):
    session_factory, paths = prepared_asset_runtime
    old = utc_now() - timedelta(days=30)
    evicted_path = paths.rss_audiobook_audio / "evicted.mp3"
    protected_path = paths.rss_audiobook_audio / "protected.mp3"
    evicted_path.write_bytes(b"evict-me")
    protected_path.write_bytes(b"keep-me")
    transcript_path = paths.rss_audiobook_transcripts / "protected.srt"
    transcript_path.write_text(
        "1\n00:00:00,000 --> 00:00:01,000\nProtected\n",
        encoding="utf-8",
    )
    async with session_factory() as session:
        evicted = AudiobookAudioAsset(
            id="evicted",
            book_id="book",
            track_id="track-1",
            source_revision="source-1",
            media_revision="a" * 64,
            status="ready",
            storage_key=evicted_path.relative_to(paths.root).as_posix(),
            byte_size=evicted_path.stat().st_size,
            content_type="audio/mpeg",
            last_used_at=old,
            created_at=old,
            updated_at=old,
        )
        protected = AudiobookAudioAsset(
            id="protected",
            book_id="book",
            track_id="track-2",
            source_revision="source-2",
            media_revision="b" * 64,
            status="ready",
            storage_key=protected_path.relative_to(paths.root).as_posix(),
            byte_size=protected_path.stat().st_size,
            content_type="audio/mpeg",
            last_used_at=old,
            created_at=old,
            updated_at=old,
        )
        session.add_all([evicted, protected])
        session.add(
            AudiobookPreparedTranscript(
                id="publication",
                audio_asset_id="protected",
                book_id="book",
                track_id="track-2",
                media_revision="b" * 64,
                transcript_revision=subtitle_revision(transcript_path),
                language="en",
                storage_key=transcript_path.relative_to(paths.root).as_posix(),
                segment_count=1,
            )
        )
        await session.commit()

    monkeypatch.setattr(
        asset_module.settings,
        "AUDIOBOOK_RSS_AUDIO_CACHE_MIN_RETENTION_SECONDS",
        0,
    )
    reclaimed = await AudiobookAudioAssetService(session_factory)._reclaim_unreferenced(
        evicted_path.stat().st_size
    )

    assert reclaimed == len(b"evict-me")
    assert not evicted_path.exists()
    assert protected_path.read_bytes() == b"keep-me"
    async with session_factory() as session:
        assert (await session.get(AudiobookAudioAsset, "evicted")).status == "failed"
        assert (await session.get(AudiobookAudioAsset, "protected")).status == "ready"


@pytest.mark.asyncio
async def test_duplicate_exact_revision_reuses_asset_without_orphaning_bytes(
    prepared_asset_runtime,
):
    session_factory, paths = prepared_asset_runtime
    revision = "d" * 64
    original_path = paths.rss_audiobook_audio / "original.mp3"
    duplicate_path = paths.rss_audiobook_audio / "duplicate.mp3"
    original_path.write_bytes(b"same bytes")
    duplicate_path.write_bytes(b"same bytes")
    async with session_factory() as session:
        session.add_all(
            [
                AudiobookAudioAsset(
                    id="original",
                    book_id="book",
                    track_id="track",
                    source_revision="source-1",
                    media_revision=revision,
                    status="ready",
                    storage_key=original_path.relative_to(paths.root).as_posix(),
                    byte_size=original_path.stat().st_size,
                    content_type="audio/mpeg",
                    last_used_at=utc_now(),
                ),
                AudiobookAudioAsset(
                    id="duplicate",
                    book_id="book",
                    track_id="track",
                    source_revision="source-2",
                    status="preparing",
                    lease_token="lease",
                    lease_expires_at=utc_now() + timedelta(minutes=5),
                    content_type="audio/mpeg",
                ),
            ]
        )
        await session.commit()

    selected = await AudiobookAudioAssetService(session_factory)._complete(
        asset_id="duplicate",
        lease_token="lease",
        media_revision=revision,
        path=duplicate_path,
        byte_size=duplicate_path.stat().st_size,
        content_type="audio/mpeg",
    )

    assert selected.asset_id == "original"
    assert selected.path == original_path
    assert not duplicate_path.exists()
    async with session_factory() as session:
        duplicate = await session.get(AudiobookAudioAsset, "duplicate")
        assert duplicate.status == "failed"
        assert duplicate.failure_code == "duplicate_revision"


@pytest.mark.asyncio
async def test_subscriber_publication_cannot_replace_existing_exact_transcript(
    prepared_asset_runtime,
):
    session_factory, paths = prepared_asset_runtime
    audio_path = paths.rss_audiobook_audio / "chapter.mp3"
    audio_path.write_bytes(b"exact audio")
    first_path = paths.rss_audiobook_transcripts / "first.srt"
    first_path.write_text(
        "1\n00:00:00,000 --> 00:00:01,000\nFirst\n",
        encoding="utf-8",
    )
    replacement_path = paths.rss_audiobook_transcripts / "replacement.srt"
    replacement_path.write_text(
        "1\n00:00:00,000 --> 00:00:01,000\nReplacement\n",
        encoding="utf-8",
    )
    async with session_factory() as session:
        session.add(
            AudiobookAudioAsset(
                id="asset",
                book_id="book",
                track_id="track",
                source_revision="source",
                media_revision="c" * 64,
                status="ready",
                storage_key=audio_path.relative_to(paths.root).as_posix(),
                byte_size=audio_path.stat().st_size,
                content_type="audio/mpeg",
                last_used_at=utc_now(),
            )
        )
        await session.commit()

    exact_asset = PreparedAudiobookAudio(
        asset_id="asset",
        book_id="book",
        track_id="track",
        source_revision="source",
        media_revision="c" * 64,
        path=audio_path,
        byte_size=audio_path.stat().st_size,
        content_type="audio/mpeg",
    )
    service = AudiobookPreparedTranscriptService(session_factory)
    first = await service.publish(
        asset=exact_asset,
        subtitle_path=first_path,
        language="en",
    )
    second = await service.publish(
        asset=exact_asset,
        subtitle_path=replacement_path,
        language="en",
    )

    assert second.publication_id == first.publication_id
    assert second.transcript_revision == first.transcript_revision
    assert second.path == first_path
    assert second.path.read_text(encoding="utf-8").endswith("First\n")
    async with session_factory() as session:
        publications = (
            await session.scalars(select(AudiobookPreparedTranscript))
        ).all()
        assert len(publications) == 1


def _source(revision="a" * 64):
    return RssAudiobookTrackSource(
        book_id="rss-" + "b" * 32,
        track_id="atrk_" + "c" * 32,
        track_index=0,
        title="One",
        enclosure_url="https://media.example.test/1.mp3",
        enclosure_identity="https://media.example.test/1.mp3",
        media_revision=revision,
        content_length=10,
        content_type="audio/mpeg",
        availability="available",
        language="en",
    )


async def _download(**kwargs):
    path = kwargs["destination"]
    path.write_bytes(b"same audio")
    return DownloadedRemoteAudio(
        path=path,
        sha256=hashlib.sha256(b"same audio").hexdigest(),
        byte_size=10,
        content_type="audio/mpeg",
    )


@pytest.mark.asyncio
async def test_parallel_sources_publish_one_exact_asset(
    prepared_asset_runtime, monkeypatch
):
    sessions, _paths = prepared_asset_runtime
    barrier = asyncio.Barrier(2)

    async def download(**kwargs):
        result = await _download(**kwargs)
        await asyncio.wait_for(barrier.wait(), timeout=10)
        return result

    monkeypatch.setattr(asset_module, "download_remote_audio", download)
    sources = [_source("a" * 64), _source("b" * 64)]
    service = AudiobookAudioAssetService(sessions)
    results = await asyncio.gather(*(service.prepare(source) for source in sources))
    assert results[0].asset_id == results[1].asset_id
    assert results[0].path.read_bytes() == b"same audio"
    for source in sources:
        ready = await service.ready_for_source(
            book_id=source.book_id,
            track_id=source.track_id,
            source_revision=source.media_revision,
        )
        assert ready.asset_id == results[0].asset_id
    async with sessions() as db:
        assert (
            len(
                (
                    await db.scalars(
                        select(AudiobookAudioAsset).where(
                            AudiobookAudioAsset.status == "ready"
                        )
                    )
                ).all()
            )
            == 1
        )


@pytest.mark.asyncio
async def test_changed_source_same_bytes_reuses_media_and_transcript(
    prepared_asset_runtime,
    monkeypatch,
):
    from app.api.routers.content_interfaces import audiobook as router
    from app.services.content.audiobook import rss_transcription

    sessions, paths = prepared_asset_runtime
    monkeypatch.setattr(asset_module, "download_remote_audio", _download)
    monkeypatch.setattr(rss_transcription, "content_paths", paths)
    assets = AudiobookAudioAssetService(sessions)
    source = _source()
    first = await assets.prepare(source)
    target = await rss_transcription.prepare_rss_transcription_target(source, first)
    target.subtitle_path.write_text("1\n00:00:00,000 --> 00:00:01,000\nOriginal\n")
    transcripts = AudiobookPreparedTranscriptService(sessions)
    publication = await transcripts.publish(
        asset=first,
        subtitle_path=target.subtitle_path,
        language="en",
    )
    source = replace(source, media_revision="b" * 64)
    module = SimpleNamespace(
        acquire_track_media=AsyncMock(return_value=source),
        resolve_track_for_user=AsyncMock(return_value=source),
        get_transcript_artifact_for_user=AsyncMock(
            return_value=(source, "missing", None, None)
        ),
        set_transcript_status=AsyncMock(),
    )
    monkeypatch.setattr(router, "_feed_module", lambda _: module)
    engine = SimpleNamespace(
        transcribe=lambda *_: pytest.fail("Existing transcript must skip ASR")
    )
    monkeypatch.setattr(
        router, "_resolve_audiobook_transcription_engine", lambda *_: engine
    )
    monkeypatch.setattr(
        router,
        "transcription_job_limiter",
        BoundedJobLimiter(max_concurrent=2, max_queued=1),
    )

    # Transcription begins before the new source has an association. Acquisition
    # discovers the old exact bytes, and must recheck publication before writing.
    tasks = BackgroundTasks()
    accepted = await router.transcribe_rss_audiobook_chapter(
        source.book_id,
        source.track_id,
        tasks,
        user_id="user",
        session_factory=sessions,
    )
    await tasks()
    async with sessions() as db:
        job = await db.get(AudiobookTranscriptionJob, accepted.job.id)
        assert job.status == "completed"
    reused = await transcripts.latest_for_source(
        book_id=source.book_id,
        track_id=source.track_id,
        source_revision=source.media_revision,
    )
    assert reused == publication
    assert subtitle_revision(publication.path) == publication.transcript_revision

    access = await router.prepare_rss_audiobook_download(
        source.book_id,
        source.track_id,
        router.AudiobookPrepareRequest(),
        Response(),
        user_id="user",
        session_factory=sessions,
    )
    from urllib.parse import parse_qs, urlsplit

    token = parse_qs(urlsplit(access.audio_url).query)["media_token"][0]
    response = await router.stream_rss_audiobook_chapter(
        source.book_id,
        source.track_id,
        Request({"type": "http", "method": "GET", "headers": []}),
        media_token=token,
        download=False,
        session_factory=sessions,
    )
    assert response.status_code == 200
    assert response.path == first.path

    # Racing candidate writers never target the published file, even for the
    # same bytes. Publishing the loser cannot mutate the winning artifact.
    candidate = await rss_transcription.prepare_rss_transcription_target(source, first)
    assert candidate.subtitle_path != publication.path
    candidate.subtitle_path.write_text(
        "1\n00:00:00,000 --> 00:00:01,000\nReplacement\n"
    )
    assert (
        await transcripts.publish(
            asset=first, subtitle_path=candidate.subtitle_path, language="en"
        )
        == publication
    )
    assert subtitle_revision(publication.path) == publication.transcript_revision


@pytest.mark.asyncio
async def test_acquisition_bounds_waiters_and_claims_only_after_admission(
    prepared_asset_runtime,
    monkeypatch,
):
    sessions, _ = prepared_asset_runtime
    limiter = BoundedJobLimiter(max_concurrent=1, max_queued=1)
    monkeypatch.setattr(asset_module, "_ACQUISITION_LIMITER", limiter)
    monkeypatch.setattr(
        asset_module.settings, "AUDIOBOOK_RSS_ACQUISITION_QUEUE_TIMEOUT_SECONDS", 0.03
    )
    blocker = limiter.try_reserve()
    await blocker.wait_for_start()
    service = AudiobookAudioAssetService(sessions)
    claim = AsyncMock(side_effect=AssertionError("Queued work must not claim a lease"))
    monkeypatch.setattr(service, "_claim", claim)
    queued = asyncio.create_task(service.prepare(_source()))
    while limiter.reserved_count < 2:
        await asyncio.sleep(0)
    with pytest.raises(AudiobookAudioAssetError, match="busy") as overload:
        await service.prepare(_source("b" * 64))
    assert overload.value.retryable
    with pytest.raises(AudiobookAudioAssetError, match="busy"):
        await queued
    assert limiter.reserved_count == 1
    claim.assert_not_called()
    await blocker.release()
