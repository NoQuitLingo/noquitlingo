"""NoQuitLingo Realtime Caption Protocol V1 control messages."""

import json
from dataclasses import dataclass
from typing import TypeAlias

from app.services.voice.shared.audio import AudioFormat
from app.services.voice.shared.errors import VoiceError

from .models import CaptionMode

PROTOCOL_VERSION = 1


@dataclass(frozen=True)
class SessionStartMessage:
    protocol_version: int
    mode: CaptionMode
    language: str


@dataclass(frozen=True)
class InputEndMessage:
    pass


@dataclass(frozen=True)
class SessionCloseMessage:
    pass


CaptionClientMessage: TypeAlias = (
    SessionStartMessage | InputEndMessage | SessionCloseMessage
)


class CaptionProtocolViolation(VoiceError):
    def __init__(self, code: str = "invalid_state", *, internal_message: str) -> None:
        super().__init__(
            code,
            scope="session",
            retryable=False,
            internal_message=internal_message,
        )


def parse_client_message(
    raw: str,
    *,
    max_control_frame_bytes: int,
) -> CaptionClientMessage:
    if len(raw.encode("utf-8")) > max_control_frame_bytes:
        raise CaptionProtocolViolation(
            internal_message="Caption control frame exceeded its limit"
        )
    try:
        payload = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise CaptionProtocolViolation(
            internal_message="Caption control frame was not valid JSON"
        ) from exc
    if not isinstance(payload, dict):
        raise CaptionProtocolViolation(
            internal_message="Caption control frame must be an object"
        )

    message_type = payload.get("type")
    if not isinstance(message_type, str):
        raise CaptionProtocolViolation(
            internal_message="Caption control frame type is required"
        )

    if message_type == "session.start":
        _reject_extra_fields(payload, {"type", "protocol_version", "mode", "language"})
        version = payload.get("protocol_version")
        if isinstance(version, bool) or not isinstance(version, int):
            raise CaptionProtocolViolation(
                internal_message="Caption protocol version must be an integer"
            )
        if version != PROTOCOL_VERSION:
            raise CaptionProtocolViolation(
                "protocol_version_unsupported",
                internal_message=f"Unsupported caption protocol version: {version}",
            )
        mode = payload.get("mode", "dictation")
        if mode not in {"dictation", "continuous"}:
            raise CaptionProtocolViolation(
                internal_message="Caption mode must be dictation or continuous"
            )
        language = payload.get("language", "auto")
        if language != "auto":
            raise CaptionProtocolViolation(
                internal_message="Caption V1 currently supports automatic language only"
            )
        return SessionStartMessage(
            protocol_version=version,
            mode=mode,
            language=language,
        )

    if message_type == "input.end":
        _reject_extra_fields(payload, {"type"})
        return InputEndMessage()

    if message_type == "session.close":
        _reject_extra_fields(payload, {"type"})
        return SessionCloseMessage()

    raise CaptionProtocolViolation(
        internal_message=f"Unknown caption control type: {message_type}"
    )


def session_ready_message(
    *,
    session_id: str,
    mode: CaptionMode,
    input_audio: AudioFormat,
    max_seconds: int,
) -> dict[str, object]:
    return {
        "type": "session.ready",
        "protocol_version": PROTOCOL_VERSION,
        "session_id": session_id,
        "mode": mode,
        "input_audio": input_audio.as_protocol_dict(),
        "limits": {"max_seconds": max_seconds},
    }


def transcript_partial_message(
    *, segment_id: int, revision: int, text: str
) -> dict[str, object]:
    return {
        "type": "transcript.partial",
        "segment_id": segment_id,
        "revision": revision,
        "text": text,
    }


def transcript_final_message(*, segment_id: int, text: str) -> dict[str, object]:
    return {
        "type": "transcript.final",
        "segment_id": segment_id,
        "text": text,
    }


def input_ended_message(reason: str) -> dict[str, object]:
    return {"type": "input.ended", "reason": reason}


def session_completed_message(*, text: str, reason: str) -> dict[str, object]:
    return {"type": "session.completed", "text": text, "reason": reason}


def session_closed_message(session_id: str) -> dict[str, object]:
    return {"type": "session.closed", "session_id": session_id}


def _reject_extra_fields(payload: dict[str, object], allowed: set[str]) -> None:
    if set(payload) - allowed:
        raise CaptionProtocolViolation(
            internal_message="Caption control frame contains unknown fields"
        )
