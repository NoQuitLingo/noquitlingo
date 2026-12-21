from types import SimpleNamespace

import pytest
from pydantic import ValidationError

from app.models.learning.standalone_lookup_schemas import (
    StandaloneLookupExplainRequest,
)
from app.services.core.observability import ApplicationError
from app.services.learning import standalone_lookup_service as service


def test_selection_validation_preserves_full_text_and_bounds():
    assert (
        StandaloneLookupExplainRequest(
            learning_language="en", text="  in spite of  ", explanation_locale="zh-CN"
        ).text
        == "in spite of"
    )
    assert (
        len(
            StandaloneLookupExplainRequest(
                learning_language="en", text="好" * 2_000, explanation_locale="zh-CN"
            ).text
        )
        == 2_000
    )

    for invalid in ("", "  \n\t ", "a" * 2_001):
        with pytest.raises(ValidationError):
            StandaloneLookupExplainRequest(
                learning_language="en", text=invalid, explanation_locale="zh-CN"
            )
    with pytest.raises(ValidationError):
        StandaloneLookupExplainRequest(
            learning_language="en",
            text="hello",
            explanation_locale="zh-CN",
            scene={"kind": "reading"},
        )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("stage", "language", "budget"),
    [("brief", "English", 300), ("detail", "Simplified Chinese (zh-CN)", 2_000)],
)
async def test_selection_stage_language_privacy_and_no_cache(
    monkeypatch, stage, language, budget
):
    calls = []

    async def completion(**kwargs):
        calls.append(kwargs)
        return SimpleNamespace(
            choices=[
                SimpleNamespace(message=SimpleNamespace(content=f"Answer {len(calls)}"))
            ]
        )

    monkeypatch.setattr(service.llm_service, "async_client", object())
    monkeypatch.setattr(
        service.llm_service, "create_primary_chat_completion", completion
    )
    request = StandaloneLookupExplainRequest(
        learning_language="en",
        text="between a rock and a hard place",
        stage=stage,
        explanation_locale="zh-CN",
    )
    first = await service.explain_selection(request)
    second = await service.explain_selection(request)
    assert (first.explanation, second.explanation) == ("Answer 1", "Answer 2")
    assert first.stage == stage
    assert len(calls) == 2
    for call in calls:
        assert language in call["messages"][1]["content"]
        assert request.text in call["messages"][1]["content"]
        assert "No surrounding document" in call["messages"][1]["content"]
        assert call["log_message_content"] is False
        assert call["max_tokens"] == budget
        assert call["empty_content_retries"] == 0


@pytest.mark.asyncio
async def test_provider_error_does_not_escape_or_chain_selected_text(
    monkeypatch, caplog
):
    private_text = "private selected text"

    async def failure(**_kwargs):
        raise RuntimeError(private_text)

    monkeypatch.setattr(service.llm_service, "async_client", object())
    monkeypatch.setattr(service.llm_service, "create_primary_chat_completion", failure)
    with pytest.raises(ApplicationError) as caught:
        await service.explain_selection(
            StandaloneLookupExplainRequest(
                learning_language="en", text=private_text, explanation_locale="en-US"
            )
        )
    assert caught.value.status_code == 503
    assert caught.value.retryable is True
    assert private_text not in str(caught.value)
    assert caught.value.__suppress_context__ is True
    assert private_text not in caplog.text
