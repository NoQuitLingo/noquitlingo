"""CUDA-only ASR with native timestamps or a separate Qwen forced aligner.

The module hides model APIs, precision selection, audio chunking, GPU residency,
alignment, and validation behind ``BaseTranscriptionEngine``. Models are released
after use by default. Opt-in warm mode retains them until the worker becomes idle.
"""

from __future__ import annotations

import gc
import importlib.util
import logging
import math
import re
import shutil
import subprocess
import tempfile
import threading
import time
import unicodedata
import wave
from collections.abc import Iterator, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any, BinaryIO, Final

from app.config import settings
from app.models.content.transcript_timing import timed_spans_from_words
from app.services.core.observability import log_event

from .base import (
    BaseTranscriptionEngine,
    TranscriptionError,
    transcription_reuse_fingerprint,
)
from .job_limiter import transcription_job_limiter
from .schemas import AudioInput, TranscriptionResult, TranscriptionSegment

logger = logging.getLogger(__name__)

_RUNTIME_UNAVAILABLE_CODE = "transcription_runtime_unavailable"
_TRANSCRIPTION_FAILED_CODE = "transcription_failed"
_SAMPLE_RATE: Final = 16_000
_SAMPLE_WIDTH_BYTES: Final = 2
_CHUNK_SECONDS: Final = 240.0
_CHUNK_BYTES: Final = int(_SAMPLE_RATE * _SAMPLE_WIDTH_BYTES * _CHUNK_SECONDS)
_READ_BYTES: Final = 1024 * 1024
_MAX_SEGMENT_SECONDS: Final = 12.0
_TIMESTAMP_TOLERANCE_SECONDS: Final = 0.25
# A hard chunk boundary can cut a spoken word before its predicted end.
_TAIL_WORD_TOLERANCE_SECONDS: Final = 1.0
_MONOTONIC_TOLERANCE_SECONDS: Final = 0.05
_SENTENCE_END_RE = re.compile(r"[.!?][\"'’”»）)\]]*$")
_SPACE_BEFORE_PUNCT_RE = re.compile(r"\s+([,.;:!?%])")
_SPACE_AFTER_OPEN_RE = re.compile(r"([([{])\s+")
_TRANSCRIBE_LOCK = threading.Lock()
_REQUIRED_MODULES = (
    "torch",
    "transformers",
    "accelerate",
    "soundfile",
    "sentencepiece",
)
_COHERE_REQUIRED_MODULES = ("librosa", "google.protobuf")
_NANO_REQUIRED_MODULES = (
    "torch",
    "accelerate",
    "soundfile",
    "torchaudio",
    "soxr",
    "transformers.models.cohere_asr_v2",
)


@dataclass(frozen=True)
class _RecognizerSpec:
    engine_id: str
    repository: str
    revision: str
    kind: str
    requires_token: bool = False


_RECOGNIZER_SPECS: Final[dict[str, _RecognizerSpec]] = {
    "qwen3_asr": _RecognizerSpec(
        engine_id="qwen3_asr",
        repository="Qwen/Qwen3-ASR-1.7B-hf",
        revision="bcd2b5b7f32b480ab5790554cfa8347f246a14f3",
        kind="qwen",
    ),
    "cohere_transcribe": _RecognizerSpec(
        engine_id="cohere_transcribe",
        repository="CohereLabs/cohere-transcribe-03-2026",
        revision="b1eacc2686a3d08ceaae5f24a88b1d519620bc09",
        kind="cohere",
        requires_token=True,
    ),
    "cohere_transcribe_2_nano": _RecognizerSpec(
        engine_id="cohere_transcribe_2_nano",
        repository="CohereLabs/cohere-transcribe-2.0-nano",
        revision="5c711e69110b7a9759876fe2e1ad4d831ab7bdc8",
        kind="nano",
    ),
}
_ALIGNER_REPOSITORY: Final = "Qwen/Qwen3-ForcedAligner-0.6B-hf"
_ALIGNER_REVISION: Final = "c07281df297b9905d24a508279258cccf987a064"


@dataclass(frozen=True)
class _PreparedChunk:
    path: Path
    start_time: float
    duration: float


@dataclass(frozen=True)
class _AlignedWord:
    text: str
    start_time: float
    end_time: float


class _AudioPreparationError(Exception):
    """The input could not be decoded into canonical chunks."""


class _InvalidAlignedOutput(Exception):
    """Recognition or alignment output violated the engine contract."""


def _module_exists(module_name: str) -> bool:
    try:
        return importlib.util.find_spec(module_name) is not None
    except (ImportError, OSError, RuntimeError, ValueError):
        return False


def _resolve_ffmpeg_executable() -> str | None:
    configured = settings.TRANSCRIPTION_FFMPEG_PATH.strip().strip('"')
    if configured:
        expanded = str(Path(configured).expanduser())
        resolved = shutil.which(expanded)
        if resolved:
            return resolved
        if Path(expanded).is_file():
            return expanded
    return shutil.which("ffmpeg")


