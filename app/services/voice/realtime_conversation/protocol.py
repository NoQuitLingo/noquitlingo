"""NoQuitLingo Realtime Conversation Protocol V1 control messages."""

import json
import re
from dataclasses import dataclass
from typing import TypeAlias

from app.services.voice.shared.audio import AudioFormat
from app.services.voice.shared.errors import VoiceError

PROTOCOL_VERSION = 1
PROFILE_ID_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$")
OPAQUE_ID_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$")


@dataclass(frozen=True)
class SessionStartMessage:
    protocol_version: int
    profile_id: str | None
    system_instruction: str | None


@dataclass(frozen=True)
class InputEndMessage:
    turn_id: str


@dataclass(frozen=True)
class ResponseInterruptMessage:
    response_id: str
    played_output_ms: int | None


@dataclass(frozen=True)
class SessionCloseMessage:
    pass


ConversationClientMessage: TypeAlias = (
    SessionStartMessage
    | InputEndMessage
    | ResponseInterruptMessage
    | SessionCloseMessage
)


class ConversationProtocolViolation(VoiceError):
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
    max_system_instruction_bytes: int,
) -> ConversationClientMessage:
    if len(raw.encode("utf-8")) > max_control_frame_bytes:
        raise ConversationProtocolViolation(
            internal_message="Conversation control frame exceeded its limit"
        )

    try:
        payload = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise ConversationProtocolViolation(
            internal_message="Conversation control frame was not valid JSON"
        ) from exc
    if not isinstance(payload, dict):
        raise ConversationProtocolViolation(
            internal_message="Conversation control frame must be an object"
        )

    message_type = payload.get("type")
    if not isinstance(message_type, str):
        raise ConversationProtocolViolation(
            internal_message="Conversation control frame type is required"
        )

    if message_type == "session.start":
        _reject_extra_fields(
            payload,
            {"type", "protocol_version", "profile_id", "system_instruction"},
        )
        version = payload.get("protocol_version")
        if isinstance(version, bool) or not isinstance(version, int):
            raise ConversationProtocolViolation(
                internal_message="Conversation protocol version must be an integer"
            )
        if version != PROTOCOL_VERSION:
            raise ConversationProtocolViolation(
                "protocol_version_unsupported",
                internal_message=f"Unsupported conversation protocol version: {version}",
            )

        profile_id = payload.get("profile_id")
        if profile_id is not None and (
            not isinstance(profile_id, str)
            or not PROFILE_ID_PATTERN.fullmatch(profile_id)
        ):
            raise ConversationProtocolViolation(
                internal_message="Conversation profile ID is invalid"
            )

        instruction = payload.get("system_instruction")
        if instruction is not None:
            if not isinstance(instruction, str) or not instruction.strip():
                raise ConversationProtocolViolation(
                    internal_message="System instruction must be non-empty text"
                )
            if len(instruction.encode("utf-8")) > max_system_instruction_bytes:
                raise ConversationProtocolViolation(
                    internal_message="System instruction exceeded its limit"
                )
            instruction = instruction.strip()
        return SessionStartMessage(version, profile_id, instruction)

    if message_type == "input.end":
        _reject_extra_fields(payload, {"type", "turn_id"})
        return InputEndMessage(_parse_opaque_id(payload, "turn_id"))

    if message_type == "response.interrupt":
        _reject_extra_fields(payload, {"type", "response_id", "played_output_ms"})
        response_id = _parse_opaque_id(payload, "response_id")
        played_output_ms = payload.get("played_output_ms")
        if played_output_ms is not None and (
            isinstance(played_output_ms, bool)
            or not isinstance(played_output_ms, int)
            or played_output_ms < 0
            or played_output_ms > 24 * 60 * 60 * 1000
        ):
            raise ConversationProtocolViolation(
                internal_message="Played output position is invalid"
            )
        return ResponseInterruptMessage(response_id, played_output_ms)

    if message_type == "session.close":
        _reject_extra_fields(payload, {"type"})
        return SessionCloseMessage()

    raise ConversationProtocolViolation(
        internal_message=f"Unknown conversation control type: {message_type}"
    )


def session_ready_message(
    *,
    session_id: str,
    profile_id: str,
    input_audio: AudioFormat,
    output_audio: AudioFormat,
) -> dict[str, object]:
    return {
        "type": "session.ready",
        "protocol_version": PROTOCOL_VERSION,
        "session_id": session_id,
        "profile_id": profile_id,
        "input_audio": input_audio.as_protocol_dict(),
        "output_audio": output_audio.as_protocol_dict(),
    }


def input_ready_message(turn_id: str) -> dict[str, object]:
    return {"type": "input.ready", "turn_id": turn_id}


def response_started_message(response_id: str, turn_id: str) -> dict[str, object]:
    return {
        "type": "response.started",
        "response_id": response_id,
        "turn_id": turn_id,
    }


def transcript_delta_message(
    *,
    transcript_id: str,
    turn_id: str,
    response_id: str | None,
    role: str,
    text: str,
) -> dict[str, object]:
    payload: dict[str, object] = {
        "type": "transcript.delta",
        "transcript_id": transcript_id,
        "turn_id": turn_id,
        "role": role,
        "text": text,
    }
    if response_id is not None:
        payload["response_id"] = response_id
    return payload


def transcript_done_message(
    *,
    transcript_id: str,
    turn_id: str,
    response_id: str | None,
    role: str,
    text: str,
    status: str,
) -> dict[str, object]:
    payload: dict[str, object] = {
        "type": "transcript.done",
        "transcript_id": transcript_id,
        "turn_id": turn_id,
        "role": role,
        "text": text,
        "status": status,
    }
    if response_id is not None:
        payload["response_id"] = response_id
    return payload


def response_done_message(
    *, response_id: str, turn_id: str, status: str
) -> dict[str, object]:
    return {
        "type": "response.done",
        "response_id": response_id,
        "turn_id": turn_id,
        "status": status,
    }


def session_closed_message(session_id: str) -> dict[str, object]:
    return {"type": "session.closed", "session_id": session_id}


def _reject_extra_fields(payload: dict[str, object], allowed: set[str]) -> None:
    if set(payload) - allowed:
        raise ConversationProtocolViolation(
            internal_message="Conversation control frame contains unknown fields"
        )


def _parse_opaque_id(payload: dict[str, object], field: str) -> str:
    value = payload.get(field)
    if not isinstance(value, str) or not OPAQUE_ID_PATTERN.fullmatch(value):
        raise ConversationProtocolViolation(
            internal_message=f"Conversation {field} is invalid"
        )
    return value
