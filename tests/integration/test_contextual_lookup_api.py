from __future__ import annotations

import json

import pytest

from app.api.deps.auth import get_current_user_id
from app.api.routers.learning import contextual_lookup as router_module
from app.main import app
from app.services.core import ai_consent

pytestmark = pytest.mark.integration


@pytest.fixture
async def permitted_client(db_only_client, monkeypatch):
    monkeypatch.setitem(
        app.dependency_overrides, get_current_user_id, lambda: "default_user"
    )
    disclosure = ai_consent.Disclosure("follow-up-fixture", ("Fixture provider",), ())
    monkeypatch.setattr(
        ai_consent, "current_disclosures", lambda: {"phrase": disclosure}
    )
    response = await db_only_client.patch(
        "/api/settings/ai-consent",
        json={
            "feature": "phrase",
            "enabled": True,
            "disclosure_version": disclosure.version,
        },
    )
    assert response.status_code == 200, response.text
    return db_only_client


def payload() -> dict:
    return {
        "context": {
            "version": 1,
            "target": {"text": "opaque"},
            "source": {"type": "reading", "id": "article-1"},
            "selection": {
                "sentence": "The rule was opaque.",
                "sentence_index": 2,
            },
            "scene": {
                "kind": "reading",
                "snippets": [{"index": 2, "text": "The rule was opaque."}],
            },
        },
        "learning_language": "en",
        "explanation_locale": "en-US",
        "dictionary_source_ids": [],
        "initial_explanation": "",
        "history": [],
        "question": "What tone does it have?",
    }


@pytest.mark.asyncio
async def test_contextual_lookup_api_streams_authenticated_fake_llm_events(
    permitted_client, monkeypatch
):
    async def stream_follow_up(_request):
        yield {"type": "chunk", "content": "It is neutral."}
        yield {"type": "done"}

    fake_service = type(
        "FakeService",
        (),
        {"stream_follow_up": staticmethod(stream_follow_up)},
    )()
    monkeypatch.setattr(router_module, "contextual_lookup_service", fake_service)

    response = await permitted_client.post(
        "/api/contextual-lookup/follow-up", json=payload()
    )

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/event-stream")
    events = [
        json.loads(block.removeprefix("data: "))
        for block in response.text.strip().split("\n\n")
    ]
    assert events == [
        {"type": "chunk", "content": "It is neutral."},
        {"type": "done"},
    ]


@pytest.mark.asyncio
async def test_contextual_lookup_api_rejects_invalid_request_before_stream(
    permitted_client,
):
    invalid = payload()
    invalid["question"] = " "

    response = await permitted_client.post(
        "/api/contextual-lookup/follow-up", json=invalid
    )

    assert response.status_code == 422
    assert response.headers["content-type"].startswith("application/json")


@pytest.mark.asyncio
async def test_contextual_lookup_api_requires_authentication(db_only_client):
    response = await db_only_client.post(
        "/api/contextual-lookup/follow-up", json=payload()
    )

    assert response.status_code in {401, 403}
