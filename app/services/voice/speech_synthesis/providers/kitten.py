"""Hosted Kitten TTS 2 Nano, kept behind the product synthesis boundary."""

from collections.abc import AsyncIterator, Callable

import httpx

from ..base import (
    ReferenceAudio,
    SynthesisAudioInfo,
    SynthesisCapabilities,
    SynthesisRequest,
    SynthesisStream,
)
from ..errors import (
    CapacityExhaustedError,
    ProviderNotConfiguredError,
    ProviderTimeoutError,
    ProviderUnavailableError,
    SpeechSynthesisError,
)

KITTEN_SYNTHESIS_URL = "https://api.kittenml.com/v1/audio/speech"
KITTEN_MODEL_ID = "kitten-tts-2-nano"
DEFAULT_KITTEN_VOICE_ID = "eleanor_en"
_KITTEN_ORIGIN = httpx.URL(KITTEN_SYNTHESIS_URL)
_MAX_CONTINUATIONS = 4
_AUDIO_TYPES = {
    "mp3": frozenset({"audio/mpeg", "audio/mp3"}),
    "wav": frozenset({"audio/wav", "audio/x-wav"}),
}


class KittenSpeechSynthesisAdapter:
    provider_id = "kitten"

    def __init__(
        self,
        *,
        api_key: str,
        default_voice_id: str,
        timeout_seconds: float,
        client_factory: Callable[[], httpx.AsyncClient] | None = None,
    ) -> None:
        self._api_key = api_key.strip()
        self._default_voice_id = default_voice_id
        self._timeout_seconds = timeout_seconds
        self._client_factory = client_factory or self._create_client
        self._client: httpx.AsyncClient | None = None

    def _create_client(self) -> httpx.AsyncClient:
        return httpx.AsyncClient(timeout=self._timeout_seconds)

    def _get_client(self) -> httpx.AsyncClient:
        if self._client is None or self._client.is_closed:
            self._client = self._client_factory()
        return self._client

    async def aclose(self) -> None:
        client = self._client
        self._client = None
        if client is not None and not client.is_closed:
            await client.aclose()

    def _require_key(self) -> None:
        if not self._api_key:
            raise ProviderNotConfiguredError(
                "Kitten speech synthesis requires KITTEN_TTS_API_KEY"
            )

    async def capabilities(self) -> SynthesisCapabilities:
        # Fail before reserving a hosted attempt if the key is absent.
        self._require_key()
        return SynthesisCapabilities(
            voice_modes=frozenset({"default", "preset"}),
            controls=frozenset(),
            output_formats=frozenset({"mp3", "wav"}),
            streams_audio=True,
            accepted_languages=frozenset({"en"}),
        )

    async def synthesize(
        self,
        request: SynthesisRequest,
        *,
        reference_audio: ReferenceAudio | None = None,
    ) -> SynthesisStream:
        self._require_key()
        audio_format = (
            "mp3" if request.output_format == "auto" else request.output_format
        )
        client = self._get_client()
        upstream_request = client.build_request(
            "POST",
            KITTEN_SYNTHESIS_URL,
            headers={"Authorization": f"Bearer {self._api_key}"},
            json={
                "model": KITTEN_MODEL_ID,
                "input": request.text,
                "voice": request.voice.voice_id or self._default_voice_id,
                "response_format": audio_format,
                "stream_format": "audio",
                "language": "en",
            },
        )
        try:
            response = await _send_audio_request(client, upstream_request)
        except httpx.TimeoutException:
            raise ProviderTimeoutError("Kitten speech synthesis timed out") from None
        except (httpx.RequestError, httpx.InvalidURL):
            raise ProviderUnavailableError(
                "Kitten speech synthesis is unavailable"
            ) from None

        status = response.status_code
        if status != 200:
            await response.aclose()
            if status in {401, 402, 403}:
                raise ProviderNotConfiguredError(
                    "Kitten speech synthesis credentials or credits are unavailable"
                )
            if status == 429:
                raise CapacityExhaustedError(
                    "Kitten speech synthesis capacity is exhausted",
                    retry_after_seconds=_retry_after(response),
                )
            if status >= 500:
                raise ProviderUnavailableError(
                    "Kitten speech synthesis is unavailable",
                    retry_after_seconds=_retry_after(response),
                )
            raise SpeechSynthesisError(
                f"Kitten speech synthesis failed (HTTP {status})"
            )

        media_type = (
            response.headers.get("Content-Type", "").split(";", 1)[0].strip().lower()
        )
        if media_type not in _AUDIO_TYPES.get(audio_format, ()):
            await response.aclose()
            raise ProviderUnavailableError("Kitten returned an unexpected audio format")

        async def audio_chunks() -> AsyncIterator[bytes]:
            try:
                async for chunk in response.aiter_bytes():
                    if chunk:
                        yield chunk
            except httpx.TimeoutException:
                raise ProviderTimeoutError(
                    "Kitten speech synthesis timed out"
                ) from None
            except httpx.RequestError:
                raise ProviderUnavailableError(
                    "Kitten speech synthesis is unavailable"
                ) from None
            finally:
                await response.aclose()

        return SynthesisStream(
            info=SynthesisAudioInfo(
                media_type=media_type,
                codec=audio_format,
                sample_rate_hz=None,
                channels=None,
                provider_id=self.provider_id,
                engine_id="kitten",
                model_id=KITTEN_MODEL_ID,
            ),
            chunks=audio_chunks(),
            close_callback=response.aclose,
        )


async def _send_audio_request(
    client: httpx.AsyncClient, request: httpx.Request
) -> httpx.Response:
    # Kitten may queue a generation behind a continuation URL. Follow only
    # same-origin GETs, never resend a generation or forward text/key elsewhere.
    for hop in range(_MAX_CONTINUATIONS + 1):
        response = await client.send(request, stream=True, follow_redirects=False)
        continuation = response.next_request
        if continuation is None:
            return response
        await response.aclose()
        url = continuation.url
        if (
            hop == _MAX_CONTINUATIONS
            or continuation.method != "GET"
            or url.scheme != _KITTEN_ORIGIN.scheme
            or url.netloc != _KITTEN_ORIGIN.netloc
            or url.userinfo
        ):
            break
        request = continuation
    raise ProviderUnavailableError("Kitten returned an unusable speech continuation")


def _retry_after(response: httpx.Response) -> int | None:
    try:
        seconds = int(response.headers.get("Retry-After", ""))
    except ValueError:
        return None
    return seconds if seconds >= 0 else None
