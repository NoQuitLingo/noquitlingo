# ruff: noqa: F811 -- shared isolated SQL/storage/ASR fixtures
"""Explicit reuse shares verified timed text, never jobs, access or account choices."""

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import func, select

from app.api.routers.content_interfaces import audiobook
from app.models.content.audiobook_transcript_orm import (
    AudiobookGeneratedTranscript as Evidence,
)
from app.services.content.audiobook.managed_audiobook_bundle import (
    resolve_audiobook_bundle,
)
from tests.integration.test_library_entries import library_database  # noqa: F401
from tests.integration.test_managed_audiobook_upload import audio  # noqa: F401
from tests.integration.test_managed_audiobook_transcription import (
    ReusableEngine,
    asr,  # noqa: F401
)
from tests.integration.test_managed_audiobook_bundle import route
from tests.integration.test_managed_audiobook_routes import AUTH
from tests.test_audiobook_upload_session_unit import _pcm_wav_bytes

pytestmark = pytest.mark.integration


def no_io(*_args, **_kwargs):
    pytest.fail("compatible normalized transcript reuse touched audio or workspace")


@pytest.mark.asyncio
async def test_explicit_reuse_gets_own_job_without_io_and_force_preserves_others_choice(
    asr, monkeypatch
):
    engine = ReusableEngine(asr.audio, text="First verified result")
    first = await asr.owner.start(await asr.read(), user_id="alice", engine=engine)
    await asr.idle()
    assert await asr.job(first.id) == ("completed", None)
    selected = (await asr.read()).selected
    assert selected is not None and len(engine.calls) == 1
    assert (await asr.read("bob")).selected is None

    with monkeypatch.context() as patch:
        patch.setattr(asr.audio.files, "stream", no_io)
        patch.setattr(asr.audio.files.workspaces, "acquire", no_io)
        second = await asr.owner.start(
            await asr.read("bob"), user_id="bob", engine=engine
        )
        await asr.idle()
        assert second.id != first.id
        assert await asr.job(second.id) == ("completed", None)
        assert (await asr.read("bob")).selected == selected
        assert len(engine.calls) == 1

    engine.text = "Bob forced a fresh generation"
    forced = await asr.owner.start(
        await asr.read("bob"), user_id="bob", engine=engine, force=True
    )
    await asr.idle()
    assert await asr.job(forced.id) == ("completed", None)
    assert len(engine.calls) == 2
    assert (await asr.read()).selected == selected
    assert (await asr.read("bob")).selected.document.id != selected.document.id
    async with asr.audio.sessions() as db:
        assert await db.scalar(select(func.count()).select_from(Evidence)) == 2
    async with AsyncClient(
        transport=ASGITransport(app=asr.app), base_url="http://test"
    ) as client:
        alice = await client.get(route(asr.book), headers=AUTH)
        bob = await client.get(route(asr.book), headers={"x-user": "bob"})
        assert alice.json()["full_text"] == "First verified result"
        assert bob.json()["full_text"] == "Bob forced a fresh generation"


@pytest.mark.asyncio
async def test_equal_verified_recording_in_distinct_edition_reuses_only_text_after_withdrawal(
    asr, monkeypatch
):
    engine = ReusableEngine(asr.audio)
    first_read = await asr.read()
    first = await asr.owner.start(first_read, user_id="alice", engine=engine)
    await asr.idle()
    assert await asr.job(first.id) == ("completed", None)
    selected = (await asr.read()).selected
    # A distinct accepted package/edition, not a hash-only acquisition endpoint.
    other = await asr.audio.ready(
        await asr.audio.receive(
            "bob", inputs={"different-edition.wav": _pcm_wav_bytes()}
        ),
        "bob",
    )
    assert other.item_id != asr.book
    async with asr.audio.sessions() as db:
        read = await resolve_audiobook_bundle(
            db, user_id="bob", book_id=other.item_id, track_index=0
        )
        assert read.media.media.object_sha256 == first_read.media.media.object_sha256
        assert read.media.directory.revision != first_read.media.directory.revision
        with pytest.raises(FileNotFoundError):
            await resolve_audiobook_bundle(
                db, user_id="alice", book_id=other.item_id, track_index=0
            )
    await asr.audio.remove(asr.book)
    with pytest.raises(FileNotFoundError):
        await asr.read()
    with monkeypatch.context() as patch:
        patch.setattr(asr.audio.files, "stream", no_io)
        patch.setattr(asr.audio.files.workspaces, "acquire", no_io)
        reused = await asr.owner.start(read, user_id="bob", engine=engine)
        await asr.idle()
        assert await asr.job(reused.id) == ("completed", None)
        assert len(engine.calls) == 1
        async with asr.audio.sessions() as db:
            current = await resolve_audiobook_bundle(
                db, user_id="bob", book_id=other.item_id, track_index=0
            )
        assert current.selected.id != selected.id
        assert current.selected.identity != selected.identity
        assert current.selected.document == selected.document


@pytest.mark.asyncio
@pytest.mark.parametrize("incompatible", ["profile", "request_override"])
async def test_engine_profile_changes_and_private_provider_overrides_cannot_consume_shared_result(
    asr, monkeypatch, incompatible
):
    engine = ReusableEngine(asr.audio, text="Shared compatible result")
    monkeypatch.setattr(
        audiobook, "_resolve_audiobook_transcription_engine", lambda *_: engine
    )
    async with AsyncClient(
        transport=ASGITransport(app=asr.app), base_url="http://test"
    ) as client:
        root = f"/api/content/audiobook/{asr.book}/transcribe"
        first = await client.post(root, headers=AUTH, json={})
        assert first.status_code == 200
        await asr.idle()
        assert await asr.job(first.json()["job"]["id"]) == ("completed", None)
        engine.text = "Different requested generation"
        if incompatible == "profile":
            engine.reuse_fingerprint = "e" * 64
        payload = (
            {
                "remote_url": "https://private-provider.invalid/asr",
                "api_key": "synthetic-private-key",
            }
            if incompatible == "request_override"
            else {}
        )
        second = await client.post(root, headers={"x-user": "bob"}, json=payload)
        assert second.status_code == 200
        await asr.idle()
        assert await asr.job(second.json()["job"]["id"]) == ("completed", None)
        assert len(engine.calls) == 2
        assert (await asr.read()).selected.document != (
            await asr.read("bob")
        ).selected.document
        async with asr.audio.sessions() as db:
            assert await db.scalar(select(func.count()).select_from(Evidence)) == (
                2 if incompatible == "profile" else 1
            )
