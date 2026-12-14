import asyncio
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from pydantic import ValidationError

from app.models.content.reading_wordwise_schemas import WordWiseRequest, WordWiseTarget
from app.services.core.observability import ApplicationError
from app.models.core.preferences_schemas import normalize_preferences_patch
from app.services.learning.reading_wordwise_service import (
    ReadingWordWiseService,
    WordWiseBusyError,
)


def target(item_id="one", term="fragile", context="The package is not fragile."):
    return WordWiseTarget(id=item_id, term=term, context=context)


def service_with(response):
    llm = SimpleNamespace(
        provider="fake",
        base_url="local-test",
        model_name="test-model",
        create_primary_json_completion=AsyncMock(return_value=json.dumps(response)),
    )
    return ReadingWordWiseService(llm=llm, max_active=1), llm


@pytest.mark.parametrize(
    "items",
    [
        [],
        [target().model_dump()] * 9,
        [target().model_dump()] * 2,
        [{"id": "x", "term": " ", "context": "example"}],
        [{"id": "x", "term": "word", "context": "a" * 281}],
    ],
)
def test_request_bounds(items):
    with pytest.raises(ValidationError):
        WordWiseRequest(items=items, learning_language="en")


@pytest.mark.asyncio
async def test_missing_validator_or_disabled_language_never_calls_provider(monkeypatch):
    service, llm = service_with({})
    with pytest.raises(ApplicationError) as unsupported:
        await service.generate("u", [target()], learning_language="xx")
    assert unsupported.value.safe_params["reason"] == "unsupported_language"

    monkeypatch.setattr(
        "app.services.learning.reading_wordwise_service._GLOSS_PATTERN", None
    )
    with pytest.raises(ApplicationError) as missing:
        await service.generate("u", [target()], learning_language="en")
    assert missing.value.safe_params["reason"] == "missing_resource"
    llm.create_primary_json_completion.assert_not_awaited()


@pytest.mark.asyncio
async def test_cache_is_context_user_and_model_scoped_and_aliases_share_work():
    service, llm = service_with({"glosses": [{"id": "one", "gloss": "easily broken"}]})
    response = await service.generate(
        "user-one", [target(), target("duplicate")], learning_language="en"
    )
    assert [item.gloss for item in response.items] == ["easily broken", "easily broken"]
    payload = llm.create_primary_json_completion.call_args.kwargs
    assert payload["log_message_content"] is False
    assert "nouns get noun-like glosses" in payload["messages"][0]["content"]
    assert (
        "Do not borrow a subject, object or pronoun"
        in payload["messages"][0]["content"]
    )
    assert len(json.loads(payload["messages"][1]["content"])["items"]) == 1
    assert "not fragile" in payload["messages"][1]["content"]
    await service.generate("user-one", [target()], learning_language="en")
    assert llm.create_primary_json_completion.await_count == 1
    await service.generate("user-two", [target()], learning_language="en")
    llm.model_name = "new-model"
    await service.generate("user-one", [target()], learning_language="en")
    await service.generate(
        "user-one", [target(context="A fragile friendship.")], learning_language="en"
    )
    assert llm.create_primary_json_completion.await_count == 4


@pytest.mark.asyncio
async def test_abstention_is_distinct_from_invalid_missing_and_unknown_results():
    service, llm = service_with(
        {
            "glosses": [
                {"id": "one", "gloss": ""},
                {"id": "bad", "gloss": "<script>secret URL</script>"},
                {"id": "unknown", "gloss": "not accepted"},
            ]
        }
    )
    items = [target(), target("bad", "script"), target("missing", "context")]
    response = await service.generate("u", items, learning_language="en")
    assert [item.status for item in response.items] == ["unavailable", "error", "error"]
    assert all(item.gloss is None for item in response.items)
    await service.generate("u", [target()], learning_language="en")
    assert llm.create_primary_json_completion.await_count == 1
    await service.generate("u", [items[1]], learning_language="en")
    assert llm.create_primary_json_completion.await_count == 2


@pytest.mark.asyncio
async def test_admission_fails_fast_and_cancellation_releases_capacity():
    service, llm = service_with({})
    entered = asyncio.Event()
    release = asyncio.Event()

    async def blocked(**_kwargs):
        entered.set()
        await release.wait()
        return '{"glosses":[{"id":"one","gloss":"easily broken"}]}'

    llm.create_primary_json_completion.side_effect = blocked
    first = asyncio.create_task(
        service.generate("u", [target()], learning_language="en")
    )
    await asyncio.wait_for(entered.wait(), 1)
    with pytest.raises(WordWiseBusyError):
        await service.generate("other", [target()], learning_language="en")
    first.cancel()
    with pytest.raises(asyncio.CancelledError):
        await first
    release.set()
    assert (await service.generate("u", [target()], learning_language="en")).items[
        0
    ].status == "ready"


def test_wordwise_preference_defaults_off_and_validates_boolean():
    assert normalize_preferences_patch({"readingWordWiseEnabled": True}) == {
        "readingWordWiseEnabled": True
    }
    with pytest.raises(ValueError):
        normalize_preferences_patch({"readingWordWiseEnabled": "true"})
