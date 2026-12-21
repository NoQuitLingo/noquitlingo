"""Provider adapters for one in-memory recording. No I/O or fallback here."""

import base64
from collections.abc import Callable
from dataclasses import dataclass, field
from io import BytesIO
import json
import re
import wave

from app.models.content.transcript_timing import (
    TranscriptTimedSpan,
    timed_spans_from_words,
)
from app.services.asr import AsrRoute, FUN_ASR_FLASH
from app.services.transcription.aliyun_bailian import project_aliyun_word_times
from app.services.voice.shared.errors import ProviderProtocolError

_MAX_RESPONSE_BYTES = 128 * 1024
_MAX_STREAM_BYTES = 512 * 1024


@dataclass(frozen=True, slots=True)
class ClipRecognition:
    text: str
    timed_spans: list[TranscriptTimedSpan] | None = None


@dataclass(frozen=True, slots=True)
class RecordingRequest:
    options: dict = field(repr=False)
    max_bytes: int
    decode: Callable[[bytearray], ClipRecognition]


def _wav(pcm: bytes) -> bytes:
    buffer = BytesIO()
    with wave.open(buffer, "wb") as wav:
        wav.setparams((1, 2, 16_000, 0, "NONE", "not compressed"))
        wav.writeframes(pcm)
    return buffer.getvalue()


def _payload(model: str, pcm: bytes) -> dict:
    inline = "data:audio/wav;base64," + base64.b64encode(_wav(pcm)).decode("ascii")
    if model == FUN_ASR_FLASH:
        return {
            "model": model,
            "input": {
                "messages": [
                    {
                        "role": "user",
                        "content": [
                            {"type": "input_audio", "input_audio": {"data": inline}}
                        ],
                    }
                ]
            },
            "parameters": {"format": "wav", "sample_rate": "16000"},
        }
    return {
        "model": model,
        "input": {"messages": [{"role": "user", "content": [{"audio": inline}]}]},
        "parameters": {"asr_options": {"enable_itn": False}},
    }


def _qwen_text(body: bytearray) -> str:
    try:
        result = json.loads(body)
        if result.get("code"):
            raise ValueError
        choices = result["output"]["choices"]
        if not isinstance(choices, list) or len(choices) != 1:
            raise ValueError
        choice = choices[0]
        items = choice["message"]["content"]
        if choice["finish_reason"] != "stop" or not isinstance(items, list):
            raise ValueError
        parts = [
            item["text"].strip() for item in items if isinstance(item.get("text"), str)
        ]
        if len(parts) != len(items):
            raise ValueError
        text = " ".join(part for part in parts if part)
        if len(text) > 20_000:
            raise ValueError
        return text
    except (ValueError, TypeError, KeyError, AttributeError, RecursionError):
        raise ProviderProtocolError() from None


def _fun_asr_result(body: bytearray, *, end_ms: int) -> ClipRecognition:
    # A non-streamed response may carry only the last sentence's words.
    # Collect every finalized sentence from the one bounded SSE request.
    try:
        text = None
        sentences: dict[int, list] = {}
        for event in re.split(rb"\r?\n\r?\n", body):
            data = b"\n".join(
                line[5:].lstrip()
                for line in event.splitlines()
                if line.startswith(b"data:")
            )
            if not data:
                continue
            result = json.loads(data)
            if result.get("code"):
                raise ValueError
            output = result["output"]
            current = output.get("text")
            if isinstance(current, str):
                text = current.strip()
            sentence = output.get("sentence")
            if isinstance(sentence, dict) and sentence.get("sentence_end") is True:
                sentence_id, words = sentence.get("sentence_id"), sentence.get("words")
                if type(sentence_id) is int and sentence_id > 0:
                    sentences[sentence_id] = words if isinstance(words, list) else []
        if text is None or len(text) > 20_000:
            raise ValueError
        spans = project_aliyun_word_times(
            [word for i in sorted(sentences) for word in sentences[i]],
            text,
            end_ms=end_ms,
        )
        return ClipRecognition(text=text, timed_spans=spans)
    except (ValueError, TypeError, KeyError, AttributeError, RecursionError):
        raise ProviderProtocolError() from None


def _aliyun(route: AsrRoute, pcm: bytes) -> RecordingRequest:
    timed = route.model == FUN_ASR_FLASH

    def decode(body: bytearray) -> ClipRecognition:
        if timed:
            return _fun_asr_result(body, end_ms=len(pcm) // 32)
        return ClipRecognition(text=_qwen_text(body))

    return RecordingRequest(
        options={
            "headers": {
                "Authorization": f"Bearer {route.api_key}",
                "Accept": "text/event-stream" if timed else "application/json",
                "Accept-Encoding": "identity",
                "X-DashScope-SSE": "enable" if timed else "disable",
            },
            "json": _payload(route.model, pcm),
        },
        max_bytes=_MAX_STREAM_BYTES if timed else _MAX_RESPONSE_BYTES,
        decode=decode,
    )


def _deepgram_result(body: bytearray, *, end_ms: int) -> ClipRecognition:
    try:
        channels = json.loads(body)["results"]["channels"]
        if not isinstance(channels, list) or len(channels) != 1:
            raise ValueError
        first = channels[0]["alternatives"][0]
        text = first["transcript"]
        if not isinstance(text, str) or len(text) > 20_000:
            raise ValueError
        text = text.strip()
    except (ValueError, TypeError, KeyError, IndexError, RecursionError):
        raise ProviderProtocolError() from None

    # Word metadata is optional; never replace the transcript or guess offsets.
    words = first.get("words")
    tokens = []
    if isinstance(words, list):
        for word in words:
            if not isinstance(word, dict):
                return ClipRecognition(text)
            token = word.get("punctuated_word") or word.get("word")
            start, end = word.get("start"), word.get("end")
            if (
                not isinstance(token, str)
                or not all(
                    type(t) in (float, int) and 0 <= t <= end_ms / 1000
                    for t in (start, end)
                )
                or start >= end
            ):
                return ClipRecognition(text)
            tokens.append((token, round(start * 1000), round(end * 1000)))
    return ClipRecognition(text, timed_spans_from_words(text, tokens, end_ms=end_ms))


def _deepgram(route: AsrRoute, pcm: bytes) -> RecordingRequest:
    return RecordingRequest(
        options={
            "headers": {
                "Authorization": f"Token {route.api_key}",
                "Content-Type": "audio/wav",
                "Accept-Encoding": "identity",
            },
            "params": {"model": route.model, "smart_format": "true"},
            "content": _wav(pcm),
        },
        max_bytes=_MAX_RESPONSE_BYTES,
        decode=lambda body: _deepgram_result(body, end_ms=len(pcm) // 32),
    )


_ADAPTERS = {"aliyun": _aliyun, "deepgram": _deepgram}


def prepare_recording(route: AsrRoute, pcm: bytes) -> RecordingRequest:
    adapter = _ADAPTERS.get(route.provider)
    if adapter is None or route.protocol != "short_audio":
        raise ProviderProtocolError()
    return adapter(route, pcm)
