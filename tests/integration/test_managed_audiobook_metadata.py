# ruff: noqa: F811 -- shared parameterized SQL/storage/ASR fixture owners
"""Metadata readiness is an account projection, never an import-time/shared flag."""

import asyncio
from contextlib import contextmanager
from datetime import timedelta

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy import event, func, select

from app.api.routers.content_interfaces import audiobook
from app.core.datetime_utils import utc_now
from app.models.content.audiobook_orm import (
    AudiobookFeed,
    AudiobookSubscription,
    AudiobookTranscriptionJob as Job,
)
from app.models.content.audiobook_transcript_orm import (
    AudiobookTranscriptDocument,
    AudiobookTranscriptSelection,
)
from app.models.content.content_orm import SourceItem, SourceItemUnit
from app.models.content.content_publication_orm import ContentPublication
from app.models.content.library_entry_orm import LibraryEntry
from app.services.content.audiobook.audiobook_transcription_policy import LEASE_SECONDS
from app.services.content.core.content_payloads import source_unit_content_options
from app.services.content.core.library_entries import include_verified_item
from tests.helpers.library_runtime import library_database  # noqa: F401
from tests.integration.test_managed_audiobook_upload import audio  # noqa: F401
from tests.integration.test_managed_audiobook_transcription import (
    Engine,
    ReusableEngine,
    asr,  # noqa: F401
)
from tests.integration.test_managed_audiobook_bundle import route
from tests.integration.test_managed_audiobook_routes import assert_private
from tests.test_audiobook_upload_session_unit import _pcm_wav_bytes

pytestmark = pytest.mark.integration
ROOT = "/api/content/audiobook"
SUBTITLE = b"1\n00:00:00,000 --> 00:00:00,100\nImported words.\n"


@pytest_asyncio.fixture(loop_scope="function")
async def metadata_client(asr):
    # The reused minimal app does not create RSS tables. Keep the real composed
    # /library reader, but explicitly supply its empty SQL dependencies here.
    async with asr.audio.engine.begin() as connection:
        for model in (AudiobookFeed, AudiobookSubscription):
            await connection.run_sync(model.__table__.create)
    async with AsyncClient(
        transport=ASGITransport(app=asr.app),
        base_url="http://test",
        follow_redirects=True,
    ) as client:
        yield client


def no_io(*_args, **_kwargs):
    pytest.fail("metadata readiness must not perform storage/provider/legacy I/O")


@contextmanager
def sql_only(audio, monkeypatch):
    statements = []

    def observe(_connection, _cursor, statement, _parameters, _context, _many):
        sql = statement.lower()
        # Reject full ORM document loads AND sliced SQL text transport. Counting
        # queries or timing alone would miss accidentally hydrated transcript text.
        assert "content_json" not in sql, statement
        assert "audiobook_transcription_jobs.error_code" not in sql, statement
        assert not sql.lstrip().startswith(("insert", "update", "delete")), statement
        if sql.lstrip().startswith(("select", "with")):
            statements.append(statement)

    audio.provider.calls.clear()
    with monkeypatch.context() as patch:
        patch.setattr(audiobook, "get_audiobook_provider", no_io)
        patch.setattr(audiobook, "_resolve_audiobook_transcription_engine", no_io)
        for target, names in (
            (audio.files, ("stream", "materialize")),
            (audio.files.storage, ("open_read", "read_range", "verify")),
            (audio.files.storage.local, ("local_path",)),
            (audio.files.workspaces, ("acquire",)),
        ):
            for name in names:
                patch.setattr(target, name, no_io)
        event.listen(audio.engine.sync_engine, "before_cursor_execute", observe)
        try:
            yield statements
            assert not audio.provider.calls
        finally:
            event.remove(audio.engine.sync_engine, "before_cursor_execute", observe)


