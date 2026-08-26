"""Pinned IndexTTS-2.5 engine adapter."""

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
    sync_iterable_to_async,
)
from worker_common.engine import EncodedAudio, EngineMetadata, SynthesisInput
from worker_common.errors import provider_unavailable


REQUIRED_MODEL_FILES = (
    "config.yaml",
    "gpt.pth",
    "codec.pth",
    "s2mel.pth",
    "wav2vec2bert_stats.pt",
    "hf_cache/w2v-bert-2.0/model.safetensors",
    "hf_cache/w2v-bert-2.0/config.json",
    "hf_cache/w2v-bert-2.0/preprocessor_config.json",
    "hf_cache/semantic_codec_model.safetensors",
    "hf_cache/campplus_cn_common.bin",
    "hf_cache/bigvgan/config.json",
    "hf_cache/bigvgan/bigvgan_generator.pt",
)


@dataclass(frozen=True)
class IndexTTS25Config:
    source_dir: Path
    model_dir: Path
    default_reference_audio: Path
    use_bf16: bool = False

    @classmethod
    def from_env(cls) -> "IndexTTS25Config":
        return cls(
            source_dir=Path(os.getenv("INDEXTTS_SOURCE_DIR", "/opt/engines/index-tts")),
            model_dir=Path(
                os.getenv("SPEECH_SYNTHESIS_MODEL_DIR", "/models/IndexTTS-2.5")
            ),
            default_reference_audio=Path(
                os.getenv(
                    "SPEECH_SYNTHESIS_DEFAULT_REFERENCE_AUDIO",
                    "/models/references/zero_shot_prompt.wav",
                )
            ),
            use_bf16=_env_bool("INDEXTTS_USE_BF16", False),
        )


class IndexTTS25Engine:
    def __init__(self, metadata: EngineMetadata, config: IndexTTS25Config) -> None:
        self.metadata = metadata
        self.config = config
        self._model: Any | None = None

    async def start(self) -> None:
        await run_blocking_until_complete(self._load)

    def _load(self) -> None:
        _require_path(self.config.source_dir, "IndexTTS source directory")
        _require_path(self.config.model_dir, "IndexTTS model directory")
        _require_file(self.config.default_reference_audio, "default reference audio")
        _require_model_files(self.config.model_dir)
        source = str(self.config.source_dir)
        if source not in sys.path:
            sys.path.insert(0, source)
        try:
            import torch
            from indextts.infer_v2_5 import IndexTTS2
        except ImportError as exc:
            raise RuntimeError("IndexTTS runtime dependencies are unavailable") from exc
        if self.config.use_bf16 and not torch.cuda.is_bf16_supported():
            raise RuntimeError("INDEXTTS_USE_BF16 requires a BF16-capable GPU")
        self._model = IndexTTS2(
            cfg_path=str(self.config.model_dir / "config.yaml"),
            model_dir=str(self.config.model_dir),
            use_bf16=self.config.use_bf16,
            device="cuda:0",
            use_gpt_latent=False,
            use_cuda_kernel=False,
            use_deepspeed=False,
            use_accel=False,
            use_torch_compile=False,
            use_qwen_emo=False,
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
            raise provider_unavailable("IndexTTS engine is not loaded")
        reference_path = (
            request.reference_audio_path
            if request.voice_mode == "reference"
            else str(self.config.default_reference_audio)
        )
        assert reference_path is not None
        language = _index_language(request.language)
        duration_factor = 1.0 / (request.speaking_rate or 1.0)
        sample_rate = 22050

        def inference(*, stream: bool):
            return model.infer(
                reference_path,
                request.text,
                None,
                language,
                stream_return=stream,
                duration_factor=duration_factor,
                verbose=False,
            )

        if request.output_format == "pcm_s16le":
            chunks = sync_iterable_to_async(
                lambda: inference(stream=True),
                lambda samples: samples_to_pcm_s16le(samples, normalized=False),
            )
            return EncodedAudio("audio/x-pcm", sample_rate, 1, chunks)

        def render_wav() -> bytes:
            result = inference(stream=False)
            if result is None:
                raise RuntimeError("IndexTTS returned no audio")
            actual_rate, samples = result
            pcm = samples_to_pcm_s16le(samples, normalized=False)
            return pcm_s16le_to_wav(pcm, sample_rate_hz=int(actual_rate))

        wav = await run_blocking_until_complete(render_wav)
        return EncodedAudio("audio/wav", sample_rate, 1, bytes_in_chunks(wav))


def _index_language(language: str | None) -> str:
    if not language:
        return "ZH"
    base = language.split("-", 1)[0].lower()
    return {
        "zh": "ZH",
        "en": "EN",
        "ja": "JA",
        "es": "ES",
        "ar": "AR",
    }.get(base, "EN")


def _require_path(path: Path, label: str) -> None:
    if not path.exists():
        raise RuntimeError(f"{label} does not exist")


def _require_file(path: Path, label: str) -> None:
    if not path.is_file():
        raise RuntimeError(f"{label} is not a file")


def _require_model_files(model_dir: Path) -> None:
    missing = [
        relative
        for relative in REQUIRED_MODEL_FILES
        if not (model_dir / relative).is_file()
    ]
    if missing:
        raise RuntimeError(
            "IndexTTS model installation is incomplete; missing " + missing[0]
        )


def _env_bool(name: str, default: bool) -> bool:
    value = os.getenv(name)
    if value is None:
        return default
    return value.strip().lower() in {"1", "true", "yes", "on"}
