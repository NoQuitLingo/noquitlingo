# ruff: noqa: F811 -- shared isolated SQLite/PostgreSQL and local/S3 fixtures
"""Offline legacy-file conversion, not fresh ASR or parser-policy qualification.

Source bytes, old SQL and expected cues are authored independently here. The
real native workspace and canonical file-to-SQL transport run on both SQL
engines; deterministic S3 is never an excuse to fetch audio or publish originals.
"""

import asyncio
from copy import deepcopy
from datetime import datetime, timezone
import hashlib
import multiprocessing
import shutil
from threading import Event
from types import SimpleNamespace

from httpx import ASGITransport, AsyncClient
import pytest
import pytest_asyncio
from sqlalchemy import delete, func, select, update

from app.api.routers.content_interfaces import audiobook
from app.models.auth.user_orm import User
from app.models.content.audiobook_orm import (
    AudiobookFeed,
    AudiobookPreparedTranscript as Publication,
    AudiobookSubscription,
    AudiobookTranscriptionJob,
)
from app.models.content.audiobook_transcript_orm import (
    AudiobookTranscriptDocument as Document,
    AudiobookTranscriptSelection as Selection,
    AudiobookTranscriptStagingPart as Part,
)
from app.models.content.content_orm import ContentSource, SourceItem, SourceItemUnit
from app.models.content.content_publication_orm import (
    ContentPublication,
    ContentPublicationResource,
    ContentPublicationUnit,
)
from app.models.content.library_entry_orm import LibraryEntry
from app.models.core.managed_storage_orm import (
    ManagedObject,
    ManagedObjectPublication,
    ManagedObjectReference,
)
from app.services.content.audiobook import audiobook_import, rss_transcription
from app.services.content.audiobook import transcript_migration as migration
from app.services.content.audiobook.audiobook_identity import build_audiobook_source_id
from app.services.content.audiobook.audiobook_subtitles import subtitle_revision
from app.services.content.audiobook.normalized_transcripts import (
    TranscriptPublicationError,
)
from app.services.content.audiobook.transcript_migration import (
    TranscriptMigration,
    TranscriptMigrationError,
    TranscriptMigrationManifest,
)
from app.services.content.core.book_migration import BookMigration
from app.services.content.core.book_migration_journal import BookMigrationJournal
from app.services.core.managed_storage import fingerprint
from app.services.transcription.job_limiter import BoundedJobLimiter
from tests.integration.test_audiobook_book_migration import (
    _app as retained_book_app,
    _snapshot as retained_book_snapshot,
    audiobook_book,  # noqa: F401
)
from tests.integration.test_audiobook_managed_import import publications  # noqa: F401
from tests.integration.test_content_publications import (
    publications as base_publications,  # noqa: F401
)
from tests.integration.test_library_entries import library_database  # noqa: F401
from tests.integration.test_managed_audiobook_bundle import route as bundle_route
from tests.integration.test_managed_audiobook_routes import assert_private, product_app

pytestmark = pytest.mark.integration

CREATED = datetime(2018, 2, 3, 4, 5, 6, 123456, tzinfo=timezone.utc)
UPDATED = datetime(2019, 3, 4, 5, 6, 7, 654321, tzinfo=timezone.utc)
CURRENT = "a" * 64
HISTORICAL = "b" * 64
RSS_BOOK = "rss-" + "1" * 32
LOCAL_BOOK = "operator-retained-book"
RSS_TRACK = "atrk_" + "2" * 32
LOCAL_TRACK = "atrk_" + "3" * 32
TEXT = "Retained exact sentence."
CUES = [{"start_time": 1.25, "end_time": 3.5, "text": TEXT}]
CANONICAL = (
    '{"format_version":1,"segments":['
    '{"end_time":3.5,"start_time":1.25,"text":"Retained exact sentence."}]}'
)
EMPTY = '{"format_version":1,"segments":[]}'


def _sha(body):
    return hashlib.sha256(body).hexdigest()


def _forbid(*_args, **_kwargs):
    raise AssertionError("unexpected audio/provider/source IO or native preparation")


