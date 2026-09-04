from unittest.mock import AsyncMock

import pytest

from app.models.ai_tools.voice_practice_schemas import (
    UserIntention,
    VoicePracticeContext,
    VoicePracticeRequest,
    VoicePracticeStep,
)
from app.models.core.language_schemas import ExplanationLocale
from app.services.ai_tools.voice_practice_service import VoicePracticeService
from app.services.core.llm import llm_service


def request(
    session_id: str,
    user_intention: UserIntention,
    *,
    context: VoicePracticeContext | None = None,
    explanation_locale: ExplanationLocale = "zh-CN",
) -> VoicePracticeRequest:
    return VoicePracticeRequest(
        session_id=session_id,
        user_intention=user_intention,
        context=context,
        learning_language="en",
        explanation_locale=explanation_locale,
    )


@pytest.mark.asyncio
async def test_voice_practice_flow():
    llm_service.chat_complete = AsyncMock(
        side_effect=[
            "Simple explanation",
            "Chinese explanation",
            "New example sentence",
        ]
    )

    service = VoicePracticeService()
    session_id = "test_session_1"
    context = VoicePracticeContext(
        target_content="The ubiquity of smartphones.", source_type="test"
    )

    res1 = await service.handle_request(
        request(session_id, UserIntention.HUH, context=context)
    )
    assert res1.next_step == VoicePracticeStep.EXPLAIN_TARGET
    assert res1.audio_text == "Simple explanation"

    res2 = await service.handle_request(request(session_id, UserIntention.HUH))
    assert res2.next_step == VoicePracticeStep.EXPLAIN_SUPPORT
    assert "Chinese explanation" in res2.audio_text

    res3 = await service.handle_request(request(session_id, UserIntention.HUH))
    assert res3.next_step == VoicePracticeStep.VERIFY
    assert "New example sentence" in res3.audio_text

    res4 = await service.handle_request(request(session_id, UserIntention.CONTINUE))
    assert res4.next_step == VoicePracticeStep.ORIGINAL
    assert not res4.should_listen

    prompts = [
        call.args[0][0]["content"] for call in llm_service.chat_complete.call_args_list
    ]
    assert "Write only in English" in prompts[0]
    assert "Write only in Simplified Chinese (zh-CN)" in prompts[1]
    assert "Write only in English" in prompts[2]


@pytest.mark.asyncio
async def test_support_explanation_uses_the_selected_locale_instruction():
    llm_service.chat_complete = AsyncMock(
        side_effect=["Simple explanation", "Arabic explanation"]
    )

    service = VoicePracticeService()
    session_id = "test_session_arabic"
    context = VoicePracticeContext(
        target_content="The ubiquity of smartphones.", source_type="test"
    )

    await service.handle_request(
        request(
            session_id,
            UserIntention.HUH,
            context=context,
            explanation_locale="ar-SA",
        )
    )
    response = await service.handle_request(request(session_id, UserIntention.HUH))

    assert response.audio_text == "Arabic explanation"
    support_prompt = llm_service.chat_complete.call_args_list[1].args[0][0]["content"]
    assert (
        "Write only in Modern Standard Arabic using the ar-SA locale" in support_prompt
    )


@pytest.mark.asyncio
async def test_continue_early():
    llm_service.chat_complete = AsyncMock(return_value="Simple explanation")

    service = VoicePracticeService()
    session_id = "test_session_2"
    context = VoicePracticeContext(target_content="He went home.", source_type="test")

    res1 = await service.handle_request(
        request(session_id, UserIntention.HUH, context=context)
    )
    assert res1.next_step == VoicePracticeStep.EXPLAIN_TARGET

    res2 = await service.handle_request(request(session_id, UserIntention.CONTINUE))
    assert res2.next_step == VoicePracticeStep.ORIGINAL


@pytest.mark.asyncio
async def test_abort_uses_the_frozen_learning_language():
    service = VoicePracticeService()
    session_id = "test_session_abort"
    context = VoicePracticeContext(target_content="Stop here.", source_type="test")

    response = await service.handle_request(
        request(session_id, UserIntention.ABORT, context=context)
    )

    assert response.audio_text == "Practice stopped."
    assert response.next_step == VoicePracticeStep.ORIGINAL
    assert response.should_listen is False
