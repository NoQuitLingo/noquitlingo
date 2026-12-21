"""
Base transcription engine interface.

All transcription engines must implement this interface.
"""

from abc import ABC, abstractmethod
import hashlib
import json
from typing import Optional

from app.language_core import resolve_capability

from .schemas import AudioInput, TranscriptionResult


def transcription_reuse_fingerprint(
    policy: str, *options: str | int | float | bool | None
) -> str:
    """Opaque compatibility evidence, not public model/configuration metadata.

    Bump the engine policy when decoding, segmentation or normalization semantics
    change. Only audited server-owned engines opt in; arbitrary remote names/URLs
    do not prove compatible generation and must not be used as fingerprints.
    """
    return hashlib.sha256(
        json.dumps(
            [policy, *options], separators=(",", ":"), ensure_ascii=True
        ).encode()
    ).hexdigest()


class BaseTranscriptionEngine(ABC):
    """
    Abstract base class for transcription engines.

    All transcription engines (SenseVoice, Whisper, Deepgram, etc.)
    must implement this interface to ensure consistent behavior.
    """

    # URL-capable providers fetch public audio themselves. File-only engines
    # remain the conservative default; callers own temporary-file acquisition.
    supports_url_input: bool = False
    # Undeclared worker policy is not a promise of automatic detection.
    default_recognition_language = "und"
    word_alignment_languages: frozenset[str] = frozenset()

    def recognition_language(self, audio: AudioInput) -> str:
        """Resolve an explicit recognition request without mutating shared engines."""
        language = audio.requested_language
        if language is None:
            return self.default_recognition_language
        if language == "auto":
            if self.default_recognition_language == "auto":
                return language
            raise TranscriptionError(
                "The selected recognizer does not support automatic detection",
                engine=self.name,
                code="missing_resource",
            )
        supported = self.get_supported_languages() or ()
        reason = resolve_capability(
            "transcription",
            language,
            {"recognizer"} if language in supported else set(),
        )
        if reason:
            raise TranscriptionError(
                "The selected recognizer cannot honor the requested language",
                engine=self.name,
                code=reason,
            )
        return language

    def alignment_unavailable_reason(self, learning_language: str) -> str | None:
        """Recognition (including auto-detection) alone does not promise word timing."""
        resources = (
            {"aligner"} if learning_language in self.word_alignment_languages else set()
        )
        return resolve_capability("alignment", learning_language, resources)

    @property
    @abstractmethod
    def name(self) -> str:
        """
        Engine name identifier.

        Returns:
            Unique name for this engine (e.g., "sensevoice-large", "whisper-large-v3")
        """
        pass

    @abstractmethod
    def transcribe(self, audio: AudioInput) -> TranscriptionResult:
        """
        Transcribe audio to text with timestamps.

        This is the core method that performs the actual transcription.
        Implementations should handle:
        - Audio preprocessing (resampling, format conversion)
        - Chunking for long audio files
        - Merging results from multiple chunks

        Args:
            audio: AudioInput instance containing the audio to transcribe

        Returns:
            TranscriptionResult with segments and metadata

        Raises:
            TranscriptionError: If transcription fails
        """
        pass

    @property
    def reuse_fingerprint(self) -> str | None:
        """Compatibility for server-verified input reuse; unknown engines opt out.

        This describes generation policy, not byte-for-byte deterministic ASR.
        Domain callers still bind input bytes, language, coverage, normalization
        version and current membership. User-supplied engine overrides opt out.
        """
        return None

    def is_available(self) -> bool:
        """
        Check if the engine is available and ready to use.

        Override this method to check for:
        - Required dependencies
        - GPU availability
        - Model files
        - API credentials

        Returns:
            True if the engine is ready, False otherwise
        """
        return True

    def close(self) -> None:
        """Release engine-owned resources; stateless engines need no cleanup."""

    def get_supported_languages(self) -> Optional[list[str]]:
        """
        Get list of supported languages.

        Returns:
            Verified explicit recognition codes. None means no targeting contract.
        """
        return None


class TranscriptionError(Exception):
    """Exception raised when transcription fails."""

    def __init__(
        self,
        message: str,
        engine: str,
        cause: Optional[Exception] = None,
        code: Optional[str] = None,
    ):
        self.message = message
        self.engine = engine
        self.cause = cause
        self.code = code
        super().__init__(f"[{engine}] {message}")