@pytest_asyncio.fixture(loop_scope="function")
async def legacy(publications, tmp_path, monkeypatch):
    files, sessions, ids, provider = publications
    engine = sessions.kw["bind"]
    async with engine.begin() as connection:
        for model in (
            User,
            AudiobookFeed,
            AudiobookSubscription,
            AudiobookTranscriptionJob,
        ):
            await connection.run_sync(model.__table__.create)
    root = tmp_path / "reviewed-originals"
    root.mkdir()
    bodies = {
        "rss-current.srt": b"1\r\n00:00:01,250 --> 00:00:03,500\r\nRetained exact sentence.\r\n",
        "rss-empty.srt": b"",
        "rss-history.srt": b"1\n00:00:08,000 --> 00:00:09,000\nOld source only.\n",
        # Same normalized text, different bytes and a stat-derived public revision.
        "local-current.srt": b"1\n00:00:01,250 --> 00:00:03,500\nRetained exact sentence.\n",
    }
    for name, body in bodies.items():
        (root / name).write_bytes(body)
    local_revision = subtitle_revision(root / "local-current.srt")
    inputs = []
    async with sessions() as db:
        db.add(
            User(id=1, email="offline-owner@example.test", hashed_password="synthetic")
        )
        for kind, item_id, book, track, ordinal in (
            ("rss", ids[1], RSS_BOOK, RSS_TRACK, 7),
            ("local", ids[2], LOCAL_BOOK, LOCAL_TRACK, 11),
        ):
            source = ContentSource(
                source_id=f"builtin:audiobook:{kind}",
                source_type="audiobook",
                title=f"Historical {kind} source",
                status="active",
                detail_json={"retained": [False, 0, None]},
                created_at=CREATED,
                updated_at=UPDATED,
            )
            db.add(source)
            await db.flush()
            item = await db.get(SourceItem, item_id)
            item.source_db_id = source.id
            item.item_id = book
            item.item_type = "audiobook_book"
            item.title = f"Old indexed {kind} title"
            item.checksum = CURRENT
            item.detail_json = {"language": "en", "index_fingerprint": "c" * 64}
            item.resources_json = {"legacy": "not reprojected"}
            item.capabilities_json = {"has_subtitles": False, "has_audio": True}
            item.created_at, item.updated_at = CREATED, UPDATED
            db.add(
                SourceItemUnit(
                    source_item_id=item_id,
                    source_id=build_audiobook_source_id(book, ordinal),
                    source_type="audiobook",
                    unit_index=ordinal,
                    title="Historical stable track, not ordinal zero",
                    progress_unit="time",
                    progress_total=71,
                    capabilities_json={"has_subtitles": False},
                    detail_json={
                        "track_id": track,
                        "track_index": ordinal,
                        "media_revision": CURRENT,
                        "enclosure_url": "https://audio.example.test/never-fetch.mp3",
                        "enclosure_identity": "retained-publisher-identity",
                        "retained": [0, False],
                    },
                    status="active",
                    created_at=CREATED,
                    updated_at=UPDATED,
                )
            )
            if kind == "rss":
                feed = AudiobookFeed(
                    source_item_id=item_id,
                    canonical_url="https://feeds.example.test/never-fetch.xml",
                    canonical_identity="retained-feed-identity",
                    request_url="https://feeds.example.test/never-fetch.xml",
                    title="Historical feed title",
                    feed_revision="d" * 64,
                    status="active",
                    created_at=CREATED,
                    updated_at=UPDATED,
                )
                db.add(feed)
                await db.flush()
                db.add_all(
                    AudiobookSubscription(
                        user_id=user,
                        feed_id=feed.id,
                        created_at=CREATED,
                        updated_at=UPDATED,
                    )
                    for user in ("alice", "bob", "history", "unselected")
                )
            else:
                db.add_all(
                    LibraryEntry(
                        user_id=user,
                        source_item_id=item_id,
                        status=status,
                        created_at=CREATED,
                        updated_at=UPDATED,
                        removed_at=UPDATED if status == "removed" else None,
                    )
                    for user, status in (("alice", "active"), ("withdrawn", "removed"))
                )
        for publication_id, filename, item_id, book, track, revision, count in (
            ("rss-current", "rss-current.srt", ids[1], RSS_BOOK, RSS_TRACK, CURRENT, 1),
            ("rss-empty", "rss-empty.srt", ids[1], RSS_BOOK, RSS_TRACK, CURRENT, 0),
            (
                "rss-history",
                "rss-history.srt",
                ids[1],
                RSS_BOOK,
                RSS_TRACK,
                HISTORICAL,
                1,
            ),
            (
                "local-current",
                "local-current.srt",
                ids[2],
                LOCAL_BOOK,
                LOCAL_TRACK,
                CURRENT,
                1,
            ),
        ):
            body = bodies[filename]
            policy = "rss-srt-v1" if book == RSS_BOOK else "local-subtitle-v1"
            inputs.append(
                dict(
                    item_id=item_id,
                    publication_id=publication_id,
                    path=filename,
                    policy=policy,
                    sha256=_sha(body),
                    size_bytes=len(body),
                )
            )
            db.add(
                Publication(
                    id=publication_id,
                    book_id=book,
                    track_id=track,
                    source_revision=revision,
                    transcript_revision=_sha(body)
                    if book == RSS_BOOK
                    else local_revision,
                    language="en",
                    storage_key=f"retained/private-path/{filename}",
                    document_id=None,
                    segment_count=count,
                    created_at=CREATED,
                    updated_at=UPDATED,
                )
            )
        # Explicitly unreviewed history is never discovered or normalized.
        for identity, language in (("unreviewed", "en"), ("other-language", "ja")):
            db.add(
                Publication(
                    id=identity,
                    book_id=RSS_BOOK,
                    track_id=RSS_TRACK,
                    source_revision=CURRENT,
                    transcript_revision="e" * 64,
                    language=language,
                    storage_key=f"absent/{identity}.srt",
                    segment_count=1,
                    created_at=CREATED,
                    updated_at=UPDATED,
                )
            )
        await db.flush()
        for user, publication_id, book, track, revision, language in (
            ("alice", "rss-current", RSS_BOOK, RSS_TRACK, CURRENT, "en"),
            ("bob", "rss-empty", RSS_BOOK, RSS_TRACK, CURRENT, "en"),
            ("history", "rss-history", RSS_BOOK, RSS_TRACK, HISTORICAL, "en"),
            # The snapshot must include every choice in this source scope,
            # including another language, not only users of the converted row.
            ("foreign-language", "other-language", RSS_BOOK, RSS_TRACK, CURRENT, "ja"),
            ("alice", "local-current", LOCAL_BOOK, LOCAL_TRACK, CURRENT, "en"),
        ):
            db.add(
                Selection(
                    user_id=user,
                    book_id=book,
                    track_id=track,
                    source_revision=revision,
                    language=language,
                    publication_id=publication_id,
                    created_at=CREATED,
                    updated_at=UPDATED,
                )
            )
        await db.commit()
    # These guards remain in force for migration and ordinary HTTP reads.
    for name in ("publish", "open_read", "verify"):
        monkeypatch.setattr(files.storage, name, _forbid)
    monkeypatch.setattr(audiobook, "get_audiobook_provider", _forbid)
    monkeypatch.setattr(audiobook, "_resolve_audiobook_transcription_engine", _forbid)
    monkeypatch.setattr(rss_transcription, "resolve_podcast_url", _forbid)
    monkeypatch.setattr(rss_transcription, "download_remote_audio", _forbid)
    case = SimpleNamespace(
        files=files,
        sessions=sessions,
        engine=engine,
        provider=provider,
        root=root,
        bodies=bodies,
        inputs=inputs,
        rss_item=ids[1],
        local_item=ids[2],
        local_revision=local_revision,
        module=object(),  # Same successful-startup admission used by product_app.
    )
    try:
        yield case
    finally:
        _assert_drained(case)
        assert not provider.calls


