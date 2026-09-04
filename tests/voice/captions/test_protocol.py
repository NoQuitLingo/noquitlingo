import json

import pytest

from app.services.voice.realtime_caption.protocol import (
    CaptionProtocolViolation,
    InputEndMessage,
    SessionStartMessage,
    parse_client_message,
    transcript_partial_message,
)


def parse(payload: dict):
    return parse_client_message(
        json.dumps(payload),
        max_control_frame_bytes=1024,
    )


def test_protocol_exposes_product_modes_and_replacement_partials():
    assert parse(
        {
            "type": "session.start",
            "protocol_version": 1,
            "mode": "dictation",
            "language": "auto",
        }
    ) == SessionStartMessage(1, "dictation", "auto")
    assert parse({"type": "input.end"}) == InputEndMessage()
    assert transcript_partial_message(
        segment_id=1,
        revision=3,
        text="What does this",
    ) == {
        "type": "transcript.partial",
        "segment_id": 1,
        "revision": 3,
        "text": "What does this",
    }


@pytest.mark.parametrize(
    "payload",
    [
        {"type": "session.start", "protocol_version": 2},
        {
            "type": "session.start",
            "protocol_version": 1,
            "provider": "fun_asr",
        },
        {
            "type": "session.start",
            "protocol_version": 1,
            "model": "provider-model",
        },
        {
            "type": "session.start",
            "protocol_version": 1,
            "upstream_url": "wss://provider.example/ws",
        },
        {
            "type": "session.start",
            "protocol_version": 1,
            "language": "en-US",
        },
        {"type": "input.end", "final": True},
    ],
)
def test_protocol_rejects_provider_options_and_unknown_fields(payload):
    with pytest.raises(CaptionProtocolViolation):
        parse(payload)