def _write_wav_chunk(path: Path, pcm: bytes) -> _PreparedChunk:
    if not pcm or len(pcm) % _SAMPLE_WIDTH_BYTES:
        raise _AudioPreparationError("Decoded audio had an invalid PCM frame count.")
    with wave.open(str(path), "wb") as wav_file:
        wav_file.setnchannels(1)
        wav_file.setsampwidth(_SAMPLE_WIDTH_BYTES)
        wav_file.setframerate(_SAMPLE_RATE)
        wav_file.writeframes(pcm)
    frame_count = len(pcm) // _SAMPLE_WIDTH_BYTES
    return _PreparedChunk(
        path=path,
        start_time=0.0,
        duration=frame_count / _SAMPLE_RATE,
    )


def _write_pcm_chunks(stream: BinaryIO, output_dir: Path) -> list[_PreparedChunk]:
    """Bound a decoded PCM stream into exact, non-overlapping WAV chunks."""

    chunks: list[_PreparedChunk] = []
    pending = bytearray()
    cumulative_duration = 0.0

    def append_chunk(payload: bytes) -> None:
        nonlocal cumulative_duration
        chunk = _write_wav_chunk(
            output_dir / f"chunk-{len(chunks):04d}.wav",
            payload,
        )
        chunk = replace(chunk, start_time=cumulative_duration)
        chunks.append(chunk)
        cumulative_duration += chunk.duration

    while True:
        block = stream.read(_READ_BYTES)
        if not block:
            break
        pending.extend(block)
        while len(pending) >= _CHUNK_BYTES:
            append_chunk(bytes(pending[:_CHUNK_BYTES]))
            del pending[:_CHUNK_BYTES]

    if len(pending) % _SAMPLE_WIDTH_BYTES:
        raise _AudioPreparationError(
            "Decoded audio ended with an incomplete PCM frame."
        )
    if pending:
        append_chunk(bytes(pending))
    if not chunks:
        raise _AudioPreparationError(
            "The audio did not contain a decodable audio stream."
        )
    return chunks


def _prepare_audio_chunks(
    audio_path: Path,
    output_dir: Path,
    ffmpeg: str,
) -> list[_PreparedChunk]:
    command = [
        ffmpeg,
        "-hide_banner",
        "-nostdin",
        "-v",
        "error",
        "-i",
        str(audio_path),
        "-map",
        "0:a:0",
        "-vn",
        "-ac",
        "1",
        "-ar",
        str(_SAMPLE_RATE),
        "-c:a",
        "pcm_s16le",
        "-f",
        "s16le",
        "pipe:1",
    ]
    try:
        process = subprocess.Popen(  # noqa: S603 - executable is operator-controlled
            command,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
        )
    except OSError as exc:
        raise TranscriptionError(
            "The aligned transcription runtime is unavailable. Verify CUDA, "
            "FFmpeg, model access, and optional dependencies, then retry.",
            engine="aligned-asr",
            cause=exc,
            code=_RUNTIME_UNAVAILABLE_CODE,
        ) from exc

    try:
        if process.stdout is None:
            raise _AudioPreparationError("FFmpeg did not expose decoded audio.")
        chunks = _write_pcm_chunks(process.stdout, output_dir)
        return_code = process.wait()
        if return_code != 0:
            raise _AudioPreparationError("FFmpeg could not decode the input audio.")
        return chunks
    except Exception:
        if process.poll() is None:
            process.terminate()
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait(timeout=5)
        raise
    finally:
        if process.stdout is not None:
            process.stdout.close()


def _load_chunk_audio(path: Path) -> Any:
    import soundfile as sound_file

    audio, sample_rate = sound_file.read(
        str(path),
        dtype="float32",
        always_2d=False,
    )
    if int(sample_rate) != _SAMPLE_RATE or getattr(audio, "ndim", 0) != 1:
        raise _AudioPreparationError("Prepared audio was not mono 16 kHz PCM.")
    return audio


def _first_decoded_text(value: Any) -> str:
    if isinstance(value, str):
        return value.strip()
    if isinstance(value, Sequence) and not isinstance(value, (str, bytes)):
        if len(value) != 1:
            raise _InvalidAlignedOutput(
                "The recognizer returned an unexpected result count."
            )
        return str(value[0] or "").strip()
    raise _InvalidAlignedOutput("The recognizer returned an invalid transcript.")


class _QwenRecognizer:
    def __init__(self, spec: _RecognizerSpec, dtype: Any) -> None:
        import torch
        from transformers import AutoModelForMultimodalLM, AutoProcessor

        self._torch = torch
        self._processor = AutoProcessor.from_pretrained(
            spec.repository,
            revision=spec.revision,
        )
        self._model = AutoModelForMultimodalLM.from_pretrained(
            spec.repository,
            revision=spec.revision,
            dtype=dtype,
            device_map="cuda",
            low_cpu_mem_usage=True,
        ).eval()

    def transcribe(self, path: Path) -> str:
        audio = _load_chunk_audio(path)
        inputs = self._processor.apply_transcription_request(
            audio=audio,
            language="English",
        ).to(self._model.device, self._model.dtype)
        with self._torch.inference_mode():
            output_ids = self._model.generate(
                **inputs,
                max_new_tokens=2048,
                do_sample=False,
            )
        generated_ids = output_ids[:, inputs["input_ids"].shape[1] :]
        return _first_decoded_text(
            self._processor.decode(
                generated_ids,
                return_format="transcription_only",
            )
        )

    def close(self) -> None:
        del self._model
        del self._processor


