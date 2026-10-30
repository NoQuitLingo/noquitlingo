import json
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from app.services.usage.service import usage_error


@pytest.mark.asyncio
async def test_word_explanation_preserves_quota_event_without_retry(monkeypatch):
    from app.config import settings
    from app.services.learning.sentence_study_service import SentenceStudyService

    monkeypatch.setattr(settings, "ENABLE_IMAGE_GENERATION", False)
    service = SentenceStudyService()
    service.llm = SimpleNamespace(
        model_name="fake",
        create_primary_chat_completion=AsyncMock(
            side_effect=usage_error("quota_exhausted", feature="text_ai")
        ),
    )
    events = [
        json.loads(item)
        async for item in service.stream_word_explanation(
            "usage-boundary-unique",
            "A usage example.",
            style="default",
            learning_language="en",
            explanation_locale="zh-CN",
        )
    ]
    error = next(item for item in events if item["type"] == "error")
    assert (error["code"], error["retryable"], error["params"]) == (
        "usage.quota_exhausted",
        False,
        {"available_actions": ["wait"], "feature": "text_ai"},
    )
    assert service.llm.create_primary_chat_completion.await_count == 1
    assert sum(item["type"] == "done" for item in events) == 1


@pytest.mark.asyncio
async def test_contextual_lookup_preserves_replay_status_and_single_done():
    from app.services.learning.contextual_lookup_service import ContextualLookupService
    from tests.test_contextual_lookup_service_unit import request

    error = usage_error("operation_conflict", feature="text_ai")
    error.safe_params.update(operation_id="operation-test", operation_state="uncertain")
    service = ContextualLookupService(
        llm=SimpleNamespace(
            model_name="fake",
            create_primary_chat_completion=AsyncMock(side_effect=error),
        ),
        evidence_provider=SimpleNamespace(collect=AsyncMock(return_value=[])),
    )
    events = [item async for item in service.stream_follow_up(request())]
    event = next(item for item in events if item["type"] == "error")
    assert event["code"] == "usage.operation_conflict"
    assert event["params"]["operation_state"] == "uncertain"
    assert sum(item["type"] == "done" for item in events) == 1
