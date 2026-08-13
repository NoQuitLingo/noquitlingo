"""Pinned Fun-CosyVoice3-0.5B-2512 engine adapter."""

from __future__ import annotations

from dataclasses import dataclass
import os
from pathlib import Path
import sys
from typing import Any, Iterable

from worker_common.audio import (
    bytes_in_chunks,
    pcm_s16le_to_wav,
    run_blocking_until_complete,
    samples_to_pcm_s16le,
    sync_iterable_to_async,
)
from worker_common.engine import EncodedAudio, EngineMetadata, SynthesisInput
from worker_common.errors import provider_unavailable

DEFAULT_REFERENCE_TEXT = (
    "You are a helpful assistant.<|endofprompt|>希望你以后能够做的比我还好呦。"
)
MODEL_PROMPT_PREFIX = "You are a helpful assistant.<|endofprompt|>"


@dataclass(frozen=True)
class CosyVoice3Config:
    source_dir: Path
    model_dir: Path
    default_reference_audio: Path
    wetext_resource_dir: Path
    default_reference_text: str = DEFAULT_REFERENCE_TEXT
    fp16: bool = True

    @classmethod
    def from_env(cls) -> "CosyVoice3Config":
        return cls(
            source_dir=Path(
                os.getenv("COSYVOICE_SOURCE_DIR", "/opt/engines/CosyVoice")
            ),
            model_dir=Path(
                os.getenv(
                    "SPEECH_SYNTHESIS_MODEL_DIR",
                    "/models/Fun-CosyVoice3-0.5B-2512",
                )
            ),
            default_reference_audio=Path(
                os.getenv(
                    "SPEECH_SYNTHESIS_DEFAULT_REFERENCE_AUDIO",
                    "/models/references/zero_shot_prompt.wav",
                )
            ),
            wetext_resource_dir=Path(
                os.getenv("COSYVOICE_WETEXT_RESOURCE_DIR", "/opt/resources/wetext")
            ),
            default_reference_text=os.getenv(
                "SPEECH_SYNTHESIS_DEFAULT_REFERENCE_TEXT", DEFAULT_REFERENCE_TEXT
            ),
            fp16=_env_bool("COSYVOICE_FP16", True),
        )


class CosyVoice3Engine:
    def __init__(self, metadata: EngineMetadata, config: CosyVoice3Config) -> None:
        self.metadata = metadata
        self.config = config
        self._model: Any | None = None

    async def start(self) -> None:
        await run_blocking_until_complete(self._load)

    def _load(self) -> None:
        _require_path(self.config.source_dir, "CosyVoice source directory")
        _require_path(self.config.model_dir, "CosyVoice model directory")
        _require_file(self.config.default_reference_audio, "default reference audio")
        _require_path(self.config.wetext_resource_dir, "WeText resource directory")
        source = str(self.config.source_dir)
        if source not in sys.path:
            sys.path.insert(0, source)
        try:
            _use_offline_wetext(self.config.wetext_resource_dir)
            from cosyvoice.cli.cosyvoice import CosyVoice3
        except ImportError as exc:
            raise RuntimeError(
                "CosyVoice runtime dependencies are unavailable"
            ) from exc
        self._model = CosyVoice3(
            str(self.config.model_dir),
            load_trt=False,
            load_vllm=False,
            fp16=self.config.fp16,
        )
        _require_cuda_tokenizer(self._model)

    async def close(self) -> None:
        self._model = None
        await _empty_cuda_cache()

    async def synthesize(self, request: SynthesisInput) -> EncodedAudio:
        model = self._model
        if model is None:
            raise provider_unavailable("CosyVoice engine is not loaded")
        sample_rate = int(model.sample_rate)

        def inference(*, stream: bool) -> Iterable[dict[str, Any]]:
            reference_path = (
                request.reference_audio_path
                if request.voice_mode == "reference"
                else str(self.config.default_reference_audio)
            )
            assert reference_path is not None
            speed = request.speaking_rate or 1.0
            if request.instruction:
                instruction = _cosy_instruction(request.instruction)
                return model.inference_instruct2(
                    request.text,
                    instruction,
                    reference_path,
                    stream=stream,
                    speed=speed,
                )
            if request.voice_mode == "reference":
                return model.inference_cross_lingual(
                    f"{MODEL_PROMPT_PREFIX}{request.text}",
                    reference_path,
                    stream=stream,
                    speed=speed,
                )
            return model.inference_zero_shot(
                request.text,
                self.config.default_reference_text,
                reference_path,
                stream=stream,
                speed=speed,
            )

        def to_pcm(item: dict[str, Any]) -> bytes:
            return samples_to_pcm_s16le(item["tts_speech"], normalized=True)

        if request.output_format == "pcm_s16le":
            chunks = sync_iterable_to_async(
                lambda: inference(stream=True),
                to_pcm,
            )
            return EncodedAudio("audio/x-pcm", sample_rate, 1, chunks)

        def render_wav() -> bytes:
            pcm = b"".join(to_pcm(item) for item in inference(stream=False))
            return pcm_s16le_to_wav(pcm, sample_rate_hz=sample_rate)

        wav = await run_blocking_until_complete(render_wav)
        return EncodedAudio("audio/wav", sample_rate, 1, bytes_in_chunks(wav))


def _cosy_instruction(instruction: str) -> str:
    stripped = instruction.strip()
    if stripped.endswith("<|endofprompt|>"):
        return stripped
    return f"You are a helpful assistant. {stripped}<|endofprompt|>"


def _require_path(path: Path, label: str) -> None:
    if not path.exists():
        raise RuntimeError(f"{label} does not exist")


def _require_file(path: Path, label: str) -> None:
    if not path.is_file():
        raise RuntimeError(f"{label} is not a file")


def _use_offline_wetext(resource_dir: Path) -> None:
    """Bind WeText's implicit ModelScope lookup to an immutable local checkout."""
    import wetext.wetext as wetext_runtime

    def local_snapshot_download(model_id: str, *_args: Any, **_kwargs: Any) -> str:
        if model_id != "pengzhendong/wetext":
            raise RuntimeError(f"Unexpected WeText resource lookup: {model_id}")
        return str(resource_dir)

    wetext_runtime.snapshot_download = local_snapshot_download


def _require_cuda_tokenizer(model: Any) -> None:
    providers = model.frontend.speech_tokenizer_session.get_providers()
    if not providers or providers[0] != "CUDAExecutionProvider":
        raise RuntimeError(
            "CosyVoice speech tokenizer did not initialize with CUDAExecutionProvider"
        )


def _env_bool(name: str, default: bool) -> bool:
    value = os.getenv(name)
    if value is None:
        return default
    return value.strip().lower() in {"1", "true", "yes", "on"}


async def _empty_cuda_cache() -> None:
    try:
        import torch
    except ImportError:
        return
    if torch.cuda.is_available():
        torch.cuda.empty_cache()
