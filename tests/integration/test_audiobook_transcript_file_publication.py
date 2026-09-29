# ruff: noqa: F811 -- shared isolated SQL/one-connection fixture owners
"""Bounded file publication, atomic visibility and owned SQL scratch cleanup."""

import asyncio
from dataclasses import replace
import hashlib
import threading
import tracemalloc

import pytest
import pytest_asyncio
from sqlalchemy import func, select, text

from app.models.content.audiobook_transcript_orm import (
    AudiobookTranscriptDocument as Document,
    AudiobookTranscriptStagingPart as Part,
)
from app.models.content.audiobook_transcript_schemas import AudiobookTranscriptSegment
from app.services.content.audiobook import transcript_publication as publication
from app.services.content.audiobook.normalized_transcripts import (
    TranscriptPublicationError,
)
from app.services.content.audiobook.transcript_document import InvalidTranscriptDocument
from app.services.content.audiobook.transcript_preparation import (
    write_transcript_document,
)
from app.services.content.audiobook.transcript_read import spool_transcript_document
from app.services.core.managed_storage import StorageError
from tests.integration.test_audiobook_transcript_read import transcript_reader  # noqa: F401
from tests.integration.test_library_entries import library_database  # noqa: F401

pytestmark = pytest.mark.integration


@pytest_asyncio.fixture(loop_scope="function")
async def publisher(transcript_reader):
    files, sessions, engine = transcript_reader
    async with engine.begin() as connection:
        await connection.run_sync(Part.__table__.create)
    yield files, sessions, engine


def prepare(tmp_path, text="\ufeff café 世界 🙂 \n \x00 escaped", *, empty=False):
    return write_transcript_document(
        tmp_path / "candidate.json",
        []
        if empty
        else [AudiobookTranscriptSegment(text=text, start_time=-0.0, end_time=-1e-30)],
        maximum=128 * 1024**2,
    )


async def counts(sessions):
    async with sessions() as db:
        return (
            await db.scalar(select(func.count()).select_from(Document)),
            await db.scalar(select(func.count()).select_from(Part)),
        )


@pytest.mark.asyncio
@pytest.mark.parametrize("empty", [True, False])
async def test_exact_canonical_publication_and_replay_never_hold_sql_during_file_work(
    publisher, tmp_path, monkeypatch, empty
):
    files, sessions, engine = publisher
    prepared = prepare(tmp_path, empty=empty)
    monkeypatch.setattr(publication, "_CHUNK_CHARACTERS", 5)
    original = files.work.run
    chunks = []

    async def checked(operation, *args, **kwargs):
        assert engine.pool.checkedout() == 0
        async with sessions() as db:
            assert await db.scalar(text("SELECT 1")) == 1
        result = await original(operation, *args, **kwargs)
        if getattr(operation, "__name__", "") == "read":
            chunks.append(result)
        return result

    monkeypatch.setattr(files.work, "run", checked)
    reference = await publication.persist_transcript_file(
        files, sessions, operation_key="upload-one", prepared=prepared
    )
    assert await counts(sessions) == (1, 0)
    assert (
        await publication.persist_transcript_file(
            files, sessions, operation_key="upload-two", prepared=prepared
        )
        == reference
    )
    assert await counts(sessions) == (1, 0)
    assert chunks and max(map(len, chunks)) <= 5
    async with sessions() as db:
        body = await db.scalar(select(Document.content_json))
        created_at = await db.scalar(select(Document.created_at))
    assert body.encode("utf-8") == prepared.path.read_bytes()
    assert created_at.utcoffset().total_seconds() == 0


@pytest.mark.asyncio
async def test_staged_bytes_never_appear_as_a_document_before_final_sql_commit(
    publisher, tmp_path, monkeypatch
):
    files, sessions, _ = publisher
    prepared = prepare(tmp_path)
    original = publication._activate
    observed = []

    async def inspect(factory, operation, reference, part_count):
        observed.append(await counts(factory))
        return await original(factory, operation, reference, part_count)

    monkeypatch.setattr(publication, "_activate", inspect)
    await publication.persist_transcript_file(
        files, sessions, operation_key="upload", prepared=prepared
    )
    assert len(observed) == 1 and observed[0][0] == 0 and observed[0][1] > 0
    assert await counts(sessions) == (1, 0)


