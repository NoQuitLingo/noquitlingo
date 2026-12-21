import json

import httpx
import pytest

from app.asr_config import parse_asr_profiles
from app.config import Settings
from app.services.asr import resolve_asr_route
from app.services.transcription import (
    AudioInput,
    TranscriptionError,
    engine_for_route,
    fun_asr_file,
)
from app.services.transcription.aliyun_bailian import AliyunBailianTranscriptionEngine


def _route(file_host=""):
    config = Settings(
        _env_file=None,
        ASR_PROFILES=parse_asr_profiles(
            {
                "ASR_MAIN_PROVIDER": "aliyun",
                "ASR_MAIN_FEATURES": "live_cc",
                "ASR_MAIN_WORKSPACE_HOST": "realtime.cn-beijing.maas.aliyuncs.com",
                "ASR_MAIN_API_KEY": "unrelated-key",
                "ASR_LONG_PROVIDER": "aliyun",
                "ASR_LONG_FEATURES": "podcast_transcription",
                "ASR_LONG_WORKSPACE_HOST": "test-workspace.ap-southeast-1.maas.aliyuncs.com",
                "ASR_LONG_FILE_HOST": file_host,
                "ASR_LONG_API_KEY": "file-key",
            }
        ),
    )
    return resolve_asr_route(config, "podcast_transcription")


@pytest.mark.parametrize(
    ("configured", "host"),
    [
        ("dashscope-intl.aliyuncs.com", "dashscope-intl.aliyuncs.com"),
        ("", "test-workspace.ap-southeast-1.maas.aliyuncs.com"),
    ],
)
def test_file_transcription_uses_the_same_route_and_key_for_submit_and_poll(
    monkeypatch, configured, host
):
    calls = []
    submitted = []
    result_url = "https://fixture.oss-ap-southeast-1.aliyuncs.com/123"

    def send(request):
        calls.append(
            (request.method, str(request.url), request.headers.get("Authorization"))
        )
        if request.method == "POST":
            assert json.loads(request.content)["parameters"] == {}
            return httpx.Response(200, json={"output": {"task_id": "task-123"}})
        assert submitted == ["task-123"]
        if str(request.url) == result_url:
            return httpx.Response(
                200,
                json={
                    "properties": {"original_duration": 1000},
                    "transcripts": [{"text": "Hello."}],
                },
            )
        output = {
            "task_id": "task-123",
            "task_status": "SUCCEEDED",
            "results": [
                {"subtask_status": "SUCCEEDED", "transcription_url": result_url}
            ],
        }
        return httpx.Response(200, json={"output": output})

    monkeypatch.setattr(
        fun_asr_file,
        "_client",
        lambda **_: httpx.AsyncClient(transport=httpx.MockTransport(send)),
    )
    engine = engine_for_route(_route(configured))
    result = engine.transcribe(
        AudioInput.from_url("https://audio.invalid/a.wav"),
        on_submitted=submitted.append,
    )

    assert result.full_text == "Hello."
    assert calls == [
        (
            "POST",
            f"https://{host}/api/v1/services/audio/asr/transcription",
            "Bearer file-key",
        ),
        ("GET", f"https://{host}/api/v1/tasks/task-123", "Bearer file-key"),
        ("GET", result_url, None),
    ]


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
def test_aliyun_route_rejects_urls_instead_of_file_hosts(url):
    assert _route(url) is None


def test_aliyun_no_local_input_or_secret_in_failures(monkeypatch, tmp_path):
    engine = engine_for_route(_route())
    local = tmp_path / "audio.wav"
    local.write_bytes(b"audio")

    calls = []

    def rejected(request):
        calls.append(request.method)
        raise httpx.ReadTimeout("file-key and secret-upload-token")

    monkeypatch.setattr(
        fun_asr_file,
        "_client",
        lambda **_: httpx.AsyncClient(transport=httpx.MockTransport(rejected)),
    )
    with pytest.raises(TranscriptionError, match="public audio URL"):
        engine.transcribe(AudioInput.from_file(local))
    with pytest.raises(TranscriptionError) as exc:
        engine.transcribe(
            AudioInput.from_url("https://app.invalid/secret-upload-token")
        )
    assert calls == ["POST"]
    assert "file-key" not in str(exc.value)
    assert "secret-upload-token" not in str(exc.value)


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


@pytest.mark.parametrize(
    "payload",
    [
        {},
        {"transcripts": [{"text": "No timing"}]},
        {
            "properties": {"original_duration_in_milliseconds": True},
            "transcripts": [{"text": "Invalid duration"}],
        },
        {
            "properties": {"original_duration_in_milliseconds": 2500},
            "transcripts": [{"text": "Invalid structure", "sentences": {}}],
        },
        {
            "transcripts": [
                {"sentences": [{"text": "Reversed", "begin_time": 8, "end_time": 7}]}
            ]
        },
    ],
)
def test_unusable_file_result_cannot_replace_a_saved_transcript(payload):
    with pytest.raises(TranscriptionError):
        AliyunBailianTranscriptionEngine.parse_transcription_payload(payload)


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
