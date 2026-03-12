import pytest
from fastapi import HTTPException

from app.api.routers.voice_interfaces import tts as router


@pytest.mark.asyncio
async def test_text_to_speech_validation_and_success(monkeypatch):
    with pytest.raises(HTTPException) as exc:
        await router.text_to_speech(text="", voice=None)
    assert exc.value.status_code == 400

    with pytest.raises(HTTPException) as exc2:
        await router.text_to_speech(text="a" * 2001, voice=None)
    assert exc2.value.status_code == 400

    async def _gen(text, voice):
        assert text == "hello"
        assert voice == "v1"
        return b"mp3-bytes"

    monkeypatch.setattr(router.tts_service, "generate_audio", _gen)
    resp = await router.text_to_speech(text="hello", voice="v1")
    assert resp.media_type == "audio/mpeg"
    assert resp.headers["content-length"] == str(len(b"mp3-bytes"))

    chunks = []
    async for chunk in resp.body_iterator:
        chunks.append(chunk)
    assert b"".join(chunks) == b"mp3-bytes"


@pytest.mark.asyncio
async def test_text_to_speech_error_mapping(monkeypatch):
    async def _boom(text, voice):
        raise RuntimeError("service down")

    monkeypatch.setattr(router.tts_service, "generate_audio", _boom)
    with pytest.raises(HTTPException) as exc:
        await router.text_to_speech(text="hi", voice=None)
    assert exc.value.status_code == 500
    assert "TTS generation failed" in exc.value.detail