def _assert_drained(case):
    assert case.engine.pool.checkedout() == 0
    assert case.files.workspaces.budget.used_bytes == 0
    assert not case.files.workspaces._owned
    assert not list(case.files.workspaces.root.iterdir())
    assert not case.files._readers
    assert case.files.read_cache._users == case.files.read_cache._fills == 0
    assert case.files.read_cache.used_bytes == case.files.read_cache._retained


async def _snapshot(case):
    """Compare every old field, including historical dates and private choices."""
    result = {}
    async with case.sessions() as db:
        for model in (
            ContentSource,
            SourceItem,
            SourceItemUnit,
            LibraryEntry,
            AudiobookFeed,
            AudiobookSubscription,
            Publication,
            Selection,
            User,
            AudiobookTranscriptionJob,
        ):
            table = model.__table__
            rows = await db.execute(select(table).order_by(*table.primary_key.columns))
            result[table.name] = [deepcopy(dict(row)) for row in rows.mappings()]
    return result


async def _documents(case):
    async with case.sessions() as db:
        rows = await db.execute(select(Document.__table__).order_by(Document.id))
        return [dict(row) for row in rows.mappings()]


async def _assert_no_scratch_or_byte_publication(case):
    async with case.sessions() as db:
        for model in (
            Part,
            ManagedObject,
            ManagedObjectPublication,
            ManagedObjectReference,
            ContentPublication,
            ContentPublicationResource,
            ContentPublicationUnit,
        ):
            assert await db.scalar(select(func.count()).select_from(model)) == 0
    _assert_drained(case)


def _originals(case):
    return {
        name: (fingerprint(case.root / name), (case.root / name).stat().st_mtime_ns)
        for name in case.bodies
    }


def _manifest(case, publications=("rss-current",)):
    return TranscriptMigrationManifest.model_validate(
        {
            "version": 1,
            "owner_id": 1,
            "items": [
                next(row for row in case.inputs if row["publication_id"] == identity)
                for identity in publications
            ],
        }
    )


async def _review(case, tmp_path, publications=("rss-current",), *, manifest=None):
    owner = TranscriptMigration(case.files, case.sessions)
    path = tmp_path / "journal"
    with BookMigrationJournal(path, create=True) as journal:
        report = await owner.inventory(
            case.root, manifest or _manifest(case, publications), journal
        )
        state = journal.read()
    assert report == {
        "fingerprint": state["fingerprint"],
        "items": len(state["items"]),
        "completed": 0,
        "failed": 0,
        "rolled_back": 0,
        "complete": False,
    }
    return owner, path, report["fingerprint"]


async def _run(owner, path, expected, *, rollback=False):
    with BookMigrationJournal(path) as journal:
        return await owner.run(
            journal,
            expected_fingerprint=expected,
            acknowledge_offline=True,
            rollback=rollback,
        )


def _journal_state(path):
    with BookMigrationJournal(path) as journal:
        return journal.read()


def _linked(before, links):
    expected = deepcopy(before)
    for row in expected[Publication.__tablename__]:
        if row["id"] in links:
            row["document_id"] = links[row["id"]]
    return expected


@pytest.mark.asyncio
async def test_inventory_is_receipt_only_and_requires_exact_offline_approval(
    legacy, tmp_path, monkeypatch
):
    case = legacy
    before, originals = await _snapshot(case), _originals(case)
    monkeypatch.setattr(migration, "run_in_fresh_process", _forbid)
    monkeypatch.setattr(migration, "persist_transcript_file", _forbid)
    owner, path, expected = await _review(
        case, tmp_path, tuple(row["publication_id"] for row in case.inputs)
    )
    reviewed = _journal_state(path)
    assert all(row["phase"] == "reviewed" for row in reviewed["items"])
    for fingerprint_value, approved, code in (
        (expected, False, "offline_approval_required"),
        ("0" * 64, True, "inventory_changed"),
    ):
        with BookMigrationJournal(path) as journal:
            with pytest.raises(TranscriptMigrationError) as error:
                await owner.run(
                    journal,
                    expected_fingerprint=fingerprint_value,
                    acknowledge_offline=approved,
                )
            assert error.value.code == f"transcript_migration.{code}"
    # Review evidence itself cannot be edited while retaining approval.
    with BookMigrationJournal(path) as journal:
        changed = deepcopy(reviewed)
        changed["items"][0]["before"]["publication"]["segment_count"] = 99
        journal.write(changed)
    with pytest.raises(TranscriptMigrationError, match="inventory_changed"):
        await _run(owner, path, expected)
    assert await _snapshot(case) == before
    assert await _documents(case) == []
    assert _originals(case) == originals
    await _assert_no_scratch_or_byte_publication(case)


