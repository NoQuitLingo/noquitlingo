"""Explicit registry for admitted interactive-TTS adapters."""

from collections.abc import Mapping

from app.services.voice.shared.errors import VoiceError

from .models import InteractiveTTSAdapter


class InteractiveTTSRegistry:
    def __init__(self, adapters: Mapping[str, InteractiveTTSAdapter]) -> None:
        self._adapters = dict(adapters)

    def get(self, provider_id: str) -> InteractiveTTSAdapter:
        try:
            return self._adapters[provider_id]
        except KeyError as exc:
            raise VoiceError(
                "provider_disabled",
                scope="session",
                retryable=False,
                internal_message=f"Interactive TTS provider is not registered: {provider_id}",
            ) from exc

    @property
    def provider_ids(self) -> frozenset[str]:
        return frozenset(self._adapters)
