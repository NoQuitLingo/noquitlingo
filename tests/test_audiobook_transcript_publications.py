"""Retained legacy publication semantics, not the normalized RSS runtime.

New RSS generation/read/selection coverage lives in test_rss_audiobook_transcripts.
These tests deliberately preserve historical SRT bytes and immutable identities.
"""

import asyncio
from datetime import timedelta
import hashlib
import os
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
from app.services.content.audiobook.audiobook_transcription_service import (
    TranscriptionLeaseLost,
)
from app.services.content.audiobook.prepared_transcript_service import (
    AudiobookPreparedTranscriptService,
)
from app.services.content.core.resource_paths import ContentResourcePaths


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
