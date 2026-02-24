import pytest
from fastapi import HTTPException

from app.api.routers.ai_tools import context_router as router
from app.models.ai_tools.context_schemas import (
    ContextResource,
    ContextType,
    LearningStatus,
    UpdateLearningStatusRequest,
    WordContextProgress,
)


def _ctx(id_: int, word: str = "pivot") -> ContextResource:
    return ContextResource(
        id=id_,
        word=word,
        context_type=ContextType.DICTIONARY_EXAMPLE,
        text_content="We pivot to a new plan.",
        source="Collins",
        sense_label=None,
        audio_url=None,
        created_at=None,
    )


@pytest.mark.asyncio
async def test_get_word_contexts_adds_audio_metadata(monkeypatch):
    async def fake_get_contexts_for_word(word, db, context_type):
        assert word == "pivot"
        assert context_type is None
        return [_ctx(7)]

    monkeypatch.setattr(
        router.context_service,
        "get_contexts_for_word",
        fake_get_contexts_for_word,
    )

    result = await router.get_word_contexts("pivot", None, db=object())
    assert len(result) == 1
    assert result[0].audio_available is True
    assert result[0].audio_endpoint == "/api/context/7/audio"


@pytest.mark.asyncio
async def test_extract_and_save_contexts_respects_save_flag(monkeypatch):
    extracted = [_ctx(1)]

    async def fake_extract(word):
        assert word == "pivot"
        return extracted

    async def fake_save(contexts, db):
        assert contexts == extracted
        return [_ctx(2)]

    monkeypatch.setattr(router.context_service, "extract_from_dictionary", fake_extract)
    monkeypatch.setattr(router.context_service, "save_contexts", fake_save)

    saved = await router.extract_and_save_contexts("pivot", save=True, db=object())
    not_saved = await router.extract_and_save_contexts("pivot", save=False, db=object())

    assert saved[0].id == 2
    assert not_saved[0].id == 1


@pytest.mark.asyncio
async def test_extract_and_save_contexts_empty(monkeypatch):
    async def fake_extract(_word):
        return []

    monkeypatch.setattr(router.context_service, "extract_from_dictionary", fake_extract)

    result = await router.extract_and_save_contexts("pivot", save=True, db=object())
    assert result == []


@pytest.mark.asyncio
async def test_get_context_audio_success_and_404(monkeypatch):
    async def fake_get_context_by_id(context_id, db):
        if context_id == 404:
            return None
        return _ctx(context_id)

    async def fake_generate_tts(text, voice):
        assert text == "We pivot to a new plan."
        assert voice == "en-US"
        return b"mp3"

    monkeypatch.setattr(
        router.context_service, "get_context_by_id", fake_get_context_by_id
    )
    monkeypatch.setattr(router.context_service, "generate_tts", fake_generate_tts)

    response = await router.get_context_audio(3, voice="en-US", db=object())
    assert response.media_type == "audio/mpeg"
    assert response.headers["Content-Disposition"] == "inline; filename=context_3.mp3"

    with pytest.raises(HTTPException) as exc:
        await router.get_context_audio(404, db=object())
    assert exc.value.status_code == 404


@pytest.mark.asyncio
async def test_update_learning_status_success_and_404(monkeypatch):
    async def fake_get_context_by_id(context_id, db):
        return _ctx(context_id) if context_id == 1 else None

    async def fake_update_learning_status(context_id, user_id, status, db):
        return {
            "context_id": context_id,
            "user_id": user_id,
            "status": status.value,
        }

    monkeypatch.setattr(
        router.context_service, "get_context_by_id", fake_get_context_by_id
    )
    monkeypatch.setattr(
        router.context_service,
        "update_learning_status",
        fake_update_learning_status,
    )

    request = UpdateLearningStatusRequest(
        status=LearningStatus.MASTERED,
        user_id="u1",
    )
    response = await router.update_learning_status(1, request=request, db=object())
    assert response["success"] is True
    assert response["record"]["status"] == "mastered"

    with pytest.raises(HTTPException) as exc:
        await router.update_learning_status(2, request=request, db=object())
    assert exc.value.status_code == 404


@pytest.mark.asyncio
async def test_get_word_progress_and_get_context_by_id(monkeypatch):
    progress = WordContextProgress(
        word="pivot", total=1, mastered=1, learning=0, unseen=0
    )

    async def fake_get_learning_progress(word, user_id, db):
        assert (word, user_id) == ("pivot", "user-1")
        return progress

    async def fake_get_context_by_id(context_id, db):
        return _ctx(context_id) if context_id == 8 else None

    monkeypatch.setattr(
        router.context_service,
        "get_learning_progress",
        fake_get_learning_progress,
    )
    monkeypatch.setattr(
        router.context_service, "get_context_by_id", fake_get_context_by_id
    )

    result = await router.get_word_progress("pivot", user_id="user-1", db=object())
    assert result.total == 1

    found = await router.get_context_by_id(8, db=object())
    assert found.id == 8

    with pytest.raises(HTTPException) as exc:
        await router.get_context_by_id(9, db=object())
    assert exc.value.status_code == 404
