"""Private indexed metadata and real HTTP byte admission, including hot tokens."""

from urllib.parse import parse_qs, urlsplit

from fastapi import FastAPI, HTTPException, Request, Response
from httpx import ASGITransport, AsyncClient
import pytest
from sqlalchemy import event, inspect, select

from app.api.routers.content_interfaces import audiobook
from app.models.orm import ContentProgressCursor, SourceItem
from app.models.content.content_upload_orm import ContentUploadAsset
from app.services.content.audiobook.audiobook_playback_token_service import (
    create_audiobook_playback_token,
)
from app.services.content.core.library_entries import remove_library_entry
from tests.helpers.audiobook_access import seed_private_audiobook
from tests.helpers.content_upload_fixtures import create_content_upload_runtime


@pytest.fixture
async def runtime(tmp_path, monkeypatch):
    runtime = await create_content_upload_runtime(tmp_path)
    monkeypatch.setattr(
        audiobook.settings, "SECRET_KEY", "private-audio-fixture-signing-key-only" * 2
    )
    try:
        yield runtime
    finally:
        await runtime.close()


@pytest.mark.asyncio
async def test_catalog_details_and_tracks_are_private_index_reads_without_files(
    runtime, monkeypatch
):
    ready_id = "12345678-1234-4567-89ab-123456789abc"
    processing_id = "22345678-1234-4567-89ab-123456789abc"
    async with runtime.session_factory() as db:
        operator = await seed_private_audiobook(
            db, book_id="operator", title="A Operator", owners=("alice",)
        )
        ready = await seed_private_audiobook(
            db,
            book_id=f"managed-{ready_id}",
            title="B Managed",
            owners=("alice",),
            asset_id=ready_id,
        )
        await seed_private_audiobook(
            db,
            book_id=f"managed-{processing_id}",
            owners=("alice",),
            asset_id=processing_id,
            asset_status="indexing",
        )
        await seed_private_audiobook(db, book_id="unassigned", owners=())
        await seed_private_audiobook(db, book_id="bob-book", owners=("bob",))
        await db.commit()
        allowed = {operator.id, ready.id}
    monkeypatch.setattr(
        audiobook,
        "get_audiobook_provider",
        lambda: pytest.fail("metadata read instantiated a file provider"),
    )
    assert (
        await audiobook.list_audiobooks(
            user_id=None, session_factory=runtime.session_factory
        )
        == []
    )
    loaded = []

    def on_load(item, context):
        loaded.append(item.id)
        assert {"detail_json", "resources_json"} <= inspect(item).unloaded

    event.listen(SourceItem, "load", on_load)
    try:
        response = Response()
        catalog = await audiobook.list_audiobooks(
            response=response, user_id="alice", session_factory=runtime.session_factory
        )
        assert [item["id"] for item in catalog] == ["operator", f"managed-{ready_id}"]
        assert all(not any(key.startswith("_") for key in item) for item in catalog)
        assert response.headers["cache-control"] == "private, no-store"
        page = await audiobook.get_audiobook_library(
            Response(),
            limit=1,
            offset=1,
            user_id="alice",
            session_factory=runtime.session_factory,
        )
        assert page.total == 2 and [item.id for item in page.items] == [
            f"managed-{ready_id}"
        ]
        assert (
            await audiobook.get_audiobook_book(
                "operator", user_id="alice", session_factory=runtime.session_factory
            )
        ).chapters[0].track_index == 0
        assert (
            await audiobook.get_tracks(
                "operator", user_id="alice", session_factory=runtime.session_factory
            )
        )[0]["title"] == "Track 1"
        for account in (None, "bob"):
            with pytest.raises(HTTPException) as denied:
                await audiobook.get_audiobook_book(
                    "operator", user_id=account, session_factory=runtime.session_factory
                )
            assert denied.value.status_code == 404
    finally:
        event.remove(SourceItem, "load", on_load)
    # Scalar metadata projections do not need ORM materialization. Any ORM row
    # used by this read must still be admitted and exclude the content payload.
    assert set(loaded) <= allowed


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "has_subtitles_present, expected", [(False, True), (True, False)]
)
async def test_catalog_projection_preserves_missing_versus_null_subtitle_flag(
    runtime, has_subtitles_present, expected
):
    from app.services.content.audiobook.audiobook_access import list_local_audiobooks

    async with runtime.session_factory() as db:
        item = await seed_private_audiobook(db, book_id="nullable", owners=("alice",))
        detail = {**item.detail_json, "transcript_status": "completed"}
        detail.pop("has_subtitles", None)
        if has_subtitles_present:
            detail["has_subtitles"] = None
        item.detail_json = detail
        await db.commit()
    async with runtime.session_factory() as db:
        items, total = await list_local_audiobooks(db, user_id="alice")
    assert total == 1
    assert items[0]["has_subtitles"] is expected


