"""HTTPS policy for external podcast audio, separate from RSS and local media."""

from urllib.parse import urlsplit

from app.services.core.observability import ApplicationError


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
