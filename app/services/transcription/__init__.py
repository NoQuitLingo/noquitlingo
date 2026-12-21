"""
Transcription service module.

Provides AI-powered audio transcription with time-aligned segments.
"""

import asyncio
import logging

from .schemas import AudioInput, TranscriptionSegment, TranscriptionResult
from .base import BaseTranscriptionEngine, TranscriptionError
from app.config import settings
from app.services.asr import AsrRoute

__all__ = [
    "AudioInput",
    "TranscriptionSegment",
    "TranscriptionResult",
    "BaseTranscriptionEngine",
    "TranscriptionError",
    "get_default_engine",
    "engine_for_route",
    "preload_engine",
    "run_idle_model_cleanup",
    "shutdown_engine",
]

logger = logging.getLogger(__name__)

# Singleton engine instance (lazy initialized)
_default_engine: BaseTranscriptionEngine | None = None


def engine_for_route(route: AsrRoute) -> BaseTranscriptionEngine:
    """Construct only the file adapter bound at Podcast admission."""
    if route.feature != "podcast_transcription":
        raise ValueError("A Podcast file route is required")
    if route.provider == "aliyun":
        from .aliyun_bailian import AliyunBailianTranscriptionEngine

        return AliyunBailianTranscriptionEngine(
            api_key=route.api_key, model=route.model, base_url=route.file_base_url
        )
    if route.provider == "worker":
        from .remote import RemoteTranscriptionEngine

        return RemoteTranscriptionEngine(route.endpoint, api_key=route.api_key)
    if (
        route.provider == "local"
        and route.model == settings.TRANSCRIPTION_LOCAL_ENGINE.strip().lower()
    ):
        return get_default_engine()
    raise ValueError("Unsupported transcription route")


def get_default_engine() -> BaseTranscriptionEngine:
    """The process-local engine, independent of any Podcast assignment."""
    global _default_engine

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
                    "Please install with 'uv sync --extra local-asr-sensevoice'."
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
