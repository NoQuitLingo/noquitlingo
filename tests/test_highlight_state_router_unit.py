from types import SimpleNamespace

import pytest
from fastapi import Response

from app.api.routers.learning import highlight_state as router
from app.models.learning.highlight_state_schemas import (
    HighlightEntries,
    HighlightStateResponse,
)


@pytest.mark.asyncio
async def test_highlight_state_router_sets_etag_and_handles_304(monkeypatch):
    snapshot = HighlightStateResponse(
        schema_version=3,
        learning_language="en",
        revision="v3:sha256:abc",
        generated_at="2026-07-14T00:00:00Z",
        wordbook=HighlightEntries(words=["book"], phrases=[]),
        unfamiliar=HighlightEntries(words=["learn"], phrases=[]),
        mastered=HighlightEntries(words=[], phrases=[]),
    )

    async def get_snapshot(_db, _user_id, _learning_language):
        return snapshot

    monkeypatch.setattr(router.highlight_state_service, "get_snapshot", get_snapshot)

    response = Response()
    result = await router.get_highlight_state(
        response=response,
        if_none_match=None,
        db=SimpleNamespace(),
        user_id="u1",
        learning_language="en",
    )
    assert result.revision == "v3:sha256:abc"
    assert response.headers["etag"] == 'W/"highlight-state-v3-abc"'
    assert response.headers["cache-control"] == "private, no-cache"
    assert response.headers["vary"] == "Authorization"

    not_modified = await router.get_highlight_state(
        response=Response(),
        if_none_match='W/"highlight-state-v3-abc"',
        db=SimpleNamespace(),
        user_id="u1",
        learning_language="en",
    )
    assert not_modified.status_code == 304
    assert not_modified.headers["cache-control"] == "private, no-cache"
    assert not_modified.headers["vary"] == "Authorization"
