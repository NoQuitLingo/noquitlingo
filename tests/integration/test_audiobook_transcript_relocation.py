# ruff: noqa: F811 -- shared isolated SQLite/PostgreSQL fixture
"""Reviewed SQL conversion preserves history; no operator/file migration implied."""

import asyncio
from dataclasses import replace
from datetime import datetime, timedelta, timezone
import hashlib

import pytest
import pytest_asyncio
from sqlalchemy import delete, event, func, select, update

from app.db.pragmas import begin_sqlite_write
from app.models.content.audiobook_orm import AudiobookPreparedTranscript as Publication
from app.models.content.audiobook_transcript_orm import (
    AudiobookTranscriptDocument as Document,
    AudiobookTranscriptSelection as Selection,
)
from app.services.content.audiobook.audiobook_subtitles import subtitle_revision
from app.services.content.audiobook.normalized_transcripts import (
    TranscriptIdentity,
    TranscriptPublicationError,
    ensure_transcript_selection,
    persist_transcript_document,
    publish_normalized_transcript,
    selected_transcript,
)
from app.services.content.audiobook.transcript_document import (
    PreparedTranscriptDocument,
    decode_transcript_document,
    prepare_transcript_document,
)
from app.services.content.audiobook.transcript_preparation import (
    prepare_imported_transcript,
)
from app.services.content.audiobook.transcript_relocation import (
    normalize_retained_transcript,
    publish_retained_default,
    read_retained_transcript,
)
from tests.integration.test_library_entries import library_database  # noqa: F401

pytestmark = pytest.mark.integration
IDENTITY = TranscriptIdentity("retained-book", "stable-track", "a" * 64)
CREATED = datetime(2019, 2, 3, 4, 5, 6, tzinfo=timezone.utc)
UPDATED = CREATED + timedelta(days=5)


@pytest_asyncio.fixture(loop_scope="function")
async def transcripts(library_database):
    engine, sessions = library_database
    async with engine.begin() as connection:
        for model in (Document, Publication, Selection):
            await connection.run_sync(model.__table__.create)

    def no_body_read(_connection, _cursor, statement, *_args):
        if statement.lstrip().upper().startswith("SELECT"):
            assert "content_json" not in statement

    event.listen(engine.sync_engine, "before_cursor_execute", no_body_read)
    try:
        yield sessions
    finally:
        event.remove(engine.sync_engine, "before_cursor_execute", no_body_read)


async def writer(db):
    if db.get_bind().dialect.name == "sqlite":
        await begin_sqlite_write(db)


def original_document(tmp_path, *, empty=False):
    original = tmp_path / "retained.srt"
    original.write_bytes(
        b"" if empty else b"1\n00:00:07,000 --> 00:00:02,000\nRetained sentence.\n"
    )
    receipt = prepare_imported_transcript(
        original,
        tmp_path / "document.json",
        expected_sha256=hashlib.sha256(original.read_bytes()).hexdigest(),
        expected_size=original.stat().st_size,
        extension=".srt",
        maximum_output=65536,
    )
    encoded = receipt.path.read_text(encoding="utf-8")
    # Independent source parser and canonical codec are already qualified. The
    # SQL helper consumes only this exact, persisted document reference.
    prepared = PreparedTranscriptDocument(
        receipt.id, encoded, receipt.size_bytes, receipt.segment_count
    )
    assert len(decode_transcript_document(prepared).segments) == receipt.segment_count
    revision = subtitle_revision(original)
    assert revision not in ("missing", receipt.id)
    return prepared, revision


async def seed(sessions, tmp_path, *, empty=False, choices=True):
    prepared, revision = original_document(tmp_path, empty=empty)
    async with sessions() as db:
        await writer(db)
        document = await persist_transcript_document(db, prepared)
        db.add(
            Publication(
                id="historical-publication",
                book_id=IDENTITY.book_id,
                track_id=IDENTITY.track_id,
                source_revision=IDENTITY.source_revision,
                language="en",
                transcript_revision=revision,
                document_id=None,
                storage_key="retained/book/transcript.srt",
                segment_count=document.segment_count,
                created_at=CREATED,
                updated_at=UPDATED,
            )
        )
        await db.flush()
        if choices:
            db.add_all(
                Selection(
                    user_id=user,
                    book_id=IDENTITY.book_id,
                    track_id=IDENTITY.track_id,
                    source_revision=IDENTITY.source_revision,
                    language="en",
                    publication_id="historical-publication",
                    created_at=CREATED,
                    updated_at=UPDATED,
                )
                for user in ("alice", "bob")
            )
            await db.flush()
        expected = await read_retained_transcript(db, "historical-publication")
        await db.commit()
    return expected, document