async def metadata(client, book, *, user="alice", status, tracks=None, chapters=None):
    """The catalog uses completed/has_original/none; chapter APIs use ready/missing."""
    tracks = {"0": status} if tracks is None else tracks
    headers = {"x-user": user}
    for path, collection in ((ROOT, None), (ROOT + "/library", "items")):
        response = await client.get(path, headers=headers)
        assert response.status_code == 200, response.text
        values = response.json() if collection is None else response.json()[collection]
        assert_private(response)
        assert "Authorization" in response.headers["vary"]
        item = next(item for item in values if item["id"] == book)
        assert item["transcript_status"] == status, (path, item)
        assert item["has_subtitles"] is (status != "none"), (path, item)
        if collection is None:
            assert item["track_statuses"] == tracks
    response = await client.get(f"{ROOT}/books/{book}", headers=headers)
    assert response.status_code == 200, response.text
    assert_private(response)
    assert "Authorization" in response.headers["vary"]
    detail = response.json()
    assert detail["transcript_status"] == status
    assert detail["has_subtitles"] is (status != "none")
    assert {
        str(chapter["track_index"]): chapter["transcript_status"]
        for chapter in detail["chapters"]
    } == (
        chapters
        if chapters is not None
        else {
            index: "missing" if value == "none" else "ready"
            for index, value in tracks.items()
        }
    )
    assert "private-test-diagnostic" not in response.text
    assert "job" not in detail and all(
        "job" not in chapter for chapter in detail["chapters"]
    )
    response = await client.get(f"{ROOT}/{book}/tracks", headers=headers)
    if not tracks:
        assert response.status_code == 404
    else:
        assert response.status_code == 200, response.text
        assert_private(response)
        assert "Authorization" in response.headers["vary"]
        assert {
            str(track["index"]): track["has_subtitles"] for track in response.json()
        } == {index: value != "none" for index, value in tracks.items()}
        assert all("transcript_status" not in track for track in response.json())


async def shared_details(audio):
    async with audio.sessions() as db:
        return (
            (await db.execute(select(SourceItem.id, SourceItem.detail_json))).all(),
            (
                await db.execute(select(SourceItemUnit.id, SourceItemUnit.detail_json))
            ).all(),
        )


@pytest.mark.asyncio
async def test_generation_reuse_failure_and_withdrawal_project_only_own_readiness(
    asr, metadata_client, monkeypatch
):
    client = metadata_client
    before = await shared_details(asr.audio)
    engine = ReusableEngine(asr.audio)
    monkeypatch.setattr(
        audiobook, "_resolve_audiobook_transcription_engine", lambda *_: engine
    )
    root = f"{ROOT}/{asr.book}"
    first = await client.post(
        root + "/transcribe", headers={"x-user": "alice"}, json={}
    )
    assert first.status_code == 200, first.text
    await asr.idle()
    assert await asr.job(first.json()["job"]["id"]) == ("completed", None)
    # This was already ready before the fix; metadata must agree without reading
    # the bundle again, and Bob must not inherit the newest shared publication.
    bundle = await client.get(route(asr.book), headers={"x-user": "alice"})
    assert bundle.status_code == 200, bundle.text
    assert bundle.json()["full_text"] == "ASR output"
    status = await client.get(root + "/transcription", headers={"x-user": "alice"})
    assert status.status_code == 200, status.text
    assert status.json()["subtitle_revision"] != "missing"
    with sql_only(asr.audio, monkeypatch):
        await metadata(client, asr.book, status="completed")
        await metadata(client, asr.book, user="bob", status="none")

    reused = await client.post(root + "/transcribe", headers={"x-user": "bob"}, json={})
    assert reused.status_code == 200, reused.text
    await asr.idle()
    assert await asr.job(reused.json()["job"]["id"]) == ("completed", None)
    assert (
        len(engine.calls) == 1
    )  # Bob explicitly selected compatible text, no new ASR.
    with sql_only(asr.audio, monkeypatch):
        await metadata(client, asr.book, user="bob", status="completed")

    engine.fail = True
    blocker = asr.limiter.try_reserve()
    await blocker.wait_for_start()
    try:
        failed = await client.post(
            root + "/transcribe", headers={"x-user": "alice"}, json={"force": True}
        )
        assert failed.status_code == 200, failed.text
        with sql_only(asr.audio, monkeypatch):
            await metadata(client, asr.book, status="completed")
    finally:
        await blocker.release()
    await asr.idle()
    assert (await asr.job(failed.json()["job"]["id"]))[0] == "failed"
    with sql_only(asr.audio, monkeypatch):
        await metadata(client, asr.book, status="completed")
        await metadata(client, asr.book, user="bob", status="completed")
    assert (
        await shared_details(asr.audio) == before
    )  # Never persist account facts in JSON.

    await asr.audio.remove(asr.book)
    with sql_only(asr.audio, monkeypatch):
        for path in (f"{ROOT}/books/{asr.book}", root + "/tracks"):
            denied = await client.get(path, headers={"x-user": "alice"})
            assert denied.status_code == 404
        catalog = await client.get(ROOT, headers={"x-user": "alice"})
        library = await client.get(ROOT + "/library", headers={"x-user": "alice"})
        assert catalog.status_code == library.status_code == 200
        assert catalog.json() == []
        assert library.json()["items"] == [] and library.json()["total"] == 0
        await metadata(client, asr.book, user="bob", status="completed")