@pytest.mark.asyncio
@pytest.mark.parametrize("change", ["sha256", "size_bytes", "rss-public-revision"])
async def test_inventory_refuses_unreviewed_receipts_and_rss_revision(
    legacy, tmp_path, monkeypatch, change
):
    case = legacy
    manifest = _manifest(case).model_dump(mode="json")
    if change == "rss-public-revision":
        async with case.sessions() as db:
            await db.execute(
                update(Publication)
                .where(Publication.id == "rss-current")
                .values(transcript_revision="f" * 64)
            )
            await db.commit()
    else:
        manifest["items"][0][change] = "0" * 64 if change == "sha256" else 0
    before = await _snapshot(case)
    monkeypatch.setattr(migration, "run_in_fresh_process", _forbid)
    with pytest.raises(TranscriptMigrationError, match="source_changed"):
        await _review(
            case,
            tmp_path,
            manifest=TranscriptMigrationManifest.model_validate(manifest),
        )
    assert not (tmp_path / "journal" / "state.json").exists()
    assert await _snapshot(case) == before
    assert await _documents(case) == []


@pytest.mark.asyncio
async def test_explicit_local_and_rss_history_preserve_every_old_field_and_deduplicate(
    legacy, tmp_path
):
    case = legacy
    before, originals = await _snapshot(case), _originals(case)
    identities = tuple(row["publication_id"] for row in case.inputs)
    owner, path, expected = await _review(case, tmp_path, identities)
    report = await _run(owner, path, expected)
    assert report["complete"] and report["completed"] == 4 and report["failed"] == 0
    links = {
        "rss-current": _sha(CANONICAL.encode()),
        "local-current": _sha(CANONICAL.encode()),
        "rss-empty": _sha(EMPTY.encode()),
        "rss-history": _sha(
            b'{"format_version":1,"segments":[{"end_time":9.0,"start_time":8.0,"text":"Old source only."}]}'
        ),
    }
    after = await _snapshot(case)
    assert after == _linked(before, links)
    documents = await _documents(case)
    assert len(documents) == 3  # Two domains share text, never identity or admission.
    assert {row["segment_count"] for row in documents} == {0, 1}
    for row in documents:
        assert row["id"] == _sha(row["content_json"].encode())
        assert row["size_bytes"] == len(row["content_json"].encode())
    assert (
        next(
            row["content_json"]
            for row in documents
            if row["id"] == links["rss-current"]
        )
        == CANONICAL
    )
    assert case.local_revision not in {
        links["local-current"],
        _sha(case.bodies["local-current.srt"]),
    }
    assert subtitle_revision(case.root / "local-current.srt") == case.local_revision
    assert _originals(case) == originals
    # The numeric maintenance owner gets no new membership or private choice.
    assert not any(
        row["user_id"] == "1"
        for table in (LibraryEntry, Selection, AudiobookSubscription)
        for row in after[table.__tablename__]
    )
    await _assert_no_scratch_or_byte_publication(case)
    assert (await _run(owner, path, expected, rollback=True))["rolled_back"] == 4
    assert await _snapshot(case) == before
    assert await _documents(case) == documents
    assert _originals(case) == originals
    assert (await _run(owner, path, expected, rollback=True))["rolled_back"] == 4
    with pytest.raises(TranscriptMigrationError, match="attempt_terminal"):
        await _run(owner, path, expected)


