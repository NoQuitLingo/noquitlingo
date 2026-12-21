"""
SenseVoice transcription engine implementation.

Uses FunAudioLLM/SenseVoice for local GPU-based speech recognition.
https://github.com/FunAudioLLM/SenseVoice

Supports two model types:
- iic/SenseVoiceSmall: Original SenseVoice model
- FunAudioLLM/Fun-ASR-Nano-2512: New ASR large model with 31 language support
"""

from __future__ import annotations

import logging
import importlib.util
import re
from pathlib import Path
from typing import TYPE_CHECKING, Any, Optional

from app.config import settings
from app.services.core.observability import log_event
from .base import (
    BaseTranscriptionEngine,
    TranscriptionError,
    transcription_reuse_fingerprint,
)
from .schemas import AudioInput, TranscriptionResult, TranscriptionSegment
from .utils import (
    chunk_audio,
    cleanup_chunks,
    get_audio_duration,
    merge_overlapping_segments,
)

if TYPE_CHECKING:
    pass

logger = logging.getLogger(__name__)

# Model type detection
FUN_ASR_NANO_MODELS = {"FunAudioLLM/Fun-ASR-Nano-2512", "Fun-ASR-Nano-2512"}

# Pre-compiled regex patterns (avoid re-compiling in hot paths)
SENSEVOICE_LANGUAGE_PATTERN = re.compile(r"<\|(zh|en|ja|ko|yue)\|>")
SENSEVOICE_TOKEN_PATTERN = re.compile(r"<\|[^|]+\|>")  # <|en|>, <|EMO_UNKNOWN|>, etc.