@pytest.mark.asyncio
@pytest.mark.parametrize("empty", [False, True], ids=["text", "empty-document"])
async def test_fixed_imported_default_is_ready_before_any_selection(
    asr, metadata_client, monkeypatch, empty
):
    # The existing validator accepts a timing-only SRT; the strict normalized
    # parser yields zero cues without the cue body's newline. Presence, not cue
    # count or truthy text, makes this a ready imported default.
    subtitle = b"1\n00:00:00,000 --> 00:00:00,100" if empty else SUBTITLE
    ready = await asr.audio.ready(
        await asr.audio.receive(
            kind="folder", inputs={"1.wav": _pcm_wav_bytes(), "1.srt": subtitle}
        )
    )
    async with asr.audio.sessions() as db:
        await include_verified_item(db, user_id="bob", item_id=ready.source_item_id)
        await db.commit()
        assert (
            await db.scalar(
                select(func.count()).select_from(AudiobookTranscriptSelection)
            )
            == 0
        )
        assert await db.scalar(select(AudiobookTranscriptDocument.segment_count)) == (
            0 if empty else 1
        )
        unit = await db.scalar(
            select(SourceItemUnit)
            .where(SourceItemUnit.source_item_id == ready.source_item_id)
            .options(source_unit_content_options())
        )
        # A fixed original is ready even during an active or failed replacement,
        # without requiring a private selection to have been initialized first.
        db.add(
            Job(
                user_id="alice",
                book_id=ready.item_id,
                track_index=0,
                track_id=unit.detail_json["track_id"],
                media_revision=unit.detail_json["package_fingerprint"],
                source_kind="managed",
                resource_key="original-replacement",
                status="running" if empty else "failed",
            )
        )
        await db.commit()
    before = await shared_details(asr.audio)
    with sql_only(asr.audio, monkeypatch):
        for user in ("alice", "bob"):
            await metadata(
                metadata_client, ready.item_id, user=user, status="has_original"
            )
    assert await shared_details(asr.audio) == before
    async with asr.audio.sessions() as db:
        assert (
            await db.scalar(
                select(func.count()).select_from(AudiobookTranscriptSelection)
            )
            == 0
        )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "change",
    [
        "item_revision",
        "unit_revision",
        "retired",
        "inactive",
        "unit_map",
        "version",
        "track_id",
    ],
)
async def test_obsolete_bindings_cannot_confer_readiness(
    asr, metadata_client, monkeypatch, change
):
    first = await asr.owner.start(
        await asr.read(), user_id="alice", engine=Engine(asr.audio)
    )
    await asr.idle()
    assert await asr.job(first.id) == ("completed", None)
    async with asr.audio.sessions() as db:
        # Invalid sources must suppress both retained text and own failed jobs.
        job = await db.get(Job, first.id)
        job.status = "failed"
        if change == "item_revision":
            item = await db.get(SourceItem, asr.ready.source_item_id)
            item.checksum = "f" * 64
        elif change == "retired":
            publication = await db.scalar(
                select(ContentPublication).where(ContentPublication.state == "active")
            )
            publication.state = "retired"
        else:
            unit = await db.scalar(
                select(SourceItemUnit).options(source_unit_content_options())
            )
            if change == "inactive":
                unit.status = "inactive"
            elif change == "unit_map":
                unit.source_id = "audiobook:unmapped:0"
            else:
                key, value = {
                    "unit_revision": ("package_fingerprint", "f" * 64),
                    "version": ("normalized_transcript_version", 0),
                    "track_id": ("track_id", "noncanonical-track"),
                }[change]
                unit.detail_json = {**unit.detail_json, key: value}
        await db.commit()
    # Admission may retain the book, but an invalid current binding cannot count
    # as ready. Inactive units disappear from both chapter/track projections.
    with sql_only(asr.audio, monkeypatch):
        await metadata(
            metadata_client,
            asr.book,
            status="none",
            tracks={} if change == "inactive" else None,
        )