@pytest.mark.asyncio
async def test_private_rss_http_reads_and_choices_survive_original_removal_without_grants(
    legacy, tmp_path
):
    case = legacy
    owner, path, expected = await _review(
        case, tmp_path, ("rss-history", "rss-empty", "rss-current")
    )
    assert (await _run(owner, path, expected))["completed"] == 3
    before = await _snapshot(case)
    for filename in case.bodies:
        (case.root / filename).unlink()
    limiter = BoundedJobLimiter(max_concurrent=1, max_queued=1)
    reader = rss_transcription.RssAudiobookTranscription(
        case.files, case.sessions, limiter
    )
    app = product_app(case)
    app.state.content_runtime.rss_audiobook_transcription = reader
    root = f"/api/content/audiobook/books/{RSS_BOOK}/chapters/{RSS_TRACK}"
    try:
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test"
        ) as client:
            for user, status, revision, segments in (
                ("alice", "ready", _sha(case.bodies["rss-current.srt"]), CUES),
                ("bob", "ready", _sha(b""), []),
                ("unselected", "missing", None, []),
                ("history", "missing", None, []),
            ):
                response = await client.get(
                    root + "/transcription",
                    headers={"x-user": user, "If-None-Match": "*"},
                )
                assert response.status_code == 200, response.text
                assert_private(response)
                assert response.headers["content-encoding"] == "identity"
                assert int(response.headers["content-length"]) == len(response.content)
                assert response.json() == {
                    "track_id": RSS_TRACK,
                    "source_revision": CURRENT,
                    "transcript_revision": revision,
                    "status": status,
                    "segments": segments,
                    "job": None,
                }
                choices = await client.get(
                    root + "/transcripts", headers={"x-user": user}
                )
                assert choices.status_code == 200, choices.text
                assert_private(choices)
                page = choices.json()
                assert {row["publication_id"] for row in page["items"]} == {
                    "rss-current",
                    "rss-empty",
                }
                assert page["default_publication_id"] is None
                assert page["selected_publication_id"] == {
                    "alice": "rss-current",
                    "bob": "rss-empty",
                }.get(user)
                assert all(
                    set(row)
                    == {
                        "publication_id",
                        "transcript_revision",
                        "language",
                        "segment_count",
                        "created_at",
                    }
                    for row in page["items"]
                )
            assert await _snapshot(case) == before  # GET must never infer a choice.
            payload = {
                "source_revision": CURRENT,
                "publication_id": "rss-current",
                "expected_publication_id": None,
            }
            for user in (None, "foreign", "1", "foreign-language"):
                headers = {"x-user": user} if user else {}
                for suffix in ("/transcription", "/transcripts"):
                    response = await client.get(root + suffix, headers=headers)
                    assert response.status_code == (401 if user is None else 404)
                response = await client.put(
                    root + "/transcript-selection", headers=headers, json=payload
                )
                assert response.status_code == (401 if user is None else 404)
            # Even normalized old-source history cannot be selected as current.
            for unavailable in ("rss-history", "unreviewed"):
                response = await client.put(
                    root + "/transcript-selection",
                    headers={"x-user": "unselected"},
                    json={**payload, "publication_id": unavailable},
                )
                assert response.status_code == 404, response.text
            assert await _snapshot(case) == before
            chosen = await client.put(
                root + "/transcript-selection",
                headers={"x-user": "unselected"},
                json=payload,
            )
            assert chosen.status_code == 200, chosen.text
            assert_private(chosen)
            response = await client.get(
                root + "/transcription", headers={"x-user": "unselected"}
            )
            assert response.status_code == 200 and response.json()["segments"] == CUES
            changed = await _snapshot(case)
            with pytest.raises(TranscriptMigrationError, match="database_changed"):
                await _run(owner, path, expected, rollback=True)
            assert await _snapshot(case) == changed
            # A hot normalized document/choice cannot survive subscription revocation.
            async with case.sessions() as db:
                await db.execute(
                    delete(AudiobookSubscription).where(
                        AudiobookSubscription.user_id == "alice"
                    )
                )
                await db.commit()
            for suffix in ("/transcription", "/transcripts"):
                response = await client.get(root + suffix, headers={"x-user": "alice"})
                assert response.status_code == 404
            response = await client.put(
                root + "/transcript-selection",
                headers={"x-user": "alice"},
                json={**payload, "expected_publication_id": "rss-current"},
            )
            assert response.status_code == 404
            still_private = await client.get(
                root + "/transcription", headers={"x-user": "bob"}
            )
            assert (
                still_private.status_code == 200
                and still_private.json()["status"] == "ready"
            )
    finally:
        await reader.aclose()
    assert limiter.reserved_count == 0
    await _assert_no_scratch_or_byte_publication(case)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "change",
    ["original", "count", "source", "item", "unit", "choice", "history", "member"],
)
async def test_reviewed_original_and_exact_sql_controls_are_fenced(
    legacy, tmp_path, monkeypatch, change
):
    case = legacy
    identity = "rss-history" if change == "history" else "rss-current"
    owner, path, expected = await _review(case, tmp_path, (identity,))
    if change == "original":
        (case.root / "rss-current.srt").write_bytes(b"changed after review")
    else:
        async with case.sessions() as db:
            statements = {
                "count": update(Publication)
                .where(Publication.id == identity)
                .values(segment_count=2),
                "source": update(ContentSource)
                .where(ContentSource.source_id == "builtin:audiobook:rss")
                .values(title="Changed source"),
                "item": update(SourceItem)
                .where(SourceItem.id == case.rss_item)
                .values(title="Changed item"),
                "unit": update(SourceItemUnit)
                .where(SourceItemUnit.source_item_id == case.rss_item)
                .values(progress_total=72),
                "choice": update(Selection)
                .where(Selection.user_id == "foreign-language")
                .values(updated_at=CREATED),
                "history": update(Publication)
                .where(Publication.id == "rss-history")
                .values(storage_key="changed/history.srt"),
                "member": delete(AudiobookSubscription).where(
                    AudiobookSubscription.user_id == "bob"
                ),
            }
            await db.execute(statements[change])
            await db.commit()
    changed = await _snapshot(case)
    monkeypatch.setattr(migration, "run_in_fresh_process", _forbid)
    with pytest.raises(TranscriptMigrationError) as error:
        await _run(owner, path, expected)
    assert error.value.code == "transcript_migration." + (
        "source_changed" if change == "original" else "database_changed"
    )
    assert await _snapshot(case) == changed
    assert await _documents(case) == []
    await _assert_no_scratch_or_byte_publication(case)


