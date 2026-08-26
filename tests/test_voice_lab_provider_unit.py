from types import SimpleNamespace

import pytest

from app.services.voice import voice_lab


def test_google_provider_uses_shared_llm_voice_client(monkeypatch):
    shared_client = object()

    monkeypatch.setattr(
        voice_lab,
        "llm_service",
        SimpleNamespace(get_voice_client=lambda: shared_client),
    )
    monkeypatch.setattr(voice_lab.settings, "GEMINI_API_KEY", "key")
    monkeypatch.setattr(
        voice_lab,
        "genai",
        SimpleNamespace(Client=lambda **_: object()),
    )

    provider = voice_lab.GoogleProvider()

    assert provider.client is shared_client
    assert provider.get_config()["models"] == [
        voice_lab.settings.GEMINI_AUDIO_UNDERSTANDING_MODEL_NAME
    ]


@pytest.mark.asyncio
async def test_google_provider_stt_uses_async_audio_understanding_model(monkeypatch):
    calls = []

    class FakeModels:
        async def generate_content(self, **kwargs):
            calls.append(kwargs)
            return SimpleNamespace(text="transcribed text")

    monkeypatch.setattr(
        voice_lab,
        "types",
        SimpleNamespace(
            Part=SimpleNamespace(
                from_bytes=lambda data, mime_type: {
                    "data": data,
                    "mime_type": mime_type,
                }
            )
        ),
    )
    monkeypatch.setattr(
        voice_lab,
        "llm_service",
        SimpleNamespace(
            get_voice_client=lambda: SimpleNamespace(
                aio=SimpleNamespace(models=FakeModels())
            )
        ),
    )
    monkeypatch.setattr(voice_lab.settings, "GEMINI_API_KEY", "key")
    monkeypatch.setattr(
        voice_lab.settings,
        "GEMINI_AUDIO_UNDERSTANDING_MODEL_NAME",
        "gemini-audio-test",
    )

    provider = voice_lab.GoogleProvider()

    assert await provider.stt(b"audio") == "transcribed text"
    assert calls[0]["model"] == "gemini-audio-test"
    assert calls[0]["contents"][0] == {
        "data": b"audio",
        "mime_type": "audio/webm",
    }
