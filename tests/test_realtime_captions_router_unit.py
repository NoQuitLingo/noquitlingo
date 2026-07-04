import base64
import json
from types import SimpleNamespace

import pytest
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
        router.resolve_realtime_upstream_url(None) == "ws://127.0.0.1:8001/v1/realtime"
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


def test_realtime_caption_connect_options_can_disable_proxy(monkeypatch):
    monkeypatch.setattr(
        router,
        "settings",
        SimpleNamespace(
            PROXY_URL=" socks5h://proxy.local:7890 ",
            REALTIME_CAPTION_USE_PROXY=False,
            REALTIME_CAPTION_API_KEY="",
            DASHSCOPE_API_KEY="",
        ),
    )

    assert router.build_realtime_upstream_connect_options()["proxy"] is None
    assert router.build_fun_asr_connect_options()["proxy"] is None
    assert router.build_xfyun_rtasr_connect_options()["proxy"] is None


def test_realtime_caption_use_proxy_accepts_bool():
    cfg = Settings(_env_file=None, REALTIME_CAPTION_USE_PROXY=False)

    assert cfg.REALTIME_CAPTION_USE_PROXY is False


def test_realtime_caption_enabled_providers_accepts_csv():
    cfg = Settings(
        _env_file=None,
        REALTIME_CAPTION_ENABLED_PROVIDERS="voxtral, fun_asr, xfyun_rtasr",
    )

    assert cfg.REALTIME_CAPTION_ENABLED_PROVIDERS == [
        "voxtral",
        "fun_asr",
        "xfyun_rtasr",
    ]


