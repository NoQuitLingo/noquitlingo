from collections.abc import AsyncIterator

import pytest

from app.services.voice.speech_synthesis.base import (
    ReferenceAudio,
    SynthesisAudioInfo,
    SynthesisCapabilities,
    SynthesisControls,
    SynthesisRequest,
    SynthesisStream,
    VoiceSelection,
)
from app.services.voice.speech_synthesis.errors import (
    InvalidSynthesisRequestError,
    ProviderNotConfiguredError,
    UnsupportedCapabilityError,
)
from app.services.voice.speech_synthesis.providers.deepgram import (
    DeepgramSpeechSynthesisAdapter,
)
from app.services.voice.speech_synthesis.providers.edge import (
    EdgeSpeechSynthesisAdapter,
)
from app.services.voice.speech_synthesis.registry import SpeechSynthesisRegistry
from app.services.voice.speech_synthesis.service import SpeechSynthesisService


async def _chunks(*values: bytes) -> AsyncIterator[bytes]:
    for value in values:
        yield value


class _RecordingAdapter:
    provider_id = "edge"

    def __init__(self) -> None:
        self.requests: list[SynthesisRequest] = []
        self.closed = False

    async def aclose(self) -> None:
        self.closed = True

    async def capabilities(self) -> SynthesisCapabilities:
        return SynthesisCapabilities(
            voice_modes=frozenset({"default", "preset"}),
            controls=frozenset(),
            output_formats=frozenset({"mp3"}),
            streams_audio=True,
            accepted_languages=None,
        )

    async def synthesize(
        self,
        request: SynthesisRequest,
        *,
        reference_audio=None,
    ) -> SynthesisStream:
        self.requests.append(request)
        return SynthesisStream(
            info=SynthesisAudioInfo(
                media_type="audio/mpeg",
                codec="mp3",
                sample_rate_hz=None,
                channels=None,
                provider_id=self.provider_id,
                engine_id=None,
                model_id=None,
            ),
            chunks=_chunks(b"first-", b"second"),
        )


class _AllVoiceModesAdapter(_RecordingAdapter):
    async def capabilities(self) -> SynthesisCapabilities:
        return SynthesisCapabilities(
            voice_modes=frozenset({"default", "preset", "reference", "design"}),
            controls=frozenset(),
            output_formats=frozenset({"mp3"}),
            streams_audio=True,
            accepted_languages=None,
        )


class _EnglishOnlyAdapter(_RecordingAdapter):
    async def capabilities(self) -> SynthesisCapabilities:
        capabilities = await super().capabilities()
        return SynthesisCapabilities(
            voice_modes=capabilities.voice_modes,
            controls=capabilities.controls,
            output_formats=capabilities.output_formats,
            streams_audio=capabilities.streams_audio,
            accepted_languages=frozenset({"en-US"}),
        )


class _BaseLanguageAdapter(_RecordingAdapter):
    async def capabilities(self) -> SynthesisCapabilities:
        capabilities = await super().capabilities()
        return SynthesisCapabilities(
            voice_modes=capabilities.voice_modes,
            controls=capabilities.controls,
            output_formats=capabilities.output_formats,
            streams_audio=capabilities.streams_audio,
            accepted_languages=frozenset({"zh"}),
        )


@pytest.mark.asyncio
async def test_service_uses_configured_adapter_and_preserves_chunk_stream():
    adapter = _RecordingAdapter()
    service = SpeechSynthesisService(
        provider_id="edge",
        registry=SpeechSynthesisRegistry({"edge": adapter}),
        max_text_chars=2000,
    )
    request = SynthesisRequest(
        text="hello",
        language=None,
        voice=VoiceSelection(),
        controls=SynthesisControls(),
        output_format="auto",
    )

    stream = await service.synthesize(request)

    assert adapter.requests == [request]
    assert stream.info.provider_id == "edge"
    assert [chunk async for chunk in stream.chunks] == [b"first-", b"second"]


@pytest.mark.asyncio
async def test_service_closes_registered_adapters():
    adapter = _RecordingAdapter()
    service = SpeechSynthesisService(
        provider_id="edge",
        registry=SpeechSynthesisRegistry({"edge": adapter}),
        max_text_chars=2000,
    )

    await service.aclose()

    assert adapter.closed is True


