import pytest
from fastapi import HTTPException

from app.api.routers.ai_tools import voice_practice as router
from app.services.content.core.content_feeder import FeedContent


@pytest.mark.asyncio
async def test_get_next_content_success(monkeypatch):
    async def fake_get_next_content(*args, **kwargs):
        return FeedContent(
            text="hello",
            source_word="hello",
            source_type="dictionary",
        )

    monkeypatch.setattr(
        router.content_feeder, "get_next_content", fake_get_next_content
    )

    result = await router.get_next_content(word="hello")
    assert result.text == "hello"
    assert result.source_word == "hello"


@pytest.mark.asyncio
async def test_get_next_content_404_when_none(monkeypatch):
    async def fake_get_next_content(*args, **kwargs):
        return None

    monkeypatch.setattr(
        router.content_feeder, "get_next_content", fake_get_next_content
    )

    with pytest.raises(HTTPException) as exc:
        await router.get_next_content(word="missing")
    assert exc.value.status_code == 404


@pytest.mark.asyncio
async def test_get_next_content_500_on_unhandled_error(monkeypatch):
    async def boom(*args, **kwargs):
        raise RuntimeError("boom")

    monkeypatch.setattr(router.content_feeder, "get_next_content", boom)

    with pytest.raises(HTTPException) as exc:
        await router.get_next_content(word="x")
    assert exc.value.status_code == 500


@pytest.mark.asyncio
async def test_get_word_examples_success_and_not_found(monkeypatch):
    async def fake_examples(_word):
        return {"word": "test"}

    monkeypatch.setattr(router.content_feeder, "get_all_examples", fake_examples)
    result = await router.get_word_examples("test")
    assert result["word"] == "test"

    async def none_examples(_word):
        return None

    monkeypatch.setattr(router.content_feeder, "get_all_examples", none_examples)
    with pytest.raises(HTTPException) as exc:
        await router.get_word_examples("missing")
    assert exc.value.status_code == 404


@pytest.mark.asyncio
async def test_generate_context_success_and_error(monkeypatch):
    async def fake_generate(**kwargs):
        return "scenario"

    monkeypatch.setattr(
        router.voice_practice_service,
        "generate_micro_scenario",
        fake_generate,
    )

    req = router.ContextRequest(
        word="w",
        definition="d",
        target_sentence="s",
        learning_language="en",
    )
    result = await router.generate_context(req)
    assert result.scenario == "scenario"

    async def boom(**kwargs):
        raise RuntimeError("err")

    monkeypatch.setattr(router.voice_practice_service, "generate_micro_scenario", boom)
    with pytest.raises(HTTPException) as exc:
        await router.generate_context(req)
    assert exc.value.status_code == 500