class _CohereRecognizer:
    def __init__(self, spec: _RecognizerSpec, dtype: Any) -> None:
        import torch
        from transformers import AutoProcessor, CohereAsrForConditionalGeneration

        token = settings.HF_TOKEN.strip()
        self._torch = torch
        self._processor = AutoProcessor.from_pretrained(
            spec.repository,
            revision=spec.revision,
            token=token,
        )
        self._model = CohereAsrForConditionalGeneration.from_pretrained(
            spec.repository,
            revision=spec.revision,
            token=token,
            dtype=dtype,
            device_map="cuda",
            low_cpu_mem_usage=True,
        ).eval()
        self._batch_size = settings.TRANSCRIPTION_COHERE_BATCH_SIZE
        self._generation_warmed = False

    def transcribe(self, path: Path) -> str:
        audio = _load_chunk_audio(path)
        inputs = self._processor(
            audio=audio,
            sampling_rate=_SAMPLE_RATE,
            return_tensors="pt",
            language="en",
        )
        audio_chunk_index = inputs.get("audio_chunk_index")
        if hasattr(audio_chunk_index, "detach"):
            audio_chunk_index = audio_chunk_index.detach().cpu()
        # The processor expands one 240-second engine chunk into at most eight
        # audio-window rows. Batch only those rows; file/job concurrency remains
        # separately bounded. Non-floating inputs must retain their dtype: casting
        # masks and decoder ids to FP16 caused punctuation-only generation.
        output_ids: list[list[int]] = []
        row_count = inputs["input_features"].shape[0]
        ranges: list[tuple[int, int]] = []
        start = 0
        if self._batch_size > 1 and not self._generation_warmed and row_count:
            # Turing FP16 can produce punctuation-only output when its first ever
            # generation call is batched. Use that real first row as the warm-up
            # (and its output), then batch the remaining rows without duplicate work.
            ranges.append((0, 1))
            start = 1
        ranges.extend(
            (index, min(index + self._batch_size, row_count))
            for index in range(start, row_count, self._batch_size)
        )
        with self._torch.inference_mode():
            for start, end in ranges:
                batch = {
                    key: value[start:end].to(
                        device=self._model.device,
                        dtype=(
                            self._model.dtype
                            if value.is_floating_point()
                            else value.dtype
                        ),
                    )
                    for key, value in inputs.items()
                    if key != "audio_chunk_index"
                }
                generated = self._model.generate(
                    **batch,
                    max_new_tokens=256,
                    do_sample=False,
                    num_beams=1,
                )
                output_ids.extend(generated.detach().cpu().tolist())
                self._generation_warmed = True
                del batch, generated
        decoded = self._processor.decode(
            output_ids,
            skip_special_tokens=True,
            audio_chunk_index=audio_chunk_index,
            language="en",
        )
        return _first_decoded_text(decoded)

    def close(self) -> None:
        del self._model
        del self._processor


