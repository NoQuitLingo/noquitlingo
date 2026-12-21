"""Deepgram speech-synthesis adapter using its raw HTTP API."""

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
    ProviderNotConfiguredError,
    ProviderTimeoutError,
    ProviderUnavailableError,
    SpeechSynthesisError,
)


class DeepgramSpeechSynthesisAdapter:
    provider_id = "deepgram"

    def __init__(
        self,
        *,
        api_key: str,
        default_voice_id: str,
        timeout_seconds: float,
        client_factory: Callable[[], httpx.AsyncClient] | None = None,
    ) -> None:
        self._api_key = api_key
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

    async def capabilities(self) -> SynthesisCapabilities:
        return SynthesisCapabilities(
            voice_modes=frozenset({"default", "preset"}),
            controls=frozenset(),
            output_formats=frozenset({"mp3"}),
            streams_audio=True,
            accepted_languages=None,
            voice_language=lambda voice: (
                voice.voice_id or self._default_voice_id
            ).rpartition("-")[2],
        )

    async def synthesize(
        self,
        request: SynthesisRequest,
        *,
        reference_audio: ReferenceAudio | None = None,
    ) -> SynthesisStream:
        _ = reference_audio
        if not self._api_key.strip():
            raise ProviderNotConfiguredError(
                "Deepgram speech synthesis requires DEEPGRAM_API_KEY"
            )
        voice_id = request.voice.voice_id or self._default_voice_id
        client = self._get_client()
        upstream_request = client.build_request(
            "POST",
            "https://api.deepgram.com/v1/speak",
            params={"model": voice_id, "encoding": "mp3"},
            headers={
                "Authorization": f"Token {self._api_key}",
                "Content-Type": "application/json",
            },
            json={"text": request.text},
        )
        try:
            response = await client.send(upstream_request, stream=True)
        except httpx.TimeoutException as exc:
            raise ProviderTimeoutError("Deepgram speech synthesis timed out") from exc
        except httpx.RequestError as exc:
            raise ProviderUnavailableError(
                "Deepgram speech synthesis is unavailable"
            ) from exc
        if response.status_code in {401, 403}:
            await response.aclose()
            raise ProviderNotConfiguredError(
                "Deepgram speech synthesis credentials were rejected"
            )
        if response.status_code >= 500:
            await response.aclose()
            raise ProviderUnavailableError(
                f"Deepgram speech synthesis is unavailable "
                f"(HTTP {response.status_code})"
            )
        if not 200 <= response.status_code < 300:
            status_code = response.status_code
            await response.aclose()
            raise SpeechSynthesisError(
                f"Deepgram speech synthesis request failed (HTTP {status_code})"
            )

        async def audio_chunks() -> AsyncIterator[bytes]:
            try:
                async for chunk in response.aiter_bytes():
                    if chunk:
                        yield chunk
            finally:
                await response.aclose()

        return SynthesisStream(
            info=SynthesisAudioInfo(
                media_type="audio/mpeg",
                codec="mp3",
                sample_rate_hz=None,
                channels=None,
                provider_id=self.provider_id,
                engine_id="deepgram",
                model_id=None,
            ),
            chunks=audio_chunks(),
            close_callback=response.aclose,
        )
