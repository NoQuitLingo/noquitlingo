import json

import pytest

from app.services.voice.realtime_conversation.protocol import (
    ConversationProtocolViolation,
    InputEndMessage,
    ResponseInterruptMessage,
    SessionStartMessage,
    parse_client_message,
)


def parse(payload: dict):
    return parse_client_message(
        json.dumps(payload),
        max_control_frame_bytes=1024,
        max_system_instruction_bytes=128,
    )


def test_protocol_uses_product_commands_and_explicit_ids():
    start = parse(
        {
            "type": "session.start",
            "protocol_version": 1,
            "profile_id": "gemini-conversation-default",
            "system_instruction": "Be a concise tutor.",
        }
    )
    assert start == SessionStartMessage(
        protocol_version=1,
        profile_id="gemini-conversation-default",
        system_instruction="Be a concise tutor.",
    )
    assert parse({"type": "input.end", "turn_id": "conv_t_1"}) == InputEndMessage(
        "conv_t_1"
    )
    assert parse(
        {
            "type": "response.interrupt",
            "response_id": "conv_r_1",
            "played_output_ms": 240,
        }
    ) == ResponseInterruptMessage("conv_r_1", 240)


@pytest.mark.parametrize(
    "payload",
    [
        {"type": "session.start", "protocol_version": 2},
        {
            "type": "session.start",
            "protocol_version": 1,
            "api_key": "must-not-cross-the-seam",
        },
        {
            "type": "session.start",
            "protocol_version": 1,
            "provider_id": "arbitrary-provider",
        },
        {"type": "input.end", "turn_id": "bad id"},
        {
            "type": "response.interrupt",
            "response_id": "conv_r_1",
            "played_output_ms": -1,
        },
    ],
)
def test_protocol_rejects_versions_provider_options_and_invalid_ids(payload):
    with pytest.raises(ConversationProtocolViolation):
        parse(payload)