@pytest.mark.asyncio
@pytest.mark.parametrize("conflict", [False, True, "extra-tail"])
async def test_interrupted_exact_parts_replay_but_conflicting_or_extra_parts_fail(
    publisher, tmp_path, monkeypatch, conflict
):
    files, sessions, _ = publisher
    prepared = prepare(tmp_path)
    monkeypatch.setattr(publication, "_CHUNK_CHARACTERS", 5)
    first = prepared.path.read_text(encoding="utf-8")[:5]
    async with sessions() as db:
        db.add_all(
            [
                Part(
                    operation_key="upload",
                    document_id=prepared.id,
                    part_index=999 if conflict == "extra-tail" else 0,
                    content_text="wrong" if conflict is True else first,
                ),
                Part(
                    operation_key="another-owner",
                    document_id=prepared.id,
                    part_index=0,
                    content_text="retained",
                ),
            ]
        )
        await db.commit()
    if conflict:
        with pytest.raises(TranscriptPublicationError):
            await publication.persist_transcript_file(
                files, sessions, operation_key="upload", prepared=prepared
            )
    else:
        await publication.persist_transcript_file(
            files, sessions, operation_key="upload", prepared=prepared
        )
    assert await counts(sessions) == (0 if conflict else 1, 1)
    async with sessions() as db:
        assert await db.scalar(select(Part.operation_key)) == "another-owner"
        await publication.abandon_transcript_preparation(db, operation_key="upload")
        await db.commit()
    assert await counts(sessions) == (0 if conflict else 1, 1)


@pytest.mark.asyncio
async def test_concurrent_distinct_operations_share_only_complete_document(
    publisher, tmp_path
):
    files, sessions, _ = publisher
    prepared = prepare(tmp_path)
    results = await asyncio.gather(
        *(
            publication.persist_transcript_file(
                files, sessions, operation_key=operation, prepared=prepared
            )
            for operation in ("upload-one", "upload-two")
        )
    )
    assert results[0] == results[1]
    assert await counts(sessions) == (1, 0)


@pytest.mark.asyncio
async def test_lost_commit_result_does_not_delete_shared_document_and_can_be_reconciled(
    publisher, tmp_path, monkeypatch
):
    files, sessions, _ = publisher
    prepared = prepare(tmp_path)
    original = publication._activate

    async def lost_reply(*args):
        await original(*args)
        raise OSError("injected ambiguous completion")

    with monkeypatch.context() as guard:
        guard.setattr(publication, "_activate", lost_reply)
        with pytest.raises(OSError, match="injected ambiguous completion"):
            await publication.persist_transcript_file(
                files, sessions, operation_key="upload", prepared=prepared
            )
    assert await counts(sessions) == (1, 0)
    reference = await publication.persist_transcript_file(
        files, sessions, operation_key="upload", prepared=prepared
    )
    assert reference.id == prepared.id
    assert await counts(sessions) == (1, 0)


@pytest.mark.asyncio
async def test_failure_before_atomic_assembly_cleans_only_own_scratch(
    publisher, tmp_path, monkeypatch
):
    files, sessions, _ = publisher
    prepared = prepare(tmp_path)

    async def fail(*args):
        assert (await counts(sessions))[1] > 0
        raise OSError("injected publication failure")

    monkeypatch.setattr(publication, "_activate", fail)
    with pytest.raises(OSError, match="injected publication failure"):
        await publication.persist_transcript_file(
            files, sessions, operation_key="upload", prepared=prepared
        )
    assert await counts(sessions) == (0, 0)
    assert prepared.path.exists()


