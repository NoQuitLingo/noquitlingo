# ruff: noqa: F811 -- shared SQLite/PostgreSQL and storage fixture owners
"""Real private source admission, existing-publication choice, and readback."""

import asyncio
from datetime import datetime, timezone
from threading import Event
from types import SimpleNamespace

from httpx import ASGITransport, AsyncClient
import pytest
import pytest_asyncio
from sqlalchemy import delete, event, func, select

from app.models.content.audiobook_orm import (
    AudiobookPreparedTranscript as Publication,
    AudiobookSubscription,
    AudiobookTranscriptionJob as Job,
)
from app.models.content.audiobook_transcript_orm import (
    AudiobookTranscriptSelection as Selection,
)
from app.models.content.audiobook_transcript_selection_schemas import (
    AudiobookTranscriptSelectionRequest,
)
from app.models.content.content_orm import SourceItem
from app.models.content.library_entry_orm import LibraryEntry
from app.services.content.audiobook import transcript_selection as choice
from app.services.content.audiobook.audiobook_identity import (
    build_local_audiobook_track_id,
)
from app.services.content.audiobook.managed_audiobook_bundle import (
    resolve_audiobook_bundle,
)
from app.services.content.audiobook.managed_transcription import (
    ManagedAudiobookTranscription,
)
from app.services.content.audiobook.normalized_transcripts import (
    TranscriptIdentity,
    persist_transcript_document,
    publish_normalized_transcript,
    replace_transcript_selection,
    selected_transcript,
)
from app.services.content.audiobook.transcript_document import (
    prepare_transcript_document,
)
from app.models.content.audiobook_transcript_schemas import AudiobookTranscriptSegment
from app.services.content.core.library_entries import include_verified_item
from app.services.transcription import (
    BaseTranscriptionEngine,
    TranscriptionResult,
    TranscriptionSegment,
)
from app.services.transcription.job_limiter import BoundedJobLimiter
from tests.integration.test_library_entries import library_database  # noqa: F401
from tests.integration.test_managed_audiobook_upload import audio  # noqa: F401
from tests.integration.test_managed_audiobook_routes import (
    product_app,
    assert_private,
    AUTH,
)
from tests.integration.test_rss_audiobook_transcripts import rss  # noqa: F401
from tests.test_audiobook_upload_session_unit import _pcm_wav_bytes

pytestmark = pytest.mark.integration


@pytest_asyncio.fixture(params=["managed", "rss"], loop_scope="function")
async def scope(rss, request):
    audio = rss.audio
    if request.param == "rss":
        book, track = rss.book, rss.track
        revision = rss.source.media_revision
        owner, read = rss.owner, rss.read
        source = await read()
        item_id = source.membership[0]
        language = source.language
    else:
        ready = await audio.ready(await audio.receive())
        book = ready.item_id
        item_id = ready.source_item_id
        track = build_local_audiobook_track_id(book, 0)
        async with audio.sessions() as db:
            await include_verified_item(db, user_id="bob", item_id=item_id)
            await db.commit()
        owner = ManagedAudiobookTranscription(
            audio.files,
            audio.sessions,
            BoundedJobLimiter(max_concurrent=1, max_queued=1),
        )

        async def read(user="alice"):
            async with audio.sessions() as db:
                return await resolve_audiobook_bundle(
                    db, user_id=user, book_id=book, track_index=0
                )

        source = await read()
        revision, language = source.media.directory.revision, "und"
    async with AsyncClient(
        transport=ASGITransport(app=rss.app), base_url="http://test"
    ) as client:
        try:
            yield SimpleNamespace(
                audio=audio,
                rss=rss,
                client=client,
                kind=request.param,
                book=book,
                track=track,
                identity=TranscriptIdentity(book, track, revision),
                language=language,
                item_id=item_id,
                owner=owner,
                read=read,
                root=f"/api/content/audiobook/books/{book}/chapters/{track}",
            )
        finally:
            if request.param == "managed":
                await owner.aclose()


async def publish(scope, text, *, identity=None, language=None):
    prepared = prepare_transcript_document(
        [AudiobookTranscriptSegment(start_time=-0.1, end_time=1.2, text=text)]
    )
    async with scope.audio.sessions() as db:
        document = await persist_transcript_document(db, prepared)
        publication = await publish_normalized_transcript(
            db,
            identity=identity or scope.identity,
            language=language or scope.language,
            document=document,
        )
        # Tied dates exercise the ID tiebreaker across all pages.
        row = await db.get(Publication, publication.id)
        row.created_at = datetime(2025, 1, 1, tzinfo=timezone.utc)
        await db.commit()
        return publication


