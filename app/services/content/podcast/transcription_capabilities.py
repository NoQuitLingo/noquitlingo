"""Operator-selected Podcast input routes, independent of spending admission."""

from ipaddress import ip_address
from urllib.parse import urlsplit

from app.config import Settings
from app.models.content.podcast_schemas import PodcastTranscriptionCapability
from app.services.asr import AsrRoute, resolve_asr_route
from app.services.content.podcast.url_policy import validate_podcast_url


def _loopback(host: str | None) -> bool:
    try:
        return ip_address(host or "").is_loopback
    except ValueError:
        return (host or "").rstrip(".") == "localhost"


def staging_base_url(config: Settings, route: AsrRoute) -> str | None:
    """Check reachability constraints without a DNS lookup or remote probe."""
    if route.provider == "local":
        # Local inference reads the owned file, never an HTTP URL.
        return "http://127.0.0.1:8000"
    base = config.TRANSCRIPTION_STAGING_PUBLIC_BASE_URL.strip().rstrip("/")
    if not base or any(c.isspace() or c in "?#\\" for c in base):
        return None
    try:
        validate_podcast_url(base, allow_private=route.provider == "worker")
        url = urlsplit(base)
        if route.provider == "aliyun" and url.scheme != "https":
            return None
        if _loopback(url.hostname) and not _loopback(urlsplit(route.endpoint).hostname):
            return None
    except ValueError:
        return None
    return base


def capability_for_route(
    config: Settings, route: AsrRoute | None, *, user_id: str
) -> PodcastTranscriptionCapability:
    if user_id.startswith("local:"):
        return PodcastTranscriptionCapability(
            mobile_input="unavailable", desktop_executor="desktop_local"
        )

    publisher_available = route is not None and route.supports_publisher_url
    mobile_input = config.PODCAST_MOBILE_TRANSCRIPTION_INPUT
    desktop_executor = config.PODCAST_CONNECTED_DESKTOP_TRANSCRIPTION_EXECUTOR
    return PodcastTranscriptionCapability(
        mobile_input=(
            "publisher_url"
            if mobile_input == "publisher_url" and publisher_available
            else "mobile_upload"
            if mobile_input == "mobile_upload"
            and route
            and staging_base_url(config, route)
            else "unavailable"
        ),
        desktop_executor=(
            "unavailable"
            if desktop_executor == "server" and not publisher_available
            else desktop_executor
        ),
    )


def transcription_capability(
    config: Settings, *, user_id: str
) -> PodcastTranscriptionCapability:
    route = resolve_asr_route(config, "podcast_transcription")
    return capability_for_route(config, route, user_id=user_id)