@pytest.mark.asyncio
async def test_catalog_sql_growth_is_bounded_across_books_and_tracks(
    asr, metadata_client, monkeypatch
):
    with sql_only(asr.audio, monkeypatch) as baseline:
        response = await metadata_client.get(ROOT, headers={"x-user": "alice"})
        assert response.status_code == 200
        assert not any("audiobook_transcription_jobs" in sql for sql in baseline)
    with sql_only(asr.audio, monkeypatch) as baseline_book:
        response = await metadata_client.get(
            f"{ROOT}/books/{asr.book}", headers={"x-user": "alice"}
        )
        assert response.status_code == 200
    books = []
    for edition in ("first", "second"):
        inputs = {}
        for index in range(4):
            inputs[f"{edition}-{index}.wav"] = _pcm_wav_bytes()
            inputs[f"{edition}-{index}.srt"] = SUBTITLE
        ready = await asr.audio.ready(
            await asr.audio.receive(kind="folder", inputs=inputs)
        )
        books.append(ready.item_id)
    with sql_only(asr.audio, monkeypatch) as expanded:
        response = await metadata_client.get(ROOT, headers={"x-user": "alice"})
        assert response.status_code == 200, response.text
        items = {item["id"]: item for item in response.json()}
        assert len(items) == 3
        for book in books:
            assert items[book]["has_subtitles"] is True
            assert items[book]["transcript_status"] == "has_original"
            assert items[book]["track_statuses"] == {
                str(index): "has_original" for index in range(4)
            }
    # Allow fixed extra query phases for imported defaults, not a normalized
    # resolver (or a second round trip) for every track/book in the catalog.
    assert len(expanded) <= len(baseline) + 3, expanded
    assert len(expanded) <= 12, expanded
    assert not any("audiobook_transcription_jobs" in sql for sql in expanded)
    with sql_only(asr.audio, monkeypatch) as expanded_book:
        response = await metadata_client.get(
            f"{ROOT}/books/{books[0]}", headers={"x-user": "alice"}
        )
        assert response.status_code == 200
        assert [
            chapter["transcript_status"] for chapter in response.json()["chapters"]
        ] == ["ready"] * 4
    assert len(expanded_book) <= len(baseline_book) + 1, expanded_book


@pytest.mark.asyncio
async def test_operator_metadata_keeps_legacy_index_semantics(
    asr, metadata_client, monkeypatch
):
    async with asr.audio.sessions() as db:
        managed = await db.get(SourceItem, asr.ready.source_item_id)
        item = SourceItem(
            source_db_id=managed.source_db_id,
            item_id="operator-book",
            item_type="audiobook_book",
            title="Operator book",
            status="active",
            detail_json={
                "track_count": 1,
                "has_subtitles": True,
                "transcript_status": "completed",
                "track_statuses": {"0": "completed"},
            },
        )
        db.add(item)
        await db.flush()
        db.add_all(
            [
                SourceItemUnit(
                    source_item_id=item.id,
                    source_id="audiobook:operator-book:0",
                    source_type="audiobook",
                    unit_index=0,
                    title="Legacy chapter",
                    progress_unit="second",
                    status="active",
                    detail_json={"has_subtitles": True},
                ),
                LibraryEntry(user_id="alice", source_item_id=item.id, status="active"),
            ]
        )
        await db.commit()
    with sql_only(asr.audio, monkeypatch):
        await metadata(metadata_client, "operator-book", status="completed")
    with sql_only(asr.audio, monkeypatch) as statements:
        response = await metadata_client.get(
            f"{ROOT}/books/operator-book", headers={"x-user": "alice"}
        )
        assert response.status_code == 200
    assert not any(
        table in sql
        for sql in statements
        for table in (
            "audiobook_transcription_jobs",
            "audiobook_transcript_selections",
            "audiobook_transcript_documents",
        )
    )


