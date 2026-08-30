from types import SimpleNamespace

import pytest

from app.services.voice.realtime_caption.configured import (
    ConfiguredRealtimeCaptionProfileResolver,
)
from app.services.voice.realtime_caption.models import (
    FunAsrCaptionSettings,
    VoxtralCaptionSettings,
)
from app.services.voice.shared.errors import VoiceError


def config(**overrides):
    values = {
        "REALTIME_CAPTION_PROVIDER": "voxtral",
        "REALTIME_CAPTION_ENABLED_PROVIDERS": ["voxtral"],
        "REALTIME_CAPTION_MAX_SECONDS": 60,
        "REALTIME_CAPTION_CONTINUOUS_MAX_SECONDS": 3600,
        "REALTIME_CAPTION_USE_PROXY": False,
        "PROXY_URL": "",
        "REALTIME_CAPTION_DEFAULT_WS_URL": "ws://localhost:8001/v1/realtime",
        "REALTIME_CAPTION_API_KEY": "",
        "REALTIME_CAPTION_VOXTRAL_MODEL": "voxtral-test",
        "DASHSCOPE_API_KEY": "",
        "FUN_ASR_REALTIME_MODEL": "fun-asr-realtime",
        "FUN_ASR_REALTIME_FORMAT": "pcm",
        "FUN_ASR_REALTIME_SAMPLE_RATE": 16000,
        "XFYUN_RTASR_WS_URL": "wss://xfyun.test/ws",
        "XFYUN_RTASR_APP_ID": "",
        "XFYUN_RTASR_ACCESS_KEY_ID": "",
        "XFYUN_RTASR_ACCESS_KEY_SECRET": "",
        "XFYUN_RTASR_AUDIO_ENCODE": "pcm_s16le",
        "XFYUN_RTASR_LANG": "autodialect",
        "XFYUN_RTASR_SAMPLE_RATE": 16000,
    }
    values.update(overrides)
    return SimpleNamespace(**values)


def test_default_profile_is_backend_resolved_without_client_provider_options():
    profile = ConfiguredRealtimeCaptionProfileResolver(config()).resolve("user-1")
    assert profile.provider_id == "voxtral"
    assert isinstance(profile.settings, VoxtralCaptionSettings)
    assert profile.dictation_max_seconds == 60


def test_fun_asr_profile_requires_a_server_side_key():
    resolver = ConfiguredRealtimeCaptionProfileResolver(
        config(
            REALTIME_CAPTION_PROVIDER="fun_asr",
            REALTIME_CAPTION_ENABLED_PROVIDERS=["fun_asr"],
        )
    )
    assert resolver.is_available() is False
    with pytest.raises(VoiceError) as exc_info:
        resolver.resolve("user-1")
    assert exc_info.value.code == "provider_disabled"

    profile = ConfiguredRealtimeCaptionProfileResolver(
        config(
            REALTIME_CAPTION_PROVIDER="fun_asr",
            REALTIME_CAPTION_ENABLED_PROVIDERS=["fun_asr"],
            DASHSCOPE_API_KEY="configured-but-never-exposed",
        )
    ).resolve("user-1")
    assert isinstance(profile.settings, FunAsrCaptionSettings)


def test_enabled_non_default_provider_is_not_an_implicit_fallback():
    resolver = ConfiguredRealtimeCaptionProfileResolver(
        config(
            REALTIME_CAPTION_PROVIDER="fun_asr",
            REALTIME_CAPTION_ENABLED_PROVIDERS=["voxtral", "fun_asr"],
        )
    )
    assert resolver.is_available() is False