@pytest.mark.asyncio
async def test_repeated_cancel_drains_file_and_sql_cleanup_before_releasing_admission(
    publisher, tmp_path, monkeypatch
):
    files, sessions, engine = publisher
    prepared = prepare(tmp_path)
    monkeypatch.setattr(publication, "_CHUNK_CHARACTERS", 5)
    started = asyncio.Event()
    release = threading.Event()
    loop = asyncio.get_running_loop()
    original = publication._Input.read

    def held(source):
        assert engine.pool.checkedout() == 0
        if source.size:
            loop.call_soon_threadsafe(started.set)
            assert release.wait(5)
        return original(source)

    monkeypatch.setattr(publication._Input, "read", held)
    task = asyncio.create_task(
        publication.persist_transcript_file(
            files, sessions, operation_key="upload", prepared=prepared
        )
    )
    try:
        await asyncio.wait_for(started.wait(), 5)
        assert await counts(sessions) == (0, 1)
        task.cancel()
        await asyncio.sleep(0)
        task.cancel()
        await asyncio.sleep(0)
        assert not task.done()
        assert files.read_cache.used_bytes == publication._TRANSPORT_RAM
    finally:
        release.set()
        result = await asyncio.wait_for(asyncio.gather(task, return_exceptions=True), 5)
    assert isinstance(result[0], asyncio.CancelledError)
    assert await counts(sessions) == (0, 0)
    prepared.path.rename(prepared.path.with_suffix(".closed"))


@pytest.mark.asyncio
@pytest.mark.parametrize("mutation", ["digest", "size", "count", "schema", "missing"])
async def test_bad_candidates_never_publish_or_leave_staging_rows(
    publisher, tmp_path, mutation
):
    files, sessions, _ = publisher
    prepared = prepare(tmp_path)
    if mutation == "digest":
        prepared = replace(prepared, id="e" * 64)
    elif mutation == "size":
        prepared = replace(prepared, size_bytes=prepared.size_bytes + 1)
    elif mutation == "count":
        prepared = replace(prepared, segment_count=2)
    elif mutation == "schema":
        body = b'{"format_version":1,"segments":[{}]}'
        prepared.path.write_bytes(body)
        prepared = replace(
            prepared, id=hashlib.sha256(body).hexdigest(), size_bytes=len(body)
        )
    else:
        prepared.path.unlink()
    with pytest.raises(
        FileNotFoundError if mutation == "missing" else InvalidTranscriptDocument
    ):
        await publication.persist_transcript_file(
            files, sessions, operation_key="upload", prepared=prepared
        )
    assert await counts(sessions) == (0, 0)


@pytest.mark.asyncio
async def test_scanned_input_change_during_transport_is_rejected(
    publisher, tmp_path, monkeypatch
):
    files, sessions, _ = publisher
    prepared = prepare(tmp_path)
    original = publication._validate

    def change(candidate):
        original(candidate)
        candidate.path.write_bytes(
            candidate.path.read_bytes().replace(b"escaped", b"changed")
        )

    monkeypatch.setattr(publication, "_validate", change)
    with pytest.raises(StorageError, match="storage.integrity_failed"):
        await publication.persist_transcript_file(
            files, sessions, operation_key="upload", prepared=prepared
        )
    assert await counts(sessions) == (0, 0)


@pytest.mark.asyncio
async def test_large_canonical_file_uses_bounded_python_transport(publisher, tmp_path):
    files, sessions, _ = publisher
    # Actual generated canonical bytes exceed the application transport charge.
    prepared = prepare(tmp_path, ("世界 🙂 " * 4096 + "\\") * 300)
    assert prepared.size_bytes > publication._TRANSPORT_RAM
    tracemalloc.start()
    try:
        reference = await publication.persist_transcript_file(
            files, sessions, operation_key="large-upload", prepared=prepared
        )
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()
    assert peak < publication._TRANSPORT_RAM
    assert await counts(sessions) == (1, 0)
    # A separately bounded read verifies the database-native concatenation.
    output = tmp_path / "read.json"
    await spool_transcript_document(
        files, sessions, reference, output, maximum=reference.size_bytes
    )
    with output.open("rb") as stream:
        assert hashlib.file_digest(stream, "sha256").hexdigest() == prepared.id
    # This asserts application allocations, not database engine working memory.
