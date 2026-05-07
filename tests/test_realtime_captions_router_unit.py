import base64
import json

from fastapi import HTTPException

from app.config import Settings
from app.api.routers.content_interfaces import realtime_captions as router


def test_build_realtime_upstream_headers_uses_bearer_token(monkeypatch):
    monkeypatch.setattr(router.settings, "REALTIME_CAPTION_API_KEY", "secret")

    assert router.build_realtime_upstream_headers() == {
        "Authorization": "Bearer secret"
    }


def test_build_realtime_upstream_headers_omits_empty_key(monkeypatch):
    monkeypatch.setattr(router.settings, "REALTIME_CAPTION_API_KEY", "")

    assert router.build_realtime_upstream_headers() == {}


def test_resolve_realtime_upstream_url_uses_configured_default(monkeypatch):
    monkeypatch.setattr(
        router.settings,
        "REALTIME_CAPTION_DEFAULT_WS_URL",
        "ws://127.0.0.1:8001/v1/realtime",
    )

    assert (
        router.resolve_realtime_upstream_url(None)
        == "ws://127.0.0.1:8001/v1/realtime"
    )


def test_resolve_realtime_upstream_url_rejects_http_urls():
    try:
        router.resolve_realtime_upstream_url("https://example.com/realtime")
    except HTTPException as exc:
        assert exc.status_code == 400
    else:
        raise AssertionError("Expected HTTPException")


def test_build_realtime_upstream_connect_options_uses_configured_proxy(
    monkeypatch,
):
    monkeypatch.setattr(router.settings, "REALTIME_CAPTION_API_KEY", "secret")
    monkeypatch.setattr(router.settings, "PROXY_URL", " socks5h://proxy.local:7890 ")

    assert router.build_realtime_upstream_connect_options() == {
        "additional_headers": {"Authorization": "Bearer secret"},
        "max_size": None,
        "proxy": "socks5h://proxy.local:7890",
    }


def test_build_realtime_upstream_connect_options_keeps_default_proxy_resolution(
    monkeypatch,
):
    monkeypatch.setattr(router.settings, "REALTIME_CAPTION_API_KEY", "")
    monkeypatch.setattr(router.settings, "PROXY_URL", "")

    assert router.build_realtime_upstream_connect_options() == {
        "additional_headers": None,
        "max_size": None,
        "proxy": True,
    }


def test_realtime_caption_enabled_providers_accepts_csv():
    cfg = Settings(
        _env_file=None,
        REALTIME_CAPTION_ENABLED_PROVIDERS="voxtral, fun_asr",
    )

    assert cfg.REALTIME_CAPTION_ENABLED_PROVIDERS == ["voxtral", "fun_asr"]


def test_settings_dotenv_list_fields_accept_csv_and_json(tmp_path, monkeypatch):
    monkeypatch.delenv("REALTIME_CAPTION_ENABLED_PROVIDERS", raising=False)
    monkeypatch.delenv("TRANSCRIPTION_SERVICE_API_KEYS", raising=False)
    monkeypatch.delenv("CORS_ALLOWED_ORIGINS", raising=False)

    env_file = tmp_path / ".env"
    env_file.write_text(
        "\n".join(
            [
                "REALTIME_CAPTION_ENABLED_PROVIDERS=voxtral,fun_asr",
                'TRANSCRIPTION_SERVICE_API_KEYS=\'["sk-test-411-xxx"]\'',
                "CORS_ALLOWED_ORIGINS=https://app.example.com,https://admin.example.com",
            ]
        ),
        encoding="utf-8",
    )

    cfg = Settings(_env_file=env_file)

    assert cfg.REALTIME_CAPTION_ENABLED_PROVIDERS == ["voxtral", "fun_asr"]
    assert cfg.TRANSCRIPTION_SERVICE_API_KEYS == ["sk-test-411-xxx"]
    assert cfg.CORS_ALLOWED_ORIGINS == [
        "https://app.example.com",
        "https://admin.example.com",
    ]


