# ruff: noqa: F811 -- shared isolated SQLite/PostgreSQL fixture owner
"""Bounded transcript SQL transport with real one-connection pools, no API claims."""

import asyncio
import hashlib
import threading
import tracemalloc
from types import SimpleNamespace

import pytest
import pytest_asyncio
from sqlalchemy import event, text, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.db.pragmas import install_sqlite_pragmas
from app.models.content.audiobook_transcript_orm import (
    AudiobookTranscriptDocument as Document,
)
from app.models.content.audiobook_transcript_schemas import AudiobookTranscriptSegment
from app.services.content.audiobook import transcript_read as transport
from app.services.content.audiobook.normalized_transcripts import (
    persist_transcript_document,
)
from app.services.content.audiobook.transcript_document import (
    prepare_transcript_document,
)
from app.services.core.managed_storage import StorageError
from app.services.core.storage_read_cache import StorageReadCache
from app.services.core.storage_work import StorageWork
from tests.integration.test_library_entries import library_database  # noqa: F401

pytestmark = pytest.mark.integration


@pytest_asyncio.fixture(loop_scope="function")
async def transcript_reader(library_database):
    shared, _ = library_database
    connect_args = {}
    if shared.dialect.name == "postgresql":
        async with shared.connect() as connection:
            schema = await connection.scalar(text("SELECT current_schema()"))
        connect_args = {"server_settings": {"search_path": schema}}
    engine = create_async_engine(
        shared.url,
        pool_size=1,
        max_overflow=0,
        pool_timeout=1,
        connect_args=connect_args,
    )
    if engine.dialect.name == "sqlite":
        install_sqlite_pragmas(engine, database_url=str(engine.url))
    files = SimpleNamespace(
        work=StorageWork(workers=1),
        read_cache=StorageReadCache(total_bytes=16 * 1024**2, retained_bytes=0),
    )
    try:
        async with engine.begin() as connection:
            await connection.run_sync(Document.__table__.create)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        yield files, sessions, engine
        assert engine.pool.checkedout() == 0
        assert files.read_cache.used_bytes == 0
        assert files.work._resources == 0
        assert files.work._admitted == 0
    finally:
        await files.work.aclose()
        await files.read_cache.aclose()
        await engine.dispose()


async def seed(sessions, content="\ufeff café 世界 🙂\n\x00 repeated", *, empty=False):
    candidate = prepare_transcript_document(
        []
        if empty
        else [AudiobookTranscriptSegment(text=content, start_time=9.75, end_time=1.125)]
    )
    async with sessions() as db:
        reference = await persist_transcript_document(db, candidate)
        await db.commit()
    return reference, candidate


@pytest.mark.asyncio
@pytest.mark.parametrize("empty", [False, True])
async def test_exact_utf8_and_metadata_binding_with_no_sql_during_file_work(
    transcript_reader, tmp_path, monkeypatch, empty
):
    files, sessions, engine = transcript_reader
    reference, candidate = await seed(sessions, empty=empty)
    monkeypatch.setattr(transport, "_CHUNK_CHARACTERS", 5)
    original = files.work.run
    pieces = []

    async def checked(operation, *args, **kwargs):
        assert engine.pool.checkedout() == 0
        # A real second query must succeed with only ONE connection available.
        async with sessions() as db:
            assert await db.scalar(text("SELECT 1")) == 1
        if getattr(operation, "__name__", "") == "append":
            pieces.append(args[0])
        return await original(operation, *args, **kwargs)

    monkeypatch.setattr(files.work, "run", checked)
    destination = tmp_path / "transcript.json"
    count = await transport.spool_transcript_document(
        files, sessions, reference, destination, maximum=reference.size_bytes
    )
    assert count == reference.size_bytes
    assert destination.read_bytes() == candidate.content_json.encode("utf-8")
    assert len(pieces) > 1 and all(len(value) <= 5 for value in pieces)
    destination.rename(destination.with_suffix(".closed"))


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "mutation", ["missing", "metadata", "digest", "truncated", "appended"]
)
async def test_incomplete_or_changed_document_never_leaves_partial_output(
    transcript_reader, tmp_path, mutation
):
    files, sessions, _ = transcript_reader
    reference, candidate = await seed(sessions)
    async with sessions() as db:
        if mutation == "missing":
            await db.execute(Document.__table__.delete())
        elif mutation == "metadata":
            await db.execute(
                update(Document).values(size_bytes=reference.size_bytes + 1)
            )
        else:
            content = {
                "digest": candidate.content_json.replace("repeated", "replacex"),
                "truncated": candidate.content_json[:-1],
                "appended": candidate.content_json + " ",
            }[mutation]
            await db.execute(update(Document).values(content_json=content))
        await db.commit()
    destination = tmp_path / "transcript.json"
    with pytest.raises(StorageError) as caught:
        await transport.spool_transcript_document(
            files, sessions, reference, destination, maximum=reference.size_bytes
        )
    assert caught.value.code == "storage.integrity_failed"
    assert not destination.exists()