@pytest.mark.asyncio
@pytest.mark.parametrize("change", ["original", "choice"])
async def test_final_binding_readmits_after_real_native_and_sql_preparation(
    legacy, tmp_path, monkeypatch, change
):
    case = legacy
    owner, path, expected = await _review(case, tmp_path)
    persist = migration.persist_transcript_file
    observed = None

    async def prepare_then_change(*args, **kwargs):
        nonlocal observed
        result = await persist(*args, **kwargs)
        assert case.engine.pool.checkedout() == 0
        if change == "original":
            (case.root / "rss-current.srt").write_bytes(b"changed after preparation")
        else:
            async with case.sessions() as db:
                await db.execute(
                    update(Selection)
                    .where(Selection.user_id == "bob")
                    .values(publication_id="unreviewed")
                )
                await db.commit()
        observed = await _snapshot(case)
        return result

    monkeypatch.setattr(migration, "persist_transcript_file", prepare_then_change)
    with pytest.raises(TranscriptMigrationError) as error:
        await _run(owner, path, expected)
    assert error.value.code == "transcript_migration." + (
        "source_changed" if change == "original" else "database_changed"
    )
    assert observed is not None and await _snapshot(case) == observed
    assert len(await _documents(case)) == 1
    assert _journal_state(path)["items"][0]["phase"] == "failed"
    await _assert_no_scratch_or_byte_publication(case)


@pytest.mark.asyncio
async def test_postcommit_journal_failure_replays_exact_document_without_original_io(
    legacy, tmp_path, monkeypatch
):
    case = legacy
    before = await _snapshot(case)
    owner, path, expected = await _review(case, tmp_path)
    with BookMigrationJournal(path) as journal:
        write = journal.write

        def lose_completed_progress(state):
            if state["items"][0]["phase"] == "completed":
                raise OSError("synthetic lost postcommit journal acknowledgement")
            return write(state)

        monkeypatch.setattr(journal, "write", lose_completed_progress)
        with pytest.raises(OSError, match="synthetic lost postcommit"):
            await owner.run(
                journal, expected_fingerprint=expected, acknowledge_offline=True
            )
    assert _journal_state(path)["items"][0]["phase"] == "prepared"
    committed = await _snapshot(case)
    assert committed == _linked(before, {"rss-current": _sha(CANONICAL.encode())})
    documents = await _documents(case)
    (case.root / "rss-current.srt").unlink()
    monkeypatch.setattr(migration, "_input", _forbid)
    monkeypatch.setattr(migration, "run_in_fresh_process", _forbid)
    monkeypatch.setattr(migration, "persist_transcript_file", _forbid)
    assert (await _run(owner, path, expected))["completed"] == 1
    assert (await _run(owner, path, expected))["completed"] == 1
    assert await _snapshot(case) == committed and await _documents(case) == documents
    # The fast replay still verifies the exact committed document metadata.
    async with case.sessions() as db:
        await db.execute(update(Document).values(size_bytes=Document.size_bytes + 1))
        await db.commit()
    with pytest.raises(TranscriptMigrationError, match="document_changed"):
        await _run(owner, path, expected)
    assert await _snapshot(case) == committed
    await _assert_no_scratch_or_byte_publication(case)


class _InterruptedProcess(BaseException):
    """A durable checkpoint survived but execution stopped before binding SQL."""


@pytest.mark.asyncio
async def test_editable_prepared_progress_cannot_bind_an_unreviewed_document(
    legacy, tmp_path, monkeypatch
):
    case = legacy
    before = await _snapshot(case)
    owner, path, expected = await _review(case, tmp_path)
    with BookMigrationJournal(path) as journal:
        write = journal.write

        def stop_after_prepared(state):
            write(state)
            if state["items"][0]["phase"] == "prepared":
                raise _InterruptedProcess()

        monkeypatch.setattr(journal, "write", stop_after_prepared)
        with pytest.raises(_InterruptedProcess):
            await owner.run(
                journal, expected_fingerprint=expected, acknowledge_offline=True
            )
    assert await _snapshot(case) == before
    reviewed_document = (await _documents(case))[0]
    assert reviewed_document["content_json"] == CANONICAL
    decoy = CANONICAL.replace(TEXT, "Unreviewed different text.")
    async with case.sessions() as db:
        db.add(
            Document(
                id=_sha(decoy.encode()),
                format_version=1,
                content_json=decoy,
                size_bytes=len(decoy.encode()),
                segment_count=1,
            )
        )
        await db.commit()
    with BookMigrationJournal(path) as journal:
        state = journal.read()
        assert state["items"][0]["phase"] == "prepared"
        state["items"][0]["document"] = dict(
            id=_sha(decoy.encode()),
            format_version=1,
            size_bytes=len(decoy.encode()),
            segment_count=1,
        )
        journal.write(state)
    native = migration.run_in_fresh_process
    calls = []

    async def rederive(*args, **kwargs):
        calls.append(True)
        return await native(*args, **kwargs)

    monkeypatch.setattr(migration, "run_in_fresh_process", rederive)
    with pytest.raises(TranscriptMigrationError, match="document_changed"):
        await _run(owner, path, expected)
    assert calls == [True]
    assert await _snapshot(case) == before
    assert _journal_state(path)["items"][0]["phase"] == "failed"
    assert len(await _documents(case)) == 2
    with pytest.raises(TranscriptMigrationError, match="attempt_terminal"):
        await _run(owner, path, expected)
    assert (await _run(owner, path, expected, rollback=True))["rolled_back"] == 1
    assert await _snapshot(case) == before
    assert len(await _documents(case)) == 2
    await _assert_no_scratch_or_byte_publication(case)