async def choices(db):
    return (
        await db.execute(select(Selection.__table__).order_by(Selection.user_id))
    ).all()


@pytest.mark.asyncio
@pytest.mark.parametrize("empty", [False, True])
async def test_exact_conversion_keeps_public_revision_identity_history_and_choices(
    transcripts, tmp_path, empty
):
    expected, document = await seed(transcripts, tmp_path, empty=empty)
    async with transcripts() as db:
        await writer(db)
        before = await choices(db)
        converted = await normalize_retained_transcript(
            db, expected=expected, document=document
        )
        assert converted.id == expected.id
        assert converted.identity == IDENTITY
        assert converted.language == expected.language
        assert (
            converted.transcript_revision == expected.transcript_revision != document.id
        )
        assert converted.document == document
        await db.commit()
    async with transcripts() as db:
        await writer(db)
        assert (
            await normalize_retained_transcript(
                db, expected=expected, document=document
            )
            == converted
        )
        assert await read_retained_transcript(db, expected.id) == replace(
            expected, document_id=document.id
        )
        assert await choices(db) == before
        for user in ("alice", "bob"):
            assert (
                await selected_transcript(db, user_id=user, identity=IDENTITY)
                == converted
            )
        assert (
            await selected_transcript(db, user_id="foreign", identity=IDENTITY) is None
        )
        assert await db.scalar(select(func.count()).select_from(Publication)) == 1
        await db.commit()


@pytest.mark.asyncio
async def test_equal_concurrent_conversion_converges_on_original_publication(
    transcripts, tmp_path
):
    expected, document = await seed(transcripts, tmp_path)

    async def convert():
        async with transcripts() as db:
            await writer(db)
            result = await normalize_retained_transcript(
                db, expected=expected, document=document
            )
            await db.commit()
            return result

    results = await asyncio.gather(convert(), convert(), convert())
    assert results[0] == results[1] == results[2]
    assert results[0].id == expected.id
    async with transcripts() as db:
        assert await db.scalar(select(func.count()).select_from(Publication)) == 1
        assert await db.scalar(select(func.count()).select_from(Selection)) == 2


@pytest.mark.asyncio
async def test_exact_byte_limit_handles_unicode_and_backslash_path_evidence(
    transcripts, tmp_path
):
    expected, document = await seed(transcripts, tmp_path, choices=False)
    path = "\\" + "🙂" * 1023 + "abc"
    assert len(path.encode("utf-8")) == 4096
    async with transcripts() as db:
        await writer(db)
        await db.execute(update(Publication).values(storage_key=path))
        await db.commit()
    expected = replace(expected, storage_key=path)
    async with transcripts() as db:
        await writer(db)
        assert await read_retained_transcript(db, expected.id) == expected
        result = await normalize_retained_transcript(
            db, expected=expected, document=document
        )
        assert result.id == expected.id
        await db.commit()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "change",
    [
        "book",
        "track",
        "source",
        "language",
        "revision",
        "path",
        "count",
        "created",
        "updated",
        "document",
        "missing",
    ],
)
async def test_changed_retained_binding_cannot_be_converted(
    transcripts, tmp_path, change
):
    expected, document = await seed(transcripts, tmp_path, choices=False)
    async with transcripts() as db:
        await writer(db)
        if change == "missing":
            await db.execute(delete(Publication))
        else:
            values = {
                "book": {"book_id": "other-book"},
                "track": {"track_id": "other-track"},
                "source": {"source_revision": "b" * 64},
                "language": {"language": "ja"},
                "revision": {"transcript_revision": "c" * 64},
                "path": {"storage_key": "retained/different.srt"},
                "count": {"segment_count": document.segment_count + 1},
                "created": {"created_at": CREATED + timedelta(seconds=1)},
                "updated": {"updated_at": UPDATED + timedelta(seconds=1)},
            }
            if change == "document":
                other = await persist_transcript_document(
                    db, prepare_transcript_document([])
                )
                values[change] = {"document_id": other.id}
            await db.execute(update(Publication).values(**values[change]))
        await db.commit()
    async with transcripts() as db:
        await writer(db)
        before = await read_retained_transcript(db, expected.id)
        with pytest.raises(TranscriptPublicationError, match="retained_changed"):
            await normalize_retained_transcript(
                db, expected=expected, document=document
            )
        assert await read_retained_transcript(db, expected.id) == before
        await db.rollback()


