from __future__ import annotations

import sys
from types import ModuleType
from typing import Any

from app.config import settings
from app.services.transcription.sensevoice import SenseVoiceEngine


def _install_fake_fun_asr(monkeypatch, calls: list[dict[str, Any]]) -> None:
    module = ModuleType("funasr")
    module.AutoModel = lambda **kwargs: calls.append(kwargs) or object()  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "funasr", module)


def test_fun_asr_nano_uses_packaged_model_implementation(monkeypatch) -> None:
    calls: list[dict[str, Any]] = []

    monkeypatch.setattr(
        settings,
        "SENSEVOICE_MODEL",
        "FunAudioLLM/Fun-ASR-Nano-2512",
    )
    _install_fake_fun_asr(monkeypatch, calls)

    engine = SenseVoiceEngine(device="cpu")
    engine._load_model()

    assert calls == [
        {
            "model": "FunAudioLLM/Fun-ASR-Nano-2512",
            "device": "cpu",
            "disable_update": True,
        }
    ]
    assert engine._is_fun_asr_nano is True
    assert engine._model_loaded is True


def test_sensevoice_keeps_remote_code_loading(monkeypatch) -> None:
    calls: list[dict[str, Any]] = []

    monkeypatch.setattr(settings, "SENSEVOICE_MODEL", "iic/SenseVoiceSmall")
    _install_fake_fun_asr(monkeypatch, calls)

    engine = SenseVoiceEngine(device="cpu")
    engine._load_model()

    assert calls == [
        {
            "model": "iic/SenseVoiceSmall",
            "trust_remote_code": True,
            "device": "cpu",
            "disable_update": True,
        }
    ]
    assert engine._is_fun_asr_nano is False
    assert engine._model_loaded is True
