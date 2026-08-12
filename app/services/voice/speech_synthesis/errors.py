"""Normalized errors exposed by the speech-synthesis capability."""


class SpeechSynthesisError(RuntimeError):
    code = "synthesis_failed"

    def __init__(
        self,
        message: str,
        *,
        retry_after_seconds: int | None = None,
    ) -> None:
        super().__init__(message)
        self.message = message
        self.retry_after_seconds = retry_after_seconds


class InvalidSynthesisRequestError(SpeechSynthesisError):
    code = "invalid_request"


class UnsupportedCapabilityError(SpeechSynthesisError):
    code = "unsupported_capability"


class ProviderNotConfiguredError(SpeechSynthesisError):
    code = "provider_not_configured"


class SynthesisDisabledError(SpeechSynthesisError):
    code = "synthesis_disabled"


class ProviderUnavailableError(SpeechSynthesisError):
    code = "provider_unavailable"


class ProviderTimeoutError(SpeechSynthesisError):
    code = "provider_timeout"


class ProtocolMismatchError(SpeechSynthesisError):
    code = "protocol_mismatch"


class CapacityExhaustedError(SpeechSynthesisError):
    code = "capacity_exhausted"
