import time

import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.services.core.auth import create_access_token
from tests.verification.utils import (
    REFERENCE_AUDIO_PATH,
    chunk_pcm_audio,
    load_wav_as_pcm,
)

pytestmark = [pytest.mark.manual, pytest.mark.external]


@pytest.mark.asyncio
async def test_realtime_conversation_flow():
    """Exercise the canonical backend-proxied conversation route."""

    client = TestClient(app)
    response = client.post(
        "/api/voice/token",
        json={
            "topic": "Verification",
            "mission_context": "Testing connection",
            "tense": "Present",
        },
    )
    assert response.status_code == 200
    assert response.json()["url"] == "/api/voice/conversation/ws"

    token, _ = create_access_token({"sub": "1", "email": "test@example.com"})
    with client.websocket_connect(
        f"/api/voice/conversation/ws?token={token}"
    ) as websocket:
        websocket.send_json(
            {
                "type": "session.start",
                "protocol_version": 1,
                "system_instruction": (
                    "If you hear 'verification test', say 'Verification Confirmed'."
                ),
            }
        )

        turn_id = None
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:
            message = websocket.receive_json()
            if message.get("type") == "input.ready":
                turn_id = message["turn_id"]
                break
        assert turn_id, "Did not receive input.ready from the conversation module"

        audio_data = load_wav_as_pcm(REFERENCE_AUDIO_PATH, target_sample_rate=16_000)
        for chunk in chunk_pcm_audio(audio_data):
            websocket.send_bytes(chunk)
        websocket.send_json({"type": "input.end", "turn_id": turn_id})

        received_response = False
        deadline = time.monotonic() + 15
        while time.monotonic() < deadline:
            message = websocket.receive()
            if message.get("bytes"):
                received_response = True
                break
            text = message.get("text")
            if text and '"type":"transcript.delta"' in text.replace(" ", ""):
                received_response = True
                break
        assert received_response, "No transcript or audio arrived from Gemini"

        websocket.send_json({"type": "session.close"})