@pytest.mark.asyncio
async def test_native_count_mismatch_is_finite_and_unbound_failure_can_only_roll_back(
    legacy, tmp_path, monkeypatch
):
    case = legacy
    async with case.sessions() as db:
        await db.execute(
            update(Publication)
            .where(Publication.id == "rss-current")
            .values(segment_count=2)
        )
        await db.commit()
    before = await _snapshot(case)
    owner, path, expected = await _review(case, tmp_path)
    with pytest.raises(TranscriptPublicationError):
        await _run(owner, path, expected)
    assert _journal_state(path)["items"][0]["phase"] == "failed"
    assert await _snapshot(case) == before and await _documents(case) == []
    (case.root / "rss-current.srt").unlink()
    monkeypatch.setattr(migration, "_input", _forbid)
    monkeypatch.setattr(migration, "run_in_fresh_process", _forbid)
    with pytest.raises(TranscriptMigrationError, match="attempt_terminal"):
        await _run(owner, path, expected)
    assert (await _run(owner, path, expected, rollback=True))["rolled_back"] == 1
    assert (await _run(owner, path, expected, rollback=True))["rolled_back"] == 1
    with pytest.raises(TranscriptMigrationError, match="attempt_terminal"):
        await _run(owner, path, expected)
    assert await _snapshot(case) == before
    await _assert_no_scratch_or_byte_publication(case)


@pytest.mark.asyncio
async def test_live_link_rollback_requires_unchanged_original_and_retains_document(
    legacy, tmp_path
):
    case = legacy
    before = await _snapshot(case)
    owner, path, expected = await _review(case, tmp_path)
    assert (await _run(owner, path, expected))["completed"] == 1
    committed, documents = await _snapshot(case), await _documents(case)
    source = case.root / "rss-current.srt"
    source.write_bytes(b"changed while link is live")
    with pytest.raises(TranscriptMigrationError, match="source_changed"):
        await _run(owner, path, expected, rollback=True)
    assert await _snapshot(case) == committed and await _documents(case) == documents
    source.write_bytes(case.bodies[source.name])
    assert (await _run(owner, path, expected, rollback=True))["rolled_back"] == 1
    assert await _snapshot(case) == before and await _documents(case) == documents
    await _assert_no_scratch_or_byte_publication(case)


@pytest.mark.asyncio
async def test_conversion_unblocks_retained_book_migration_without_replacing_bobs_choice(
    audiobook_book, tmp_path, monkeypatch
):
    """#136: selected nondefault path history must convert before book cutover."""
    case = audiobook_book
    monkeypatch.setattr(audiobook, "_resolve_audiobook_transcription_engine", _forbid)
    body = b"1\n00:00:00,250 --> 00:00:03,750\nBob's explicitly retained transcript.\n"
    source = case.root / "unreviewed" / "private.srt"
    source.parent.mkdir()
    source.write_bytes(body)
    originals = {
        entry["path"]: fingerprint(case.root / entry["path"])
        for entry in case.raw["components"]
    }
    assert source.relative_to(case.root).as_posix() not in originals
    map_receipt = fingerprint(case.map_path)
    async with case.sessions() as db:
        await db.execute(
            update(Publication)
            .where(Publication.id == "unselected-current")
            .values(segment_count=1)
        )
        await db.execute(
            update(Selection)
            .where(Selection.user_id == "bob")
            .values(publication_id="unselected-current")
        )
        await db.commit()
    before = await retained_book_snapshot(case)
    original = next(
        row for row in before["transcripts"] if row["id"] == "unselected-current"
    )
    assert original["storage_key"] == "unreviewed/private.srt"
    assert (
        original["document_id"] is None and original["transcript_revision"] == "f" * 64
    )
    assert (
        next(row for row in before["selections"] if row["user_id"] == "bob")[
            "publication_id"
        ]
        == original["id"]
    )
    book_owner = BookMigration(case.files, case.sessions)
    blocked_path = tmp_path / "blocked-book-journal"
    with BookMigrationJournal(blocked_path, create=True) as journal:
        blocked = await book_owner.inventory(case.root, case.manifest, journal)
    with pytest.raises(audiobook_import.AudiobookImportError) as refused:
        await _run(book_owner, blocked_path, blocked["fingerprint"])
    assert refused.value.code == "content.retained_selection_requires_conversion"
    assert await retained_book_snapshot(case) == before

    manifest = TranscriptMigrationManifest.model_validate(
        {
            "version": 1,
            "owner_id": 1,
            "items": [
                {
                    "item_id": case.item_id,
                    "publication_id": original["id"],
                    "path": source.relative_to(case.root).as_posix(),
                    "policy": "local-subtitle-v1",
                    "sha256": _sha(body),
                    "size_bytes": len(body),
                }
            ],
        }
    )
    converter, path, expected = await _review(case, tmp_path, manifest=manifest)
    assert (await _run(converter, path, expected))["completed"] == 1
    converted = await retained_book_snapshot(case)
    publication = next(
        row for row in converted["transcripts"] if row["id"] == original["id"]
    )
    assert publication["document_id"] is not None
    expected_conversion = deepcopy(before)
    next(
        row for row in expected_conversion["transcripts"] if row["id"] == original["id"]
    )["document_id"] = publication["document_id"]
    assert converted == expected_conversion

    # A new approval snapshots the explicitly converted choice. The old failed
    # journal is not a retry queue, and the audio map never adopts the extra SRT.
    fresh_path = tmp_path / "fresh-book-journal"
    with BookMigrationJournal(fresh_path, create=True) as journal:
        reviewed = await book_owner.inventory(case.root, case.manifest, journal)
    assert (await _run(book_owner, fresh_path, reviewed["fingerprint"]))["complete"]
    after = await retained_book_snapshot(case)
    assert (
        next(row for row in after["transcripts"] if row["id"] == original["id"])
        == publication
    )
    assert after["selections"] == before["selections"]
    assert after["cursors"] == before["cursors"]
    assert fingerprint(case.map_path) == map_receipt
    assert {
        entry["path"]: fingerprint(case.root / entry["path"])
        for entry in case.raw["components"]
    } == originals
    assert source.read_bytes() == body
    async with case.sessions() as db:
        mapped = list(await db.scalars(select(ContentPublicationResource.resource_key)))
        assert "unreviewed/private.srt" not in mapped
        assert (
            await db.scalar(
                select(func.count())
                .select_from(ManagedObject)
                .where(ManagedObject.sha256 == _sha(body))
            )
            == 0
        )

    shutil.rmtree(case.root)
    monkeypatch.setattr(audiobook, "get_audiobook_provider", _forbid)
    async with AsyncClient(
        transport=ASGITransport(app=retained_book_app(case)), base_url="http://test"
    ) as client:
        for unified in (False, True):
            response = await client.get(
                bundle_route(case.book, unified=unified), headers={"x-user": "bob"}
            )
            assert response.status_code == 200, response.text
            assert_private(response)
            payload = response.json()
            assert (
                payload["metadata"]["subtitle_revision"]
                == original["transcript_revision"]
            )
            assert payload["full_text"] == "Bob's explicitly retained transcript."
            assert len(payload["blocks"]) == 1
            assert {
                key: payload["blocks"][0][key]
                for key in ("text", "start_time", "end_time")
            } == {
                "text": "Bob's explicitly retained transcript.",
                "start_time": 0.25,
                "end_time": 3.75,
            }
    final = await retained_book_snapshot(case)
    assert final["selections"] == before["selections"]
    assert (
        next(row for row in final["transcripts"] if row["id"] == original["id"])
        == publication
    )
    _assert_drained(case)


