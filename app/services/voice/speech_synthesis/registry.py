"""Explicit registry for configured speech-synthesis adapters."""

from collections.abc import Mapping

from .base import SpeechSynthesisAdapter
from .errors import ProviderNotConfiguredError


class SpeechSynthesisRegistry:
    def __init__(self, adapters: Mapping[str, SpeechSynthesisAdapter]) -> None:
        self._adapters = dict(adapters)

    def get(self, provider_id: str) -> SpeechSynthesisAdapter:
        try:
            return self._adapters[provider_id]
        except KeyError as exc:
            raise ProviderNotConfiguredError(
                f"Speech synthesis provider {provider_id!r} is not registered"
            ) from exc

    async def aclose(self) -> None:
        for adapter in self._adapters.values():
            await adapter.aclose()
