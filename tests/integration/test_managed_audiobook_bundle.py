# ruff: noqa: F811 -- shared parameterized SQL/storage fixture owners
"""Ordinary bundle routes read normalized SQL text, not original/generated paths."""

import asyncio
import json
from threading import Event

import pytest
from fastapi import HTTPException
from sqlalchemy import event, func, select
from httpx import ASGITransport, AsyncClient

from app.api.routers.content_interfaces import content_player
from app.core.db import get_db
from app.models.content.audiobook_orm import AudiobookFeed, AudiobookSubscription
from app.models.content.audiobook_transcript_orm import (
    AudiobookTranscriptDocument,
    AudiobookTranscriptSelection,
)
from app.models.content.audiobook_transcript_schemas import AudiobookTranscriptSegment
from app.models.content.content_orm import SourceItemUnit
from app.models.learning.learning_orm import ContentProgressCursor
from app.services.content.audiobook import managed_audiobook_bundle as bundle_reader
from app.services.content.audiobook.normalized_transcripts import (
    persist_transcript_document,
    publish_normalized_transcript,
    replace_transcript_selection,
)
from app.services.content.audiobook.transcript_document import (
    prepare_transcript_document,
)
from app.services.content.core.content_payloads import source_unit_content_options
from app.services.content.core.library_entries import include_verified_item
from app.services.learning.vocabulary_lookup_service import verify_lookup_source
from tests.helpers.library_runtime import library_database  # noqa: F401
from tests.integration.test_managed_audiobook_upload import audio  # noqa: F401
from tests.integration.test_managed_audiobook_routes import (
    AUTH,
    assert_private,
    guard_reads,
    product_app,
    uploaded,
)

pytestmark = pytest.mark.integration


async def client_app(audio):
    async with audio.engine.begin() as connection:
        await connection.run_sync(ContentProgressCursor.__table__.create)
    app = product_app(audio)
    app.include_router(content_player.router)

    async def db():
        async with audio.sessions() as session:
            yield session

    app.dependency_overrides[get_db] = db
    return app


def route(book, *, unified=True, track=0):
    return (
        f"/api/content/player/audiobook/{book}?track={track}"
        if unified
        else f"/api/content/audiobook/{book}?track={track}"
    )


async def replace_selected(
    audio, book, *, user="alice", text="Explicit replacement.", language="en"
):
    prepared = prepare_transcript_document(
        [
            AudiobookTranscriptSegment(start_time=1.0, end_time=2.0, text=text),
        ]
    )
    async with audio.sessions() as db:
        read = await bundle_reader.resolve_audiobook_bundle(
            db, user_id=user, book_id=book, track_index=0
        )
        document = await persist_transcript_document(db, prepared)
        publication = await publish_normalized_transcript(
            db,
            identity=read.default.identity,
            language=language,
            document=document,
        )
        await replace_transcript_selection(
            db,
            user_id=user,
            publication=publication,
            expected_publication_id=read.selected.id if read.selected else None,
        )
        await db.commit()
        return publication


@pytest.mark.asyncio
async def test_lookup_uses_private_track_selection_and_sampled_language(
    audio, tmp_path
):
    async with audio.engine.begin() as connection:
        for model in (AudiobookFeed, AudiobookSubscription):
            await connection.run_sync(model.__table__.create)
    async with AsyncClient(
        transport=ASGITransport(app=await client_app(audio)), base_url="http://test"
    ) as client:
        ready, _ = await uploaded(client, audio, tmp_path)
        book = ready["item_id"]
        original = (await client.get(route(book), headers=AUTH)).json()["metadata"]

    async def verify(revision, user="alice"):
        async with audio.sessions() as db:
            await verify_lookup_source(
                db,
                user_id=user,
                source_type="audiobook",
                source_id=original["track_id"],
                learning_language="en",
                content_revision=revision,
            )

    await verify(original["subtitle_revision"])
    with pytest.raises(HTTPException, match="learning_source_revision_conflict"):
        await verify(original["subtitle_revision"], "stranger")
    replacement = await replace_selected(
        audio,
        book,
        text="La mesa de la cocina grande tiene el pan y la leche.",
        language="und",
    )
    with pytest.raises(HTTPException, match="learning_source_revision_conflict"):
        await verify(original["subtitle_revision"])
    with pytest.raises(HTTPException, match="learning_source_language_conflict"):
        await verify(replacement.transcript_revision)


