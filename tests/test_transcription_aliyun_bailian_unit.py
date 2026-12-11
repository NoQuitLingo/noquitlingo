import json

import dashscope
import pytest
import requests
from pydantic import ValidationError

from app.config import Settings, settings
from app.services.transcription import AudioInput, get_default_engine
from app.services.transcription.aliyun_bailian import AliyunBailianTranscriptionEngine


@pytest.mark.parametrize(
    ("configured", "host"),
    [
        ("", "dashscope.aliyuncs.com"),
        (
            " https://test-workspace.ap-southeast-1.maas.aliyuncs.com/api/v1/ ",
            "test-workspace.ap-southeast-1.maas.aliyuncs.com",
        ),
    ],
)
def test_file_transcription_uses_the_same_route_and_key_for_submit_and_poll(
    monkeypatch, configured, host
):
    config = Settings(_env_file=None, TRANSCRIPTION_ALIYUN_BASE_URL=configured)
    monkeypatch.setattr(
        settings, "TRANSCRIPTION_ALIYUN_BASE_URL", config.TRANSCRIPTION_ALIYUN_BASE_URL
    )
    monkeypatch.setattr(dashscope, "base_http_api_url", "https://unused.invalid/api/v1")
    monkeypatch.setattr(dashscope, "api_key", "unrelated-key")
    calls = []

    def send(_session, request, **_kwargs):
        calls.append((request.method, request.url, request.headers["Authorization"]))
        if request.method == "POST":
            assert json.loads(request.body)["parameters"] == {}
            output = {"task_id": "task-123", "task_status": "PENDING"}
        else:
            output = {
                "task_id": "task-123",
                "task_status": "SUCCEEDED",
                "results": [{"transcription_url": "https://result.invalid/123"}],
            }
        response = requests.Response()
        response.status_code = 200
        response.url = request.url
        response.request = request
        response.headers["Content-Type"] = "application/json"
        response._content = json.dumps({"output": output}).encode()
        return response

    monkeypatch.setattr(requests.Session, "send", send)
    engine = get_default_engine(provider="aliyun_official", api_key="file-key")
    monkeypatch.setattr(
        engine,
        "_download_transcription_payload",
        lambda _url: {"transcripts": [{"text": "Hello."}]},
    )
    result = engine.transcribe(AudioInput.from_url("https://audio.invalid/a.wav"))

    assert result.full_text == "Hello."
    assert calls == [
        (
            "POST",
            f"https://{host}/api/v1/services/audio/asr/transcription",
            "Bearer file-key",
        ),
        ("GET", f"https://{host}/api/v1/tasks/task-123", "Bearer file-key"),
    ]
    assert dashscope.api_key == "unrelated-key"
    assert dashscope.base_http_api_url == "https://unused.invalid/api/v1"


@pytest.mark.parametrize(
    "url",
    [
        "https://dashscope.aliyuncs.com/compatible-mode/v1",
        "wss://dashscope.aliyuncs.com/api-ws/v1/inference",
        "https://dashscope.aliyuncs.com/api/v1/services/audio/asr/transcription",
        "https://user:password@dashscope.aliyuncs.com/api/v1",
        "https://dashscope.aliyuncs.com/api/v1?key=secret",
    ],
)
def test_aliyun_setting_rejects_non_native_base_urls(url):
    with pytest.raises(ValidationError, match="TRANSCRIPTION_ALIYUN_BASE_URL"):
        Settings(_env_file=None, TRANSCRIPTION_ALIYUN_BASE_URL=url)


def test_parse_transcription_payload_with_sentences():
    payload = {
        "properties": {"original_duration": 4087},
        "transcripts": [
            {
                "text": "Hello world.",
                "sentences": [
                    {"begin_time": 0, "end_time": 2000, "text": "Hello"},
                    {
                        "begin_time": 2000,
                        "end_time": 3800,
                        "text": "world.",
                        "words": [
                            {"begin_time": 2100, "end_time": 3000, "text": " World"}
                        ],
                    },
                ],
            }
        ],
    }

    result = AliyunBailianTranscriptionEngine.parse_transcription_payload(payload)
    assert len(result.segments) == 2
    assert result.segments[0].start_time == 0.0
    assert result.segments[0].end_time == 2.0
    assert result.full_text == "Hello world."
    assert result.duration == 4.087
    assert "timed_spans" not in result.segments[0].to_dict()
    assert result.segments[1].to_dict()["timed_spans"] == [
        {"text_start": 0, "text_end": 5, "start_ms": 2100, "end_ms": 3000}
    ]


def test_parse_transcription_payload_fallback_text_only():
    payload = {
        "properties": {"original_duration": 2500},
        "transcripts": [{"text": "Fallback text"}],
    }

    result = AliyunBailianTranscriptionEngine.parse_transcription_payload(payload)
    assert len(result.segments) == 1
    assert result.segments[0].start_time == 0.0
    assert result.segments[0].end_time == 2.5
    assert result.full_text == "Fallback text"
