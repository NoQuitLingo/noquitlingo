from unittest.mock import MagicMock

import pytest

from app.api.routers.content_interfaces import audiobook
from app.main import app
from app.services.content_providers.audiobook_provider import AudiobookProvider
from app.services.transcription import TranscriptionResult, TranscriptionSegment


@pytest.fixture
async def audiobook_authority(audiobook_transcription_service):
    from app.models.content.content_publication_orm import ContentPublication
    from tests.helpers.audiobook_access import seed_private_audiobook

    sessions = audiobook_transcription_service.session_factory
    # Managed/legacy discrimination is a live SQL publication lookup even for
    # this legacy operator book; absence of a table is not an unversioned book.
    async with sessions.kw["bind"].begin() as connection:
        await connection.run_sync(ContentPublication.__table__.create)
    async with sessions() as db:
        await seed_private_audiobook(db, book_id="test_book", owners=("default_user",))
        await db.commit()
    return sessions


@pytest.mark.asyncio
async def test_transcribe_audiobook_endpoint(
    client,
    tmp_path,
    monkeypatch,
    audiobook_transcription_service,
    audiobook_authority,
):
    book_dir = tmp_path / "test_book"
    book_dir.mkdir()
    audio = book_dir / "chapter1.mp3"
    audio.write_bytes(b"test audio")
    provider = AudiobookProvider()
    monkeypatch.setattr(provider, "AUDIOBOOK_DIR", tmp_path)
    monkeypatch.setattr(audiobook, "get_audiobook_provider", lambda: provider)
    engine = MagicMock()
    engine.is_available.return_value = True
    engine.transcribe.return_value = TranscriptionResult(
        segments=[
            TranscriptionSegment(start_time=0.0, end_time=1.5, text="Hello"),
            TranscriptionSegment(start_time=1.5, end_time=3.0, text="World"),
        ],
        full_text="Hello World",
        duration=3.0,
    )
    monkeypatch.setattr(audiobook, "get_default_engine", lambda **_: engine)
    app.dependency_overrides[audiobook.get_audiobook_transcription_service] = lambda: (
        audiobook_transcription_service
    )
    app.dependency_overrides[audiobook.get_async_session_factory] = lambda: (
        audiobook_authority
    )

    before = await client.get("/api/content/audiobook/test_book/transcription?track=0")
    assert before.json() == {"subtitle_revision": "missing", "job": None}
    response = await client.post("/api/content/audiobook/test_book/transcribe?track=0")
    assert response.status_code == 200
    assert response.json()["status"] == "pending"
    assert set(response.json()) == {"status", "job"}
    # ASGI transport executes the real background task; no second manual call.
    subtitle = audio.with_suffix(".srt").read_text(encoding="utf-8")
    assert "00:00:00,000 --> 00:00:01,500\nHello" in subtitle
    assert "00:00:01,500 --> 00:00:03,000\nWorld" in subtitle
    status = await client.get("/api/content/audiobook/test_book/transcription?track=0")
    body = status.json()
    assert body["job"]["status"] == "completed"
    assert body["job"]["id"] == response.json()["job"]["id"]
    assert body["job"]["completed_at"].endswith("Z")
    assert (
        body["subtitle_revision"]
        == provider._fetch_sync(book_id="test_book", track_index=0).metadata[
            "subtitle_revision"
        ]
    )
    assert len(body["subtitle_revision"]) == 64
    assert str(tmp_path) not in status.text
    assert (
        await client.post("/api/content/audiobook/test_book/transcribe?track=0")
    ).status_code == 409
    assert (
        await client.get("/api/content/audiobook/test_book/transcription?track=9")
    ).status_code == 404
