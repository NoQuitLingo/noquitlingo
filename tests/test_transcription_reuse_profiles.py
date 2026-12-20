"""Reuse is opt-in generation compatibility, never an arbitrary engine URL/name."""

import re
from dataclasses import replace

import pytest

from app.config import settings
from app.services.transcription import (
    AudioInput,
    BaseTranscriptionEngine,
    TranscriptionError,
)
from app.services.transcription import aligned_asr_engine as aligned
from app.services.transcription.aliyun_bailian import AliyunBailianTranscriptionEngine
from app.services.transcription.faster_whisper_engine import FasterWhisperEngine
from app.services.transcription.remote import RemoteTranscriptionEngine
from app.services.transcription.sensevoice import SenseVoiceEngine


class UnknownEngine(BaseTranscriptionEngine):
    name = "same-display-name-does-not-prove-compatibility"

    def transcribe(self, _audio):
        pytest.fail("Fingerprinting must not load models or transcribe")


@pytest.mark.parametrize(
    "engine",
    [
        UnknownEngine(),
        RemoteTranscriptionEngine(
            "https://private-test.invalid/asr", api_key="private-test-key"
        ),
        AliyunBailianTranscriptionEngine(
            api_key="private-test-key",
            model="fun-asr",
            base_url="https://dashscope.aliyuncs.com/api/v1",
        ),
    ],
)
def test_unknown_and_user_configured_providers_never_supply_reuse_evidence(engine):
    assert engine.reuse_fingerprint is None


@pytest.mark.parametrize(
    "engine",
    [
        FasterWhisperEngine(),
        SenseVoiceEngine(),
        aligned.AlignedAsrEngine("qwen3_asr"),
        aligned.AlignedAsrEngine("cohere_transcribe"),
        aligned.AlignedAsrEngine("cohere_transcribe_2_nano"),
    ],
)
def test_server_profiles_are_small_opaque_stable_and_model_free(engine):
    value = engine.reuse_fingerprint
    assert re.fullmatch(r"[0-9a-f]{64}", value)
    assert engine.reuse_fingerprint == value
    assert not getattr(engine, "_model_loaded", False)


@pytest.mark.parametrize(
    "key,value",
    [
        ("FASTER_WHISPER_MODEL", "/private/new-model"),
        ("FASTER_WHISPER_COMPUTE_TYPE", "float32-test"),
        ("FASTER_WHISPER_BEAM_SIZE", 93),
        ("FASTER_WHISPER_VAD_FILTER", False),
    ],
)
def test_whisper_generation_settings_change_compatibility(monkeypatch, key, value):
    monkeypatch.setattr(settings, "FASTER_WHISPER_VAD_FILTER", True)
    engine = FasterWhisperEngine()
    original = engine.reuse_fingerprint
    monkeypatch.setattr(settings, key, value)
    assert engine.reuse_fingerprint != original
    assert "/private/" not in engine.reuse_fingerprint


def test_recognition_target_is_not_detection_or_alignment(monkeypatch):
    monkeypatch.setattr(settings, "SENSEVOICE_MODEL", "iic/SenseVoiceSmall")
    engine = SenseVoiceEngine()
    assert engine.recognition_language(AudioInput(requested_language="auto")) == "auto"
    assert engine.recognition_language(AudioInput(requested_language="en")) == "en"
    assert engine.alignment_unavailable_reason("en") == "missing_resource"
    aligned_engine = aligned.AlignedAsrEngine("qwen3_asr")
    assert aligned_engine.alignment_unavailable_reason("en") is None
    for requested in ("auto", "und", "fr"):
        with pytest.raises(TranscriptionError):
            aligned_engine.transcribe(AudioInput(requested_language=requested))
    assert not aligned_engine._recognizer
    remote = RemoteTranscriptionEngine("https://example.invalid/asr")
    with pytest.raises(TranscriptionError) as error:
        remote.transcribe(AudioInput(requested_language="auto"))
    assert error.value.code == "missing_resource"


def test_sensevoice_extracts_language_tokens_without_guessing_english():
    engine = SenseVoiceEngine()
    assert engine._detect_primary_language(engine._parse_result(["words"])) is None
    segments = engine._parse_result(
        [{"text": "<|ja|><|NEUTRAL|>こんにちは", "timestamp": [[0, 200, "こんにちは"]]}]
    )
    assert engine._detect_primary_language(segments) == "ja"
    mixed = segments + engine._parse_result(["<|en|>hello"])
    assert engine._detect_primary_language(mixed) is None


def test_sensevoice_actual_model_and_segmentation_not_display_label_bind_profile(
    monkeypatch,
):
    engine = SenseVoiceEngine()
    original = engine.reuse_fingerprint
    name = engine.name
    monkeypatch.setattr(settings, "SENSEVOICE_MODEL", "/private/other-model")
    assert engine.name == name
    assert engine.reuse_fingerprint != original
    updated = engine.reuse_fingerprint
    monkeypatch.setattr(engine, "OVERLAP_DURATION", engine.OVERLAP_DURATION + 1)
    assert engine.reuse_fingerprint != updated


def test_aligned_profile_binds_recognizer_and_aligner_revisions(monkeypatch):
    engine = aligned.AlignedAsrEngine("qwen3_asr")
    original = engine.reuse_fingerprint
    nano = aligned.AlignedAsrEngine("cohere_transcribe_2_nano")
    native = nano.reuse_fingerprint
    cohere = aligned.AlignedAsrEngine("cohere_transcribe").reuse_fingerprint
    assert len({original, native, cohere}) == 3
    engine._spec = replace(engine._spec, revision="new-recognizer-revision")
    assert engine.reuse_fingerprint != original
    updated = engine.reuse_fingerprint
    monkeypatch.setattr(aligned, "_ALIGNER_REVISION", "new-aligner-revision")
    assert engine.reuse_fingerprint != updated
    assert nano.reuse_fingerprint == native
