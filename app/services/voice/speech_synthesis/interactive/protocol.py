"""NoQuitLingo Interactive Speech Synthesis Protocol V1 control messages."""

import json
import re
import uuid
from dataclasses import dataclass
from typing import Literal, TypeAlias

from app.services.voice.shared.audio import AudioFormat
from app.services.voice.shared.errors import VoiceError

PROTOCOL_VERSION = 1
PROFILE_ID_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$")
LOCALE_PATTERN = re.compile(r"^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$")


@dataclass(frozen=True)
class SessionStartMessage:
    protocol_version: int
    profile_id: str | None


@dataclass(frozen=True)
class UtteranceStartMessage:
    utterance_id: str
    locale: str | None


@dataclass(frozen=True)
class TextAppendMessage:
    utterance_id: str
    text: str


@dataclass(frozen=True)
class TextEndMessage:
    utterance_id: str


@dataclass(frozen=True)
class UtteranceInterruptMessage:
    utterance_id: str
    reason: str | None


@dataclass(frozen=True)
class SessionCloseMessage:
    pass


InteractiveTTSClientMessage: TypeAlias = (
    SessionStartMessage
    | UtteranceStartMessage
    | TextAppendMessage
    | TextEndMessage
    | UtteranceInterruptMessage
    | SessionCloseMessage
)


class ProtocolViolation(VoiceError):
    def __init__(
        self,
        code: str = "invalid_state",
        *,
        scope: Literal["session", "utterance"] = "session",
        utterance_id: str | None = None,
        internal_message: str | None = None,
    ) -> None:
        super().__init__(
            code,
            scope=scope,
            retryable=False,
            internal_message=internal_message,
        )
        self.utterance_id = utterance_id


def parse_client_message(
    raw: str,
    *,
    max_control_frame_bytes: int,
    max_text_chunk_bytes: int,
) -> InteractiveTTSClientMessage:
    if len(raw.encode("utf-8")) > max_control_frame_bytes:
        raise ProtocolViolation(internal_message="Control frame exceeded its limit")

    try:
        payload = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise ProtocolViolation(
            internal_message="Control frame was not valid JSON"
        ) from exc
    if not isinstance(payload, dict):
        raise ProtocolViolation(internal_message="Control frame must be an object")

    message_type = payload.get("type")
    if not isinstance(message_type, str):
        raise ProtocolViolation(internal_message="Control frame type is required")

    if message_type == "session.start":
        _reject_extra_fields(payload, {"type", "protocol_version", "profile_id"})
        version = payload.get("protocol_version")
        if isinstance(version, bool) or not isinstance(version, int):
            raise ProtocolViolation(
                internal_message="Protocol version must be an integer"
            )
        if version != PROTOCOL_VERSION:
            raise ProtocolViolation(
                "protocol_version_unsupported",
                internal_message=f"Unsupported protocol version: {version}",
            )
        profile_id = payload.get("profile_id")
        if profile_id is not None:
            if not isinstance(profile_id, str) or not PROFILE_ID_PATTERN.fullmatch(
                profile_id
            ):
                raise ProtocolViolation(internal_message="Profile ID is invalid")
        return SessionStartMessage(version, profile_id)

    if message_type == "utterance.start":
        _reject_extra_fields(payload, {"type", "utterance_id", "locale"})
        utterance_id = _parse_utterance_id(payload)
        locale = payload.get("locale")
        if locale is not None:
            if not isinstance(locale, str) or not LOCALE_PATTERN.fullmatch(locale):
                raise ProtocolViolation(
                    scope="utterance",
                    utterance_id=utterance_id,
                    internal_message="Locale is invalid",
                )
        return UtteranceStartMessage(utterance_id, locale)

    if message_type == "text.append":
        _reject_extra_fields(payload, {"type", "utterance_id", "text"})
        utterance_id = _parse_utterance_id(payload)
        text = payload.get("text")
        if not isinstance(text, str) or not text.strip():
            raise ProtocolViolation(
                scope="utterance",
                utterance_id=utterance_id,
                internal_message="Text fragment cannot be empty",
            )
        if len(text.encode("utf-8")) > max_text_chunk_bytes:
            raise ProtocolViolation(
                "text_chunk_too_large",
                scope="utterance",
                utterance_id=utterance_id,
            )
        return TextAppendMessage(utterance_id, text)

    if message_type == "text.end":
        _reject_extra_fields(payload, {"type", "utterance_id"})
        return TextEndMessage(_parse_utterance_id(payload))

    if message_type == "utterance.interrupt":
        _reject_extra_fields(payload, {"type", "utterance_id", "reason"})
        utterance_id = _parse_utterance_id(payload)
        reason = payload.get("reason")
        if reason is not None:
            if not isinstance(reason, str) or len(reason.encode("utf-8")) > 256:
                raise ProtocolViolation(
                    scope="utterance",
                    utterance_id=utterance_id,
                    internal_message="Interrupt reason is invalid",
                )
            reason = reason.strip() or None
        return UtteranceInterruptMessage(utterance_id, reason)

    if message_type == "session.close":
        _reject_extra_fields(payload, {"type"})
        return SessionCloseMessage()

    raise ProtocolViolation(internal_message=f"Unknown control type: {message_type}")


def _reject_extra_fields(payload: dict[str, object], allowed: set[str]) -> None:
    if set(payload) - allowed:
        raise ProtocolViolation(
            internal_message="Control frame contains unknown fields"
        )


def _parse_utterance_id(payload: dict[str, object]) -> str:
    value = payload.get("utterance_id")
    if not isinstance(value, str) or len(value) > 64:
        raise ProtocolViolation(internal_message="Utterance ID is required")
    try:
        parsed = uuid.UUID(value)
    except (ValueError, AttributeError) as exc:
        raise ProtocolViolation(internal_message="Utterance ID must be a UUID") from exc
    if str(parsed) != value.lower():
        raise ProtocolViolation(internal_message="Utterance ID must use canonical form")
    return value


def session_ready_message(
    *,
    session_id: str,
    profile_id: str,
    audio: AudioFormat,
) -> dict[str, object]:
    return {
        "type": "session.ready",
        "session_id": session_id,
        "profile_id": profile_id,
        "audio": audio.as_protocol_dict(),
    }


def utterance_started_message(utterance_id: str) -> dict[str, object]:
    return {"type": "utterance.started", "utterance_id": utterance_id}


def utterance_done_message(
    utterance_id: str,
    status: Literal["completed", "interrupted", "failed"],
) -> dict[str, object]:
    return {
        "type": "utterance.done",
        "utterance_id": utterance_id,
        "status": status,
    }


def session_closed_message(session_id: str) -> dict[str, object]:
    return {"type": "session.closed", "session_id": session_id}