class _CohereNanoRecognizer:
    def __init__(self, spec: _RecognizerSpec, dtype: Any) -> None:
        import torch
        from huggingface_hub import snapshot_download
        from transformers import AutoConfig, AutoModelForSpeechSeq2Seq, AutoProcessor

        self._torch = torch
        # In Transformers 5.27, loading by repo ID can resolve the nested
        # alignment tokenizer against the wrong config. Load from the same
        # on-disk snapshot for both tokenizers and the model.
        snapshot = snapshot_download(
            spec.repository,
            revision=spec.revision,
            token=False,
            allow_patterns=["*.json", "*.jinja", "*.safetensors"],
        )
        config = AutoConfig.from_pretrained(snapshot, local_files_only=True)
        self._processor = AutoProcessor.from_pretrained(snapshot, local_files_only=True)
        blank = self._processor.alignment_tokenizer.convert_tokens_to_ids(
            self._processor.word_start_token
        )
        # Reject fallback to the decoder tokenizer with an incomplete cache.
        if blank != config.alignment_head_config.vocab_size - 1:
            raise ValueError("Nano's alignment tokenizer is missing or incompatible.")
        self._model = AutoModelForSpeechSeq2Seq.from_pretrained(
            snapshot,
            local_files_only=True,
            config=config,
            device_map="cuda",
            dtype=dtype,
            use_kernels=False,
        ).eval()
        self._generation_warmed = False

    def transcribe(self, path: Path) -> tuple[str, list[_AlignedWord]]:
        audio = _load_chunk_audio(path)
        if not audio.any():
            return "", []
        inputs = self._processor.apply_transcription_request(
            audio, language="en", transcript_mode="verbatim"
        ).to(self._model.device, dtype=self._model.dtype)
        chunk_index = inputs["audio_chunk_index"]
        rows: tuple[slice, ...] = (slice(None),)
        if (
            self._model.dtype == self._torch.float16
            and not self._generation_warmed
            and len(chunk_index) > 1
        ):
            # The first batched FP16 call can return blank on known speech. Use
            # the first real row as a warm-up and keep its output in row order.
            rows = (slice(0, 1), slice(1, None))
        with self._torch.inference_mode():
            groups = [
                self._model.generate(
                    **{
                        key: value[part]
                        for key, value in inputs.items()
                        if key != "audio_chunk_index"
                    },
                    return_alignment_logits=True,
                    do_sample=False,
                    num_beams=1,
                )
                for part in rows
            ]
            self._generation_warmed = True
            sequences = groups[0].sequences
            logits = groups[0].alignment_logits
            if len(groups) > 1:
                from torch.nn.utils.rnn import pad_sequence

                sequences = pad_sequence(
                    [row for group in groups for row in group.sequences],
                    batch_first=True,
                    padding_value=self._model.config.pad_token_id,
                )
                logits = type(logits)(
                    word_timestamp_logits=self._torch.cat(
                        [
                            group.alignment_logits.word_timestamp_logits
                            for group in groups
                        ]
                    ),
                    word_boundary_logits=self._torch.cat(
                        [
                            group.alignment_logits.word_boundary_logits
                            for group in groups
                        ]
                    ),
                )
            transcript = _first_decoded_text(
                self._processor.decode(
                    sequences, skip_special_tokens=True, audio_chunk_index=chunk_index
                )
            )
            if not transcript:
                raise _InvalidAlignedOutput(
                    "Nano returned blank text for a nonzero audio chunk."
                )
            row_text = self._processor.decode(sequences, skip_special_tokens=True)
            (aligned,) = self._processor.align_word_timestamps(
                row_text,
                logits,
                inputs["attention_mask"],
                language="en",
                audio_chunk_index=chunk_index,
            )
        if aligned.get("unaligned_words") or aligned.get("alignment_error"):
            raise _InvalidAlignedOutput("Nano did not align all recognized words.")
        words = []
        for word in aligned["chunks"]:
            start, end = word["timestamp"]
            words.append({"text": word["text"], "start": start, "end": end})
        return transcript, _normalize_aligned_words(words)

    def close(self) -> None:
        del self._model
        del self._processor


class _QwenForcedAligner:
    def __init__(self, dtype: Any) -> None:
        import torch
        from transformers import AutoModelForTokenClassification, AutoProcessor

        self._torch = torch
        self._processor = AutoProcessor.from_pretrained(
            _ALIGNER_REPOSITORY,
            revision=_ALIGNER_REVISION,
        )
        self._model = AutoModelForTokenClassification.from_pretrained(
            _ALIGNER_REPOSITORY,
            revision=_ALIGNER_REVISION,
            dtype=dtype,
            device_map="cuda",
            low_cpu_mem_usage=True,
        ).eval()

    def align(self, path: Path, transcript: str) -> list[_AlignedWord]:
        audio = _load_chunk_audio(path)
        inputs, word_lists = self._processor.prepare_forced_aligner_inputs(
            audio=audio,
            transcript=transcript,
            language="English",
        )
        inputs = inputs.to(self._model.device, self._model.dtype)
        with self._torch.inference_mode():
            outputs = self._model(**inputs)
        timestamp_batches = self._processor.decode_forced_alignment(
            logits=outputs.logits,
            input_ids=inputs["input_ids"],
            word_lists=word_lists,
            timestamp_token_id=self._model.config.timestamp_token_id,
        )
        if not isinstance(timestamp_batches, Sequence) or len(timestamp_batches) != 1:
            raise _InvalidAlignedOutput(
                "The forced aligner returned an unexpected result count."
            )
        return _normalize_aligned_words(timestamp_batches[0])

    def close(self) -> None:
        del self._model
        del self._processor


def _create_recognizer(spec: _RecognizerSpec, dtype: Any) -> Any:
    if spec.kind == "qwen":
        return _QwenRecognizer(spec, dtype)
    if spec.kind == "cohere":
        return _CohereRecognizer(spec, dtype)
    if spec.kind == "nano":
        return _CohereNanoRecognizer(spec, dtype)
    raise ValueError(f"Unsupported aligned recognizer kind: {spec.kind}")


def _create_aligner(dtype: Any) -> Any:
    return _QwenForcedAligner(dtype)


