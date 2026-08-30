"""Stable, provider-safe errors shared by realtime voice modules."""

from typing import Literal

VoiceErrorScope = Literal["session", "utterance"]

SAFE_ERROR_MESSAGES: dict[str, str] = {
    "unauthorized": "Authentication is required.",
    "origin_not_allowed": "This client origin is not allowed.",
    "protocol_version_unsupported": "This voice protocol version is not supported.",
    "profile_not_found": "The requested voice profile is not available.",
    "provider_disabled": "The requested voice provider is not enabled.",
    "invalid_state": "The requested operation is not valid in the current state.",
    "utterance_busy": "Another utterance is already active.",
    "text_chunk_too_large": "The text fragment is too large.",
    "utterance_too_large": "The utterance is too large for interactive synthesis.",
    "input_queue_full": "Text is arriving faster than it can be processed.",
    "client_too_slow": "The client cannot receive audio quickly enough.",
    "provider_rate_limited": "The speech provider is temporarily busy.",
    "provider_unavailable": "The speech provider is temporarily unavailable.",
    "provider_timeout": "The speech provider did not respond in time.",
    "provider_protocol_error": "The speech provider returned an invalid response.",
    "provider_auth_failed": "The speech provider could not be authorized.",
    "provider_output_invalid": "The speech provider returned invalid audio.",
    "audio_format_invalid": "The audio stream has an invalid format.",
    "session_limit_reached": "The voice input reached its session limit.",
    "internal_error": "The voice operation failed.",
}

RETRYABLE_CODES = {
    "client_too_slow",
    "provider_rate_limited",
    "provider_unavailable",
    "provider_timeout",
}


class VoiceError(RuntimeError):
    """An internal error with a stable, safe client representation."""

    def __init__(
        self,
        code: str,
        *,
        scope: VoiceErrorScope = "utterance",
        retryable: bool | None = None,
        internal_message: str | None = None,
    ) -> None:
        if code not in SAFE_ERROR_MESSAGES:
            code = "internal_error"
        self.code = code
        self.scope = scope
        self.retryable = code in RETRYABLE_CODES if retryable is None else retryable
        self.safe_message = SAFE_ERROR_MESSAGES[code]
        self.internal_message = internal_message
        super().__init__(internal_message or self.safe_message)

    def as_protocol_dict(self, *, utterance_id: str | None = None) -> dict[str, object]:
        payload: dict[str, object] = {
            "type": "error",
            "code": self.code,
            "message": self.safe_message,
            "scope": self.scope,
            "retryable": self.retryable,
        }
        if utterance_id is not None:
            payload["utterance_id"] = utterance_id
        return payload


class ProviderVoiceError(VoiceError):
    """Base class for sanitized failures raised by provider adapters."""


class ProviderRateLimitedError(ProviderVoiceError):
    def __init__(self, internal_message: str | None = None) -> None:
        super().__init__(
            "provider_rate_limited",
            retryable=True,
            internal_message=internal_message,
        )


class ProviderUnavailableError(ProviderVoiceError):
    def __init__(self, internal_message: str | None = None) -> None:
        super().__init__(
            "provider_unavailable",
            retryable=True,
            internal_message=internal_message,
        )


class ProviderTimeoutError(ProviderVoiceError):
    def __init__(self, internal_message: str | None = None) -> None:
        super().__init__(
            "provider_timeout",
            retryable=True,
            internal_message=internal_message,
        )


class ProviderProtocolError(ProviderVoiceError):
    def __init__(self, internal_message: str | None = None) -> None:
        super().__init__("provider_protocol_error", internal_message=internal_message)


class ProviderAuthError(ProviderVoiceError):
    def __init__(self, internal_message: str | None = None) -> None:
        super().__init__(
            "provider_auth_failed",
            retryable=False,
            internal_message=internal_message,
        )


class ProviderOutputError(ProviderVoiceError):
    def __init__(self, internal_message: str | None = None) -> None:
        super().__init__("provider_output_invalid", internal_message=internal_message)
