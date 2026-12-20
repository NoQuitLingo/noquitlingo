"""The flat operator contract, independent of any provider transport."""

import pytest

from app.asr_config import asr_environment, parse_asr_profiles
from app.config import Settings
from app.services.asr import resolve_asr_route


def test_settings_merge_individual_fields_without_restoring_blank_credentials(
    monkeypatch, tmp_path
):
    monkeypatch.delenv("LUMORALINGO_ASR_PROCESS_ONLY", raising=False)
    source = tmp_path / "speech.env"
    source.write_text(
        "ASR_S2_PROVIDER=deepgram\nASR_S2_API_KEY=file-only-secret\n"
        "ASR_S2_FEATURES=clip\n",
        encoding="utf-8",
    )

    def config(**overrides):
        return Settings(_env_file=source, USAGE_ENFORCEMENT="self_hosted", **overrides)

    assert resolve_asr_route(config(), "clip").api_key == "file-only-secret"
    monkeypatch.setenv("ASR_S2_API_KEY", "")
    assert resolve_asr_route(config(), "clip") is None
    monkeypatch.setenv("ASR_S2_API_KEY", "process-only-secret")
    assert resolve_asr_route(config(), "clip").api_key == "process-only-secret"
    assert resolve_asr_route(config(ASR_S2_FEATURES=""), "clip") is None
    selected = config(ASR_S2_API_KEY="constructor-only-secret")
    route = resolve_asr_route(selected, "clip")
    assert route.api_key == "constructor-only-secret"
    assert "ASR_PROFILES" not in selected.model_dump()
    for output in (
        repr(selected),
        selected.model_dump_json(),
        repr(selected.ASR_PROFILES),
        repr(route),
    ):
        assert "constructor-only-secret" not in output


def test_missing_local_runtime_leaves_server_jobs_unavailable(monkeypatch):
    monkeypatch.setattr("app.services.asr.find_spec", lambda _: None)
    config = Settings(
        _env_file=None,
        ASR_FILES_PROVIDER="local",
        ASR_FILES_FEATURES="podcast_transcription",
        TRANSCRIPTION_LOCAL_ENGINE="faster_whisper",
    )
    assert resolve_asr_route(config, "podcast_transcription") is None


def test_credentials_or_an_installed_engine_never_enable_a_feature():
    values = {
        "ASR_UNUSED_API_KEY": "synthetic",
        "ASR_IDLE_PROVIDER": "aliyun",
        "ASR_IDLE_API_KEY": "synthetic",
        "DASHSCOPE_API_KEY": "synthetic",
        "DEEPGRAM_API_KEY": "synthetic",
        "TRANSCRIPTION_LOCAL_ENGINE": "sensevoice",
    }
    assert not asr_environment(values)
    assert not Settings(_env_file=None, **values).ASR_PROFILES.by_feature


@pytest.mark.parametrize(
    "invalid",
    [
        {"ASR_9_PROVIDER": "private-value"},
        {"ASR_BAD_NAME_PROVIDER": "private-value"},
        {"ASR_A_PROVIDER": "private-value"},
        {"ASR_A_FEATURES": "clip,private-value"},
        {"ASR_A_FEATURES": "clip, clip"},
        {"ASR_A_ENDPOINT": "private-value"},
        {"ASR_A_API_KEY": "private-value\nASR_OTHER_PROVIDER=local"},
        {"ASR_PROFILES": "private-value"},
    ],
)
def test_malformed_profiles_are_rejected_without_echoing_values(invalid):
    with pytest.raises(ValueError) as failure:
        parse_asr_profiles(
            {"ASR_A_PROVIDER": "deepgram", "ASR_A_FEATURES": "clip", **invalid}
        )
    assert "private-value" not in str(failure.value)


@pytest.mark.parametrize(
    "file_host", ["dashscope-intl.aliyuncs.com", "other.cn-beijing.maas.aliyuncs.com"]
)
def test_invalid_recording_host_disables_only_that_operation(file_host):
    config = Settings(
        _env_file=None,
        ASR_MAIN_PROVIDER="aliyun",
        ASR_MAIN_API_KEY="fixture",
        ASR_MAIN_WORKSPACE_HOST="one.cn-beijing.maas.aliyuncs.com",
        ASR_MAIN_FILE_HOST=file_host,
        ASR_MAIN_FEATURES="live_cc,podcast_transcription",
    )
    assert resolve_asr_route(config, "podcast_transcription") is None
    assert (
        resolve_asr_route(config, "live_cc").endpoint
        == "wss://one.cn-beijing.maas.aliyuncs.com/api-ws/v1/inference"
    )


@pytest.mark.parametrize(
    ("provider", "endpoint"),
    [
        ("worker", "http://public.example/api/transcribe"),
        ("worker", "http://169.254.169.254/api/transcribe"),
        ("worker", "http://[::ffff:169.254.169.254]/api/transcribe"),
        ("worker", "https://name@worker.example/api/transcribe"),
        ("worker", "https://worker.example/api/transcribe?key=unsafe"),
        ("voxtral", "wss://untrusted.example/v1/realtime"),
        ("voxtral", "ws://localhost:invalid/v1/realtime"),
    ],
)
def test_invalid_destinations_are_not_disclosed_or_selected(provider, endpoint):
    feature = "live_cc" if provider == "voxtral" else "podcast_transcription"
    config = Settings(
        _env_file=None,
        ASR_LOCAL_PROVIDER=provider,
        ASR_LOCAL_ENDPOINT=endpoint,
        ASR_LOCAL_FEATURES=feature,
        ASR_LOCAL_API_KEY="fixture",
    )
    assert resolve_asr_route(config, feature) is None
