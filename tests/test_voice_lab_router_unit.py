from io import BytesIO
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from starlette.datastructures import UploadFile

from app.api.routers.voice_interfaces import voice_lab as router


class _Provider:
    async def tts(self, text, voice_id, model):
        yield b"a"
        yield b"b"

    async def stt(self, content):
        return "transcribed"

    async def assess(self, content, reference_text):
        return {"score": 95}


@pytest.mark.asyncio
async def test_get_config_and_error(monkeypatch):
    monkeypatch.setattr(
        router,
        "get_voice_lab_service",
        lambda: SimpleNamespace(get_all_configs=lambda: {"providers": ["mock"]}),
    )
    cfg = await router.get_config()
    assert cfg["providers"] == ["mock"]

    monkeypatch.setattr(
        router,
        "get_voice_lab_service",
        lambda: (_ for _ in ()).throw(RuntimeError("x")),
    )
    with pytest.raises(HTTPException) as exc:
        await router.get_config()
    assert exc.value.status_code == 500


@pytest.mark.asyncio
async def test_tts_stt_assess_llm_endpoints(monkeypatch):
    svc = SimpleNamespace(get_provider=lambda provider: _Provider())
    monkeypatch.setattr(router, "get_voice_lab_service", lambda: svc)

    tts_resp = await router.tts_endpoint(
        provider="mock",
        text="hello",
        voice_id="v1",
        model="default",
    )
    chunks = []
    async for chunk in tts_resp.body_iterator:
        chunks.append(chunk)
    assert chunks == [b"a", b"b"]
    assert tts_resp.media_type == "audio/mpeg"

    tts_google = await router.tts_endpoint(
        provider="google",
        text="hello",
        voice_id="v1",
        model="default",
    )
    assert tts_google.media_type == "audio/wav"

    upload = UploadFile(filename="a.wav", file=BytesIO(b"abc"))
    stt = await router.stt_endpoint(provider="mock", file=upload)
    assert stt["text"] == "transcribed"

    upload2 = UploadFile(filename="a.wav", file=BytesIO(b"abc"))
    assess = await router.assess_endpoint(
        provider="mock",
        reference_text="hello",
        file=upload2,
    )
    assert assess["score"] == 95

    async def fake_chat_complete(messages, model=None):
        return "hi"

    fake_llm = SimpleNamespace(chat_complete=fake_chat_complete)
    monkeypatch.setitem(
        __import__("sys").modules,
        "app.services.core.llm",
        SimpleNamespace(llm_service=fake_llm),
    )
    llm = await router.llm_endpoint(text="hello", model="m")
    assert llm["text"] == "hi"


@pytest.mark.asyncio
async def test_voice_lab_error_branches(monkeypatch):
    class _BadProvider:
        async def tts(self, text, voice_id, model):
            raise RuntimeError("tts boom")
            yield b""

        async def stt(self, content):
            raise RuntimeError("stt boom")

        async def assess(self, content, reference_text):
            raise RuntimeError("assess boom")

    svc = SimpleNamespace(get_provider=lambda provider: _BadProvider())
    monkeypatch.setattr(router, "get_voice_lab_service", lambda: svc)

    # tts streaming errors are swallowed after stream starts; endpoint still returns response.
    tts = await router.tts_endpoint(provider="mock", text="x", voice_id="v", model="d")
    chunks = []
    async for chunk in tts.body_iterator:
        chunks.append(chunk)
    assert chunks == []

    with pytest.raises(HTTPException):
        await router.stt_endpoint(
            provider="mock", file=UploadFile(filename="a.wav", file=BytesIO(b"x"))
        )

    with pytest.raises(HTTPException):
        await router.assess_endpoint(
            provider="mock",
            reference_text="x",
            file=UploadFile(filename="a.wav", file=BytesIO(b"x")),
        )

    async def boom_chat_complete(messages, model=None):
        raise RuntimeError("llm boom")

    monkeypatch.setitem(
        __import__("sys").modules,
        "app.services.core.llm",
        SimpleNamespace(llm_service=SimpleNamespace(chat_complete=boom_chat_complete)),
    )
    with pytest.raises(HTTPException):
        await router.llm_endpoint(text="x", model=None)
