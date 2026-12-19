"""Account-level restrictions shared by discovery and action admission."""

from typing import Literal

from app.services.core.observability import ApplicationError

# Only action-backed features. Beta visibility and the fixed RSS transport are
# client configuration, not permissions to perform a server operation.
FeatureName = Literal[
    "podcast_audio_relay",
    "feedback",
    "ocr",
    "speech_synthesis",
    "captions",
    "dictation",
    "lookup_dictation",
    "podcast_transcription",
    "podcast_recent_transcription",
    "podcast_alignment",
    "live_assistant",
]


def feature_allowed(user_id: str, feature: FeatureName) -> bool:
    """Use a server-authenticated subject, never a client-supplied role or plan.

    An allowance can only narrow the operator's offer. It does not establish
    learning access, provider readiness, consent, item access or spending rights.
    """
    if not user_id:
        return False
    if user_id.startswith("local:") and feature in ("feedback", "live_assistant"):
        return False
    return True


def require_feature(user_id: str, feature: FeatureName) -> None:
    if not feature_allowed(user_id, feature):
        raise ApplicationError(
            code="feature.unavailable",
            status_code=403,
            safe_message="This feature is not available for this account.",
            expected=True,
        )
