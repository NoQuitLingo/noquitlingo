"""
Transcription service module.

Provides AI-powered audio transcription with time-aligned segments.
"""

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
]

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
        supported_local_engines = {
            "sensevoice",
            "faster_whisper",
            "qwen3_asr",
            "cohere_transcribe",
        }
        if local_engine not in supported_local_engines:
            raise ValueError(
                "Unsupported TRANSCRIPTION_LOCAL_ENGINE. Use 'sensevoice', "
                "'faster_whisper', 'qwen3_asr', or 'cohere_transcribe'."
            )
        if local_engine in {"qwen3_asr", "cohere_transcribe"}:
            try:
                from .aligned_asr_engine import AlignedAsrEngine

                _default_engine = AlignedAsrEngine(local_engine)
            except ImportError as e:
                raise ImportError(
                    "Aligned local transcription dependencies not found. "
                    "Install with 'uv sync --extra local-asr-aligned'."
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