async def selected(scope, user="alice"):
    async with scope.audio.sessions() as db:
        return await selected_transcript(db, user_id=user, identity=scope.identity)


async def select_direct(scope, publication, *, user="alice", expected=None):
    async with scope.audio.sessions() as db:
        await replace_transcript_selection(
            db, user_id=user, publication=publication, expected_publication_id=expected
        )
        await db.commit()


def payload(scope, publication, expected=None):
    return {
        "source_revision": scope.identity.source_revision,
        "publication_id": publication.id,
        "expected_publication_id": expected,
    }


@pytest.mark.asyncio
async def test_bounded_list_contains_only_current_source_language_metadata_and_never_chooses(
    scope,
):
    publications = [await publish(scope, f"private timed cue {i}") for i in range(5)]
    await select_direct(scope, publications[0])
    excluded = [
        await publish(
            scope,
            "wrong source",
            identity=TranscriptIdentity(scope.book, scope.track, "a" * 64),
        ),
        await publish(
            scope,
            "wrong track",
            identity=TranscriptIdentity(
                scope.book, "different-track", scope.identity.source_revision
            ),
        ),
        await publish(scope, "wrong language", language="ja"),
    ]
    async with scope.audio.sessions() as db:
        db.add(
            Publication(
                id="legacy-only",
                book_id=scope.book,
                track_id=scope.track,
                source_revision=scope.identity.source_revision,
                transcript_revision="b" * 64,
                language=scope.language,
                storage_key="private-legacy-path.srt",
            )
        )
        await db.commit()
    queries = []

    def metadata_only(_conn, _cursor, statement, *_):
        if statement.lstrip().upper().startswith("SELECT"):
            assert (
                "content_json" not in statement
                and "content_text" not in statement
                and "storage_key" not in statement
            )
            queries.append(statement)

    event.listen(scope.audio.engine.sync_engine, "before_cursor_execute", metadata_only)
    try:
        after = None
        seen = []
        while True:
            response = await scope.client.get(
                scope.root + "/transcripts",
                headers=AUTH,
                params={"limit": 2, **({"after": after} if after else {})},
            )
            assert response.status_code == 200, response.text
            assert_private(response)
            page = response.json()
            assert page["selected_publication_id"] == publications[0].id
            assert page["default_publication_id"] is None
            assert page["source_revision"] == scope.identity.source_revision
            assert len(page["items"]) <= 2
            for item in page["items"]:
                assert set(item) == {
                    "publication_id",
                    "transcript_revision",
                    "language",
                    "segment_count",
                    "created_at",
                }
                assert item["segment_count"] == 1
                assert item["created_at"].endswith("Z")
                seen.append(item["publication_id"])
            after = page["next_cursor"]
            if after is None:
                break
        assert seen == sorted((p.id for p in publications), reverse=True)
        for bad in (*excluded, SimpleNamespace(id="legacy-only")):
            denied = await scope.client.get(
                scope.root + "/transcripts", headers=AUTH, params={"after": bad.id}
            )
            assert denied.status_code == 409
        bob = await scope.client.get(
            scope.root + "/transcripts", headers={"x-user": "bob"}
        )
        assert bob.json()["selected_publication_id"] is None
    finally:
        event.remove(
            scope.audio.engine.sync_engine, "before_cursor_execute", metadata_only
        )
    assert queries and await selected(scope) == publications[0]
    assert await selected(scope, "bob") is None
    assert scope.audio.engine.pool.checkedout() == 0


@pytest.mark.asyncio
async def test_explicit_http_choice_private_readback_replay_and_stale_basis(scope):
    old, new, other = [
        await publish(scope, text)
        for text in ("retained old text", "chosen new text", "other account text")
    ]
    await select_direct(scope, old)
    await select_direct(scope, other, user="bob")
    command = payload(scope, new, old.id)
    for _ in range(2):
        response = await scope.client.put(
            scope.root + "/transcript-selection", headers=AUTH, json=command
        )
        assert response.status_code == 200, response.text
        assert_private(response)
        assert response.json()["selected"]["publication_id"] == new.id
    assert await selected(scope) == new
    assert await selected(scope, "bob") == other
    stale = await scope.client.put(
        scope.root + "/transcript-selection",
        headers=AUTH,
        json=payload(scope, old, old.id),
    )
    assert stale.status_code == 409
    assert await selected(scope) == new
    if scope.kind == "rss":
        actual = await scope.client.get(scope.root + "/transcription", headers=AUTH)
        assert actual.status_code == 200, actual.text
        assert actual.json()["segments"] == [
            {"start_time": -0.1, "end_time": 1.2, "text": "chosen new text"}
        ]
    else:
        actual = await scope.client.get(
            f"/api/content/audiobook/{scope.book}?track=0", headers=AUTH
        )
        assert actual.status_code == 200, actual.text
        assert actual.json()["full_text"] == "chosen new text"
        assert (
            actual.json()["metadata"]["source_revision"]
            == scope.identity.source_revision
        )
        assert actual.json()["metadata"]["subtitle_revision"] == new.transcript_revision
    async with scope.audio.sessions() as db:
        assert await db.scalar(select(func.count()).select_from(Job)) == 0
    assert scope.audio.engine.pool.checkedout() == 0


