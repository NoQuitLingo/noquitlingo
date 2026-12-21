"""Public, account-scoped feature offers. No provider configuration belongs here."""

from typing import Literal

from pydantic import BaseModel, ConfigDict

from app.models.assistant import LiveAssistantCapability
from app.models.content.content_schemas import ContentOcrCapability
from app.models.content.podcast_alignment_schemas import (
    PodcastAlignmentCapability,
    PodcastRecentTranscriptionCapability,
)
from app.models.content.podcast_schemas import PodcastTranscriptionCapability
from app.models.core.feedback_schemas import FeedbackCapability
from app.models.voice.realtime_caption_schemas import RealtimeCaptionCapabilitySchema
from app.models.voice.speech_synthesis_schemas import SpeechSynthesisProvidersResponse


class ClientFeature(BaseModel):
    state: Literal["available", "locked"]


class PodcastRssFeature(ClientFeature):
    fetch_mode: Literal["server"]


class FeedbackFeature(ClientFeature, FeedbackCapability):
    pass


class OcrFeature(ClientFeature, ContentOcrCapability):
    pass


class SpeechSynthesisFeature(ClientFeature, SpeechSynthesisProvidersResponse):
    pass


class CaptionFeature(ClientFeature, RealtimeCaptionCapabilitySchema):
    pass


class PodcastTranscriptionFeature(ClientFeature, PodcastTranscriptionCapability):
    pass


class PodcastRecentTranscriptionFeature(
    ClientFeature, PodcastRecentTranscriptionCapability
):
    pass


class PodcastAlignmentFeature(ClientFeature, PodcastAlignmentCapability):
    pass


class ClientFeatures(BaseModel):
    model_config = ConfigDict(validate_assignment=True)

    beta_opt_in: ClientFeature | None = None
    podcast_audio_relay: ClientFeature | None = None
    podcast_rss: PodcastRssFeature | None = None
    feedback: FeedbackFeature | None = None
    ocr: OcrFeature | None = None
    speech_synthesis: SpeechSynthesisFeature | None = None
    captions: CaptionFeature | None = None
    dictation: CaptionFeature | None = None
    lookup_dictation: CaptionFeature | None = None
    podcast_transcription: PodcastTranscriptionFeature | None = None
    podcast_recent_transcription: PodcastRecentTranscriptionFeature | None = None
    podcast_alignment: PodcastAlignmentFeature | None = None
    live_assistant: LiveAssistantCapability | None = None


class MinimumClientVersions(BaseModel):
    desktop: str | None = None
    android: str | None = None
    ios: str | None = None


class ClientCapabilitiesResponse(BaseModel):
    schema_version: Literal[1]
    backend_version: str | None
    minimum_client_versions: MinimumClientVersions | None = None
    features: ClientFeatures
