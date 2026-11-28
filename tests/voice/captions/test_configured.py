import json

import pytest

from app.config import Settings
from app.realtime_asr_config import canonical_fun_asr_endpoint
from app.services.voice.realtime_caption.configured import (
    ConfiguredRealtimeCaptionProfileResolver,
)
from app.services.voice.realtime_caption.models import FunAsrCaptionSettings
from app.services.voice.shared.errors import VoiceError


MAIN_URL = "wss://fixture.ap-southeast-1.maas.aliyuncs.com/api-ws/v1/inference"
OTHER_URL = "wss://another.cn-beijing.maas.aliyuncs.com/api-ws/v1/inference"


def config(**overrides):
    values = {
        "REALTIME_CAPTION_PROVIDER": "voxtral",
        "REALTIME_CAPTION_ENABLED_PROVIDERS": ["voxtral"],
        "REALTIME_CAPTION_MAX_SECONDS": 60,
        "REALTIME_CAPTION_CONTINUOUS_MAX_SECONDS": 3600,
        "REALTIME_CAPTION_USE_PROXY": False,
        "REALTIME_CAPTION_DEFAULT_WS_URL": "ws://localhost:8001/v1/realtime",
        "REALTIME_CAPTION_VOXTRAL_MODEL": "voxtral-test",
        "DASHSCOPE_API_KEY": "",
        "REALTIME_ASR": {},
        **overrides,
    }
    return Settings(_env_file=None, **values)


def test_default_profile_is_backend_resolved_without_client_provider_options():
    profile = ConfiguredRealtimeCaptionProfileResolver(config()).resolve(
        "user", "dictation"
    )
    assert profile.provider_id == "voxtral"
    assert profile.settings.model == "voxtral-test"
    assert profile.dictation_max_seconds == 60


def test_legacy_fun_asr_requires_a_key_and_does_not_fall_back_to_enabled_voxtral():
    settings = config(
        REALTIME_CAPTION_PROVIDER="fun_asr",
        REALTIME_CAPTION_ENABLED_PROVIDERS=["fun_asr", "voxtral"],
    )
    resolver = ConfiguredRealtimeCaptionProfileResolver(settings)
    with pytest.raises(VoiceError) as exc_info:
        resolver.resolve("user", "dictation")
    assert exc_info.value.code == "provider_disabled"
    settings.DASHSCOPE_API_KEY = "fixture-only"
    assert isinstance(
        resolver.resolve("user", "dictation").settings, FunAsrCaptionSettings
    )


def named_profile(**overrides):
    return {
        "provider": "fun_asr",
        "model": "fun-asr-realtime",
        "endpoint": MAIN_URL,
        "api_key_env": "ASR_MAIN_API_KEY",
        **overrides,
    }


def test_selected_modes_use_default_and_override_without_touching_unselected_modes(
    monkeypatch,
):
    monkeypatch.setenv("ASR_MAIN_API_KEY", "main-fixture-key")
    monkeypatch.setenv("ASR_OTHER_API_KEY", "other-fixture-key")
    values = {
        "default_profile": "main",
        "profiles": {
            "main": named_profile(),
            "other": named_profile(endpoint=OTHER_URL, api_key_env="ASR_OTHER_API_KEY"),
        },
        "overrides": {"dictation": "other"},
    }
    inactive = config(REALTIME_ASR=values)
    resolver = ConfiguredRealtimeCaptionProfileResolver(inactive)
    assert resolver.resolve("user", "continuous").provider_id == "voxtral"
    assert resolver.resolve("user", "dictation").provider_id == "voxtral"
    active = config(
        REALTIME_ASR={**values, "use_profiles_for": ["live_cc", "dictation"]}
    )
    resolver = ConfiguredRealtimeCaptionProfileResolver(active)
    live = resolver.resolve("user", "continuous")
    dictation = resolver.resolve("user", "dictation")
    assert (live.id, live.settings.upstream_url) == ("main", MAIN_URL)
    assert (dictation.id, dictation.settings.upstream_url) == ("other", OTHER_URL)
    assert (live.settings.api_key, dictation.settings.api_key) == (
        "main-fixture-key",
        "other-fixture-key",
    )