def test_settings_dotenv_list_fields_accept_csv_and_json(tmp_path, monkeypatch):
    monkeypatch.delenv("REALTIME_CAPTION_ENABLED_PROVIDERS", raising=False)
    monkeypatch.delenv("TRANSCRIPTION_SERVICE_API_KEYS", raising=False)
    monkeypatch.delenv("CORS_ALLOWED_ORIGINS", raising=False)

    env_file = tmp_path / ".env"
    env_file.write_text(
        "\n".join(
            [
                "REALTIME_CAPTION_ENABLED_PROVIDERS=voxtral,fun_asr",
                "TRANSCRIPTION_SERVICE_API_KEYS='[\"sk-test-411-xxx\"]'",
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
    monkeypatch.setattr(
        router.settings, "REALTIME_CAPTION_ENABLED_PROVIDERS", ["voxtral"]
    )

    try:
        router.normalize_realtime_provider("fun_asr")
    except HTTPException as exc:
        assert exc.status_code == 400
    else:
        raise AssertionError("Expected HTTPException")


def test_realtime_caption_config_allows_explicit_empty_provider_list(monkeypatch):
    monkeypatch.setattr(router.settings, "REALTIME_CAPTION_PROVIDER", "disabled")
    monkeypatch.setattr(router.settings, "REALTIME_CAPTION_ENABLED_PROVIDERS", [])

    assert router.get_enabled_realtime_caption_providers() == []
    assert router.get_realtime_caption_config() == {
        "default_provider": "",
        "providers": [],
    }

    try:
        router.normalize_realtime_provider(None)
    except HTTPException as exc:
        assert exc.status_code == 400
        assert "not enabled" in exc.detail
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


def test_realtime_caption_config_omits_xfyun_without_credentials(monkeypatch):
    monkeypatch.setattr(router.settings, "REALTIME_CAPTION_PROVIDER", "xfyun_rtasr")
    monkeypatch.setattr(
        router.settings,
        "REALTIME_CAPTION_ENABLED_PROVIDERS",
        ["voxtral", "xfyun_rtasr"],
    )
    monkeypatch.setattr(router.settings, "XFYUN_RTASR_APP_ID", "app")
    monkeypatch.setattr(router.settings, "XFYUN_RTASR_ACCESS_KEY_ID", "")
    monkeypatch.setattr(router.settings, "XFYUN_RTASR_ACCESS_KEY_SECRET", "secret")

    assert router.get_realtime_caption_config() == {
        "default_provider": "voxtral",
        "providers": [{"id": "voxtral", "label": "Voxtral Realtime"}],
    }


def test_realtime_caption_config_includes_xfyun_with_credentials(monkeypatch):
    monkeypatch.setattr(router.settings, "REALTIME_CAPTION_PROVIDER", "xfyun")
    monkeypatch.setattr(
        router.settings,
        "REALTIME_CAPTION_ENABLED_PROVIDERS",
        ["voxtral", "xfyun"],
    )
    monkeypatch.setattr(router.settings, "XFYUN_RTASR_APP_ID", "app")
    monkeypatch.setattr(router.settings, "XFYUN_RTASR_ACCESS_KEY_ID", "key")
    monkeypatch.setattr(router.settings, "XFYUN_RTASR_ACCESS_KEY_SECRET", "secret")

    assert router.get_realtime_caption_config() == {
        "default_provider": "xfyun_rtasr",
        "providers": [
            {"id": "voxtral", "label": "Voxtral Realtime"},
            {"id": "xfyun_rtasr", "label": "Xfyun RTASR"},
        ],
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


def test_build_xfyun_rtasr_ws_url_signs_sorted_encoded_params(monkeypatch):
    monkeypatch.setattr(
        router.settings,
        "XFYUN_RTASR_WS_URL",
        "wss://office-api-ast-dx.iflyaisol.com/ast/communicate/v1",
    )
    monkeypatch.setattr(router.settings, "XFYUN_RTASR_APP_ID", "app-id")
    monkeypatch.setattr(router.settings, "XFYUN_RTASR_ACCESS_KEY_ID", "access-id")
    monkeypatch.setattr(
        router.settings, "XFYUN_RTASR_ACCESS_KEY_SECRET", "access-secret"
    )
    monkeypatch.setattr(router.settings, "XFYUN_RTASR_LANG", "autodialect")
    monkeypatch.setattr(router.settings, "XFYUN_RTASR_AUDIO_ENCODE", "pcm_s16le")
    monkeypatch.setattr(router.settings, "XFYUN_RTASR_SAMPLE_RATE", 16000)

    url = router.build_xfyun_rtasr_ws_url(
        uuid_value="session-1",
        utc_value="2026-05-07T12:34:56+0800",
    )

    assert url == (
        "wss://office-api-ast-dx.iflyaisol.com/ast/communicate/v1"
        "?accessKeyId=access-id"
        "&appId=app-id"
        "&audio_encode=pcm_s16le"
        "&lang=autodialect"
        "&samplerate=16000"
        "&utc=2026-05-07T12%3A34%3A56%2B0800"
        "&uuid=session-1"
        "&signature=b9g8uGdOolgWlmimmSERm8fKaqs%3D"
    )


def test_extract_xfyun_rtasr_text_reads_nested_words():
    assert (
        router.extract_xfyun_rtasr_text(
            {
                "data": {
                    "cn": {
                        "st": {
                            "rt": [
                                {
                                    "ws": [
                                        {"cw": [{"w": "项"}]},
                                        {"cw": [{"w": "兽"}]},
                                        {"cw": [{"w": "南"}]},
                                    ]
                                }
                            ]
                        }
                    }
                }
            }
        )
        == "项兽南"
    )


def test_extract_xfyun_rtasr_delta_uses_incremental_suffix_for_cumulative_text():
    state: dict[int, str] = {}

    delta, done = router.extract_xfyun_rtasr_delta(
        {
            "data": {
                "seg_id": 0,
                "cn": {"st": {"rt": [{"ws": [{"cw": [{"w": "hello"}]}]}]}},
                "ls": False,
            }
        },
        state,
    )
    assert delta == "hello"
    assert done is False

    delta, done = router.extract_xfyun_rtasr_delta(
        {
            "data": {
                "seg_id": 0,
                "cn": {"st": {"rt": [{"ws": [{"cw": [{"w": "hello world"}]}]}]}},
                "ls": True,
            }
        },
        state,
    )
    assert delta == " world"
    assert done is True


def _xfyun_asr_payload(seg_id: int, text: str, *, ls: bool = False) -> dict:
    return {
        "msg_type": "result",
        "res_type": "asr",
        "data": {
            "seg_id": seg_id,
            "cn": {"st": {"rt": [{"ws": [{"cw": [{"w": text}]}]}]}},
            "ls": ls,
        },
    }


def test_extract_xfyun_rtasr_delta_handles_incrementing_cumulative_seg_ids():
    state: dict[int, str] = {}

    delta, done = router.extract_xfyun_rtasr_delta(
        _xfyun_asr_payload(0, " I got"),
        state,
    )
    assert delta == " I got"
    assert done is False

    delta, done = router.extract_xfyun_rtasr_delta(
        _xfyun_asr_payload(1, " I got to your"),
        state,
    )
    assert delta == " to your"
    assert done is False


def test_extract_xfyun_rtasr_delta_uses_token_tail_for_punctuation_revisions():
    state: dict[int, str] = {}

    router.extract_xfyun_rtasr_delta(
        _xfyun_asr_payload(17, " I got to your house, okay, we could be friends"),
        state,
    )

    delta, done = router.extract_xfyun_rtasr_delta(
        _xfyun_asr_payload(
            18,
            " I got to your house okay we could be friends we can",
        ),
        state,
    )
    assert delta == " we can"
    assert done is False


def test_extract_xfyun_rtasr_delta_resets_when_cumulative_window_changes():
    state: dict[int, str] = {}

    router.extract_xfyun_rtasr_delta(
        _xfyun_asr_payload(
            20,
            " I got to your house, okay? And if there's no sweets",
        ),
        state,
    )

    delta, done = router.extract_xfyun_rtasr_delta(
        _xfyun_asr_payload(21, " No"),
        state,
    )
    assert delta == " No"
    assert done is False


def test_extract_xfyun_rtasr_delta_avoids_final_correction_replay():
    state: dict[int, str] = {}

    router.extract_xfyun_rtasr_delta(
        _xfyun_asr_payload(
            44,
            " No ice cream. That's also very telling all these people are pretty "
            "healthy or if your fridge is empty. Maybe you are like a",
        ),
        state,
    )

    delta, done = router.extract_xfyun_rtasr_delta(
        _xfyun_asr_payload(
            45,
            ", no ice cream that's also very telling of these people are pretty "
            "healthy or if your fridge is empty. Maybe you are like a consultant "
            "jet setting a.",
            ls=True,
        ),
        state,
    )
    assert delta == " consultant jet setting a."
    assert done is True


def test_build_xfyun_rtasr_end_message_includes_session_id():
    assert json.loads(router.build_xfyun_rtasr_end_message("sid-1")) == {
        "end": True,
        "sessionId": "sid-1",
    }


@pytest.mark.asyncio
async def test_xfyun_rtasr_pcm_sender_frames_audio_before_final_flush():
    class FakeUpstream:
        def __init__(self):
            self.sent = []

        async def send(self, message):
            self.sent.append(message)

    upstream = FakeUpstream()
    sender = router.XfyunRtasrPcmFrameSender(
        upstream,
        frame_size=4,
        frame_interval_seconds=0,
    )

    await sender.append(b"abc")
    assert upstream.sent == []

    await sender.append(b"def")
    assert upstream.sent == [b"abcd"]

    await sender.flush_final()
    assert upstream.sent == [b"abcd", b"ef"]


def test_app_caption_event_builders():
    assert json.loads(router.build_app_caption_delta("hi")) == {
        "type": "transcription.delta",
        "delta": "hi",
    }
    assert json.loads(router.build_app_caption_done()) == {"type": "transcription.done"}
    assert json.loads(router.build_app_caption_error("bad", "CLIENT_ERROR")) == {
        "type": "error",
        "message": "bad",
        "code": "CLIENT_ERROR",
    }