@pytest.mark.asyncio
async def test_accepted_job_stays_visible_until_own_text_is_ready(
    asr, metadata_client, monkeypatch
):
    engine = Engine(asr.audio, block=True)
    monkeypatch.setattr(
        audiobook, "_resolve_audiobook_transcription_engine", lambda *_: engine
    )
    blocker = asr.limiter.try_reserve()
    await blocker.wait_for_start()
    try:
        accepted = await metadata_client.post(
            f"{ROOT}/{asr.book}/transcribe", headers={"x-user": "alice"}, json={}
        )
        assert accepted.status_code == 200, accepted.text
        with sql_only(asr.audio, monkeypatch):
            await metadata(
                metadata_client, asr.book, status="none", chapters={"0": "queued"}
            )
            await metadata(metadata_client, asr.book, user="bob", status="none")
        await blocker.release()
        blocker = None
        assert await asyncio.to_thread(engine.entered.wait, 10)
        with sql_only(asr.audio, monkeypatch):
            await metadata(
                metadata_client, asr.book, status="none", chapters={"0": "generating"}
            )
            await metadata(metadata_client, asr.book, user="bob", status="none")
    finally:
        if blocker is not None:
            await blocker.release()
        engine.release.set()
        await asr.idle()
    assert await asr.job(accepted.json()["job"]["id"]) == ("completed", None)
    with sql_only(asr.audio, monkeypatch):
        await metadata(metadata_client, asr.book, status="completed")
        await metadata(metadata_client, asr.book, user="bob", status="none")


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "state", ["failed", "expired_queued", "expired_running", "completed"]
)
async def test_latest_own_job_is_scoped_and_expiry_does_not_write(
    asr, metadata_client, monkeypatch, state
):
    read = await asr.read()
    now = utc_now()
    scope = dict(
        user_id="alice",
        book_id=asr.book,
        track_index=0,
        media_revision=read.media.directory.revision,
        source_kind="managed",
    )
    # Job identity is the canonical track ID, not the content resource source ID.
    async with asr.audio.sessions() as db:
        unit = await db.scalar(
            select(SourceItemUnit).options(source_unit_content_options())
        )
        scope["track_id"] = unit.detail_json["track_id"]
        expired = state.startswith("expired_")
        status = state.removeprefix("expired_") if expired else state
        chosen = Job(
            id="b" * 32,
            **scope,
            resource_key="chosen",
            status=status,
            created_at=now,
            updated_at=now - timedelta(seconds=LEASE_SECONDS + 10) if expired else now,
            error_code="private-test-diagnostic",
        )
        db.add(chosen)
        # Both order keys matter: older created_at and same-time smaller id lose.
        db.add_all(
            [
                Job(
                    id="a" * 32,
                    **scope,
                    resource_key="tie",
                    status="failed",
                    created_at=now,
                ),
                Job(
                    id="z" * 32,
                    **scope,
                    resource_key="older",
                    status="failed",
                    created_at=now - timedelta(seconds=1),
                ),
            ]
        )
        # Newer irrelevant jobs must not replace the exact account/source job.
        for index, foreign in enumerate(
            [
                {"user_id": "outsider"},
                {"book_id": "another-book"},
                {"track_id": "another-track"},
                {"media_revision": "f" * 64},
                {"source_kind": "local"},
                {"source_kind": "rss"},
            ]
        ):
            db.add(
                Job(
                    **{**scope, **foreign},
                    resource_key=f"foreign-{index}",
                    status="queued",
                    created_at=now + timedelta(seconds=1),
                    updated_at=now,
                )
            )
        await db.commit()
    with sql_only(asr.audio, monkeypatch):
        await metadata(
            metadata_client,
            asr.book,
            status="none",
            chapters={"0": "missing" if state == "completed" else "failed"},
        )
        await metadata(metadata_client, asr.book, user="bob", status="none")
    async with asr.audio.sessions() as db:
        retained = await db.get(Job, "b" * 32)
        assert retained.status == status
        assert retained.error_code == "private-test-diagnostic"