def test_normalize_realtime_provider_uses_default(monkeypatch):
    monkeypatch.setattr(router.settings, "REALTIME_CAPTION_PROVIDER", "fun_asr")
    monkeypatch.setattr(
        router.settings, "REALTIME_CAPTION_ENABLED_PROVIDERS", ["voxtral", "fun_asr"]
    )
    monkeypatch.setattr(router.settings, "DASHSCOPE_API_KEY", "dash-key")

    assert router.normalize_realtime_provider(None) == "fun_asr"


def test_normalize_realtime_provider_rejects_disabled_provider(monkeypatch):
    monkeypatch.setattr(router.settings, "REALTIME_CAPTION_PROVIDER", "voxtral")
    monkeypatch.setattr(router.settings, "REALTIME_CAPTION_ENABLED_PROVIDERS", ["voxtral"])

    try:
        router.normalize_realtime_provider("fun_asr")
    except HTTPException as exc:
        assert exc.status_code == 400
    else:
        raise AssertionError("Expected HTTPException")


def test_realtime_caption_config_omits_fun_asr_without_dashscope_key(monkeypatch):
    monkeypatch.setattr(router.settings, "REALTIME_CAPTION_PROVIDER", "fun_asr")
    monkeypatch.setattr(
        router.settings, "REALTIME_CAPTION_ENABLED_PROVIDERS", ["voxtral", "fun_asr"]
    )
    monkeypatch.setattr(router.settings, "DASHSCOPE_API_KEY", "")

    assert router.get_realtime_caption_config() == {
        "default_provider": "voxtral",
        "providers": [{"id": "voxtral", "label": "Voxtral Realtime"}],
    }


def test_build_fun_asr_headers_reuses_dashscope_api_key(monkeypatch):
    monkeypatch.setattr(router.settings, "DASHSCOPE_API_KEY", "dash-key")

    assert router.build_fun_asr_headers() == {"Authorization": "Bearer dash-key"}


def test_build_fun_asr_run_and_finish_task_messages(monkeypatch):
    monkeypatch.setattr(router.settings, "FUN_ASR_REALTIME_MODEL", "fun-asr-realtime")
    monkeypatch.setattr(router.settings, "FUN_ASR_REALTIME_FORMAT", "pcm")
    monkeypatch.setattr(router.settings, "FUN_ASR_REALTIME_SAMPLE_RATE", 16000)

    run_task = json.loads(router.build_fun_asr_run_task_message("task-1"))
    assert run_task["header"] == {
        "action": "run-task",
        "task_id": "task-1",
        "streaming": "duplex",
    }
    assert run_task["payload"]["task_group"] == "audio"
    assert run_task["payload"]["task"] == "asr"
    assert run_task["payload"]["function"] == "recognition"
    assert run_task["payload"]["model"] == "fun-asr-realtime"
    assert run_task["payload"]["parameters"] == {
        "format": "pcm",
        "sample_rate": 16000,
    }

    finish_task = json.loads(router.build_fun_asr_finish_task_message("task-1"))
    assert finish_task["header"] == {
        "action": "finish-task",
        "task_id": "task-1",
        "streaming": "duplex",
    }


def test_decode_app_audio_payload_accepts_base64_pcm():
    audio = b"\x00\x01\x02\x03"
    payload = {
        "type": "input_audio_buffer.append",
        "audio": base64.b64encode(audio).decode("ascii"),
    }

    assert router.decode_app_audio_payload(payload) == audio


def test_extract_fun_asr_sentence_delta_uses_incremental_suffix():
    delta, next_text = router.extract_fun_asr_sentence_delta(
        {"text": "hello", "sentence_end": False}, ""
    )
    assert delta == "hello"
    assert next_text == "hello"

    delta, next_text = router.extract_fun_asr_sentence_delta(
        {"text": "hello world", "sentence_end": True}, next_text
    )
    assert delta == " world"
    assert next_text == ""


def test_app_caption_event_builders():
    assert json.loads(router.build_app_caption_delta("hi")) == {
        "type": "transcription.delta",
        "delta": "hi",
    }
    assert json.loads(router.build_app_caption_done()) == {
        "type": "transcription.done"
    }
    assert json.loads(router.build_app_caption_error("bad", "CLIENT_ERROR")) == {
        "type": "error",
        "message": "bad",
        "code": "CLIENT_ERROR",
    }