@pytest.mark.asyncio
async def test_unauthorized_or_incompatible_choice_cannot_mutate_or_start_byte_work(
    scope, monkeypatch
):
    own = await publish(scope, "valid")
    foreign = await publish(
        scope,
        "foreign",
        identity=TranscriptIdentity(
            "other-book", scope.track, scope.identity.source_revision
        ),
    )
    wrong_language = await publish(scope, "wrong language", language="ja")

    def no_bytes(*_a, **_kw):
        pytest.fail("transcript selection opened provider/file bytes")

    monkeypatch.setattr(scope.audio.files.storage, "open_read", no_bytes)
    monkeypatch.setattr(scope.audio.files, "materialize", no_bytes)
    for selected_id in (foreign.id, wrong_language.id, "unknown"):
        result = await scope.client.put(
            scope.root + "/transcript-selection",
            headers=AUTH,
            json={**payload(scope, own), "publication_id": selected_id},
        )
        assert result.status_code == 404
    result = await scope.client.put(
        scope.root + "/transcript-selection",
        headers=AUTH,
        json={**payload(scope, own), "source_revision": "f" * 64},
    )
    assert result.status_code == 409
    for headers, status in (({}, 401), ({"x-user": "outsider"}, 404)):
        assert (
            await scope.client.get(scope.root + "/transcripts", headers=headers)
        ).status_code == status
        assert (
            await scope.client.put(
                scope.root + "/transcript-selection",
                headers=headers,
                json=payload(scope, own),
            )
        ).status_code == status
    assert await selected(scope) is None
    assert await selected(scope, "bob") is None
    scope.rss.app.state.content_upload_module = None
    for method, suffix, kwargs in (
        ("GET", "/transcripts", {}),
        ("PUT", "/transcript-selection", {"json": payload(scope, own)}),
    ):
        assert (
            await scope.client.request(
                method, scope.root + suffix, headers=AUTH, **kwargs
            )
        ).status_code == 503


@pytest.mark.asyncio
async def test_cancellation_drains_the_whole_choice_commit_and_pool_checkout(
    scope, monkeypatch
):
    target = await publish(scope, "committed after caller retired")
    entered, release = asyncio.Event(), asyncio.Event()
    real = choice.replace_transcript_selection

    async def blocked(*args, **kwargs):
        result = await real(*args, **kwargs)
        entered.set()
        await release.wait()
        return result

    monkeypatch.setattr(choice, "replace_transcript_selection", blocked)
    task = asyncio.create_task(
        choice.select_transcript(
            scope.audio.sessions,
            user_id="alice",
            book_id=scope.book,
            track_id=scope.track,
            payload=AudiobookTranscriptSelectionRequest(**payload(scope, target)),
        )
    )
    try:
        await asyncio.wait_for(entered.wait(), 10)
        task.cancel()
        await asyncio.sleep(0)
        task.cancel()
        await asyncio.sleep(0)
        assert not task.done() and scope.audio.engine.pool.checkedout() == 1
    finally:
        release.set()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert scope.audio.engine.pool.checkedout() == 0
    assert await selected(scope) == target


