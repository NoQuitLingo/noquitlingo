"""
Transcription service module.

Provides AI-powered audio transcription with time-aligned segments.
"""

import asyncio
import logging

from .schemas import AudioInput, TranscriptionSegment, TranscriptionResult
from .base import BaseTranscriptionEngine, TranscriptionError
from app.config import settings

__all__ = [
    "AudioInput",
    "TranscriptionSegment",
    "TranscriptionResult",
    "BaseTranscriptionEngine",
    "TranscriptionError",
    "get_default_engine",
    "preload_engine",
    "run_idle_model_cleanup",
    "shutdown_engine",
]

logger = logging.getLogger(__name__)

# Singleton engine instance (lazy initialized)
_default_engine: BaseTranscriptionEngine | None = None


def get_default_engine(
    remote_url: str | None = None,
    api_key: str | None = None,
    provider: str | None = None,
    model: str | None = None,
) -> BaseTranscriptionEngine:
    """
    Get the transcription engine.

    Args:
        remote_url: Optional URL for self-hosted remote transcription.
                    If provided, returns a new RemoteTranscriptionEngine instance.
        api_key: Optional API key for remote transcription.
        provider: Optional provider id. Supports: "aliyun_official", "faster_whisper".
        model: Optional model id for provider-specific engines.

    Returns:
        Transcription engine instance
    """
    global _default_engine

    normalized_provider = (provider or "").strip().lower()
    normalized_remote_url = (remote_url or "").strip()

    # Backward-compatible shortcut: allow marker string in remote_url.
    if not normalized_provider and normalized_remote_url.lower() in {
        "aliyun://official",
        "aliyun",
        "dashscope",
        "bailian",
    }:
        normalized_provider = "aliyun_official"
        normalized_remote_url = ""

    if normalized_provider == "aliyun_official":
        from .aliyun_bailian import AliyunBailianTranscriptionEngine

        return AliyunBailianTranscriptionEngine(
            api_key=api_key or "",
            model=model,
        )

    if normalized_provider == "faster_whisper":
        from .faster_whisper_engine import FasterWhisperEngine

        return FasterWhisperEngine()

    # If remote URL is provided, always return a new self-hosted Remote engine.
    if normalized_remote_url:
        from .remote import RemoteTranscriptionEngine

        resolved_api_key = (api_key or "").strip() or (
            settings.TRANSCRIPTION_REMOTE_API_KEY or ""
        ).strip()
        return RemoteTranscriptionEngine(
            normalized_remote_url,
            api_key=resolved_api_key or None,
        )

    # Otherwise return singleton local engine
    if _default_engine is None:
        local_engine = settings.TRANSCRIPTION_LOCAL_ENGINE.strip().lower()
        aligned_engines = {"qwen3_asr", "cohere_transcribe", "cohere_transcribe_2_nano"}
        supported_local_engines = aligned_engines | {"sensevoice", "faster_whisper"}
        if local_engine not in supported_local_engines:
            supported = ", ".join(sorted(supported_local_engines))
            raise ValueError(
                f"Unsupported TRANSCRIPTION_LOCAL_ENGINE. Use: {supported}."
            )
        if local_engine in aligned_engines:
            try:
                from .aligned_asr_engine import AlignedAsrEngine

                _default_engine = AlignedAsrEngine(local_engine)
            except ImportError as e:
                extra = (
                    "local-asr-cohere-nano"
                    if local_engine == "cohere_transcribe_2_nano"
                    else "local-asr-aligned"
                )
                raise ImportError(
                    "Aligned local transcription dependencies not found. "
                    f"Install with 'uv sync --extra {extra}'."
                ) from e
        elif local_engine == "faster_whisper":
            try:
                from .faster_whisper_engine import FasterWhisperEngine

                _default_engine = FasterWhisperEngine()
            except ImportError as e:
                raise ImportError(
                    "Local transcription dependencies (faster-whisper) not found. "
                    "Please install with 'uv sync --extra local-asr-faster-whisper' "
                    "or switch TRANSCRIPTION_LOCAL_ENGINE=sensevoice."
                ) from e
        else:
            try:
                from .sensevoice import SenseVoiceEngine

                _default_engine = SenseVoiceEngine()
            except ImportError as e:
                # Provide a clear error if optional dependencies are missing
                raise ImportError(
                    "Local transcription dependencies (funasr, torch) not found. "
                    "Please install with 'uv sync --extra local-asr-sensevoice' "
                    "or configure a Remote URL."
                ) from e

    return _default_engine


def release_idle_engine_models() -> None:
    """Sweep only an already-created aligned engine; never load models here."""
    if _default_engine is None:
        return
    from .aligned_asr_engine import AlignedAsrEngine

    if isinstance(_default_engine, AlignedAsrEngine):
        _default_engine.release_idle_models()


async def run_idle_model_cleanup() -> None:
    interval = min(30, settings.TRANSCRIPTION_ALIGNED_MODEL_IDLE_TIMEOUT_SECONDS)
    while True:
        await asyncio.sleep(interval)
        try:
            await asyncio.to_thread(release_idle_engine_models)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.warning(
                "Aligned ASR idle cleanup failed exception_class=%s",
                type(exc).__name__,
            )


def shutdown_engine() -> None:
    """Release the existing singleton without constructing a new engine."""
    global _default_engine

    engine = _default_engine
    if engine is not None:
        try:
            engine.close()
        finally:
            _default_engine = None


def preload_engine() -> None:
    """
    Preload the local transcription engine model if available.
    """
    try:
        engine = get_default_engine()
        # Only SenseVoiceEngine has _load_model
        if hasattr(engine, "_load_model"):
            engine._load_model()  # type: ignore
    except ImportError:
        pass  # Skip if local engine not installed
