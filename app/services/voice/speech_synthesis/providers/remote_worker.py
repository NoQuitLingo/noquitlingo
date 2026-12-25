"""Adapter for the NoQuitLingo speech-synthesis worker protocol."""

from collections.abc import AsyncIterator, Callable
import ipaddress
import time
from urllib.parse import urlparse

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
    InvalidSynthesisRequestError,
    ProtocolMismatchError,
    ProviderNotConfiguredError,
    ProviderTimeoutError,
    ProviderUnavailableError,
    SpeechSynthesisError,
    SynthesisDisabledError,
    UnsupportedCapabilityError,
)
from ..worker_protocol import (
    WORKER_PROTOCOL_VERSION,
    WorkerReadiness,
    WorkerSynthesisRequest,
)


class RemoteWorkerSpeechSynthesisAdapter:
    provider_id = "worker"

    def __init__(
        self,
        *,
        base_url: str,
        api_key: str,
        expected_engine_id: str,
        timeout_seconds: float,
        readiness_ttl_seconds: float = 5,
        client_factory: Callable[[], httpx.AsyncClient] | None = None,
    ) -> None:
        self._base_url = base_url.rstrip("/")
        self._api_key = api_key
        self._expected_engine_id = expected_engine_id.strip()
        self._timeout_seconds = timeout_seconds
        self._readiness_ttl_seconds = readiness_ttl_seconds
        self._client_factory = client_factory or self._create_client
        self._client: httpx.AsyncClient | None = None
        self._cached_readiness: WorkerReadiness | None = None
        self._readiness_expires_at = 0.0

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

    def _headers(self) -> dict[str, str]:
        if not self._api_key:
            return {}
        return {"Authorization": f"Bearer {self._api_key}"}

    def validate_configuration(self) -> None:
        try:
            parsed = urlparse(self._base_url)
            hostname = parsed.hostname
            _ = parsed.port  # Also reject malformed/out-of-range ports locally.
        except ValueError as exc:
            raise ProviderNotConfiguredError(
                "SPEECH_SYNTHESIS_WORKER_URL must be an HTTP(S) URL"
            ) from exc
        if parsed.scheme not in {"http", "https"} or not hostname:
            raise ProviderNotConfiguredError(
                "SPEECH_SYNTHESIS_WORKER_URL must be an HTTP(S) URL"
            )
        if not _is_loopback_host(hostname) and not self._api_key.strip():
            raise ProviderNotConfiguredError(
                "A non-loopback speech synthesis worker requires an API key"
            )

    async def _readiness(self) -> WorkerReadiness:
        self.validate_configuration()
        now = time.monotonic()
        if self._cached_readiness is not None and now < self._readiness_expires_at:
            return self._cached_readiness

        client = self._get_client()
        try:
            response = await client.get(
                f"{self._base_url}/readyz", headers=self._headers()
            )
        except httpx.TimeoutException as exc:
            raise ProviderTimeoutError(
                "Speech synthesis worker readiness probe timed out"
            ) from exc
        except httpx.RequestError as exc:
            raise ProviderUnavailableError(
                "Speech synthesis worker readiness probe failed"
            ) from exc

        try:
            try:
                if response.status_code in {401, 403}:
                    raise ProviderNotConfiguredError(
                        "Speech synthesis worker authentication is not configured correctly"
                    )
                if response.status_code != 200:
                    raise ProviderUnavailableError(
                        "Speech synthesis worker is not ready "
                        f"(HTTP {response.status_code})"
                    )
                readiness = WorkerReadiness.model_validate(response.json())
            except (ProviderNotConfiguredError, ProviderUnavailableError):
                raise
            except (TypeError, ValueError) as exc:
                raise ProtocolMismatchError(
                    "Speech synthesis worker returned invalid readiness metadata"
                ) from exc
        finally:
            await response.aclose()

        if readiness.status != "ready":
            raise ProviderUnavailableError(
                f"Speech synthesis worker is {readiness.status}"
            )
        if readiness.protocol_version != WORKER_PROTOCOL_VERSION:
            raise ProtocolMismatchError(
                "Speech synthesis worker protocol is incompatible: "
                f"expected {WORKER_PROTOCOL_VERSION}, got "
                f"{readiness.protocol_version}"
            )
        if self._expected_engine_id and readiness.engine_id != self._expected_engine_id:
            raise ProtocolMismatchError(
                "Speech synthesis worker engine is incompatible: "
                f"expected {self._expected_engine_id!r}, got "
                f"{readiness.engine_id!r}"
            )

        self._cached_readiness = readiness
        self._readiness_expires_at = now + self._readiness_ttl_seconds
        return readiness

    async def capabilities(self) -> SynthesisCapabilities:
        readiness = await self._readiness()
        capabilities = readiness.capabilities
        return SynthesisCapabilities(
            voice_modes=frozenset(capabilities.voice_modes),
            controls=frozenset(capabilities.controls),
            output_formats=frozenset(capabilities.output_formats),
            streams_audio=capabilities.streams_audio,
            accepted_languages=(
                frozenset(capabilities.accepted_languages)
                if capabilities.accepted_languages is not None
                else None
            ),
        )

    async def synthesize(
        self,
        request: SynthesisRequest,
        *,
        reference_audio: ReferenceAudio | None = None,
    ) -> SynthesisStream:
        readiness = await self._readiness()
        wire_request = WorkerSynthesisRequest.from_domain(request)
        files: dict[str, tuple[str | None, bytes, str]] = {
            "request": (
                None,
                wire_request.model_dump_json(exclude_none=True).encode("utf-8"),
                "application/json",
            )
        }
        if reference_audio is not None:
            files["reference_audio"] = (
                "reference",
                reference_audio.data,
                reference_audio.media_type,
            )

        client = self._get_client()
        upstream_request = client.build_request(
            "POST",
            f"{self._base_url}/v1/synthesize",
            headers=self._headers(),
            files=files,
        )
        try:
            response = await client.send(upstream_request, stream=True)
        except httpx.TimeoutException as exc:
            raise ProviderTimeoutError("Speech synthesis worker timed out") from exc
        except httpx.RequestError as exc:
            raise ProviderUnavailableError(
                "Speech synthesis worker is unavailable"
            ) from exc
        if response.status_code >= 400:
            await _raise_for_worker_error(response)

        async def audio_chunks() -> AsyncIterator[bytes]:
            try:
                async for chunk in response.aiter_bytes():
                    if chunk:
                        yield chunk
            finally:
                await response.aclose()

        media_type = response.headers.get(
            "Content-Type", "application/octet-stream"
        ).split(";", 1)[0]
        codec_by_media_type = {
            "audio/mpeg": "mp3",
            "audio/wav": "wav",
            "audio/x-wav": "wav",
            "audio/x-pcm": "pcm_s16le",
        }

        return SynthesisStream(
            info=SynthesisAudioInfo(
                media_type=media_type,
                codec=codec_by_media_type.get(media_type, request.output_format),
                sample_rate_hz=_optional_int_header(
                    response, "X-NoQuitLingo-Audio-Sample-Rate-Hz"
                ),
                channels=_optional_int_header(response, "X-NoQuitLingo-Audio-Channels"),
                provider_id=self.provider_id,
                engine_id=readiness.engine_id,
                model_id=readiness.model_id,
                engine_version=readiness.engine_version,
                model_revision=readiness.model_revision,
                protocol_version=readiness.protocol_version,
                queue_wait_ms=_optional_int_header(
                    response, "X-NoQuitLingo-Queue-Wait-Ms"
                ),
            ),
            chunks=audio_chunks(),
            close_callback=response.aclose,
        )


