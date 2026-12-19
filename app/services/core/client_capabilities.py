"""Build a private, typed snapshot without probing providers or admitting work."""

import asyncio
import logging
from collections.abc import Callable
from threading import BoundedSemaphore
from typing import Literal

from pydantic import BaseModel

from app.config import settings
from app.models.core.client_capabilities_schemas import (
    ClientCapabilitiesResponse,
    ClientFeature,
    ClientFeatures,
    FeedbackFeature,
    OcrFeature,
    PodcastAlignmentFeature,
    PodcastRecentTranscriptionFeature,
    PodcastRssFeature,
    PodcastTranscriptionFeature,
    SpeechSynthesisFeature,
)
from app.services.assistant.configured import assistant_capability
from app.services.content.ocr.capabilities import content_ocr_available
from app.services.content.podcast.alignment_service import podcast_alignment_service
from app.services.content.podcast.transcription_capabilities import (
    transcription_capability,
)
from app.services.core import feature_access, feedback
from app.services.core.ai_consent import caption_recipient
from app.services.core.feature_access import FeatureName
from app.services.core.observability import log_event
from app.services.voice.realtime_caption.capabilities import caption_capability
from app.services.voice.realtime_caption.models import CaptionProfileResolver
from app.services.voice.shared.errors import VoiceError
from app.services.voice.speech_synthesis.service import SpeechSynthesisService

logger = logging.getLogger(__name__)
AccessScope = Literal["account", "verification_only", "local"]


def _flag(enabled: bool) -> ClientFeature | None:
    return ClientFeature(state="available") if enabled else None


def _feedback() -> FeedbackFeature | None:
    if not feedback.available():
        return None
    return FeedbackFeature(state="available")


def _ocr() -> OcrFeature | None:
    if not content_ocr_available():
        return None
    return OcrFeature(state="available", comic_item_jobs=True)


def _speech(service: SpeechSynthesisService) -> SpeechSynthesisFeature | None:
    providers = service.available_provider_ids
    if not providers:
        return None
    return SpeechSynthesisFeature(
        state="available",
        default_provider=service.provider_id
        if service.provider_id in providers
        else None,
        providers=list(providers),
    )


def _transcription(user_id: str) -> PodcastTranscriptionFeature | None:
    routes = transcription_capability(settings, user_id=user_id)
    if routes.mobile_input == routes.desktop_executor == "unavailable":
        return None
    return PodcastTranscriptionFeature(state="available", **routes.model_dump())


def _recent_transcription() -> PodcastRecentTranscriptionFeature | None:
    if not podcast_alignment_service.available():
        return None
    return PodcastRecentTranscriptionFeature(
        state="available",
        tempo_restoration=bool(podcast_alignment_service.tempo_tool()),
    )


def _alignment(
    user_id: str, captions: CaptionProfileResolver
) -> PodcastAlignmentFeature | None:
    if podcast_alignment_service.alignment_destination() is None:
        return None
    # Alignment needs a configured Live CC disclosure, not access to the caption
    # socket or a saved grant. Only the initiating action reads and binds consent.
    try:
        if caption_recipient(captions.resolve(user_id, "continuous")) is None:
            return None
    except VoiceError:
        return None
    return PodcastAlignmentFeature(state="available")


# Cancelling an asyncio waiter does not stop a running thread. Keep the limit
# inside the worker so stalled optional probes cannot occupy the login pool.
_profile_workers = BoundedSemaphore(2)


def _profile_snapshot(
    user_id: str, verification_only: bool, fixture: bool
) -> ClientCapabilitiesResponse | None:
    if not _profile_workers.acquire(blocking=False):
        return None
    try:
        from app.services.voice.realtime_caption.configured import (
            realtime_caption_profile_resolver,
        )
        from app.services.voice.speech_synthesis.configured import (
            speech_synthesis_service,
        )

        return client_capabilities(
            user_id,
            access="verification_only" if verification_only else "account",
            fixture=fixture,
            speech=speech_synthesis_service,
            captions=realtime_caption_profile_resolver,
        )
    finally:
        _profile_workers.release()


async def profile_capabilities(
    user_id: str, *, verification_only: bool, fixture: bool
) -> ClientCapabilitiesResponse | None:
    """Best-effort /me bootstrap. Optional discovery cannot fail profile admission."""
    try:
        return await asyncio.wait_for(
            asyncio.to_thread(_profile_snapshot, user_id, verification_only, fixture),
            # Local executable discovery can take tens of milliseconds on Windows.
            timeout=0.2,
        )
    except Exception as error:
        log_event(
            logger,
            "profile_capabilities_unavailable",
            level=logging.WARNING,
            fields={"error": type(error).__name__},
        )
        return None


def client_capabilities(
    user_id: str,
    *,
    access: AccessScope,
    fixture: bool,
    speech: SpeechSynthesisService,
    captions: CaptionProfileResolver,
) -> ClientCapabilitiesResponse:
    features = ClientFeatures()

    def offer(name: FeatureName, describe: Callable[[], BaseModel | None]) -> None:
        try:
            if feature_access.feature_allowed(user_id, name):
                setattr(features, name, describe())
        except Exception as error:
            # Isolate a broken optional provider; exception text may contain
            # private configuration. Authentication errors happen before this loop.
            log_event(
                logger,
                "client_capability_failed",
                level=logging.WARNING,
                fields={"feature": name, "error": type(error).__name__},
            )

    if access != "local":
        offer("feedback", _feedback)
    if access != "verification_only":
        features.beta_opt_in = _flag(settings.BETA_OPT_IN_AVAILABLE)
        features.podcast_rss = PodcastRssFeature(state="available", fetch_mode="server")
        offer(
            "podcast_audio_relay", lambda: _flag(settings.PODCAST_AUDIO_RELAY_ALLOWED)
        )
        offer("ocr", _ocr)
        offer("speech_synthesis", lambda: _speech(speech))
        offer("captions", lambda: caption_capability(user_id, captions, "continuous"))
        offer("dictation", lambda: caption_capability(user_id, captions, "dictation"))
        offer(
            "lookup_dictation",
            lambda: caption_capability(user_id, captions, "dictation", lookup=True),
        )
        offer("podcast_transcription", lambda: _transcription(user_id))
        offer("podcast_recent_transcription", _recent_transcription)
        offer("podcast_alignment", lambda: _alignment(user_id, captions))
        if access == "account":
            offer(
                "live_assistant", lambda: assistant_capability(user_id, fixture=fixture)
            )

    return ClientCapabilitiesResponse(
        schema_version=1,
        backend_version=settings.RELEASE_VERSION.strip() or None,
        features=features,
    )
