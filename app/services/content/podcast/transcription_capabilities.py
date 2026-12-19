"""Operator-selected Podcast input routes, independent of spending admission."""

from app.config import Settings
from app.models.content.podcast_schemas import PodcastTranscriptionCapability
from app.services.usage.publisher_transcription import supports_publisher_transcription


def uses_remote_transcription_executor(config: Settings) -> bool:
    remote_url = (config.TRANSCRIPTION_REMOTE_URL or "").strip()
    provider = (config.TRANSCRIPTION_REMOTE_PROVIDER or "").strip().lower()
    return bool(remote_url) or provider not in {
        "",
        "disabled",
        "none",
        "sensevoice",
        "faster_whisper",
    }


def transcription_provider_is_disabled(config: Settings) -> bool:
    if (
        config.TRANSCRIPTION_REMOTE_PROVIDER or ""
    ).strip().lower() == "aliyun_official":
        return not (config.TRANSCRIPTION_REMOTE_API_KEY or "").strip()
    if uses_remote_transcription_executor(config):
        return False
    local_engine = (config.TRANSCRIPTION_LOCAL_ENGINE or "").strip().lower()
    return local_engine in {"", "disabled", "none"}


def transcription_capability(
    config: Settings, *, user_id: str
) -> PodcastTranscriptionCapability:
    if user_id.startswith("local:"):
        return PodcastTranscriptionCapability(
            mobile_input="unavailable", desktop_executor="desktop_local"
        )

    provider = (config.TRANSCRIPTION_REMOTE_PROVIDER or "").strip().lower()
    has_provider_key = bool((config.TRANSCRIPTION_REMOTE_API_KEY or "").strip())
    publisher_available = has_provider_key and supports_publisher_transcription(
        provider, config.TRANSCRIPTION_REMOTE_MODEL
    )
    upload_available = not transcription_provider_is_disabled(config) and (
        not uses_remote_transcription_executor(config)
        or bool((config.TRANSCRIPTION_STAGING_PUBLIC_BASE_URL or "").strip())
    )
    mobile_input = config.PODCAST_MOBILE_TRANSCRIPTION_INPUT
    desktop_executor = config.PODCAST_CONNECTED_DESKTOP_TRANSCRIPTION_EXECUTOR
    return PodcastTranscriptionCapability(
        mobile_input=(
            "publisher_url"
            if mobile_input == "publisher_url" and publisher_available
            else "mobile_upload"
            if mobile_input == "mobile_upload" and upload_available
            else "unavailable"
        ),
        desktop_executor=(
            "unavailable"
            if desktop_executor == "server" and not publisher_available
            else desktop_executor
        ),
    )
