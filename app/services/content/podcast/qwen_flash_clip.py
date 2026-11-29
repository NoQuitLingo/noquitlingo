"""Clip-only Qwen3 Flash: one HTTPS request with an in-memory WAV, no fallback."""

import base64
from dataclasses import dataclass, field
from io import BytesIO
import json
import re
import wave

import httpx

from app.config import Settings
from app.core.outbound_tls import verified_env_tls_context
from app.services.voice.shared.errors import (
    ProviderAuthError,
    ProviderProtocolError,
    ProviderRateLimitedError,
    ProviderTimeoutError,
    ProviderUnavailableError,
)

MODEL = "qwen3-asr-flash"
_ENDPOINT = re.compile(
    r"(?i:https://[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\."
    r"(?:cn-beijing|ap-southeast-1)\.maas\.aliyuncs\.com)"
    r"/api/v1/services/aigc/multimodal-generation/generation",
    re.ASCII,
)
_MAX_RESPONSE_BYTES = 128 * 1024


@dataclass(frozen=True, slots=True)
class QwenFlashClipRoute:
    endpoint: str
    api_key: str = field(repr=False)
    proxy: str | None

    @property
    def destination(self) -> tuple[str, str]:
        return self.endpoint, MODEL


def resolve_qwen_flash_clip(config: Settings) -> QwenFlashClipRoute | None:
    # Realtime pricing cannot authorize an unrelated, one-shot HTTPS route.
    if config.USAGE_ENFORCEMENT != "self_hosted":
        return None
    endpoint = config.PODCAST_CLIP_ASR_ENDPOINT.strip()
    key = config.PODCAST_CLIP_ASR_API_KEY.get_secret_value().strip()
    if not key or not _ENDPOINT.fullmatch(endpoint):
        return None
    return QwenFlashClipRoute(endpoint.lower(), key, config.PROXY_URL.strip() or None)


def _client(proxy: str | None) -> httpx.AsyncClient:
    return httpx.AsyncClient(
        timeout=httpx.Timeout(20, connect=5),
        proxy=proxy,
        verify=verified_env_tls_context(),
        trust_env=True,
        follow_redirects=False,
    )


def _payload(pcm: bytes) -> dict:
    buffer = BytesIO()
    with wave.open(buffer, "wb") as wav:
        wav.setparams((1, 2, 16_000, 0, "NONE", "not compressed"))
        wav.writeframes(pcm)
    inline = "data:audio/wav;base64," + base64.b64encode(buffer.getvalue()).decode(
        "ascii"
    )
    return {
        "model": MODEL,
        "input": {"messages": [{"role": "user", "content": [{"audio": inline}]}]},
        "parameters": {"asr_options": {"enable_itn": False}},
    }


def _text(body: bytearray) -> str:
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


async def transcribe_qwen_flash_clip(route: QwenFlashClipRoute, pcm: bytes) -> str:
    from app.services.core.ai_consent import require_live_consent

    payload = _payload(pcm)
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
                    "Accept": "application/json",
                    "Accept-Encoding": "identity",
                    "X-DashScope-SSE": "disable",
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
                    if len(body) + len(chunk) > _MAX_RESPONSE_BYTES:
                        raise ProviderProtocolError()
                    body.extend(chunk)
                return _text(body)
    except httpx.TimeoutException:
        raise ProviderTimeoutError() from None
    except httpx.HTTPError:
        raise ProviderUnavailableError() from None