def _hold_prepared(prepare, entered, release):
    """Run the actual parser in the actual child, then retain its workspace."""
    result = prepare()
    assert result.path.exists()
    entered.set()
    if not release.wait(45):
        raise RuntimeError("test native barrier was not released")
    assert result.path.exists()
    return result


@pytest.mark.asyncio
async def test_cancellation_drains_one_issued_item_and_sql_is_free_at_file_native_barriers(
    legacy, tmp_path, monkeypatch
):
    case = legacy
    before, originals = await _snapshot(case), _originals(case)
    owner, path, expected = await _review(
        case, tmp_path, ("rss-current", "local-current")
    )
    file_entered, file_release = Event(), Event()
    context = multiprocessing.get_context("spawn")
    native_entered, native_release = context.Event(), context.Event()
    original_input, native = migration._input, migration.run_in_fresh_process
    file_calls, native_calls = [], []

    def held_file(*args):
        result = original_input(*args)  # Real reviewed file receipt, not a fake.
        assert case.engine.pool.checkedout() == 0
        file_calls.append(result)
        if len(file_calls) == 1:
            file_entered.set()
            assert file_release.wait(45)
        return result

    async def held_native(prepare, **kwargs):
        assert case.engine.pool.checkedout() == 0
        native_calls.append(kwargs["workspace"].root)
        return await native(
            _hold_prepared, prepare, native_entered, native_release, **kwargs
        )

    monkeypatch.setattr(migration, "_input", held_file)
    monkeypatch.setattr(migration, "run_in_fresh_process", held_native)
    task = asyncio.create_task(_run(owner, path, expected))
    try:
        assert await asyncio.to_thread(file_entered.wait, 30)
        assert case.engine.pool.checkedout() == 0
        assert await asyncio.wait_for(_snapshot(case), 5) == before
        file_release.set()
        assert await asyncio.to_thread(native_entered.wait, 30)
        assert case.engine.pool.checkedout() == 0
        assert await asyncio.wait_for(_snapshot(case), 5) == before
        assert case.files.workspaces.budget.used_bytes > 0
        assert len(native_calls) == 1
        assert (native_calls[0] / "transcript.json").exists()
        task.cancel()
        await asyncio.sleep(0)  # Deliver cancellation while the child is still held.
        task.cancel()
        assert not task.done()
        assert case.files.workspaces.budget.used_bytes > 0
        native_release.set()
        with pytest.raises(asyncio.CancelledError):
            await task
    finally:
        file_release.set()
        native_release.set()
        await asyncio.gather(task, return_exceptions=True)
    assert len(native_calls) == 1 and all(not path.exists() for path in native_calls)
    assert all(path.name == "rss-current.srt" for path in file_calls)
    assert [row["phase"] for row in _journal_state(path)["items"]] == [
        "completed",
        "reviewed",
    ]
    assert await _snapshot(case) == _linked(
        before, {"rss-current": _sha(CANONICAL.encode())}
    )
    assert len(await _documents(case)) == 1
    assert _originals(case) == originals
    await _assert_no_scratch_or_byte_publication(case)