@pytest.mark.asyncio
async def test_both_bundle_routes_survive_input_removal_and_keep_private_choices(
    audio,
    tmp_path,
    monkeypatch,
):
    app = await client_app(audio)
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        ready, _ = await uploaded(client, audio, tmp_path)
        book = ready["item_id"]
        async with audio.sessions() as db:
            await include_verified_item(
                db, user_id="bob", item_id=ready["source_item_id"]
            )
            db.add_all(
                [
                    ContentProgressCursor(
                        user_id=user,
                        source_type="audiobook",
                        content_id=book,
                        position_seconds=position,
                        track_index=1,
                        last_mode="timeline",
                    )
                    for user, position in (("alice", 1.25), ("bob", 9.25))
                ]
            )
            await db.commit()
        opens = guard_reads(audio, monkeypatch)
        monkeypatch.setattr(
            "app.services.content_providers.audiobook_provider.AudiobookProvider.fetch",
            lambda *a, **kw: pytest.fail("managed bundle used legacy paths"),
        )
        status = await client.get(
            f"/api/content/audiobook/{book}/transcription", headers=AUTH
        )
        assert status.status_code == 200, status.text
        assert status.json()["job"] is None
        assert not opens  # Ready status is SQL-only, not subtitle/path discovery.
        blocked_asr = await client.post(
            f"/api/content/audiobook/{book}/transcribe",
            headers=AUTH,
            json={"force": True},
        )
        assert blocked_asr.status_code == 503
        assert_private(blocked_asr)
        assert not opens  # Until managed ASR cutover, never dispatch legacy writes.
        response = await client.get(route(book), headers=AUTH)
        assert response.status_code == 200, response.text
        assert_private(response)
        assert response.headers["content-encoding"] == "identity"
        assert int(response.headers["content-length"]) == len(response.content)
        payload = response.json()
        assert payload["full_text"] == "An imported sentence."
        assert payload["blocks"][0]["text"] == "An imported sentence."
        assert payload["metadata"]["current_position"] == 1.25
        first_revision = payload["metadata"]["subtitle_revision"]
        assert status.json()["subtitle_revision"] == first_revision
        assert "storage_key" not in response.text and "document_id" not in response.text
        compat = await client.get(route(book, unified=False), headers=AUTH)
        assert compat.status_code == 200, compat.text
        for key in ("current_position", "current_track", "last_mode", "is_finished"):
            payload["metadata"].pop(key)
        assert compat.json() == payload
        replacement = await replace_selected(audio, book, user="bob")
        bob = await client.get(route(book), headers={"x-user": "bob"})
        assert bob.status_code == 200, bob.text
        assert bob.json()["full_text"] == "Explicit replacement."
        assert bob.json()["metadata"]["current_position"] == 9.25
        assert (
            bob.json()["metadata"]["subtitle_revision"]
            == replacement.transcript_revision
        )
        again = await client.get(route(book), headers={**AUTH, "If-None-Match": "*"})
        assert again.status_code == 200
        assert again.json()["metadata"]["subtitle_revision"] == first_revision
        empty = await client.get(route(book, track=1), headers=AUTH)
        assert empty.status_code == 200, empty.text
        assert empty.json()["blocks"] == [] and empty.json()["full_text"] == ""
        assert empty.json()["metadata"]["subtitle_revision"] == "missing"
        assert all(receipt.content_type == "application/json" for receipt, _ in opens)
        assert audio.engine.pool.checkedout() == audio.budget.used_bytes == 0
        assert not list(audio.files.workspaces.root.iterdir())
        async with audio.sessions() as db:
            assert (
                await db.scalar(
                    select(func.count()).select_from(AudiobookTranscriptSelection)
                )
                == 2
            )
        opens.clear()
        await audio.remove(book)
        for user in ("alice", "foreign"):
            for unified in (False, True):
                denied = await client.get(
                    route(book, unified=unified), headers={"x-user": user}
                )
                assert denied.status_code == 404
                assert_private(denied)
        assert not opens


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "corruption", ["missing_marker", "missing_default", "document"]
)
async def test_managed_incomplete_transcript_never_falls_back(
    audio, tmp_path, monkeypatch, corruption
):
    app = await client_app(audio)
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        ready, _ = await uploaded(client, audio, tmp_path)
        book = ready["item_id"]
        opens = guard_reads(audio, monkeypatch)
        async with audio.sessions() as db:
            unit = await db.scalar(
                select(SourceItemUnit)
                .where(SourceItemUnit.unit_index == 0)
                .options(source_unit_content_options())
            )
            if corruption == "document":
                document = await db.scalar(select(AudiobookTranscriptDocument))
                document.content_json = document.content_json.replace(
                    "An imported", "XX imported"
                )
            else:
                detail = dict(unit.detail_json)
                detail.pop(
                    "normalized_transcript_version"
                    if corruption == "missing_marker"
                    else "imported_transcript_publication_id"
                )
                unit.detail_json = detail
            await db.commit()
        response = await client.get(route(book), headers=AUTH)
        assert response.status_code == 502, response.text
        assert_private(response)
        assert "An imported" not in response.text
        if corruption != "document":
            assert not opens
        assert audio.budget.used_bytes == audio.engine.pool.checkedout() == 0
        assert not list(audio.files.workspaces.root.iterdir())


