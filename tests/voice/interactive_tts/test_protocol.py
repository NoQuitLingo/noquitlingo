import json
import uuid

import pytest

from app.services.voice.speech_synthesis.interactive.protocol import (
    PROTOCOL_VERSION,
    ProtocolViolation,
    SessionStartMessage,
    TextAppendMessage,
    UtteranceStartMessage,
    parse_client_message,
)

LIMITS = {
    "max_control_frame_bytes": 32 * 1024,
    "max_text_chunk_bytes": 16,
}


def parse(payload: dict):
    return parse_client_message(json.dumps(payload), **LIMITS)


def test_parses_provider_neutral_v1_messages():
    utterance_id = str(uuid.uuid4())

    assert parse(
        {
            "type": "session.start",
            "protocol_version": PROTOCOL_VERSION,
            "profile_id": "english-interactive-default",
        }
    ) == SessionStartMessage(
        protocol_version=1,
        profile_id="english-interactive-default",
    )
    assert parse(
        {
            "type": "utterance.start",
            "utterance_id": utterance_id,
            "locale": "en-US",
        }
    ) == UtteranceStartMessage(utterance_id=utterance_id, locale="en-US")
    assert parse(
        {
            "type": "text.append",
            "utterance_id": utterance_id,
            "text": "hello",
        }
    ) == TextAppendMessage(utterance_id=utterance_id, text="hello")


@pytest.mark.parametrize(
    ("payload", "code"),
    [
        (
            {"type": "session.start", "protocol_version": 2},
            "protocol_version_unsupported",
        ),
        ({"type": "session.start", "protocol_version": True}, "invalid_state"),
        (
            {
                "type": "session.start",
                "protocol_version": 1,
                "provider_id": "deepgram",
            },
            "invalid_state",
        ),
        (
            {
                "type": "text.append",
                "utterance_id": str(uuid.uuid4()),
                "text": "x" * 17,
            },
            "text_chunk_too_large",
        ),
        (
            {
                "type": "text.append",
                "utterance_id": str(uuid.uuid4()),
                "text": "   ",
            },
            "invalid_state",
        ),
    ],
)
def test_rejects_unsupported_or_provider_shaped_messages(payload, code):
    with pytest.raises(ProtocolViolation) as exc_info:
        parse(payload)

    assert exc_info.value.code == code


def test_rejects_oversized_control_frame_before_json_dispatch():
    with pytest.raises(ProtocolViolation):
        parse_client_message(
            json.dumps({"type": "session.close", "padding": "x" * 100}),
            max_control_frame_bytes=32,
            max_text_chunk_bytes=16,
        )