@pytest.mark.asyncio
async def test_metadata_is_rechecked_in_every_bounded_data_statement(
    transcript_reader, tmp_path, monkeypatch
):
    files, sessions, engine = transcript_reader
    reference, _ = await seed(sessions)
    monkeypatch.setattr(transport, "_CHUNK_CHARACTERS", 8)
    original = files.work.run
    changed = False

    async def change_after_append(operation, *args, **kwargs):
        nonlocal changed
        assert engine.pool.checkedout() == 0
        result = await original(operation, *args, **kwargs)
        if getattr(operation, "__name__", "") == "append" and not changed:
            changed = True
            async with sessions() as db:
                await db.execute(update(Document).values(segment_count=2))
                await db.commit()
        return result

    monkeypatch.setattr(files.work, "run", change_after_append)
    destination = tmp_path / "transcript.json"
    with pytest.raises(StorageError, match="storage.integrity_failed"):
        await transport.spool_transcript_document(
            files, sessions, reference, destination, maximum=reference.size_bytes
        )
    assert changed
    assert not destination.exists()


@pytest.mark.asyncio
async def test_cancellation_drains_active_writer_before_removing_partial_output(
    transcript_reader, tmp_path, monkeypatch
):
    files, sessions, engine = transcript_reader
    reference, _ = await seed(sessions)
    started = asyncio.Event()
    release = threading.Event()
    loop = asyncio.get_running_loop()
    original = transport._TranscriptSink.append

    def held(sink, value):
        assert engine.pool.checkedout() == 0
        loop.call_soon_threadsafe(started.set)
        assert release.wait(5)
        return original(sink, value)

    monkeypatch.setattr(transport._TranscriptSink, "append", held)
    destination = tmp_path / "transcript.json"
    task = asyncio.create_task(
        transport.spool_transcript_document(
            files, sessions, reference, destination, maximum=reference.size_bytes
        )
    )
    try:
        await asyncio.wait_for(started.wait(), 5)
        task.cancel()
        await asyncio.sleep(0)
        task.cancel()
        await asyncio.sleep(0)
        assert not task.done()
        assert files.read_cache.used_bytes == transport._READ_RAM
        assert destination.exists()
    finally:
        release.set()
        results = await asyncio.wait_for(
            asyncio.gather(task, return_exceptions=True), 5
        )
    assert isinstance(results[0], asyncio.CancelledError)
    assert not destination.exists()