@pytest.mark.asyncio
@pytest.mark.parametrize("change", ["withdraw", "selection"])
async def test_rechecks_membership_and_choice_after_projection_without_holding_sql(
    audio,
    tmp_path,
    monkeypatch,
    change,
):
    app = await client_app(audio)
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        ready, _ = await uploaded(client, audio, tmp_path)
        book = ready["item_id"]
        guard_reads(audio, monkeypatch)
        entered, release = Event(), Event()
        project = bundle_reader._project

        def blocked(*args):
            assert audio.engine.pool.checkedout() == 0
            entered.set()
            assert release.wait(30)
            return project(*args)

        monkeypatch.setattr(bundle_reader, "_project", blocked)
        pending = asyncio.create_task(client.get(route(book), headers=AUTH))
        try:
            assert await asyncio.to_thread(entered.wait, 20)
            assert audio.engine.pool.checkedout() == 0
            if change == "withdraw":
                await asyncio.wait_for(audio.remove(book), 5)
            else:
                await asyncio.wait_for(replace_selected(audio, book), 5)
            release.set()
            response = await asyncio.wait_for(pending, 20)
            assert response.status_code == (404 if change == "withdraw" else 409), (
                response.text
            )
            assert_private(response)
            assert "An imported sentence" not in response.text
        finally:
            release.set()
            await asyncio.gather(pending, return_exceptions=True)
        assert audio.budget.used_bytes == audio.engine.pool.checkedout() == 0
        assert not list(audio.files.workspaces.root.iterdir())


@pytest.mark.asyncio
async def test_capacity_failure_is_retryable_and_does_not_reset_selection(
    audio, tmp_path, monkeypatch
):
    app = await client_app(audio)
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        ready, _ = await uploaded(client, audio, tmp_path)
        book = ready["item_id"]
        guard_reads(audio, monkeypatch)
        # Contended memory is a retryable resource error, never empty success.
        with audio.files.read_cache.reserve(60 * 1024**2):
            busy = await client.get(route(book), headers=AUTH)
            assert busy.status_code == 503, busy.text
            assert_private(busy)
            assert audio.budget.used_bytes == 0
        retry = await client.get(route(book), headers=AUTH)
        assert retry.status_code == 200, retry.text
        assert retry.json()["full_text"] == "An imported sentence."
        assert audio.budget.used_bytes == 0
        assert not list(audio.files.workspaces.root.iterdir())


@pytest.mark.asyncio
async def test_disconnect_after_first_send_drains_output_ownership(
    audio, tmp_path, monkeypatch
):
    app = await client_app(audio)
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        ready, _ = await uploaded(client, audio, tmp_path)
        book = ready["item_id"]
        guard_reads(audio, monkeypatch)
        async with audio.sessions() as db:
            read = await bundle_reader.resolve_audiobook_bundle(
                db, user_id="alice", book_id=book, track_index=0
            )
        response = bundle_reader.audiobook_bundle_response(
            audio.files, read, session_factory=audio.sessions, user_id="alice"
        )
        assert audio.budget.used_bytes == 0  # Construction alone acquires nothing.
        sent = []

        async def send(message):
            sent.append(message)
            assert audio.engine.pool.checkedout() == 0
            assert audio.budget.used_bytes > 0
            if message["type"] == "http.response.body":
                assert audio.files.read_cache.used_bytes >= 3 * 64 * 1024
                raise OSError("client left")

        with pytest.raises(OSError, match="client left"):
            await response.stream_response(send)
        assert sent[0]["type"] == "http.response.start"
        assert json.loads(sent[1]["body"])["full_text"] == "An imported sentence."
        assert audio.budget.used_bytes == 0
        assert not list(audio.files.workspaces.root.iterdir())


