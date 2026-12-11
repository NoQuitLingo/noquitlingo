"""Clip-only Aliyun ASR: one HTTPS request with an in-memory WAV, no fallback."""

import base64
from dataclasses import dataclass, field
from io import BytesIO
import json
import re
import wave

import httpx

from app.config import Settings
from app.core.outbound_tls import verified_env_tls_context
from app.models.content.transcript_timing import TranscriptTimedSpan
from app.services.transcription.aliyun_bailian import project_aliyun_word_times
from app.services.voice.shared.errors import (
    ProviderAuthError,
    ProviderProtocolError,
    ProviderRateLimitedError,
    ProviderTimeoutError,
    ProviderUnavailableError,
)

QWEN_FLASH = "qwen3-asr-flash"
FUN_ASR_FLASH = "fun-asr-flash-2026-06-15"
_ENDPOINT = re.compile(
    r"(?i:https://[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\."
    r"(?:cn-beijing|ap-southeast-1)\.maas\.aliyuncs\.com)"
    r"/api/v1/services/aigc/multimodal-generation/generation",
    re.ASCII,
)
_MAX_RESPONSE_BYTES = 128 * 1024
_MAX_STREAM_BYTES = 512 * 1024


@dataclass(frozen=True, slots=True)
class ClipRecognition:
    text: str
    timed_spans: list[TranscriptTimedSpan] | None = None


@dataclass(frozen=True, slots=True)
class ClipAsrRoute:
    endpoint: str
    api_key: str = field(repr=False)
    proxy: str | None
    model: str

    @property
    def destination(self) -> tuple[str, str]:
        return self.endpoint, self.model


def resolve_clip_asr(config: Settings) -> ClipAsrRoute | None:
    # Realtime pricing cannot authorize an unrelated, one-shot HTTPS route.
    if config.USAGE_ENFORCEMENT != "self_hosted":
        return None
    endpoint = config.PODCAST_CLIP_ASR_ENDPOINT.strip()
    key = config.PODCAST_CLIP_ASR_API_KEY.get_secret_value().strip()
    model = config.PODCAST_CLIP_ASR_MODEL.strip()
    if (
        not key
        or not _ENDPOINT.fullmatch(endpoint)
        or model not in {QWEN_FLASH, FUN_ASR_FLASH}
    ):
        return None
    return ClipAsrRoute(endpoint.lower(), key, config.PROXY_URL.strip() or None, model)


def _client(proxy: str | None) -> httpx.AsyncClient:
    return httpx.AsyncClient(
        timeout=httpx.Timeout(20, connect=5),
        proxy=proxy,
        verify=verified_env_tls_context(),
        trust_env=True,
        follow_redirects=False,
    )


def _payload(model: str, pcm: bytes) -> dict:
    buffer = BytesIO()
    with wave.open(buffer, "wb") as wav:
        wav.setparams((1, 2, 16_000, 0, "NONE", "not compressed"))
        wav.writeframes(pcm)
    inline = "data:audio/wav;base64," + base64.b64encode(buffer.getvalue()).decode(
        "ascii"
    )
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


async def recognize_clip(route: ClipAsrRoute, pcm: bytes) -> ClipRecognition:
    from app.services.core.ai_consent import require_live_consent

    timed = route.model == FUN_ASR_FLASH
    limit = _MAX_STREAM_BYTES if timed else _MAX_RESPONSE_BYTES
    payload = _payload(route.model, pcm)
    try:
        client = _client(route.proxy)
    except (ValueError, ImportError, OSError):
        raise ProviderUnavailableError() from None
    try:
        async with client:
            # Recheck after audio preparation and immediately before sending it.
            await require_live_consent(("clip",), destination=route.destination)
            async with client.stream(
                "POST",
                route.endpoint,
                headers={
                    "Authorization": f"Bearer {route.api_key}",
                    "Accept": "text/event-stream" if timed else "application/json",
                    "Accept-Encoding": "identity",
                    "X-DashScope-SSE": "enable" if timed else "disable",
                },
                json=payload,
            ) as response:
                if response.status_code in (401, 403):
                    raise ProviderAuthError()
                if response.status_code == 429:
                    raise ProviderRateLimitedError()
                if response.status_code != 200:
                    raise ProviderUnavailableError()
                if (
                    response.headers.get("Content-Encoding", "identity").lower()
                    != "identity"
                ):
                    raise ProviderProtocolError()
                body = bytearray()
                async for chunk in response.aiter_bytes(chunk_size=16 * 1024):
                    if len(body) + len(chunk) > limit:
                        raise ProviderProtocolError()
                    body.extend(chunk)
                if timed:
                    return _fun_asr_result(body, end_ms=len(pcm) // 32)
                return ClipRecognition(text=_qwen_text(body))
    except httpx.TimeoutException:
        raise ProviderTimeoutError() from None
    except httpx.HTTPError:
        raise ProviderUnavailableError() from None
