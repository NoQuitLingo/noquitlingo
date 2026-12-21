"""Edge TTS adapter."""

from collections.abc import AsyncIterator

import edge_tts

from ..base import (
    ReferenceAudio,
    SynthesisAudioInfo,
    SynthesisCapabilities,
    SynthesisRequest,
    SynthesisStream,
)
from ..errors import ProviderUnavailableError, SpeechSynthesisError


class EdgeSpeechSynthesisAdapter:
    provider_id = "edge"

    def __init__(self, *, default_voice_id: str) -> None:
        self._default_voice_id = default_voice_id

    async def aclose(self) -> None:
        return None

    async def capabilities(self) -> SynthesisCapabilities:
        return SynthesisCapabilities(
            voice_modes=frozenset({"default", "preset"}),
            controls=frozenset(),
            output_formats=frozenset({"mp3"}),
            streams_audio=True,
            accepted_languages=None,
            voice_language=lambda voice: (
                voice.voice_id or self._default_voice_id
            ).partition("-")[0],
        )

    async def synthesize(
        self,
        request: SynthesisRequest,
        *,
        reference_audio: ReferenceAudio | None = None,
    ) -> SynthesisStream:
        _ = reference_audio
        voice_id = request.voice.voice_id or self._default_voice_id
        communicate = edge_tts.Communicate(request.text, voice_id)
        events = communicate.stream().__aiter__()

        async def close_events() -> None:
            close = getattr(events, "aclose", None)
            if close is not None:
                await close()

        first_audio: bytes | None = None
        try:
            while first_audio is None:
                event = await anext(events)
                if event.get("type") == "audio" and event.get("data"):
                    first_audio = event["data"]
        except StopAsyncIteration as exc:
            await close_events()
            raise SpeechSynthesisError(
                "Edge speech synthesis returned no audio"
            ) from exc
        except Exception as exc:
            await close_events()
            raise ProviderUnavailableError(
                "Edge speech synthesis is unavailable"
            ) from exc

        async def audio_chunks() -> AsyncIterator[bytes]:
            try:
                yield first_audio
                async for event in events:
                    if event.get("type") == "audio" and event.get("data"):
                        yield event["data"]
            finally:
                await close_events()

        return SynthesisStream(
            info=SynthesisAudioInfo(
                media_type="audio/mpeg",
                codec="mp3",
                sample_rate_hz=None,
                channels=None,
                provider_id=self.provider_id,
                engine_id="edge_tts",
                model_id=None,
            ),
            chunks=audio_chunks(),
            close_callback=close_events,
        )