@pytest.mark.asyncio
async def test_dense_cues_and_giant_text_use_sql_slices_not_full_document_hydration(
    audio,
    tmp_path,
    monkeypatch,
):
    app = await client_app(audio)
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        ready, _ = await uploaded(client, audio, tmp_path)
        book = ready["item_id"]
        giant = '世界🙂\\"\n' * 180_000
        frozen = prepare_transcript_document(
            AudiobookTranscriptSegment(
                text=giant if i == 0 else f"cue {i}",
                start_time=float(i),
                end_time=float(i + 1),
            )
            for i in range(5000)
        )
        async with audio.sessions() as db:
            read = await bundle_reader.resolve_audiobook_bundle(
                db, user_id="alice", book_id=book, track_index=0
            )
            document = await persist_transcript_document(db, frozen)
            publication = await publish_normalized_transcript(
                db, identity=read.default.identity, language="und", document=document
            )
            await replace_transcript_selection(
                db,
                user_id="alice",
                publication=publication,
                expected_publication_id=None,
            )
            await db.commit()
        del frozen
        statements = []

        def sliced_only(conn, cursor, statement, parameters, context, many):
            if (
                statement.lstrip().upper().startswith("SELECT")
                and "audiobook_transcript_documents.content_json" in statement
            ):
                assert "substr(" in statement.lower()
                statements.append(statement)

        event.listen(audio.engine.sync_engine, "before_cursor_execute", sliced_only)
        guard_reads(audio, monkeypatch)
        try:
            response = await client.get(route(book), headers=AUTH)
            assert response.status_code == 200, response.text[:300]
            result = response.json()
            assert len(result["blocks"]) == 5000
            assert result["blocks"][0]["text"] == giant
            assert result["blocks"][4999]["start_time"] == 4999.0
            assert result["full_text"].startswith(giant + " cue 1")
            assert len(statements) > 10
            assert audio.budget.used_bytes == audio.engine.pool.checkedout() == 0
            assert not list(audio.files.workspaces.root.iterdir())
        finally:
            event.remove(audio.engine.sync_engine, "before_cursor_execute", sliced_only)


@pytest.mark.asyncio
async def test_repeated_cancellation_keeps_workspace_and_ram_until_worker_drains(
    audio,
    tmp_path,
    monkeypatch,
):
    app = await client_app(audio)
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        ready, _ = await uploaded(client, audio, tmp_path)
        async with audio.sessions() as db:
            read = await bundle_reader.resolve_audiobook_bundle(
                db, user_id="alice", book_id=ready["item_id"], track_index=0
            )
        entered, release = Event(), Event()
        project = bundle_reader._project

        def blocked(*args):
            entered.set()
            assert release.wait(30)
            return project(*args)

        monkeypatch.setattr(bundle_reader, "_project", blocked)
        response = bundle_reader.audiobook_bundle_response(
            audio.files, read, session_factory=audio.sessions, user_id="alice"
        )

        async def unexpected_send(message):
            pytest.fail("headers were sent before validated projection/readmission")

        task = asyncio.create_task(response.stream_response(unexpected_send))
        try:
            assert await asyncio.to_thread(entered.wait, 20)
            task.cancel()
            await asyncio.sleep(0)
            task.cancel()
            await asyncio.sleep(0)
            assert not task.done()
            assert audio.budget.used_bytes > 0
            assert audio.files.read_cache.used_bytes >= bundle_reader.projection_charge(
                read
            )
            assert audio.engine.pool.checkedout() == 0
            release.set()
            with pytest.raises(asyncio.CancelledError):
                await asyncio.wait_for(task, 20)
        finally:
            release.set()
            await asyncio.gather(task, return_exceptions=True)
        assert audio.budget.used_bytes == 0
        assert not list(audio.files.workspaces.root.iterdir())