@pytest.mark.parametrize(
    "target",
    [
        None,
        named_profile(provider="voxtral"),
        named_profile(endpoint="wss://untrusted.example/api-ws/v1/inference"),
        named_profile(api_key_env="DB_PASSWORD"),
        named_profile(api_key_env="ASR_MISSING_API_KEY"),
    ],
    ids=[
        "missing-profile",
        "unsupported-provider",
        "untrusted-host",
        "invalid-reference",
        "missing-key",
    ],
)
def test_selected_bad_profile_never_falls_back_to_default_or_legacy(
    monkeypatch, target
):
    monkeypatch.setenv("ASR_MAIN_API_KEY", "valid-default-fixture")
    monkeypatch.setenv("DB_PASSWORD", "not-an-asr-secret")
    profiles = {"main": named_profile()}
    if target is not None:
        profiles["chosen"] = target
    resolver = ConfiguredRealtimeCaptionProfileResolver(
        config(
            REALTIME_ASR={
                "default_profile": "main",
                "profiles": profiles,
                "use_profiles_for": ["dictation"],
                "overrides": {"dictation": "chosen"},
            }
        )
    )
    with pytest.raises(VoiceError) as denied:
        resolver.resolve("user", "dictation")
    assert denied.value.code == "provider_disabled"
    assert "not-an-asr-secret" not in str(denied.value)
    assert resolver.resolve("user", "continuous").provider_id == "voxtral"


@pytest.mark.parametrize(
    "values",
    [{"use_profiles_for": ["podcast_clip"]}, {"overrides": {"podcast_clip": "main"}}],
    ids=["selector", "override"],
)
def test_clip_is_not_a_realtime_profile_feature(values):
    with pytest.raises(ValueError, match="REALTIME_ASR must be a valid"):
        config(REALTIME_ASR=values)


def test_dotenv_secrets_honor_process_precedence_and_preserve_explicit_blank(
    tmp_path, monkeypatch
):
    raw = json.dumps(
        {
            "default_profile": "main",
            "profiles": {
                "main": named_profile(endpoint=MAIN_URL.replace("fixture", "FIXTURE"))
            },
            "use_profiles_for": ["dictation"],
        }
    )
    dotenv = tmp_path / "synthetic.env"
    dotenv.write_text(
        f"REALTIME_ASR='{raw}'\nASR_MAIN_API_KEY='dotenv-fixture-secret'\n",
        encoding="utf-8",
    )
    monkeypatch.delenv("REALTIME_ASR", raising=False)
    monkeypatch.delenv("ASR_MAIN_API_KEY", raising=False)
    from_file = Settings(_env_file=dotenv)
    route = ConfiguredRealtimeCaptionProfileResolver(from_file).resolve(
        "user", "dictation"
    )
    assert route.settings.destination == (MAIN_URL, "fun-asr-realtime")
    assert route.settings.api_key == "dotenv-fixture-secret"
    assert "dotenv-fixture-secret" not in repr(route)
    assert "dotenv-fixture-secret" not in from_file.model_dump_json()
    assert Settings(_env_file=None).REALTIME_ASR.profiles == {}
    monkeypatch.setenv("ASR_MAIN_API_KEY", "process-fixture-secret")
    route = ConfiguredRealtimeCaptionProfileResolver(
        Settings(_env_file=dotenv)
    ).resolve("user", "dictation")
    assert route.settings.api_key == "process-fixture-secret"
    monkeypatch.setenv("ASR_MAIN_API_KEY", "")
    resolver = ConfiguredRealtimeCaptionProfileResolver(Settings(_env_file=dotenv))
    with pytest.raises(VoiceError) as denied:
        resolver.resolve("user", "dictation")
    assert denied.value.code == "provider_disabled"
    monkeypatch.setenv("REALTIME_ASR", "")
    assert not Settings(_env_file=dotenv).REALTIME_ASR.use_profiles_for


def test_malformed_dotenv_config_does_not_disclose_unexpected_input(
    tmp_path, monkeypatch
):
    monkeypatch.delenv("REALTIME_ASR", raising=False)
    dotenv = tmp_path / "synthetic.env"
    dotenv.write_text(
        "REALTIME_ASR='{\"secret-accidentally-pasted\":true}'\n", encoding="utf-8"
    )
    with pytest.raises(
        ValueError, match="REALTIME_ASR must be a valid single-line profile JSON object"
    ) as error:
        Settings(_env_file=dotenv)
    assert "secret-accidentally-pasted" not in repr(error.value)
    assert error.value.__context__ is None


@pytest.mark.parametrize(
    "url",
    [
        MAIN_URL + "?",
        MAIN_URL + "#",
        MAIN_URL + "/",
        MAIN_URL + "\n",
        MAIN_URL.replace("wss:", "ws:"),
        MAIN_URL.replace("fixture.", "bad_label."),
        MAIN_URL.replace("fixture.", "x.fixture."),
        MAIN_URL.replace("fixture.", "-fixture."),
        MAIN_URL.replace("fixture.", "a" * 64 + "."),
        MAIN_URL.replace("fixture.", "private:secret@fixture."),
        MAIN_URL.replace(".com/", ".com:443/"),
        MAIN_URL.replace(".com/", ".com.invalid/"),
    ],
)
def test_noncanonical_or_untrusted_endpoint_syntax_is_refused(url):
    assert canonical_fun_asr_endpoint(url) is None