class SenseVoiceEngine(BaseTranscriptionEngine):
    """
    SenseVoice local GPU transcription engine.

    Features:
    - High-accuracy multilingual speech recognition
    - Emotion detection
    - Audio event detection ([Music], [Laughter], etc.)
    - Supports long audio via chunking with overlap
    """

    default_recognition_language = "auto"

    # Chunking configuration
    # Fun-ASR-Nano can handle longer chunks with batch_size_s parameter
    CHUNK_DURATION = 30.0  # seconds per chunk (default)
    CHUNK_DURATION_FUN_ASR = 60.0  # Fun-ASR-Nano supports longer chunks
    OVERLAP_DURATION = 2.0  # overlap between chunks

    # Batch size for inference (seconds of audio to process at once)
    BATCH_SIZE_S = 60  # SenseVoice default
    BATCH_SIZE_S_FUN_ASR = 5  # Fun-ASR-Nano recommended (from official example)

    # SenseVoice event tags
    EVENT_PATTERN = re.compile(r"\[([A-Za-z]+)\]")
    EMOTION_TAGS = {
        "happy",
        "sad",
        "angry",
        "neutral",
        "fearful",
        "disgusted",
        "surprised",
    }
    EVENT_TAGS = {"Music", "Laughter", "Cough", "Applause", "BGM", "Speech"}

    def __init__(self, model_size: str = "small", device: str = "cuda:0"):
        """
        Initialize SenseVoice engine.

        Args:
            model_size: Model size ("small" or "large")
            device: Device to use ("cuda" or "cpu")
        """
        self.model_size = model_size
        self.device = device
        self._model: Any = None  # FunASR AutoModel instance (lazy loaded)
        self._model_loaded = False
        self._is_fun_asr_nano = False  # Flag for Fun-ASR-Nano model type

    @property
    def name(self) -> str:
        return f"sensevoice-{self.model_size}"

    @property
    def reuse_fingerprint(self) -> str:
        return transcription_reuse_fingerprint(
            "sensevoice-timed-text-v2",
            self.default_recognition_language,
            settings.SENSEVOICE_MODEL,
            self.model_size,
            self.CHUNK_DURATION,
            self.CHUNK_DURATION_FUN_ASR,
            self.OVERLAP_DURATION,
            self.BATCH_SIZE_S,
            self.BATCH_SIZE_S_FUN_ASR,
        )

    def _load_model(self):
        """Lazy load the SenseVoice model."""
        if self._model_loaded:
            return

        try:
            from funasr import AutoModel

            # ModelScope model ID format: namespace/name
            # Configured in app/config.py (default: iic/SenseVoiceSmall)
            model_name = settings.SENSEVOICE_MODEL

            # Check if using Fun-ASR-Nano model (requires VAD)
            self._is_fun_asr_nano = any(
                nano_model in model_name for nano_model in FUN_ASR_NANO_MODELS
            )

            log_event(
                logger,
                "transcription.sensevoice.loading_model",
                fields={"fun_asr_nano": self._is_fun_asr_nano},
            )

            if self._is_fun_asr_nano:
                # Note: We load WITHOUT VAD model to avoid FunASR's inference_with_vad bug
                # (KeyError when timestamp format doesn't match expected list format)
                # Instead, we'll handle long audio by chunking manually
                self._model = AutoModel(
                    model=model_name,
                    device=self.device,
                    disable_update=True,  # Skip version check for faster startup
                )
            else:
                # Original SenseVoice model
                self._model = AutoModel(
                    model=model_name,
                    trust_remote_code=True,
                    device=self.device,
                    disable_update=True,  # Skip version check for faster startup
                )

            self._model_loaded = True
            logger.info("SenseVoice model loaded successfully")

        except ImportError as e:
            raise TranscriptionError(
                "funasr package not installed. Install with: pip install funasr",
                engine=self.name,
                cause=e,
            )
        except Exception as e:
            raise TranscriptionError(
                f"Failed to load SenseVoice model: {e}",
                engine=self.name,
                cause=e,
            )

    def is_available(self) -> bool:
        """Check if SenseVoice is available."""
        try:
            import torch

            if importlib.util.find_spec("funasr") is None:
                return False

            # Check CUDA availability if using GPU
            if self.device == "cuda" and not torch.cuda.is_available():
                logger.warning("CUDA not available, SenseVoice will use CPU")
                return True  # Still available, just slower

            return True
        except ImportError:
            return False

    def get_supported_languages(self) -> list[str]:
        """SenseVoice supports multiple languages."""
        if any(name in settings.SENSEVOICE_MODEL for name in FUN_ASR_NANO_MODELS):
            return []  # This adapter only dispatches automatic Fun-ASR requests.
        return ["zh", "en", "ja", "ko", "yue"]  # Cantonese

    def transcribe(self, audio: AudioInput) -> TranscriptionResult:
        """
        Transcribe audio using SenseVoice.

        For long audio files, splits into chunks with overlap
        and merges results intelligently.

        Args:
            audio: AudioInput instance

        Returns:
            TranscriptionResult with time-aligned segments
        """
        requested = self.recognition_language(audio)
        self._load_model()

        audio_path = audio.to_local_path()
        total_duration = get_audio_duration(audio_path)

        log_event(
            logger,
            "transcription.sensevoice.started",
            fields={"duration_seconds": total_duration},
        )

        if self._is_fun_asr_nano:
            # Fun-ASR-Nano: use chunking for long audio (VAD has compatibility issues)
            if total_duration <= self.CHUNK_DURATION + 5:
                segments = self._transcribe_fun_asr_nano(audio_path)
            else:
                segments = self._transcribe_fun_asr_nano_chunked(
                    audio_path, total_duration
                )
        elif total_duration <= self.CHUNK_DURATION + 5:
            # Short audio: process directly
            segments = self._transcribe_single(audio_path, requested)
        else:
            # Long audio: chunk and merge
            segments = self._transcribe_chunked(audio_path, total_duration, requested)

        # Build full text
        full_text = " ".join(seg.text for seg in segments)

        # Targeted recognition may echo its requested language in rich tokens.
        if requested != "auto":
            for segment in segments:
                segment.language = None
        language = self._detect_primary_language(segments)

        return TranscriptionResult(
            segments=segments,
            full_text=full_text,
            duration=total_duration,
            language=language,
        )

    def _transcribe_fun_asr_nano(self, audio_path: Path) -> list[TranscriptionSegment]:
        """Transcribe using Fun-ASR-Nano model for short audio."""
        try:
            # Fun-ASR-Nano without VAD - for short audio only
            # Use batch_size_s for better performance
            result = self._model.generate(
                input=[str(audio_path)],  # Fun-ASR-Nano expects list input
                cache={},
                batch_size_s=self.BATCH_SIZE_S_FUN_ASR,
            )

            return self._parse_fun_asr_nano_result(result)

        except Exception as e:
            log_event(
                logger,
                "transcription.sensevoice.failed",
                level=logging.WARNING,
                fields={"exception_class": type(e).__name__},
            )
            raise TranscriptionError(
                f"Transcription failed: {e}",
                engine=self.name,
                cause=e,
            )

    def _parse_fun_asr_nano_result(self, result: list) -> list[TranscriptionSegment]:
        """
        Parse Fun-ASR-Nano output into TranscriptionSegments.

        Fun-ASR-Nano returns token-level timestamps in the format:
        {
            'key': 'filename',
            'text': 'transcribed text',
            'timestamps': [
                {'token': 'word', 'start_time': 0.06, 'end_time': 0.12, 'score': 0.0},
                ...
            ]
        }
        """
        segments = []

        if not result:
            return segments

        for item in result:
            if not isinstance(item, dict):
                # Handle string result (fallback)
                if isinstance(item, str):
                    clean_text = self._clean_text(item)
                    if clean_text:
                        segments.append(
                            TranscriptionSegment(
                                start_time=0.0,
                                end_time=0.0,
                                text=clean_text,
                            )
                        )
                continue

            text = item.get("text", "")
            timestamps = item.get("timestamps", [])

            if timestamps:
                # Fun-ASR-Nano provides token-level timestamps
                # Group tokens into word-level segments for better readability
                segments.extend(self._group_tokens_to_segments(timestamps))
            elif text:
                # Fallback: no timestamps available
                clean_text = self._clean_text(text)
                if clean_text:
                    segments.append(
                        TranscriptionSegment(
                            start_time=0.0,
                            end_time=0.0,
                            text=clean_text,
                        )
                    )

        return segments

    def _group_tokens_to_segments(
        self, timestamps: list[dict], max_segment_duration: float = 15.0
    ) -> list[TranscriptionSegment]:
        """
        Group token-level timestamps into sentence-level segments.

        Fun-ASR-Nano returns BPE subword tokens where:
        - Tokens starting with space (e.g., ' Day', ' is') indicate new words
        - Tokens without space (e.g., 'V', 'al', 'ent') are subword continuations
        - Punctuation like '.' is a separate token

        Args:
            timestamps: List of token timestamps from Fun-ASR-Nano
            max_segment_duration: Maximum duration for a single segment

        Returns:
            List of TranscriptionSegments with proper sentence grouping
        """
        if not timestamps:
            return []

        # Sentence-ending punctuation (as standalone tokens)
        sentence_end_tokens = {".", "!", "?", "。", "！", "？"}

        segments = []
        current_tokens = []
        current_start = None
        current_end = None

        for ts in timestamps:
            token = ts.get("token", "")
            start_time = ts.get("start_time", 0.0)
            end_time = ts.get("end_time", 0.0)

            if not token:
                continue

            # Initialize segment start
            if current_start is None:
                current_start = start_time

            current_end = end_time
            current_tokens.append(token)

            # Check if this token is sentence-ending punctuation
            is_sentence_end = token.strip() in sentence_end_tokens

            # Check segment duration
            segment_duration = current_end - current_start

            # Create segment on sentence boundary or max duration
            if is_sentence_end or segment_duration >= max_segment_duration:
                text = self._merge_tokens(current_tokens)
                clean_text = self._clean_text(text)
                if clean_text:
                    segments.append(
                        TranscriptionSegment(
                            start_time=current_start,
                            end_time=current_end,
                            text=clean_text,
                        )
                    )
                # Reset for next segment
                current_tokens = []
                current_start = None
                current_end = None

        # Handle remaining tokens (no sentence-ending punctuation at the end)
        if current_tokens and current_start is not None:
            text = self._merge_tokens(current_tokens)
            clean_text = self._clean_text(text)
            if clean_text:
                segments.append(
                    TranscriptionSegment(
                        start_time=current_start,
                        end_time=current_end or current_start,
                        text=clean_text,
                    )
                )

        return segments

    def _merge_tokens(self, tokens: list[str]) -> str:
        """
        Merge BPE tokens into readable text.

        Handles common BPE patterns:
        - Tokens starting with space indicate word boundaries
        - Tokens without space are continuations
        """
        if not tokens:
            return ""

        # Simple concatenation - BPE tokens usually include spacing info
        result = "".join(tokens)

        # Clean up multiple spaces
        result = re.sub(r"\s+", " ", result)

        return result.strip()

    def _transcribe_fun_asr_nano_chunked(
        self, audio_path: Path, total_duration: float
    ) -> list[TranscriptionSegment]:
        """Transcribe long audio using Fun-ASR-Nano by chunking manually."""
        chunks = None
        try:
            # Split audio into chunks - Fun-ASR-Nano can handle longer chunks
            chunks = chunk_audio(
                audio_path,
                chunk_duration=self.CHUNK_DURATION_FUN_ASR,
                overlap_duration=self.OVERLAP_DURATION,
            )

            logger.info(f"Processing {len(chunks)} chunks with Fun-ASR-Nano")

            all_segments: list[TranscriptionSegment] = []

            for i, (chunk_path, chunk_start, chunk_end) in enumerate(chunks):
                logger.debug(
                    f"Processing chunk {i + 1}/{len(chunks)}: {chunk_start:.1f}s - {chunk_end:.1f}s"
                )

                try:
                    result = self._model.generate(
                        input=[str(chunk_path)],  # Fun-ASR-Nano expects list input
                        cache={},
                        batch_size_s=self.BATCH_SIZE_S_FUN_ASR,
                    )

                    # Parse result - now returns segments with token-level timestamps
                    chunk_segments = self._parse_fun_asr_nano_result(result)

                    # Adjust timestamps to global timeline
                    for seg in chunk_segments:
                        seg.start_time += chunk_start
                        seg.end_time += chunk_start
                        all_segments.append(seg)

                except Exception as e:
                    log_event(
                        logger,
                        "transcription.sensevoice.chunk_failed",
                        level=logging.WARNING,
                        fields={"chunk_index": i, "exception_class": type(e).__name__},
                    )
                    # Continue with other chunks

            # Merge segments with same text in overlapping regions
            merged_segments = self._merge_adjacent_segments(all_segments)

            return merged_segments

        finally:
            # Clean up temporary chunk files
            if chunks:
                cleanup_chunks(chunks)

    def _merge_adjacent_segments(
        self, segments: list[TranscriptionSegment]
    ) -> list[TranscriptionSegment]:
        """Merge adjacent segments that might have duplicate text from overlapping chunks."""
        if not segments:
            return []

        merged = [segments[0]]

        for seg in segments[1:]:
            last = merged[-1]
            # If segments overlap and have similar text, merge them
            if last.end_time >= seg.start_time:
                # Check for duplicate/similar text
                if seg.text in last.text or last.text in seg.text:
                    # Extend the last segment
                    last.end_time = max(last.end_time, seg.end_time)
                    if len(seg.text) > len(last.text):
                        last.text = seg.text
                else:
                    # Different text, keep both but adjust times
                    merged.append(seg)
            else:
                merged.append(seg)

        return merged

    def _transcribe_single(
        self, audio_path: Path, requested: str = "auto"
    ) -> list[TranscriptionSegment]:
        """Transcribe a single audio file without chunking."""
        try:
            result = self._model.generate(
                input=str(audio_path),
                cache={},
                language=requested,
                use_itn=True,
                batch_size_s=self.BATCH_SIZE_S,
            )

            return self._parse_result(result)

        except Exception as e:
            raise TranscriptionError(
                f"Transcription failed: {e}",
                engine=self.name,
                cause=e,
            )

    def _transcribe_chunked(
        self, audio_path: Path, total_duration: float, requested: str = "auto"
    ) -> list[TranscriptionSegment]:
        """Transcribe long audio by chunking with overlap."""
        chunks = None
        try:
            # Split audio into chunks
            chunks = chunk_audio(
                audio_path,
                chunk_duration=self.CHUNK_DURATION,
                overlap_duration=self.OVERLAP_DURATION,
            )

            logger.info(f"Processing {len(chunks)} chunks")

            # Transcribe each chunk
            all_chunk_segments: list[
                tuple[list[TranscriptionSegment], float, float]
            ] = []

            for i, (chunk_path, start_time, end_time) in enumerate(chunks):
                logger.debug(f"Processing chunk {i + 1}/{len(chunks)}")

                try:
                    result = self._model.generate(
                        input=str(chunk_path),
                        cache={},
                        language=requested,
                        use_itn=True,
                        batch_size_s=self.BATCH_SIZE_S,
                    )

                    chunk_segments = self._parse_result(result)
                    all_chunk_segments.append((chunk_segments, start_time, end_time))

                except Exception as e:
                    log_event(
                        logger,
                        "transcription.sensevoice.chunk_failed",
                        level=logging.WARNING,
                        fields={"chunk_index": i, "exception_class": type(e).__name__},
                    )
                    # Continue with other chunks

            # Merge overlapping segments
            merged = merge_overlapping_segments(
                all_chunk_segments,
                overlap_duration=self.OVERLAP_DURATION,
            )

            return merged

        finally:
            # Clean up temporary chunk files
            if chunks:
                cleanup_chunks(chunks)

    def _parse_result(self, result: list) -> list[TranscriptionSegment]:
        """
        Parse SenseVoice output into TranscriptionSegments.

        SenseVoice returns results with timestamps and rich annotations.
        """
        segments = []

        if not result:
            return segments

        for item in result:
            # SenseVoice returns dict with 'text', 'timestamp', etc.
            if isinstance(item, dict):
                text = item.get("text", "")
                timestamps = item.get("timestamp", [])
                detected = SENSEVOICE_LANGUAGE_PATTERN.search(text)

                # Parse timestamps if available
                if timestamps:
                    for ts in timestamps:
                        if len(ts) >= 3:
                            start_ms, end_ms, word = ts[0], ts[1], ts[2]
                            segment = self._create_segment(
                                text=word,
                                language=detected[1] if detected else None,
                                start_time=start_ms / 1000.0,
                                end_time=end_ms / 1000.0,
                            )
                            segments.append(segment)
                else:
                    # No timestamps, create single segment
                    segment = self._create_segment(
                        text=text,
                        start_time=0.0,
                        end_time=0.0,
                    )
                    segments.append(segment)

            elif isinstance(item, str):
                # Simple string result
                segment = self._create_segment(
                    text=item,
                    start_time=0.0,
                    end_time=0.0,
                )
                segments.append(segment)

        return segments

    def _create_segment(
        self,
        text: str,
        start_time: float,
        end_time: float,
        language: str | None = None,
    ) -> TranscriptionSegment:
        """Create a segment with extracted metadata."""
        if language is None and (tag := SENSEVOICE_LANGUAGE_PATTERN.search(text)):
            language = tag[1]
        # Extract events and emotions from text
        events = []
        emotion = None
        clean_text = text

        # Remove SenseVoice special tokens using pre-compiled pattern
        clean_text = SENSEVOICE_TOKEN_PATTERN.sub("", clean_text)

        for match in self.EVENT_PATTERN.finditer(text):
            tag = match.group(1)
            if tag.lower() in {e.lower() for e in self.EMOTION_TAGS}:
                emotion = tag.lower()
            elif tag in self.EVENT_TAGS:
                events.append(f"[{tag}]")

        # Remove event tags from text for clean display
        clean_text = self.EVENT_PATTERN.sub("", clean_text).strip()

        return TranscriptionSegment(
            start_time=start_time,
            end_time=end_time,
            text=clean_text,
            language=language,
            emotion=emotion,
            events=events if events else None,
        )

    def _detect_primary_language(
        self, segments: list[TranscriptionSegment]
    ) -> Optional[str]:
        """Detect the primary language from segments."""
        if not segments:
            return None

        # Count language occurrences
        lang_counts: dict[str, int] = {}
        for seg in segments:
            if seg.language:
                lang_counts[seg.language] = lang_counts.get(seg.language, 0) + 1

        if not lang_counts:
            return None

        most = max(lang_counts.values())
        leaders = [language for language, count in lang_counts.items() if count == most]
        return leaders[0] if len(leaders) == 1 else None

    def _clean_text(self, text: str) -> str:
        """Clean text by removing special tokens and tags."""
        if not text:
            return ""

        # Remove SenseVoice/FunASR special tokens using pre-compiled pattern
        clean_text = SENSEVOICE_TOKEN_PATTERN.sub("", text)

        # Remove event tags like [Music], [Laughter], etc.
        clean_text = self.EVENT_PATTERN.sub("", clean_text)

        return clean_text.strip()
