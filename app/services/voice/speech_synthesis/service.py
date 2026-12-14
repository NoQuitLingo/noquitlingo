"""Speech-synthesis orchestration boundary."""

from .base import ReferenceAudio, SynthesisRequest, SynthesisStream
from .errors import (
    InvalidSynthesisRequestError,
    ProviderNotConfiguredError,
    SynthesisDisabledError,
    UnsupportedCapabilityError,
)
from .registry import SpeechSynthesisRegistry


class SpeechSynthesisService:
    def __init__(
        self,
        *,
        provider_id: str,
        registry: SpeechSynthesisRegistry,
        max_text_chars: int,
        enabled_provider_ids: frozenset[str] = frozenset(),
        configured_provider_ids: frozenset[str] | None = None,
    ) -> None:
        self._provider_id = provider_id
        self._enabled_provider_ids = enabled_provider_ids | {provider_id}
        self._configured_provider_ids = (
            self._enabled_provider_ids
            if configured_provider_ids is None
            else configured_provider_ids
        )
        self._registry = registry
        self._max_text_chars = max_text_chars

    @property
    def provider_id(self) -> str:
        return self._provider_id

    @property
    def available_provider_ids(self) -> tuple[str, ...]:
        """Enabled and locally configured providers; never probe upstream here."""
        if self._provider_id == "disabled":
            return ()
        allowed = self._enabled_provider_ids & self._configured_provider_ids
        from app.services.usage.runtime import get_usage_runtime
        from app.services.core.observability import ApplicationError

        runtime = get_usage_runtime()
        if runtime.hosted:
            try:
                allowed &= {
                    p.binding.provider
                    for p in runtime.service.offered_profiles("paid_speech")
                    if p.binding.account_ref
                    == runtime.settings.USAGE_PROVIDER_ACCOUNT_REF
                }
            except ApplicationError:
                return ()
        public_providers = ("edge", "deepgram", "kitten", "worker")
        return tuple(
            provider
            for provider in dict.fromkeys((self._provider_id, *public_providers))
            if provider in allowed and provider in public_providers
        )

    async def aclose(self) -> None:
        await self._registry.aclose()

    async def synthesize(
        self,
        request: SynthesisRequest,
        *,
        reference_audio: ReferenceAudio | None = None,
        provider_id: str | None = None,
    ) -> SynthesisStream:
        if not request.text.strip():
            raise InvalidSynthesisRequestError("Text is required")
        if len(request.text) > self._max_text_chars:
            raise InvalidSynthesisRequestError(
                f"Text exceeds the {self._max_text_chars} character limit"
            )
        if request.voice.mode != "preset" and request.voice.voice_id is not None:
            raise InvalidSynthesisRequestError(
                "voice_id is only valid in preset voice mode"
            )
        if request.voice.mode != "design" and request.voice.description is not None:
            raise InvalidSynthesisRequestError(
                "description is only valid in design voice mode"
            )
        if request.voice.mode == "preset" and not (
            request.voice.voice_id and request.voice.voice_id.strip()
        ):
            raise InvalidSynthesisRequestError("Preset voice mode requires a voice_id")
        if request.voice.mode == "design" and not (
            request.voice.description and request.voice.description.strip()
        ):
            raise InvalidSynthesisRequestError(
                "Design voice mode requires a description"
            )
        if request.voice.mode == "reference":
            if reference_audio is None:
                raise InvalidSynthesisRequestError(
                    "Reference voice mode requires reference audio"
                )
            if not reference_audio.data:
                raise InvalidSynthesisRequestError("Reference audio is empty")
        if reference_audio is not None and request.voice.mode != "reference":
            raise InvalidSynthesisRequestError(
                "Reference audio is only valid in reference voice mode"
            )
        if (
            request.controls.speaking_rate is not None
            and request.controls.speaking_rate <= 0
        ):
            raise InvalidSynthesisRequestError(
                "speaking_rate must be greater than zero"
            )
        if (
            request.controls.target_duration_ms is not None
            and request.controls.target_duration_ms <= 0
        ):
            raise InvalidSynthesisRequestError(
                "target_duration_ms must be greater than zero"
            )

        selected_provider = provider_id or self._provider_id
        if provider_id is not None:
            if self._provider_id == "disabled":
                raise SynthesisDisabledError("Speech synthesis is disabled")
            if provider_id not in self._enabled_provider_ids:
                raise ProviderNotConfiguredError(
                    "The selected speech provider is not enabled"
                )
        adapter = self._registry.get(selected_provider)
        capabilities = await adapter.capabilities()
        if request.voice.mode not in capabilities.voice_modes:
            raise UnsupportedCapabilityError(
                f"Provider {adapter.provider_id!r} does not support "
                f"voice mode {request.voice.mode!r}"
            )
        if (
            request.language is not None
            and capabilities.accepted_languages is not None
            and not _language_is_accepted(
                request.language, capabilities.accepted_languages
            )
        ):
            raise UnsupportedCapabilityError(
                f"Provider {adapter.provider_id!r} does not support "
                f"language {request.language!r}"
            )
        if request.language is not None and capabilities.voice_language is not None:
            voice_language = capabilities.voice_language(request.voice)
            if not _language_is_accepted(request.language, frozenset({voice_language})):
                raise UnsupportedCapabilityError(
                    "The selected voice does not support the requested speech language"
                )
        requested_controls = {
            name
            for name in ("instruction", "speaking_rate", "target_duration_ms")
            if getattr(request.controls, name) is not None
        }
        unsupported_controls = requested_controls - capabilities.controls
        if unsupported_controls:
            unsupported = sorted(unsupported_controls)[0]
            raise UnsupportedCapabilityError(
                f"Provider {adapter.provider_id!r} does not support "
                f"control {unsupported!r}"
            )
        if (
            request.output_format != "auto"
            and request.output_format not in capabilities.output_formats
        ):
            raise UnsupportedCapabilityError(
                f"Provider {adapter.provider_id!r} does not support "
                f"output format {request.output_format!r}"
            )
        from app.services.usage.speech import synthesize_with_usage

        return await synthesize_with_usage(
            adapter, request, reference_audio=reference_audio
        )


def _language_is_accepted(requested: str, accepted_languages: frozenset[str]) -> bool:
    """Match a BCP-47 request tag against provider language ranges."""

    normalized_request = requested.strip().casefold()
    return any(
        normalized_request == normalized_range
        or normalized_request.startswith(f"{normalized_range}-")
        for accepted in accepted_languages
        if (normalized_range := accepted.strip().casefold())
    )