@pytest.mark.asyncio
async def test_postgres_withdrawal_lock_wait_rechecks_current_admission(
    scope, library_database, monkeypatch
):
    engine, sessions = library_database
    if engine.dialect.name != "postgresql":
        pytest.skip(
            "PostgreSQL item-lock interleaving; ordinary denial also covered on SQLite"
        )
    target = await publish(scope, "must never select after withdrawal")
    waiting = asyncio.Event()

    def started(_conn, _cursor, statement, *_):
        if "FOR UPDATE" in statement:
            waiting.set()

    event.listen(scope.audio.engine.sync_engine, "before_cursor_execute", started)
    task = None
    try:
        async with sessions() as holder:
            await holder.execute(
                select(SourceItem.id)
                .where(SourceItem.id == scope.item_id)
                .with_for_update()
            )
            task = asyncio.create_task(
                scope.client.put(
                    scope.root + "/transcript-selection",
                    headers=AUTH,
                    json=payload(scope, target),
                )
            )
            await asyncio.wait_for(waiting.wait(), 10)
            assert not task.done()
            if scope.kind == "rss":
                await holder.execute(
                    delete(AudiobookSubscription).where(
                        AudiobookSubscription.user_id == "alice",
                        AudiobookSubscription.feed_id == scope.rss.feed_id,
                    )
                )
            else:
                entry = await holder.scalar(
                    select(LibraryEntry).where(
                        LibraryEntry.user_id == "alice",
                        LibraryEntry.source_item_id == scope.item_id,
                    )
                )
                entry.status = "removed"
                entry.removed_at = datetime.now(timezone.utc)
            await holder.commit()
        response = await asyncio.wait_for(task, 10)
        assert response.status_code == 404, response.text
    finally:
        event.remove(scope.audio.engine.sync_engine, "before_cursor_execute", started)
        if task is not None and not task.done():
            await asyncio.gather(task, return_exceptions=True)
    assert await selected(scope) is None
    assert scope.audio.engine.pool.checkedout() == 0


class ControlledEngine(BaseTranscriptionEngine):
    name = "choice-race-fixture"
    supports_url_input = True

    def __init__(self):
        self.entered, self.release = Event(), Event()

    def transcribe(self, source):
        self.entered.set()
        assert self.release.wait(20)
        return TranscriptionResult(
            [TranscriptionSegment(0, 1, "late generated cue")],
            "late generated cue",
            1,
            "en",
        )


@pytest.mark.asyncio
async def test_explicit_choice_wins_over_already_running_asr(scope):
    old, chosen = [await publish(scope, text) for text in ("old", "explicitly chosen")]
    await select_direct(scope, old)
    engine = ControlledEngine()
    accepted = await scope.owner.start(
        await scope.read(), user_id="alice", engine=engine, force=True
    )
    try:
        assert await asyncio.to_thread(engine.entered.wait, 10)
        assert scope.audio.engine.pool.checkedout() == 0
        response = await scope.client.put(
            scope.root + "/transcript-selection",
            headers=AUTH,
            json=payload(scope, chosen, old.id),
        )
        assert response.status_code == 200, response.text
    finally:
        engine.release.set()
        await asyncio.gather(*tuple(scope.owner._tasks), return_exceptions=True)
        while scope.owner._cleanup:
            await asyncio.gather(*tuple(scope.owner._cleanup), return_exceptions=True)
    assert await selected(scope) == chosen
    async with scope.audio.sessions() as db:
        assert (await db.get(Job, accepted.id)).status == "failed"
    assert scope.audio.engine.pool.checkedout() == 0


@pytest.mark.asyncio
async def test_imported_default_is_disclosed_without_initializing_or_replacing_private_choice(
    audio,
):
    ready = await audio.ready(
        await audio.receive(
            kind="folder",
            inputs={
                "1.wav": _pcm_wav_bytes(),
                "1.srt": b"1\n00:00:00,000 --> 00:00:00,100\nImported words\n",
            },
        )
    )
    book, track = ready.item_id, build_local_audiobook_track_id(ready.item_id, 0)
    async with audio.sessions() as db:
        read = await resolve_audiobook_bundle(
            db, user_id="alice", book_id=book, track_index=0
        )
    root = f"/api/content/audiobook/books/{book}/chapters/{track}"
    async with AsyncClient(
        transport=ASGITransport(app=product_app(audio)), base_url="http://test"
    ) as client:
        response = await client.get(root + "/transcripts", headers=AUTH)
        assert response.status_code == 200, response.text
        data = response.json()
        assert data["selected_publication_id"] is None
        assert data["default_publication_id"] == read.default.id
        assert [item["publication_id"] for item in data["items"]] == [read.default.id]
        async with audio.sessions() as db:
            assert await db.scalar(select(func.count()).select_from(Selection)) == 0
        response = await client.put(
            root + "/transcript-selection",
            headers=AUTH,
            json={
                "source_revision": read.media.directory.revision,
                "publication_id": read.default.id,
                "expected_publication_id": None,
            },
        )
        assert response.status_code == 200, response.text
        assert response.json()["selected"]["publication_id"] == read.default.id
        actual = await client.get(
            f"/api/content/audiobook/{book}?track=0", headers=AUTH
        )
        assert actual.status_code == 200, actual.text
        assert actual.json()["full_text"] == "Imported words"
