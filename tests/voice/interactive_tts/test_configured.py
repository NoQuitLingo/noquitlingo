import pytest
from pydantic import ValidationError

from app.config import Settings
from app.services.voice.shared.errors import VoiceError
from app.services.voice.speech_synthesis.interactive.configured import (
    DEEPGRAM_PROFILE_ID,
    QWEN_PROFILE_ID,
    create_interactive_tts_profile_resolver,
)


def make_settings(**overrides):
    values = {
        "INTERACTIVE_TTS_ENABLED_PROVIDERS": "qwen,deepgram",
        "INTERACTIVE_TTS_PROFILE_SELECTION_ENABLED": True,
        "DASHSCOPE_API_KEY": "dash-secret",
        "DEEPGRAM_API_KEY": "deepgram-secret",
    }
    values.update(overrides)
    return Settings(_env_file=None, **values)


def test_settings_normalize_explicit_interactive_provider_allowlist():
    config = make_settings()

    assert config.INTERACTIVE_TTS_ENABLED_PROVIDERS == [
        "qwen_tts_realtime",
        "deepgram_flux",
    ]


def test_settings_reject_unknown_interactive_provider():
    with pytest.raises(ValidationError):
        Settings(
            _env_file=None,
            INTERACTIVE_TTS_ENABLED_PROVIDERS="qwen,arbitrary-provider",
        )


def test_profile_resolver_exposes_only_safe_allowlisted_values():
    resolver = create_interactive_tts_profile_resolver(
        make_settings(INTERACTIVE_TTS_DEFAULT_PROFILE_ID=DEEPGRAM_PROFILE_ID)
    )

    profiles = resolver.list_safe_profiles("user-1")
    assert [profile.id for profile in profiles] == [
        QWEN_PROFILE_ID,
        DEEPGRAM_PROFILE_ID,
    ]
    assert resolver.resolve("user-1", None).safe.id == DEEPGRAM_PROFILE_ID
    assert resolver.resolve("user-1", QWEN_PROFILE_ID).provider_id == (
        "qwen_tts_realtime"
    )
    assert "secret" not in repr(profiles)


def test_voice_lab_can_select_allowlisted_profiles_without_a_product_default():
    resolver = create_interactive_tts_profile_resolver(
        make_settings(INTERACTIVE_TTS_DEFAULT_PROFILE_ID="")
    )

    assert [profile.id for profile in resolver.list_safe_profiles("user-1")] == [
        QWEN_PROFILE_ID,
        DEEPGRAM_PROFILE_ID,
    ]
    assert resolver.resolve("user-1", QWEN_PROFILE_ID).safe.id == QWEN_PROFILE_ID
    with pytest.raises(VoiceError) as exc_info:
        resolver.resolve("user-1", None)
    assert exc_info.value.code == "profile_not_found"


def test_profile_selection_is_default_only_unless_explicitly_enabled():
    resolver = create_interactive_tts_profile_resolver(
        make_settings(
            INTERACTIVE_TTS_PROFILE_SELECTION_ENABLED=False,
            INTERACTIVE_TTS_DEFAULT_PROFILE_ID=QWEN_PROFILE_ID,
        )
    )

    assert [profile.id for profile in resolver.list_safe_profiles("user-1")] == [
        QWEN_PROFILE_ID
    ]
    with pytest.raises(VoiceError) as exc_info:
        resolver.resolve("user-1", DEEPGRAM_PROFILE_ID)
    assert exc_info.value.code == "profile_not_found"


def test_enabled_provider_without_backend_credential_is_not_available():
    resolver = create_interactive_tts_profile_resolver(
        make_settings(DASHSCOPE_API_KEY="", DEEPGRAM_API_KEY="")
    )

    assert resolver.list_safe_profiles("user-1") == []
    with pytest.raises(VoiceError) as exc_info:
        resolver.resolve("user-1", None)
    assert exc_info.value.code == "provider_disabled"


def test_explicit_missing_default_does_not_silently_fallback():
    resolver = create_interactive_tts_profile_resolver(
        make_settings(INTERACTIVE_TTS_DEFAULT_PROFILE_ID="missing-profile")
    )

    assert resolver.list_safe_profiles("user-1") == []
    with pytest.raises(VoiceError) as exc_info:
        resolver.resolve("user-1", None)
    assert exc_info.value.code == "profile_not_found"
