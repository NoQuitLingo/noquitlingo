import json
from pathlib import Path

import pytest

from app.services.transcription.schemas import (
    AudioInput,
    TranscriptionResult,
    TranscriptionSegment,
)


def test_transcription_segment_to_dict_omits_none_fields():
    segment = TranscriptionSegment(start_time=0.0, end_time=1.2, text="hello")

    assert segment.to_dict() == {
        "start_time": 0.0,
        "end_time": 1.2,
        "text": "hello",
    }


def test_transcription_segment_to_dict_includes_optional_fields():
    segment = TranscriptionSegment(
        start_time=0.0,
        end_time=1.0,
        text="hello",
        language="en",
        emotion="happy",
        events=["[Music]"],
        confidence=0.8,
    )

    assert segment.to_dict()["language"] == "en"
    assert segment.to_dict()["emotion"] == "happy"
    assert segment.to_dict()["events"] == ["[Music]"]
    assert segment.to_dict()["confidence"] == 0.8


def test_transcription_result_roundtrip_from_dict():
    result = TranscriptionResult(
        segments=[TranscriptionSegment(0.0, 1.0, "🐦 hello", language="en")],
        full_text="🐦 hello",
        duration=1.0,
        language="en",
    )

    payload = result.to_dict()
    spans = [{"text_start": 2, "text_end": 7, "start_ms": 10, "end_ms": 650}]
    payload["segments"][0]["timed_spans"] = spans
    restored = TranscriptionResult.from_dict(json.loads(json.dumps(payload)))

    assert restored.to_dict() == payload
    assert restored.full_text == "🐦 hello"
    assert restored.duration == 1.0
    assert restored.language == "en"
    assert len(restored.segments) == 1
    assert restored.segments[0].text == "🐦 hello"
    assert restored.segments[0].language == "en"


def test_audio_input_from_file_and_missing_file(tmp_path: Path):
    audio_file = tmp_path / "sample.wav"
    audio_file.write_bytes(b"wav")

    audio = AudioInput.from_file(audio_file)
    assert audio.to_local_path() == audio_file

    with pytest.raises(FileNotFoundError):
        AudioInput.from_file(tmp_path / "missing.wav")


def test_audio_input_from_url_validates_scheme():
    with pytest.raises(ValueError):
        AudioInput.from_url("ftp://example.com/audio.mp3")

    with pytest.raises(ValueError):
        AudioInput.from_url("not-a-url")


def test_audio_input_from_url_downloads_once_and_cleans_up(monkeypatch):
    from app.services.transcription import schemas as schemas_module

    call_count = {"get": 0}

    class FakeResponse:
        content = b"audio-bytes"

        @staticmethod
        def raise_for_status() -> None:
            return None

    class FakeClient:
        def __init__(self, **kwargs):
            self.kwargs = kwargs

        def __enter__(self):
            return self

        def __exit__(self, exc_type, exc_val, exc_tb):
            return None

        def get(self, url: str) -> FakeResponse:
            call_count["get"] += 1
            assert url == "https://example.com/audio.mp3"
            return FakeResponse()

    monkeypatch.setattr(schemas_module.httpx, "Client", FakeClient)
    monkeypatch.setattr(schemas_module.settings, "PROXY_URL", "http://proxy.local:1080")

    audio = AudioInput.from_url("https://example.com/audio.mp3")
    local_path = audio.to_local_path()
    second_path = audio.to_local_path()

    assert local_path == second_path
    assert local_path.suffix == ".mp3"
    assert local_path.read_bytes() == b"audio-bytes"
    assert call_count["get"] == 1

    parent_dir = local_path.parent
    audio.cleanup()
    assert not local_path.exists()
    assert not parent_dir.exists()


def test_audio_input_from_url_uses_default_mp3_extension(monkeypatch):
    from app.services.transcription import schemas as schemas_module

    class FakeResponse:
        content = b"audio"

        @staticmethod
        def raise_for_status() -> None:
            return None

    class FakeClient:
        def __init__(self, **kwargs):
            self.kwargs = kwargs

        def __enter__(self):
            return self

        def __exit__(self, exc_type, exc_val, exc_tb):
            return None

        def get(self, url: str) -> FakeResponse:
            return FakeResponse()

    monkeypatch.setattr(schemas_module.httpx, "Client", FakeClient)

    with AudioInput.from_url("https://example.com/audio-stream") as audio:
        local_path = audio.to_local_path()
        assert local_path.suffix == ".mp3"


def test_audio_input_from_bytes_not_implemented():
    with pytest.raises(NotImplementedError):
        AudioInput.from_bytes(b"abc")


def test_audio_input_to_local_path_raises_when_no_source():
    audio = AudioInput()
    with pytest.raises(ValueError):
        audio.to_local_path()


def test_audio_input_source_url_property_and_cleanup_noop(tmp_path: Path):
    audio_file = tmp_path / "sample.wav"
    audio_file.write_bytes(b"wav")

    audio = AudioInput.from_file(audio_file)
    assert audio.source_url is None

    # Non-temp local files should not be deleted.
    audio.cleanup()
    assert audio_file.exists()


def test_audio_input_cleanup_swallows_delete_errors(tmp_path: Path):
    dir_path = tmp_path / "not-a-file"
    dir_path.mkdir()

    audio = AudioInput(_local_path=dir_path, _source_url=None)
    audio._is_temp = True

    # unlink() on a directory raises OSError and should be swallowed.
    audio.cleanup()
