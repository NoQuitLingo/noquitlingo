from types import SimpleNamespace

import pytest
from fastapi import BackgroundTasks, HTTPException

from app.api.routers.content_interfaces import audiobook as router
from app.models.content.content_schemas import ContentBlock, ContentBundle


def _install_provider(monkeypatch, provider):
    monkeypatch.setattr(router, "AudiobookProvider", provider.__class__)
    monkeypatch.setattr(
        router.content_service,
        "_providers",
        {"audiobook": provider},
        raising=False,
    )


@pytest.mark.asyncio
async def test_get_audiobook_provider_and_list_tracks_audio(tmp_path, monkeypatch):
    audio_file = tmp_path / "track1.mp3"
    audio_file.write_bytes(b"audio")

    class _Provider:
        def list_audiobooks(self):
            return [{"id": "book-1"}]

        def get_tracks(self, _book_id):
            return [{"index": 0, "title": "Track 1"}]

        def get_audio_file(self, _book_id, _track):
            return audio_file, "audio/mpeg"

    provider = _Provider()
    _install_provider(monkeypatch, provider)

    assert router.get_audiobook_provider() is provider

    listed = await router.list_audiobooks()
    assert listed[0]["id"] == "book-1"

    tracks = await router.get_tracks("book-1")
    assert tracks[0]["title"] == "Track 1"

    audio_resp = await router.get_audio("book-1", track=0)
    assert audio_resp.media_type == "audio/mpeg"

    head_resp = await router.head_audio("book-1", track=0)
    assert head_resp.headers["accept-ranges"] == "bytes"
    assert head_resp.headers["content-length"] == str(audio_file.stat().st_size)


@pytest.mark.asyncio
async def test_audiobook_provider_error_paths(monkeypatch):
    monkeypatch.setattr(
        router.content_service,
        "_providers",
        {"audiobook": object()},
        raising=False,
    )
    with pytest.raises(HTTPException) as exc:
        router.get_audiobook_provider()
    assert exc.value.status_code == 500

    class _Provider:
        def get_tracks(self, _book_id):
            return []

        def get_audio_file(self, _book_id, _track):
            return None

    provider = _Provider()
    _install_provider(monkeypatch, provider)

    with pytest.raises(HTTPException) as exc2:
        await router.get_tracks("book-1")
    assert exc2.value.status_code == 404

    with pytest.raises(HTTPException) as exc3:
        await router.get_audio("book-1", track=0)
    assert exc3.value.status_code == 404

    with pytest.raises(HTTPException) as exc4:
        await router.head_audio("book-1", track=0)
    assert exc4.value.status_code == 404


@pytest.mark.asyncio
async def test_get_audiobook_success_and_not_found(monkeypatch):
    bundle = ContentBundle(
        id="book-1:0",
        source_type="audiobook",
        title="Book",
        blocks=[ContentBlock(type="paragraph", text="hello", sentences=["hello"])],
    )

    async def _fake_get_content(_source_type, book_id, track_index):
        assert book_id == "book-1"
        assert track_index == 2
        return bundle

    monkeypatch.setattr(router.content_service, "get_content", _fake_get_content)
    result = await router.get_audiobook("book-1", track=2)
    assert result["id"] == "book-1:0"

    async def _missing(*_args, **_kwargs):
        raise FileNotFoundError("missing")

    monkeypatch.setattr(router.content_service, "get_content", _missing)
    with pytest.raises(HTTPException) as exc:
        await router.get_audiobook("book-1", track=0)
    assert exc.value.status_code == 404


def test_timestamp_and_segments_to_srt():
    assert router._format_timestamp(3661.25) == "01:01:01,250"

    seg_obj = SimpleNamespace(start_time=1.0, end_time=2.0, text="obj")
    srt = router._segments_to_srt(
        [
            {"start_time": 0.0, "end_time": 0.5, "text": "dict"},
            seg_obj,
        ]
    )
    assert "00:00:00,000 --> 00:00:00,500" in srt
    assert "obj" in srt


@pytest.mark.asyncio
async def test_run_audiobook_transcription_success_and_failure(tmp_path, monkeypatch):
    audio_path = tmp_path / "track.mp3"
    audio_path.write_bytes(b"audio")
    subtitle_path = tmp_path / "track.srt"

    class _AudioInput:
        @staticmethod
        def from_file(_path):
            return "audio-input"

    class _Engine:
        def transcribe(self, _audio_input):
            return SimpleNamespace(
                segments=[
                    {"start_time": 0.0, "end_time": 1.0, "text": "hello"},
                ]
            )

    monkeypatch.setattr(router, "AudioInput", _AudioInput)
    monkeypatch.setattr(router, "get_default_engine", lambda **_kwargs: _Engine())

    async def _threadpool_passthrough(func):
        return func()

    monkeypatch.setattr(router, "run_in_threadpool", _threadpool_passthrough)

    await router._run_audiobook_transcription(
        "book-1", 0, audio_path, subtitle_path, "https://remote", "k1"
    )
    assert subtitle_path.exists()
    assert "hello" in subtitle_path.read_text(encoding="utf-8")

    async def _threadpool_fail(_func):
        raise RuntimeError("boom")

    monkeypatch.setattr(router, "run_in_threadpool", _threadpool_fail)
    await router._run_audiobook_transcription("book-1", 0, audio_path, subtitle_path)


@pytest.mark.asyncio
async def test_transcribe_audiobook_paths(tmp_path, monkeypatch):
    audio_path = tmp_path / "chapter1.mp3"
    audio_path.write_bytes(b"audio")

    class _Provider:
        def get_audio_file(self, _book_id, _track):
            return audio_path, "audio/mpeg"

    provider = _Provider()
    _install_provider(monkeypatch, provider)

    bg = BackgroundTasks()
    res = await router.transcribe_audiobook(
        "book-1",
        bg,
        track=0,
        req=router.TranscribeRequest(force=True, remote_url="https://r", api_key="k"),
        user_id="u1",
    )
    assert res["status"] == "pending"
    assert len(bg.tasks) == 1
    task = bg.tasks[0]
    assert task.func is router._run_audiobook_transcription
    assert task.args[0] == "book-1"
    assert task.args[4] == "https://r"

    subtitle_path = audio_path.with_suffix(".srt")
    subtitle_path.write_text("exists", encoding="utf-8")

    with pytest.raises(HTTPException) as exc:
        await router.transcribe_audiobook(
            "book-1",
            BackgroundTasks(),
            track=0,
            req=router.TranscribeRequest(force=False),
            user_id="u1",
        )
    assert exc.value.status_code == 409

    class _MissingProvider:
        def get_audio_file(self, _book_id, _track):
            return None

    missing_provider = _MissingProvider()
    _install_provider(monkeypatch, missing_provider)

    with pytest.raises(HTTPException) as exc2:
        await router.transcribe_audiobook(
            "book-1", BackgroundTasks(), track=0, req=None, user_id="u1"
        )
    assert exc2.value.status_code == 404