@pytest.mark.asyncio
async def test_service_rejects_unsupported_voice_mode_with_stable_error_code():
    service = SpeechSynthesisService(
        provider_id="edge",
        registry=SpeechSynthesisRegistry({"edge": _RecordingAdapter()}),
        max_text_chars=2000,
    )
    request = SynthesisRequest(
        text="hello",
        language=None,
        voice=VoiceSelection(mode="design", description="A calm teacher"),
        controls=SynthesisControls(),
        output_format="auto",
    )

    with pytest.raises(UnsupportedCapabilityError) as exc_info:
        await service.synthesize(request)

    assert exc_info.value.code == "unsupported_capability"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "controls",
    [
        SynthesisControls(instruction="Speak warmly"),
        SynthesisControls(speaking_rate=0.9),
        SynthesisControls(target_duration_ms=1200),
    ],
)
async def test_service_rejects_each_unsupported_control(controls):
    service = SpeechSynthesisService(
        provider_id="edge",
        registry=SpeechSynthesisRegistry({"edge": _RecordingAdapter()}),
        max_text_chars=2000,
    )
    request = SynthesisRequest(
        text="hello",
        language=None,
        voice=VoiceSelection(),
        controls=controls,
        output_format="auto",
    )

    with pytest.raises(UnsupportedCapabilityError) as exc_info:
        await service.synthesize(request)

    assert exc_info.value.code == "unsupported_capability"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("synthesis_request", "reference_audio"),
    [
        (
            SynthesisRequest(
                text="   ",
                language=None,
                voice=VoiceSelection(),
                controls=SynthesisControls(),
            ),
            None,
        ),
        (
            SynthesisRequest(
                text="a" * 2001,
                language=None,
                voice=VoiceSelection(),
                controls=SynthesisControls(),
            ),
            None,
        ),
        (
            SynthesisRequest(
                text="hello",
                language=None,
                voice=VoiceSelection(mode="preset", voice_id=" "),
                controls=SynthesisControls(),
            ),
            None,
        ),
        (
            SynthesisRequest(
                text="hello",
                language=None,
                voice=VoiceSelection(),
                controls=SynthesisControls(),
            ),
            ReferenceAudio(data=b"voice", media_type="audio/wav"),
        ),
    ],
)
async def test_service_rejects_invalid_request_semantics(
    synthesis_request, reference_audio
):
    service = SpeechSynthesisService(
        provider_id="edge",
        registry=SpeechSynthesisRegistry({"edge": _RecordingAdapter()}),
        max_text_chars=2000,
    )

    with pytest.raises(InvalidSynthesisRequestError) as exc_info:
        await service.synthesize(synthesis_request, reference_audio=reference_audio)

    assert exc_info.value.code == "invalid_request"


@pytest.mark.asyncio
async def test_service_rejects_an_explicit_unsupported_output_format():
    service = SpeechSynthesisService(
        provider_id="edge",
        registry=SpeechSynthesisRegistry({"edge": _RecordingAdapter()}),
        max_text_chars=2000,
    )
    request = SynthesisRequest(
        text="hello",
        language=None,
        voice=VoiceSelection(),
        controls=SynthesisControls(),
        output_format="wav",
    )

    with pytest.raises(UnsupportedCapabilityError) as exc_info:
        await service.synthesize(request)

    assert exc_info.value.code == "unsupported_capability"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("voice", "reference_audio"),
    [
        (VoiceSelection(mode="reference"), None),
        (VoiceSelection(mode="design", description=" "), None),
        (
            VoiceSelection(mode="reference"),
            ReferenceAudio(data=b"", media_type="audio/wav"),
        ),
    ],
)
async def test_service_rejects_incomplete_voice_selection(voice, reference_audio):
    service = SpeechSynthesisService(
        provider_id="edge",
        registry=SpeechSynthesisRegistry({"edge": _AllVoiceModesAdapter()}),
        max_text_chars=2000,
    )
    synthesis_request = SynthesisRequest(
        text="hello",
        language=None,
        voice=voice,
        controls=SynthesisControls(),
        output_format="auto",
    )

    with pytest.raises(InvalidSynthesisRequestError) as exc_info:
        await service.synthesize(synthesis_request, reference_audio=reference_audio)

    assert exc_info.value.code == "invalid_request"


