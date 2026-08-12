"""Explicit disabled speech-synthesis provider."""

from ..base import (
    ReferenceAudio,
    SynthesisCapabilities,
    SynthesisRequest,
    SynthesisStream,
)
from ..errors import SynthesisDisabledError


class DisabledSpeechSynthesisAdapter:
    provider_id = "disabled"

    async def aclose(self) -> None:
        return None

    async def capabilities(self) -> SynthesisCapabilities:
        return SynthesisCapabilities(
            voice_modes=frozenset({"default", "preset", "reference", "design"}),
            controls=frozenset({"instruction", "speaking_rate", "target_duration_ms"}),
            output_formats=frozenset({"mp3", "wav", "pcm_s16le"}),
            streams_audio=False,
            accepted_languages=None,
        )

    async def synthesize(
        self,
        request: SynthesisRequest,
        *,
        reference_audio: ReferenceAudio | None = None,
    ) -> SynthesisStream:
        _ = request, reference_audio
        raise SynthesisDisabledError("Speech synthesis is disabled on this runtime")