def _normalize_aligned_words(raw_items: Any) -> list[_AlignedWord]:
    if not isinstance(raw_items, Sequence) or isinstance(raw_items, (str, bytes)):
        raise _InvalidAlignedOutput("The aligner returned invalid timestamps.")

    words: list[_AlignedWord] = []
    for raw_item in raw_items:
        if isinstance(raw_item, Mapping):
            text = raw_item.get("text", raw_item.get("word"))
            start = raw_item.get("start_time", raw_item.get("start"))
            end = raw_item.get("end_time", raw_item.get("end"))
        else:
            text = getattr(raw_item, "text", getattr(raw_item, "word", None))
            start = getattr(
                raw_item,
                "start_time",
                getattr(raw_item, "start", None),
            )
            end = getattr(raw_item, "end_time", getattr(raw_item, "end", None))

        normalized_text = str(text or "").strip()
        try:
            normalized_start = float(start)
            normalized_end = float(end)
        except (TypeError, ValueError) as exc:
            raise _InvalidAlignedOutput(
                "The aligner returned invalid timestamps."
            ) from exc
        if not normalized_text:
            raise _InvalidAlignedOutput("The aligner returned an empty word.")
        words.append(
            _AlignedWord(
                text=normalized_text,
                start_time=normalized_start,
                end_time=normalized_end,
            )
        )
    return words


def _decorate_words_from_transcript(
    words: list[_AlignedWord], transcript: str
) -> list[_AlignedWord]:
    """Use alignment only for timing; display lossless spans of recognizer text.

    The pinned Qwen tokenizer keeps letters, numbers and ASCII apostrophes,
    but removes other punctuation even *inside* words. Track original character
    offsets while applying that normalization; casefold can change string length.
    Never silently fall back to the aligner's punctuation-free display text.
    """

    def kept(char: str) -> bool:
        return char == "'" or unicodedata.category(char)[0] in {"L", "N"}

    folded_chars: list[str] = []
    source_offsets: list[int] = []
    for index, char in enumerate(transcript):
        if kept(char):
            folded = char.casefold()
            folded_chars.extend(folded)
            source_offsets.extend([index] * len(folded))
    folded_transcript = "".join(folded_chars)
    positions: list[tuple[int, int]] = []
    cursor = 0
    for word in words:
        folded_word = "".join(char.casefold() for char in word.text if kept(char))
        if not folded_word or not folded_transcript.startswith(folded_word, cursor):
            raise _InvalidAlignedOutput("Alignment did not preserve recognized words.")
        end = cursor + len(folded_word)
        positions.append((source_offsets[cursor], source_offsets[end - 1] + 1))
        cursor = end
    if not positions or cursor != len(folded_transcript):
        raise _InvalidAlignedOutput("Alignment did not cover the recognized text.")

    decorated: list[_AlignedWord] = []
    text_start = 0
    group_start = 0
    for index, word in enumerate(words):
        text_end = len(transcript)
        if index + 1 < len(words):
            gap_start = positions[index][1]
            gap_end = positions[index + 1][0]
            whitespace = re.search(r"\s+", transcript[gap_start:gap_end])
            if whitespace is None:
                # Adjacent alignment tokens in one written word (e.g. CJK) must
                # not acquire invented spaces or separate sentence boundaries.
                continue
            text_end = gap_start + whitespace.start()
        decorated.append(
            _AlignedWord(
                text=transcript[text_start:text_end].strip(),
                start_time=words[group_start].start_time,
                end_time=word.end_time,
            )
        )
        text_start = text_end
        group_start = index + 1
    return decorated


def _normalize_segment_text(text: str) -> str:
    text = _SPACE_BEFORE_PUNCT_RE.sub(r"\1", text.strip())
    return _SPACE_AFTER_OPEN_RE.sub(r"\1", text)


def _offset_and_validate_words(
    words: list[_AlignedWord],
    chunk: _PreparedChunk,
) -> list[_AlignedWord]:
    normalized: list[_AlignedWord] = []
    previous_end = 0.0
    for index, word in enumerate(words):
        start = word.start_time
        end = word.end_time
        if not math.isfinite(start) or not math.isfinite(end):
            raise _InvalidAlignedOutput("Alignment timestamps must be finite.")
        if start < -_TIMESTAMP_TOLERANCE_SECONDS or end < start:
            raise _InvalidAlignedOutput("Alignment timestamps were invalid.")
        if start < previous_end - _MONOTONIC_TOLERANCE_SECONDS:
            raise _InvalidAlignedOutput("Alignment timestamps were not monotonic.")
        if start > chunk.duration:
            raise _InvalidAlignedOutput("Aligned word started outside the chunk.")
        end_tolerance = (
            _TAIL_WORD_TOLERANCE_SECONDS
            if index == len(words) - 1 and start < chunk.duration
            else _TIMESTAMP_TOLERANCE_SECONDS
        )
        if end > chunk.duration + end_tolerance:
            raise _InvalidAlignedOutput(
                "Alignment exceeded the decoded chunk duration."
            )

        start = min(chunk.duration, max(0.0, start, previous_end))
        end = min(chunk.duration, max(start, end))
        normalized.append(
            replace(
                word,
                start_time=chunk.start_time + start,
                end_time=chunk.start_time + end,
            )
        )
        previous_end = end
    return normalized