@pytest.mark.asyncio
@pytest.mark.parametrize("change", ["count", "size", "missing"])
async def test_unverified_document_reference_is_refused_without_mutation(
    transcripts, tmp_path, change
):
    expected, document = await seed(transcripts, tmp_path)
    changed = replace(
        document,
        **{
            "count": {"segment_count": document.segment_count + 1},
            "size": {"size_bytes": document.size_bytes + 1},
            "missing": {"id": "f" * 64},
        }[change],
    )
    async with transcripts() as db:
        await writer(db)
        with pytest.raises(TranscriptPublicationError):
            await normalize_retained_transcript(db, expected=expected, document=changed)
        assert await read_retained_transcript(db, expected.id) == expected
        await db.rollback()


@pytest.mark.asyncio
async def test_conversion_rolls_back_with_callers_fenced_transaction(
    transcripts, tmp_path
):
    expected, document = await seed(transcripts, tmp_path)
    async with transcripts() as db:
        await writer(db)
        before = await choices(db)
        await normalize_retained_transcript(db, expected=expected, document=document)
        await db.rollback()
    async with transcripts() as db:
        assert await read_retained_transcript(db, expected.id) == expected
        assert await choices(db) == before


@pytest.mark.asyncio
async def test_explicit_default_preserves_stat_revision_without_choosing_for_anyone(
    transcripts, tmp_path
):
    prepared, revision = original_document(tmp_path, empty=True)
    async with transcripts() as db:
        await writer(db)
        document = await persist_transcript_document(db, prepared)
        # Existing explicit choice remains independent of the reviewed default,
        # even if its text happens to be physically equal.
        chosen = await publish_normalized_transcript(
            db, identity=IDENTITY, language="en", document=document
        )
        await ensure_transcript_selection(db, user_id="alice", default=chosen)
        before = await choices(db)
        args = dict(
            publication_id="journal-default",
            identity=IDENTITY,
            language="und",
            transcript_revision=revision,
            document=document,
            instant=CREATED,
        )
        result = await publish_retained_default(db, **args)
        assert result.transcript_revision == revision != document.id
        assert result.id == "journal-default"
        assert await publish_retained_default(db, **args) == result
        assert await choices(db) == before
        assert (
            await selected_transcript(db, user_id="alice", identity=IDENTITY) == chosen
        )
        assert await selected_transcript(db, user_id="bob", identity=IDENTITY) is None
        await db.commit()
    async with transcripts() as db:
        default = await read_retained_transcript(db, result.id)
        assert default.created_at == default.updated_at == CREATED
        assert default.storage_key is None
        assert await db.scalar(select(func.count()).select_from(Document)) == 1
        assert await db.scalar(select(func.count()).select_from(Publication)) == 2


@pytest.mark.asyncio
@pytest.mark.parametrize("conflict", ["id", "scope", "legacy"])
async def test_new_default_never_adopts_or_replaces_an_unreviewed_binding(
    transcripts, tmp_path, conflict
):
    expected, document = await seed(transcripts, tmp_path, choices=False)
    async with transcripts() as db:
        await writer(db)
        if conflict == "scope":
            await normalize_retained_transcript(
                db, expected=expected, document=document
            )
        before = await read_retained_transcript(db, expected.id)
        with pytest.raises(TranscriptPublicationError, match="retained_changed"):
            await publish_retained_default(
                db,
                publication_id=expected.id if conflict == "id" else "new-default",
                identity=IDENTITY,
                language="en",
                transcript_revision="d" * 64
                if conflict == "id"
                else expected.transcript_revision,
                document=document,
                instant=CREATED,
            )
        assert await read_retained_transcript(db, expected.id) == before
        assert await db.scalar(select(func.count()).select_from(Publication)) == 1
        await db.rollback()


@pytest.mark.asyncio
async def test_oversized_unicode_legacy_path_is_filtered_before_transport(
    transcripts, tmp_path
):
    expected, document = await seed(transcripts, tmp_path, choices=False)
    async with transcripts() as db:
        await writer(db)
        await db.execute(update(Publication).values(storage_key="🙂" * 1025))
        await db.commit()
    async with transcripts() as db:
        await writer(db)
        assert await read_retained_transcript(db, expected.id) is None
        with pytest.raises(TranscriptPublicationError, match="retained_changed"):
            await normalize_retained_transcript(
                db, expected=expected, document=document
            )
        await db.rollback()
