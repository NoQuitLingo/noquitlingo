import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from app.api.deps.auth import get_current_user_id
from app.api.routers.learning import dictionary
from app.models.learning.standalone_lookup_schemas import (
    StandaloneLookupExplainResponse,
)

pytestmark = pytest.mark.integration


def test_standalone_explanation_requires_auth_and_is_bounded_nonpersisting(monkeypatch):
    app = FastAPI()
    app.include_router(dictionary.router)
    calls = []

    async def anonymous():
        raise HTTPException(status_code=401)

    async def signed_in():
        return "42"

    async def explain(payload):
        calls.append(payload.text)
        return StandaloneLookupExplainResponse(
            stage=payload.stage, explanation="The whole expression means this."
        )

    monkeypatch.setattr(dictionary, "explain_selection", explain)
    app.dependency_overrides[get_current_user_id] = anonymous
    payload = {"text": "take it for granted", "explanation_locale": "zh-CN"}
    with TestClient(app) as client:
        assert (
            client.post("/api/dictionary/explain-selection", json=payload).status_code
            == 401
        )
        assert not calls

        app.dependency_overrides[get_current_user_id] = signed_in
        result = client.post("/api/dictionary/explain-selection", json=payload)
        assert result.status_code == 200
        assert result.headers["cache-control"] == "no-store"
        assert result.json() == {
            "stage": "brief",
            "explanation": "The whole expression means this.",
        }
        oversized = client.post(
            "/api/dictionary/explain-selection",
            json={**payload, "text": "a" * 2_001},
        )
        assert oversized.status_code == 422
        assert calls == ["take it for granted"]
