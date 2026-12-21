import pytest

from app.asr_config import parse_asr_profiles
from app.config import Settings
from app.services.core.ai_consent import caption_recipient
from app.services.voice.realtime_caption.configured import (
    ConfiguredRealtimeCaptionProfileResolver,
    resolve_caption_profile,
)
from app.services.voice.shared.errors import VoiceError


MAIN_HOST = "fixture.ap-southeast-1.maas.aliyuncs.com"
OTHER_HOST = "another.cn-beijing.maas.aliyuncs.com"


def config(**profiles):
    return Settings(
        _env_file=None,
        ASR_PROFILES=parse_asr_profiles(profiles),
        DASHSCOPE_API_KEY="unrelated-key",
        DEEPGRAM_API_KEY="another-unrelated-key",
        PROXY_URL="http://proxy.test:8000",
        REALTIME_CAPTION_MAX_SECONDS=60,
        REALTIME_CAPTION_CONTINUOUS_MAX_SECONDS=3600,
        REALTIME_CAPTION_USE_PROXY=True,
    )


def test_voxtral_is_direct_even_when_other_services_use_a_proxy():
    settings = config(
        ASR_LOCAL_PROVIDER="voxtral",
        ASR_LOCAL_FEATURES="dictation",
        ASR_LOCAL_ENDPOINT="ws://localhost:8001/v1/realtime",
        ASR_LOCAL_API_KEY="test-voxtral-key",
        ASR_LOCAL_REALTIME_MODEL="voxtral-test",
    )
    resolver = ConfiguredRealtimeCaptionProfileResolver(settings)
    profile = resolver.resolve("user", "dictation")
    assert (profile.provider_id, profile.settings.model) == ("voxtral", "voxtral-test")
    assert profile.settings.proxy is None
    assert caption_recipient(profile) == (
        "LumoraLingo",
        ("ws://localhost:8001/v1/realtime", "voxtral-test"),
    )
    assert "test-voxtral-key" not in repr(profile)
    with pytest.raises(VoiceError, match="not enabled"):
        resolver.resolve("user", "continuous")


def test_profiles_keep_their_own_credentials_destinations_and_limits():
    settings = config(
        ASR_MAIN_PROVIDER="aliyun",
        ASR_MAIN_WORKSPACE_HOST=MAIN_HOST,
        ASR_MAIN_API_KEY="main-fixture-key",
        ASR_MAIN_FEATURES="live_cc,clip",
        ASR_OTHER_PROVIDER="aliyun",
        ASR_OTHER_WORKSPACE_HOST=OTHER_HOST,
        ASR_OTHER_API_KEY="other-fixture-key",
        ASR_OTHER_REALTIME_MODEL="fun-asr-realtime-2026-02-28",
        ASR_OTHER_FEATURES="dictation,podcast_alignment",
    )
    resolver = ConfiguredRealtimeCaptionProfileResolver(settings)
    live = resolver.resolve("user", "continuous")
    dictation = resolver.resolve("user", "dictation")
    alignment = resolve_caption_profile(settings, "podcast_alignment")
    assert live.settings.destination == (
        f"wss://{MAIN_HOST}/api-ws/v1/inference",
        "fun-asr-realtime",
    )
    assert (
        alignment.settings.destination
        == dictation.settings.destination
        == (
            f"wss://{OTHER_HOST}/api-ws/v1/inference",
            "fun-asr-realtime-2026-02-28",
        )
    )
    assert (live.id, live.settings.api_key) == ("MAIN", "main-fixture-key")
    assert (dictation.id, dictation.settings.api_key) == ("OTHER", "other-fixture-key")
    assert alignment.route.feature == "podcast_alignment"
    assert alignment.settings.proxy == "http://proxy.test:8000"
    assert (
        live.max_seconds_for("continuous"),
        dictation.max_seconds_for("dictation"),
    ) == (
        3600,
        60,
    )
    assert "main-fixture-key" not in repr(live)
    assert "other-fixture-key" not in repr(dictation)
    # A configuration change cannot rebind an already admitted operation.
    settings.ASR_PROFILES = parse_asr_profiles({})
    assert dictation.settings.api_key == "other-fixture-key"
    with pytest.raises(VoiceError, match="not enabled"):
        resolver.resolve("user", "dictation")


def test_xfyun_signed_transport_has_a_fixed_disclosed_destination():
    settings = config(
        ASR_SPEECH_PROVIDER="xfyun",
        ASR_SPEECH_FEATURES="live_cc,dictation,podcast_alignment",
        ASR_SPEECH_APP_ID="test-app-id",
        ASR_SPEECH_ACCESS_KEY_ID="test-access-id",
        ASR_SPEECH_ACCESS_KEY_SECRET="test-secret",
        ASR_SPEECH_LANGUAGE="en",
    )
    settings.REALTIME_CAPTION_USE_PROXY = False
    profile = resolve_caption_profile(settings, "live_cc")
    assert profile.provider_id == "xfyun_rtasr"
    assert profile.settings.language == "en"
    assert profile.settings.proxy is None
    assert caption_recipient(profile) == (
        "iFLYTEK",
        ("wss://office-api-ast-dx.iflyaisol.com/ast/communicate/v1", "rtasr"),
    )
    for credential in ("test-app-id", "test-access-id", "test-secret"):
        assert credential not in repr(profile)
    assert resolve_caption_profile(settings, "podcast_alignment") is None


@pytest.mark.parametrize(
    "invalid",
    [
        {"ASR_OTHER_WORKSPACE_HOST": ""},
        {"ASR_OTHER_WORKSPACE_HOST": "untrusted.example"},
        {"ASR_OTHER_WORKSPACE_HOST": f"user:secret@{OTHER_HOST}"},
        {"ASR_OTHER_WORKSPACE_HOST": f"{OTHER_HOST}:443"},
        {"ASR_OTHER_WORKSPACE_HOST": f"{OTHER_HOST}/?"},
        {"ASR_OTHER_WORKSPACE_HOST": f"x.{OTHER_HOST}"},
        {"ASR_OTHER_REALTIME_MODEL": "fun-asr-flash-2026-06-15"},
        {"ASR_OTHER_REALTIME_MODEL": "fun-asr-realtime-v999"},
        {"ASR_OTHER_API_KEY": ""},
    ],
)
def test_invalid_route_does_not_use_unrelated_keys_or_a_working_profile(invalid):
    settings = config(
        **{
            "ASR_MAIN_PROVIDER": "aliyun",
            "ASR_MAIN_WORKSPACE_HOST": MAIN_HOST,
            "ASR_MAIN_API_KEY": "main-fixture-key",
            "ASR_MAIN_FEATURES": "live_cc",
            "ASR_OTHER_PROVIDER": "aliyun",
            "ASR_OTHER_WORKSPACE_HOST": OTHER_HOST,
            "ASR_OTHER_API_KEY": "other-fixture-key",
            "ASR_OTHER_FEATURES": "dictation",
            **invalid,
        }
    )
    resolver = ConfiguredRealtimeCaptionProfileResolver(settings)
    with pytest.raises(VoiceError) as denied:
        resolver.resolve("user", "dictation")
    assert denied.value.code == "provider_disabled"
    assert resolver.resolve("user", "continuous").id == "MAIN"