@pytest.mark.asyncio
async def test_service_rejects_unknown_provider_without_fallback():
    service = SpeechSynthesisService(
        provider_id="auto",
        registry=SpeechSynthesisRegistry({"edge": _RecordingAdapter()}),
        max_text_chars=2000,
    )
    synthesis_request = SynthesisRequest(
        text="hello",
        language=None,
        voice=VoiceSelection(),
        controls=SynthesisControls(),
    )

    with pytest.raises(ProviderNotConfiguredError) as exc_info:
        await service.synthesize(synthesis_request)

    assert exc_info.value.code == "provider_not_configured"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "voice",
    [
        VoiceSelection(mode="default", voice_id="unexpected"),
        VoiceSelection(mode="default", description="unexpected"),
        VoiceSelection(mode="preset", voice_id="voice-1", description="unexpected"),
        VoiceSelection(mode="reference", voice_id="unexpected"),
        VoiceSelection(mode="design", voice_id="unexpected", description="calm"),
    ],
)
async def test_service_rejects_voice_fields_that_do_not_match_the_mode(voice):
    service = SpeechSynthesisService(
        provider_id="edge",
        registry=SpeechSynthesisRegistry({"edge": _AllVoiceModesAdapter()}),
        max_text_chars=2000,
    )
    synthesis_request = SynthesisRequest(
        text="hello",
        language=None,
        voice=voice,
        controls=SynthesisControls(),
    )
    reference_audio = (
        ReferenceAudio(data=b"voice", media_type="audio/wav")
        if voice.mode == "reference"
        else None
    )

    with pytest.raises(InvalidSynthesisRequestError):
        await service.synthesize(synthesis_request, reference_audio=reference_audio)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "controls",
    [
        SynthesisControls(speaking_rate=0),
        SynthesisControls(speaking_rate=-1),
        SynthesisControls(target_duration_ms=0),
        SynthesisControls(target_duration_ms=-1),
    ],
)
async def test_service_rejects_non_positive_control_values(controls):
    service = SpeechSynthesisService(
        provider_id="edge",
        registry=SpeechSynthesisRegistry({"edge": _AllVoiceModesAdapter()}),
        max_text_chars=2000,
    )
    synthesis_request = SynthesisRequest(
        text="hello",
        language=None,
        voice=VoiceSelection(),
        controls=controls,
    )

    with pytest.raises(InvalidSynthesisRequestError):
        await service.synthesize(synthesis_request)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("adapter", "voice"),
    [
        (
            EdgeSpeechSynthesisAdapter(default_voice_id="fr-FR-DeniseNeural"),
            VoiceSelection(),
        ),
        (
            DeepgramSpeechSynthesisAdapter(
                api_key="", default_voice_id="aura-asteria-en", timeout_seconds=1
            ),
            VoiceSelection(mode="preset", voice_id="aura-2-celia-es"),
        ),
    ],
)
async def test_service_checks_selected_voice_before_provider_dispatch(adapter, voice):
    service = SpeechSynthesisService(
        provider_id=adapter.provider_id,
        registry=SpeechSynthesisRegistry({adapter.provider_id: adapter}),
        max_text_chars=2000,
    )
    with pytest.raises(UnsupportedCapabilityError, match="selected voice"):
        await service.synthesize(
            SynthesisRequest("hello", "en-US", voice, SynthesisControls())
        )


@pytest.mark.asyncio
async def test_service_rejects_language_outside_adapter_allowlist():
    service = SpeechSynthesisService(
        provider_id="edge",
        registry=SpeechSynthesisRegistry({"edge": _EnglishOnlyAdapter()}),
        max_text_chars=2000,
    )
    synthesis_request = SynthesisRequest(
        text="你好",
        language="zh-CN",
        voice=VoiceSelection(),
        controls=SynthesisControls(),
    )

    with pytest.raises(UnsupportedCapabilityError):
        await service.synthesize(synthesis_request)


@pytest.mark.asyncio
async def test_service_accepts_a_regional_language_tag_for_a_base_language_range():
    adapter = _BaseLanguageAdapter()
    service = SpeechSynthesisService(
        provider_id="edge",
        registry=SpeechSynthesisRegistry({"edge": adapter}),
        max_text_chars=2000,
    )
    synthesis_request = SynthesisRequest(
        text="你好",
        language="zh-CN",
        voice=VoiceSelection(),
        controls=SynthesisControls(),
    )

    await service.synthesize(synthesis_request)

    assert adapter.requests == [synthesis_request]