def _words_to_segments(words: list[_AlignedWord]) -> list[TranscriptionSegment]:
    segments: list[TranscriptionSegment] = []
    current: list[_AlignedWord] = []

    def flush() -> None:
        if not current:
            return
        text = _normalize_segment_text(" ".join(word.text for word in current))
        if not text:
            raise _InvalidAlignedOutput("Alignment produced an empty segment.")
        segments.append(
            TranscriptionSegment(
                start_time=current[0].start_time,
                end_time=current[-1].end_time,
                text=text,
                # The fixed English decoding policy is not detection evidence.
                timed_spans=timed_spans_from_words(
                    text,
                    (
                        (
                            word.text,
                            round(word.start_time * 1000),
                            round(word.end_time * 1000),
                        )
                        for word in current
                    ),
                ),
            )
        )
        current.clear()

    for word in words:
        current.append(word)
        duration = word.end_time - current[0].start_time
        if _SENTENCE_END_RE.search(word.text) or duration >= _MAX_SEGMENT_SECONDS:
            flush()
    flush()
    return segments


def _project_chunk_segments(
    chunk: _PreparedChunk, transcript: str, local_words: list[_AlignedWord]
) -> list[TranscriptionSegment]:
    if not local_words:
        raise _InvalidAlignedOutput("Recognized text did not produce aligned words.")
    offset_words = _offset_and_validate_words(local_words, chunk)
    return _words_to_segments(_decorate_words_from_transcript(offset_words, transcript))


def _validate_result(result: TranscriptionResult) -> None:
    if not result.full_text.strip() or not result.segments or result.duration <= 0:
        raise _InvalidAlignedOutput("Transcription output was empty.")
    if not math.isfinite(result.duration):
        raise _InvalidAlignedOutput("Decoded audio duration was invalid.")

    segment_text = " ".join(segment.text for segment in result.segments)
    if re.sub(r"\s+", "", segment_text) != re.sub(r"\s+", "", result.full_text):
        raise _InvalidAlignedOutput("Segments did not preserve the recognized text.")

    previous_end = 0.0
    for segment in result.segments:
        if not segment.text.strip():
            raise _InvalidAlignedOutput("Transcription contained an empty segment.")
        if not math.isfinite(segment.start_time) or not math.isfinite(segment.end_time):
            raise _InvalidAlignedOutput("Transcription timestamps must be finite.")
        if segment.start_time < 0 or segment.end_time < segment.start_time:
            raise _InvalidAlignedOutput("Transcription timestamps were invalid.")
        if segment.start_time < previous_end - _MONOTONIC_TOLERANCE_SECONDS:
            raise _InvalidAlignedOutput("Transcription segments were not monotonic.")
        if segment.end_time > result.duration + _TIMESTAMP_TOLERANCE_SECONDS:
            raise _InvalidAlignedOutput(
                "Transcription exceeded decoded audio duration."
            )
        previous_end = segment.end_time


def _release_cuda_memory() -> None:
    gc.collect()
    try:
        import torch
    except (ImportError, OSError):
        return
    try:
        if torch.cuda.is_available():
            torch.cuda.empty_cache()
            torch.cuda.synchronize()
    except Exception as exc:
        log_event(
            logger,
            "transcription.aligned.cuda_cleanup_failed",
            level=logging.WARNING,
            fields={"exception_class": type(exc).__name__},
        )


def _close_component(component: Any) -> bool:
    if component is None:
        _release_cuda_memory()
        return True
    try:
        component.close()
        return True
    except Exception as exc:
        log_event(
            logger,
            "transcription.aligned.model_teardown_failed",
            level=logging.ERROR,
            fields={"exception_class": type(exc).__name__},
        )
        return False
    finally:
        _release_cuda_memory()


def _is_out_of_memory(exc: Exception) -> bool:
    if isinstance(exc, MemoryError) or "outofmemory" in type(exc).__name__.casefold():
        return True
    return "out of memory" in str(exc).casefold()


