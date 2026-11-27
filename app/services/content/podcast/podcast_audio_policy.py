"""Podcast audio relay and HTTPS policy, separate from RSS and local media."""

from urllib.parse import urlsplit

from app.config import settings
from app.services.core.observability import ApplicationError


def require_podcast_audio_relay_allowed() -> None:
    if not settings.PODCAST_AUDIO_RELAY_ALLOWED:
        raise ApplicationError(
            code="podcast.audio.relay.disabled",
            status_code=403,
            safe_message="Podcast audio relay is disabled on this server.",
            expected=True,
            headers={
                "X-Podcast-Error-Code": "relay_disabled",
                "Access-Control-Expose-Headers": "X-Podcast-Error-Code",
                "Cache-Control": "private, no-store",
            },
        )


class InsecurePodcastAudioError(ApplicationError):
    def __init__(self, *, status_code: int = 422) -> None:
        super().__init__(
            code="podcast.audio.insecure",
            status_code=status_code,
            safe_message="Unencrypted podcast audio is not supported.",
            retryable=False,
            headers={
                "X-Podcast-Error-Code": "insecure_audio_source",
                "Access-Control-Expose-Headers": "X-Podcast-Error-Code",
            },
        )


def assert_secure_podcast_audio_url(audio_url: str) -> None:
    if urlsplit(audio_url).scheme.lower() == "http":
        raise InsecurePodcastAudioError()
