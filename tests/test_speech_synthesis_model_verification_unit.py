from __future__ import annotations

import hashlib
import importlib.util
from pathlib import Path
import sys

import pytest


SCRIPT = (
    Path(__file__).resolve().parents[1]
    / "apps"
    / "services"
    / "speech-synthesis"
    / "verify_model_installation.py"
)
SPEC = importlib.util.spec_from_file_location(
    "speech_synthesis_model_verification", SCRIPT
)
assert SPEC is not None and SPEC.loader is not None
verification = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = verification
SPEC.loader.exec_module(verification)


def _lock_for(data: bytes) -> dict[str, object]:
    return {
        "shared_reference_audio": {
            "target": "references/prompt.wav",
            "size_bytes": len(data),
            "sha256": hashlib.sha256(data).hexdigest(),
        }
    }


def test_shared_reference_audio_matches_size_and_digest(tmp_path: Path):
    data = b"RIFF-reference-WAVE"
    reference = tmp_path / "references" / "prompt.wav"
    reference.parent.mkdir()
    reference.write_bytes(data)

    verification.verify_shared_reference_audio(tmp_path, _lock_for(data))


def test_shared_reference_audio_rejects_a_directory_or_changed_content(
    tmp_path: Path,
):
    reference = tmp_path / "references" / "prompt.wav"
    reference.mkdir(parents=True)

    with pytest.raises(RuntimeError, match="not a file"):
        verification.verify_shared_reference_audio(tmp_path, _lock_for(b"expected"))

    reference.rmdir()
    reference.write_bytes(b"changed")
    with pytest.raises(RuntimeError, match="verification failed"):
        verification.verify_shared_reference_audio(tmp_path, _lock_for(b"expected"))


def test_models_directory_accepts_an_absolute_host_path(tmp_path: Path):
    assert verification.validate_models_dir(tmp_path) == tmp_path


def test_models_directory_must_be_an_absolute_host_path():
    with pytest.raises(ValueError, match="absolute"):
        verification.validate_models_dir(Path("speech-synthesis"))
