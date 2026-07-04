import logging

import pytest

from app.config import settings
from app.services.voice.tts import TTSProviderUnavailable, TTSService


@pytest.mark.asyncio
async def test_generate_audio_uses_edge_when_default_provider_edge(monkeypatch):
    service = TTSService()
    monkeypatch.setattr(settings, "DEFAULT_TTS_PROVIDER", "edge", raising=False)
    monkeypatch.setattr(settings, "DEEPGRAM_API_KEY", "configured-key")

    async def _deepgram(_text, _voice):
        raise AssertionError("Deepgram should not be called when provider is edge")

    async def _edge(text, voice):
        assert text == "hello"
        assert voice == "edge-voice"
        return b"edge-audio"

    monkeypatch.setattr(service, "_generate_deepgram", _deepgram)
    monkeypatch.setattr(service, "_generate_edge", _edge)

    assert await service.generate_audio("hello", "edge-voice") == b"edge-audio"


@pytest.mark.asyncio
async def test_generate_audio_deepgram_provider_requires_api_key(monkeypatch):
    service = TTSService()
    monkeypatch.setattr(settings, "DEFAULT_TTS_PROVIDER", "deepgram", raising=False)
    monkeypatch.setattr(settings, "DEEPGRAM_API_KEY", "")

    async def _edge(_text, _voice):
        raise AssertionError("Edge fallback should not be used for strict deepgram provider")

    monkeypatch.setattr(service, "_generate_edge", _edge)

    with pytest.raises(RuntimeError, match="DEEPGRAM_API_KEY"):
        await service.generate_audio("hello")


@pytest.mark.asyncio
async def test_generate_audio_disabled_provider_does_not_fallback_to_edge(monkeypatch):
    service = TTSService()
    monkeypatch.setattr(settings, "DEFAULT_TTS_PROVIDER", "disabled", raising=False)
    monkeypatch.setattr(settings, "DEEPGRAM_API_KEY", "configured-key")

    async def _edge(_text, _voice):
        raise AssertionError("Edge fallback should not be used when TTS is disabled")

    monkeypatch.setattr(service, "_generate_edge", _edge)

    with pytest.raises(TTSProviderUnavailable, match="TTS provider is disabled"):
        await service.generate_audio("hello")


@pytest.mark.asyncio
async def test_generate_audio_auto_logs_deepgram_failure_details(
    monkeypatch, caplog
):
    service = TTSService()
    monkeypatch.setattr(settings, "DEFAULT_TTS_PROVIDER", "auto", raising=False)
    monkeypatch.setattr(settings, "DEEPGRAM_API_KEY", "configured-key")

    async def _deepgram(_text, _voice):
        raise RuntimeError("")

    async def _edge(_text, _voice):
        return b"edge-audio"

    monkeypatch.setattr(service, "_generate_deepgram", _deepgram)
    monkeypatch.setattr(service, "_generate_edge", _edge)

    caplog.set_level(logging.WARNING, logger="app.services.voice.tts")

    assert await service.generate_audio("hello") == b"edge-audio"

    record = next(
        item for item in caplog.records if "falling back to Edge TTS" in item.message
    )
    assert "provider=auto" in record.message
    assert "error_type=RuntimeError" in record.message
    assert "error=<empty>" in record.message
    assert record.exc_info is not None


@pytest.mark.asyncio
async def test_generate_deepgram_http_error_includes_empty_body(monkeypatch):
    service = TTSService()
    monkeypatch.setattr(settings, "DEEPGRAM_API_KEY", "configured-key")

    class FakeResponse:
        status_code = 403
        text = ""
        content = b""

    class FakeAsyncClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return None

        async def post(self, *args, **kwargs):
            return FakeResponse()

    monkeypatch.setattr("app.services.voice.tts.httpx.AsyncClient", FakeAsyncClient)

    with pytest.raises(RuntimeError) as exc:
        await service._generate_deepgram("hello")

    assert "status=403" in str(exc.value)
    assert "body=<empty>" in str(exc.value)