@pytest.mark.asyncio
@pytest.mark.parametrize("retire", ["entry", "asset"])
async def test_scoped_token_checks_current_membership_and_ready_asset(runtime, retire):
    asset_id = "12345678-1234-4567-89ab-123456789abc"
    book_id = f"managed-{asset_id}"
    async with runtime.session_factory() as db:
        item = await seed_private_audiobook(
            db, book_id=book_id, owners=("alice", "bob"), asset_id=asset_id
        )
        await db.commit()
        item_id = item.id
    token, _ = create_audiobook_playback_token(
        user_id="alice", book_id=book_id, purpose="audio", track_index=0
    )
    args = dict(
        session_factory=runtime.session_factory,
        book_id=book_id,
        user_id=None,
        media_token=token,
        purpose="audio",
        track=0,
    )
    await audiobook._require_media_access(**args)
    with pytest.raises(HTTPException) as mismatch:
        await audiobook._require_media_access(**{**args, "user_id": "bob"})
    assert mismatch.value.status_code == 404
    async with runtime.session_factory() as db:
        if retire == "entry":
            await remove_library_entry(db, user_id="alice", item_id=item_id)
        else:
            asset = await db.get(ContentUploadAsset, asset_id)
            asset.status = "removed"
        await db.commit()
    with pytest.raises(HTTPException) as denied:
        await audiobook._require_media_access(**args)
    assert denied.value.status_code == 404
    if retire == "entry":
        await audiobook._require_book_access(
            session_factory=runtime.session_factory,
            book_id=book_id,
            user_id="bob",
            track=0,
        )


@pytest.mark.asyncio
async def test_http_audio_cover_and_later_ranges_recheck_withdrawal_without_deleting_history(
    runtime, tmp_path, monkeypatch
):
    audio_path = tmp_path / "audio.mp3"
    audio_bytes = b"0123456789abcdef"
    audio_path.write_bytes(audio_bytes)
    cover_path = tmp_path / "cover.png"
    cover_path.write_bytes(b"fixture-cover")
    async with runtime.session_factory() as db:
        item = await seed_private_audiobook(
            db, book_id="operator", owners=("alice", "bob")
        )
        db.add(
            ContentProgressCursor(
                user_id="alice",
                source_type="audiobook",
                content_id="operator",
                position_seconds=4,
                duration_seconds=20,
            )
        )
        await db.commit()
        item_id = item.id

    calls = []

    class Provider:
        def get_audio_file(self, book_id, track):
            assert runtime.engine.pool.checkedout() == 0, (
                "file work retained the only DB connection"
            )
            assert book_id == "operator" and track == 0
            calls.append("audio")
            return audio_path, "audio/mpeg"

        def get_cover_file(self, book_id):
            assert runtime.engine.pool.checkedout() == 0
            assert book_id == "operator"
            calls.append("cover")
            return cover_path, "image/png"

    monkeypatch.setattr(audiobook, "get_audiobook_provider", Provider)
    app = FastAPI()
    app.include_router(audiobook.router)

    def account(request: Request):
        return request.headers.get("x-fixture-account")

    app.dependency_overrides[audiobook.get_current_user_id] = account
    app.dependency_overrides[audiobook.get_optional_current_user_id] = account
    app.dependency_overrides[audiobook.get_async_session_factory] = lambda: (
        runtime.session_factory
    )
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://fixture"
    ) as client:
        capabilities = {}
        for user in ("alice", "bob"):
            response = await client.get(
                "/api/content/audiobook/operator/media-access",
                headers={"x-fixture-account": user},
            )
            assert response.status_code == 200
            capabilities[user] = response.json()
        alice_audio = capabilities["alice"]["audio_url"]
        alice_cover = capabilities["alice"]["cover_url"]
        token = parse_qs(urlsplit(alice_audio).query)["media_token"][0]
        head = await client.head(alice_audio)
        assert head.status_code == 200 and head.content == b""
        assert int(head.headers["content-length"]) == len(audio_bytes)
        response = await client.get(alice_audio, headers={"Range": "bytes=3-7"})
        assert response.status_code == 206 and response.content == audio_bytes[3:8]
        assert response.headers["cache-control"] == "private, no-store"
        assert (await client.get(alice_cover)).content == b"fixture-cover"
        assert (
            await client.get(
                f"/api/content/audiobook/operator/cover?media_token={token}"
            )
        ).status_code == 404
        assert (
            await client.get(alice_audio, headers={"x-fixture-account": "bob"})
        ).status_code == 404
        async with runtime.session_factory() as db:
            await remove_library_entry(db, user_id="alice", item_id=item_id)
            await db.commit()
        before = len(calls)
        for method, url in (
            ("GET", alice_audio),
            ("HEAD", alice_audio),
            ("GET", alice_cover),
            ("HEAD", alice_cover),
        ):
            assert (
                await client.request(method, url, headers={"Range": "bytes=8-"})
            ).status_code == 404
        assert len(calls) == before
        assert (
            await client.get(
                capabilities["bob"]["audio_url"], headers={"Range": "bytes=8-"}
            )
        ).content == audio_bytes[8:]
    async with runtime.session_factory() as db:
        assert (await db.scalar(select(ContentProgressCursor))).position_seconds == 4
