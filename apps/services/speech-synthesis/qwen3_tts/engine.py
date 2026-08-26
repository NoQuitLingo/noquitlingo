"""Pinned Qwen3-TTS 12Hz 0.6B Base engine adapter."""

from __future__ import annotations

from dataclasses import dataclass
import os
from pathlib import Path
import sys
from typing import Any

from worker_common.audio import (
    bytes_in_chunks,
    pcm_s16le_to_wav,
    run_blocking_until_complete,
    samples_to_pcm_s16le,
)
from worker_common.engine import EncodedAudio, EngineMetadata, SynthesisInput
from worker_common.errors import provider_unavailable

DEFAULT_REFERENCE_TEXT = "希望你以后能够做的比我还好呦。"


@dataclass(frozen=True)
class Qwen3TTSConfig:
    source_dir: Path
    model_dir: Path
    default_reference_audio: Path
    default_reference_text: str = DEFAULT_REFERENCE_TEXT
    dtype: str = "auto"

    @classmethod
    def from_env(cls) -> "Qwen3TTSConfig":
        return cls(
            source_dir=Path(
                os.getenv("QWEN3_TTS_SOURCE_DIR", "/opt/engines/Qwen3-TTS")
            ),
            model_dir=Path(
                os.getenv(
                    "SPEECH_SYNTHESIS_MODEL_DIR",
                    "/models/Qwen3-TTS-12Hz-0.6B-Base",
                )
            ),
            default_reference_audio=Path(
                os.getenv(
                    "SPEECH_SYNTHESIS_DEFAULT_REFERENCE_AUDIO",
                    "/models/references/zero_shot_prompt.wav",
                )
            ),
            default_reference_text=os.getenv(
                "SPEECH_SYNTHESIS_DEFAULT_REFERENCE_TEXT", DEFAULT_REFERENCE_TEXT
            ),
            dtype=os.getenv("QWEN3_TTS_DTYPE", "auto"),
        )


class Qwen3TTS06BBaseEngine:
    def __init__(self, metadata: EngineMetadata, config: Qwen3TTSConfig) -> None:
        self.metadata = metadata
        self.config = config
        self._model: Any | None = None

    async def start(self) -> None:
        await run_blocking_until_complete(self._load)

    def _load(self) -> None:
        _require_path(self.config.source_dir, "Qwen3-TTS source directory")
        _require_path(self.config.model_dir, "Qwen3-TTS model directory")
        _require_file(self.config.default_reference_audio, "default reference audio")
        source = str(self.config.source_dir)
        if source not in sys.path:
            sys.path.insert(0, source)
        try:
            import torch
            from qwen_tts import Qwen3TTSModel
        except ImportError as exc:
            raise RuntimeError(
                "Qwen3-TTS runtime dependencies are unavailable"
            ) from exc
        if not torch.cuda.is_available():
            raise RuntimeError("Qwen3-TTS worker requires a CUDA GPU")
        dtype = _resolve_dtype(torch, self.config.dtype)
        self._model = Qwen3TTSModel.from_pretrained(
            str(self.config.model_dir),
            device_map="cuda:0",
            dtype=dtype,
            attn_implementation="sdpa",
        )

    async def close(self) -> None:
        self._model = None
        try:
            import torch
        except ImportError:
            return
        if torch.cuda.is_available():
            torch.cuda.empty_cache()

    async def synthesize(self, request: SynthesisInput) -> EncodedAudio:
        model = self._model
        if model is None:
            raise provider_unavailable("Qwen3-TTS engine is not loaded")
        reference_path = (
            request.reference_audio_path
            if request.voice_mode == "reference"
            else str(self.config.default_reference_audio)
        )
        assert reference_path is not None
        is_request_reference = request.voice_mode == "reference"

        def render_wav() -> tuple[bytes, int]:
            wavs, sample_rate = model.generate_voice_clone(
                text=request.text,
                language=_qwen_language(request.language),
                ref_audio=reference_path,
                ref_text=(
                    None if is_request_reference else self.config.default_reference_text
                ),
                x_vector_only_mode=is_request_reference,
                non_streaming_mode=True,
            )
            if not wavs:
                raise RuntimeError("Qwen3-TTS returned no audio")
            pcm = samples_to_pcm_s16le(wavs[0], normalized=True)
            return pcm_s16le_to_wav(pcm, sample_rate_hz=int(sample_rate)), int(
                sample_rate
            )

        wav, sample_rate = await run_blocking_until_complete(render_wav)
        return EncodedAudio("audio/wav", sample_rate, 1, bytes_in_chunks(wav))


def _qwen_language(language: str | None) -> str:
    if not language:
        return "Auto"
    base = language.split("-", 1)[0].lower()
    return {
        "zh": "Chinese",
        "en": "English",
        "de": "German",
        "it": "Italian",
        "pt": "Portuguese",
        "es": "Spanish",
        "ja": "Japanese",
        "ko": "Korean",
        "fr": "French",
        "ru": "Russian",
    }.get(base, "Auto")


def _require_path(path: Path, label: str) -> None:
    if not path.exists():
        raise RuntimeError(f"{label} does not exist")


def _require_file(path: Path, label: str) -> None:
    if not path.is_file():
        raise RuntimeError(f"{label} is not a file")


def _resolve_dtype(torch: Any, configured: str) -> Any:
    normalized = configured.strip().lower()
    if normalized == "auto":
        # Turing (compute capability 7.x) has no native BF16, and the Qwen
        # sampling path can produce NaNs in FP16. Favor correctness there.
        major, _minor = torch.cuda.get_device_capability(0)
        return (
            torch.bfloat16
            if major >= 8 and torch.cuda.is_bf16_supported()
            else torch.float32
        )
    mapping = {
        "float32": torch.float32,
        "fp32": torch.float32,
        "float16": torch.float16,
        "fp16": torch.float16,
        "bfloat16": torch.bfloat16,
        "bf16": torch.bfloat16,
    }
    try:
        dtype = mapping[normalized]
    except KeyError as exc:
        raise RuntimeError("QWEN3_TTS_DTYPE must be auto, fp32, fp16, or bf16") from exc
    if dtype is torch.bfloat16 and not torch.cuda.is_bf16_supported():
        raise RuntimeError("QWEN3_TTS_DTYPE=bf16 requires a BF16-capable GPU")
    return dtype