class AlignedAsrEngine(BaseTranscriptionEngine):
    """Timed transcription with optional bounded GPU residency."""

    default_recognition_language = "en"
    word_alignment_languages = frozenset({"en"})

    def __init__(self, engine_id: str) -> None:
        normalized = engine_id.strip().lower()
        if normalized not in _RECOGNIZER_SPECS:
            raise ValueError(f"Unsupported aligned ASR engine: {engine_id}")
        self._spec = _RECOGNIZER_SPECS[normalized]
        self._native_alignment = self._spec.kind == "nano"
        self._forced_aligner_revision = (
            None if self._native_alignment else _ALIGNER_REVISION
        )
        self._keep_models_loaded = settings.TRANSCRIPTION_ALIGNED_KEEP_MODELS_LOADED
        self._idle_timeout = settings.TRANSCRIPTION_ALIGNED_MODEL_IDLE_TIMEOUT_SECONDS
        self._recognizer: Any = None
        self._aligner: Any = None
        self._model_dtype: Any = None
        self._last_used: float | None = None

    def _unload_models(self) -> bool:
        # Caller holds _TRANSCRIBE_LOCK, including cleanup and shutdown callers.
        components = (self._recognizer, self._aligner)
        self._recognizer = self._aligner = self._model_dtype = None
        self._last_used = None
        succeeded = True
        for component in components:
            if component is not None and not _close_component(component):
                succeeded = False
        return succeeded

    @contextmanager
    def _model_session(self) -> Iterator[None]:
        try:
            yield
        except BaseException:
            self._unload_models()
            raise
        else:
            if self._keep_models_loaded:
                self._last_used = time.monotonic()

    def release_idle_models(self) -> None:
        with _TRANSCRIBE_LOCK:
            if self._last_used is None:
                return
            idle_since = transcription_job_limiter.idle_since
            if idle_since is None:
                return
            idle_seconds = time.monotonic() - max(idle_since, self._last_used)
            if idle_seconds < self._idle_timeout:
                return
            self._unload_models()
            logger.info(
                "Aligned ASR models unloaded engine=%s reason=idle idle_seconds=%.3f",
                self.name,
                idle_seconds,
            )

    def close(self) -> None:
        with _TRANSCRIBE_LOCK:
            self._unload_models()

    @property
    def name(self) -> str:
        return self._spec.engine_id

    @property
    def reuse_fingerprint(self) -> str:
        alignment = (
            ("native-word-alignment-verbatim-greedy-v1",)
            if self._native_alignment
            else (_ALIGNER_REPOSITORY, _ALIGNER_REVISION)
        )
        return transcription_reuse_fingerprint(
            "aligned-english-timed-text-v2",
            self.default_recognition_language,
            self._spec.engine_id,
            self._spec.repository,
            self._spec.revision,
            *alignment,
            _CHUNK_SECONDS,
            _MAX_SEGMENT_SECONDS,
        )

    def get_supported_languages(self) -> list[str]:
        return ["en"]

    def is_available(self) -> bool:
        required_modules = _REQUIRED_MODULES
        if self._spec.kind == "cohere":
            required_modules += _COHERE_REQUIRED_MODULES
        elif self._native_alignment:
            required_modules = _NANO_REQUIRED_MODULES
        if not all(_module_exists(module_name) for module_name in required_modules):
            return False
        if _resolve_ffmpeg_executable() is None:
            return False
        if self._spec.requires_token and not settings.HF_TOKEN.strip():
            return False
        try:
            import torch

            return bool(torch.cuda.is_available())
        except (ImportError, OSError, RuntimeError):
            return False

    def _runtime_unavailable(
        self, cause: Exception | None = None
    ) -> TranscriptionError:
        return TranscriptionError(
            "The aligned transcription runtime is unavailable. Verify CUDA, "
            "FFmpeg, model access, and optional dependencies, then retry.",
            engine=self.name,
            cause=cause,
            code=_RUNTIME_UNAVAILABLE_CODE,
        )

    def _transcription_failed(
        self, cause: Exception | None = None
    ) -> TranscriptionError:
        return TranscriptionError(
            "Transcription could not be completed. Check the audio and retry.",
            engine=self.name,
            cause=cause,
            code=_TRANSCRIPTION_FAILED_CODE,
        )

    def _log_failure(self, stage: str, exc: Exception) -> None:
        log_event(
            logger,
            "transcription.aligned.failed",
            level=logging.ERROR,
            fields={
                "engine": self.name,
                "stage": stage,
                "recognizer_revision": self._spec.revision,
                "aligner_revision": self._forced_aligner_revision,
                "exception_class": type(exc).__name__,
            },
        )

    def _raise_stage_failure(
        self,
        stage: str,
        exc: Exception,
        *,
        loading: bool = False,
    ) -> None:
        self._log_failure(stage, exc)
        if loading or _is_out_of_memory(exc):
            raise self._runtime_unavailable(exc) from exc
        raise self._transcription_failed(exc) from exc

    @staticmethod
    def _select_dtype() -> tuple[Any, str]:
        import torch

        if not torch.cuda.is_available():
            raise RuntimeError("CUDA is unavailable")
        if torch.cuda.is_bf16_supported(including_emulation=False):
            return torch.bfloat16, "bfloat16"
        return torch.float16, "float16"

    def _recognize_chunks(
        self, chunks: list[_PreparedChunk], dtype: Any
    ) -> tuple[list[str], list[TranscriptionSegment]]:
        recognizer: Any = None
        failure: Exception | None = None
        transcripts: list[str] = []
        segments: list[TranscriptionSegment] = []
        stage = "recognizer_load"
        try:
            recognizer = self._recognizer
            if recognizer is None:
                recognizer = _create_recognizer(self._spec, dtype)
                if self._keep_models_loaded:
                    self._recognizer = recognizer
                logger.info(
                    "Aligned ASR model loaded engine=%s component=recognizer", self.name
                )
            else:
                logger.info(
                    "Aligned ASR model reused engine=%s component=recognizer", self.name
                )
            stage = "recognition"
            for chunk in chunks:
                if self._native_alignment:
                    transcript, words = recognizer.transcribe(chunk.path)
                    if transcript:
                        segments.extend(
                            _project_chunk_segments(chunk, transcript, words)
                        )
                    chunk.path.unlink(missing_ok=True)
                else:
                    transcript = str(recognizer.transcribe(chunk.path) or "").strip()
                if transcript and not any(char.isalnum() for char in transcript):
                    raise _InvalidAlignedOutput("Recognition contained no words.")
                transcripts.append(transcript)
        except Exception as exc:
            failure = exc
        teardown_succeeded = (
            True if self._keep_models_loaded else _close_component(recognizer)
        )
        recognizer = None

        if failure is not None:
            self._raise_stage_failure(
                stage,
                failure,
                loading=stage == "recognizer_load",
            )
        if not teardown_succeeded:
            raise self._runtime_unavailable()
        return transcripts, segments

    def _align_chunks(
        self,
        chunks: list[_PreparedChunk],
        transcripts: list[str],
        dtype: Any,
    ) -> list[TranscriptionSegment]:
        aligner: Any = None
        failure: Exception | None = None
        segments: list[TranscriptionSegment] = []
        stage = "aligner_load"
        try:
            aligner = self._aligner
            if aligner is None:
                aligner = _create_aligner(dtype)
                if self._keep_models_loaded:
                    self._aligner = aligner
                logger.info(
                    "Aligned ASR model loaded engine=%s component=aligner", self.name
                )
            else:
                logger.info(
                    "Aligned ASR model reused engine=%s component=aligner", self.name
                )
            stage = "alignment"
            for chunk, transcript in zip(chunks, transcripts, strict=True):
                if transcript:
                    words = aligner.align(chunk.path, transcript)
                    segments.extend(_project_chunk_segments(chunk, transcript, words))
                chunk.path.unlink(missing_ok=True)
        except Exception as exc:
            failure = exc
        teardown_succeeded = (
            True if self._keep_models_loaded else _close_component(aligner)
        )
        aligner = None

        if failure is not None:
            self._raise_stage_failure(
                stage,
                failure,
                loading=stage == "aligner_load",
            )
        if not teardown_succeeded:
            raise self._runtime_unavailable()
        return segments

    def transcribe(self, audio: AudioInput) -> TranscriptionResult:
        self.recognition_language(audio)
        with _TRANSCRIBE_LOCK, self._model_session():
            if not self.is_available():
                raise self._runtime_unavailable()

            try:
                dtype, dtype_name = self._select_dtype()
            except Exception as exc:
                self._raise_stage_failure("runtime", exc, loading=True)
                raise AssertionError("unreachable")

            if self._keep_models_loaded and self._model_dtype != dtype:
                if not self._unload_models():
                    raise self._runtime_unavailable()
                self._model_dtype = dtype

            ffmpeg = _resolve_ffmpeg_executable()
            if ffmpeg is None:
                raise self._runtime_unavailable()

            started = time.perf_counter()
            try:
                audio_path = audio.to_local_path()
                with tempfile.TemporaryDirectory(
                    prefix="lumoralingo-aligned-asr-"
                ) as temp_directory:
                    try:
                        chunks = _prepare_audio_chunks(
                            audio_path,
                            Path(temp_directory),
                            ffmpeg,
                        )
                    except TranscriptionError:
                        raise
                    except Exception as exc:
                        self._raise_stage_failure("audio_preparation", exc)
                        raise AssertionError("unreachable")

                    duration = sum(chunk.duration for chunk in chunks)
                    logger.info(
                        "Aligned ASR started engine=%s recognizer_revision=%s "
                        "aligner_revision=%s dtype=%s keep_models_loaded=%s "
                        "chunks=%d duration_seconds=%.3f",
                        self.name,
                        self._spec.revision,
                        self._forced_aligner_revision,
                        dtype_name,
                        self._keep_models_loaded,
                        len(chunks),
                        duration,
                    )

                    transcripts, segments = self._recognize_chunks(chunks, dtype)
                    if not any(transcript.strip() for transcript in transcripts):
                        raise self._transcription_failed()
                    if not self._native_alignment:
                        segments = self._align_chunks(chunks, transcripts, dtype)
                    result = TranscriptionResult(
                        segments=segments,
                        full_text=" ".join(
                            transcript for transcript in transcripts if transcript
                        ).strip(),
                        duration=duration,
                    )
                    try:
                        _validate_result(result)
                    except Exception as exc:
                        self._raise_stage_failure("validation", exc)
                        raise AssertionError("unreachable")
            except TranscriptionError:
                raise
            except Exception as exc:
                self._raise_stage_failure("pipeline", exc)
                raise AssertionError("unreachable")

            logger.info(
                "Aligned ASR completed engine=%s chunks=%d duration_seconds=%.3f "
                "wall_seconds=%.3f",
                self.name,
                len(chunks),
                result.duration,
                time.perf_counter() - started,
            )
            return result