@pytest.mark.asyncio
async def test_late_cancellation_leaves_only_validated_closed_workspace_owned_file(
    transcript_reader, tmp_path, monkeypatch
):
    files, sessions, _ = transcript_reader
    reference, candidate = await seed(sessions)
    closing = asyncio.Event()
    release = threading.Event()
    loop = asyncio.get_running_loop()
    original = transport._TranscriptSink.close

    def held(sink):
        assert sink.complete and sink.output.closed
        loop.call_soon_threadsafe(closing.set)
        assert release.wait(5)
        original(sink)

    monkeypatch.setattr(transport._TranscriptSink, "close", held)
    destination = tmp_path / "transcript.json"
    task = asyncio.create_task(
        transport.spool_transcript_document(
            files, sessions, reference, destination, maximum=reference.size_bytes
        )
    )
    try:
        await asyncio.wait_for(closing.wait(), 5)
        task.cancel()
        await asyncio.sleep(0)
        task.cancel()
        await asyncio.sleep(0)
        assert not task.done()
        assert files.read_cache.used_bytes == transport._READ_RAM
    finally:
        release.set()
        results = await asyncio.wait_for(
            asyncio.gather(task, return_exceptions=True), 5
        )
    assert isinstance(results[0], asyncio.CancelledError)
    assert destination.read_bytes() == candidate.content_json.encode("utf-8")
    destination.unlink()  # The request workspace can reclaim it, including on Windows.


@pytest.mark.asyncio
@pytest.mark.parametrize("stage", ["append", "finish"])
async def test_file_failure_removes_only_this_request_output(
    transcript_reader, tmp_path, monkeypatch, stage
):
    files, sessions, engine = transcript_reader
    reference, _ = await seed(sessions)
    original = getattr(transport._TranscriptSink, stage)

    def fail(sink, *args):
        assert engine.pool.checkedout() == 0
        original(sink, *args)
        raise OSError("injected disk failure")

    monkeypatch.setattr(transport._TranscriptSink, stage, fail)
    destination = tmp_path / "transcript.json"
    untouched = tmp_path / "unrelated"
    untouched.write_bytes(b"another owner")
    with pytest.raises(OSError, match="injected disk failure"):
        await transport.spool_transcript_document(
            files, sessions, reference, destination, maximum=reference.size_bytes
        )
    assert not destination.exists()
    assert untouched.read_bytes() == b"another owner"


@pytest.mark.asyncio
@pytest.mark.parametrize("failure", ["disk", "memory", "existing"])
async def test_admission_and_exclusive_create_precede_payload_queries(
    transcript_reader, tmp_path, monkeypatch, failure
):
    files, sessions, engine = transcript_reader
    reference, _ = await seed(sessions)
    destination = tmp_path / "transcript.json"
    maximum = reference.size_bytes
    if failure == "disk":
        maximum -= 1
    elif failure == "memory":
        await files.read_cache.aclose()
        files.read_cache = StorageReadCache(total_bytes=1, retained_bytes=0)
    else:
        destination.write_bytes(b"existing owner")
    statements = []

    def observe(_conn, _cursor, statement, *_args):
        statements.append(statement)

    event.listen(engine.sync_engine, "before_cursor_execute", observe)
    try:
        with pytest.raises(FileExistsError if failure == "existing" else StorageError):
            await transport.spool_transcript_document(
                files, sessions, reference, destination, maximum=maximum
            )
    finally:
        event.remove(engine.sync_engine, "before_cursor_execute", observe)
    assert not statements
    assert (
        destination.read_bytes() == b"existing owner"
        if failure == "existing"
        else not destination.exists()
    )


@pytest.mark.asyncio
async def test_large_canonical_text_stays_file_backed_and_byte_bounded(
    transcript_reader, tmp_path
):
    files, sessions, _ = transcript_reader
    # This is a valid imported-text shape: two MiB of control characters can
    # expand to twelve MiB of canonical escaping without a larger original.
    reference, candidate = await seed(sessions, "\x00" * (2 * 1024**2))
    del candidate
    assert reference.size_bytes > 12 * 1024**2
    destination = tmp_path / "large.json"
    tracemalloc.start()
    try:
        result = await transport.spool_transcript_document(
            files, sessions, reference, destination, maximum=reference.size_bytes
        )
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()
    assert result == reference.size_bytes == destination.stat().st_size
    with destination.open("rb") as stream:
        assert hashlib.file_digest(stream, "sha256").hexdigest() == reference.id
    # Python hydration/transport only, not SQL engine native memory or end-to-end
    # API projection. A full TEXT hydration would exceed this fixed reservation.
    assert peak < transport._READ_RAM
