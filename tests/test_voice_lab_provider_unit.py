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


@pytest.mark.asyncio
async def test_google_provider_stt_runs_sync_generation_in_threadpool(monkeypatch):
    calls = []

    class FakeModels:
        def generate_content(self, **kwargs):
            calls.append(kwargs)
            return SimpleNamespace(text="transcribed text")

    async def fake_run_in_threadpool(func, *args, **kwargs):
        calls.append("threadpool")
        return func(*args, **kwargs)

    monkeypatch.setattr(
        voice_lab,
        "types",
        SimpleNamespace(
            Part=SimpleNamespace(
                from_bytes=lambda data, mime_type: {"data": data, "mime_type": mime_type}
            )
        ),
    )
    monkeypatch.setattr(voice_lab, "run_in_threadpool", fake_run_in_threadpool)
    monkeypatch.setattr(
        voice_lab,
        "llm_service",
        SimpleNamespace(get_voice_client=lambda: SimpleNamespace(models=FakeModels())),
    )
    monkeypatch.setattr(voice_lab.settings, "GEMINI_API_KEY", "key")

    provider = voice_lab.GoogleProvider()

    assert await provider.stt(b"audio") == "transcribed text"
    assert calls[0] == "threadpool"
    assert calls[1]["contents"][0] == {"data": b"audio", "mime_type": "audio/webm"}