def _optional_int_header(response: httpx.Response, name: str) -> int | None:
    value = response.headers.get(name)
    if not value:
        return None
    try:
        return int(value)
    except ValueError:
        return None


async def _raise_for_worker_error(response: httpx.Response) -> None:
    status_code = response.status_code
    retry_after_seconds = _optional_int_header(response, "Retry-After")
    code = ""
    message = ""
    try:
        await response.aread()
        try:
            payload = response.json()
        except ValueError:
            payload = None
        if isinstance(payload, dict):
            error = payload.get("error")
            if isinstance(error, dict):
                code = str(error.get("code") or "")
                message = str(error.get("message") or "")
    finally:
        await response.aclose()

    if status_code == 429 or code == "capacity_exhausted":
        raise CapacityExhaustedError(
            message or "Speech synthesis worker capacity is exhausted",
            retry_after_seconds=retry_after_seconds,
        )
    if status_code in {401, 403} or code in {
        "unauthorized",
        "provider_not_configured",
    }:
        raise ProviderNotConfiguredError(
            "Speech synthesis worker authentication is not configured correctly"
        )
    if code == "invalid_request":
        raise InvalidSynthesisRequestError(
            message or "Speech synthesis worker rejected the request"
        )
    if code == "unsupported_capability":
        raise UnsupportedCapabilityError(
            message or "Speech synthesis worker cannot honor the request"
        )
    if code == "synthesis_disabled":
        raise SynthesisDisabledError(
            message or "Speech synthesis is disabled on the worker"
        )
    if code == "protocol_mismatch":
        raise ProtocolMismatchError(
            message or "Speech synthesis worker protocol is incompatible"
        )
    if status_code == 504 or code == "provider_timeout":
        raise ProviderTimeoutError("Speech synthesis worker timed out")
    if status_code >= 500 or code == "provider_unavailable":
        raise ProviderUnavailableError(
            f"Speech synthesis worker is unavailable (HTTP {status_code})"
        )
    raise SpeechSynthesisError(
        f"Speech synthesis worker request failed (HTTP {status_code})"
    )


def _is_loopback_host(host: str) -> bool:
    if host.lower() == "localhost":
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False
