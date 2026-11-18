"""HTTP schemas for the product speech-synthesis API."""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from app.services.voice.speech_synthesis.base import (
    SynthesisControls,
    SynthesisRequest,
    VoiceSelection,
)


SpeechSynthesisProviderId = Literal["edge", "deepgram", "kitten", "worker"]


class SpeechSynthesisProvidersResponse(BaseModel):
    """Safe configuration metadata, not an upstream health check."""

    default_provider: SpeechSynthesisProviderId | None
    providers: list[SpeechSynthesisProviderId]


class SpeechSynthesisVoice(BaseModel):
    model_config = ConfigDict(extra="forbid")

    mode: Literal["default", "preset", "design"] = "default"
    voice_id: str | None = None
    description: str | None = None


class SpeechSynthesisControls(BaseModel):
    model_config = ConfigDict(extra="forbid")

    instruction: str | None = None
    speaking_rate: float | None = Field(default=None, gt=0)
    target_duration_ms: int | None = Field(default=None, gt=0)


class SpeechSynthesisRequestBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    text: str
    provider: SpeechSynthesisProviderId | None = None
    language: str | None = None
    voice: SpeechSynthesisVoice = Field(default_factory=SpeechSynthesisVoice)
    controls: SpeechSynthesisControls = Field(default_factory=SpeechSynthesisControls)
    output_format: Literal["auto", "mp3", "wav", "pcm_s16le"] = "auto"

    def to_domain(self) -> SynthesisRequest:
        return SynthesisRequest(
            text=self.text,
            language=self.language,
            voice=VoiceSelection(
                mode=self.voice.mode,
                voice_id=self.voice.voice_id,
                description=self.voice.description,
            ),
            controls=SynthesisControls(
                instruction=self.controls.instruction,
                speaking_rate=self.controls.speaking_rate,
                target_duration_ms=self.controls.target_duration_ms,
            ),
            output_format=self.output_format,
        )
