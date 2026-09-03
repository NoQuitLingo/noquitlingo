from __future__ import annotations

import json

import pytest

from app.api.routers.learning import contextual_lookup as router_module
from app.models.learning.contextual_lookup_schemas import ContextualLookupTurnRequest


def request() -> ContextualLookupTurnRequest:
    return ContextualLookupTurnRequest.model_validate(
        {
            "learning_language": "en",
            "explanation_locale": "zh-CN",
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
            "dictionary_source_ids": [],
            "initial_explanation": "",
            "history": [],
            "question": "What tone does it have?",
        }
    )


@pytest.mark.asyncio
async def test_contextual_lookup_router_encodes_service_events_without_extra_done(
    monkeypatch,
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

    response = await router_module.contextual_lookup_follow_up(
        request(), user_id="user-1"
    )
    chunks = []
    async for chunk in response.body_iterator:
        chunks.append(chunk.decode() if isinstance(chunk, bytes) else chunk)
    body = "".join(chunks)
    events = [
        json.loads(block.removeprefix("data: ")) for block in body.strip().split("\n\n")
    ]

    assert events == [
        {"type": "chunk", "content": "It is neutral."},
        {"type": "done"},
    ]
    assert sum(event["type"] == "done" for event in events) == 1
    assert response.media_type == "text/event-stream"
    assert response.headers["cache-control"] == "no-cache"
    assert response.headers["x-accel-buffering"] == "no"
