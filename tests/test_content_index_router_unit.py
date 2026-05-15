import pytest

from app.api.routers.content_interfaces import content_index


@pytest.mark.asyncio
async def test_content_index_refresh_endpoint_triggers_requested_scope(
    client, monkeypatch
):
    calls = []

    async def fake_refresh_content_index(*, scope, wait, reason):
        calls.append((scope, wait, reason))
        return {"schema_version": "1.0", "scopes": [scope], "wait": wait}

    monkeypatch.setattr(
        content_index,
        "refresh_content_index",
        fake_refresh_content_index,
    )

    response = await client.post("/api/content/index/refresh?scope=reading&wait=true")

    assert response.status_code == 200
    assert response.json() == {
        "schema_version": "1.0",
        "scopes": ["reading"],
        "wait": True,
    }
    assert calls == [("reading", True, "manual")]


@pytest.mark.asyncio
async def test_content_index_refresh_endpoint_rejects_invalid_scope(client):
    response = await client.post("/api/content/index/refresh?scope=unknown")

    assert response.status_code == 400
    assert "Unsupported content index scope" in response.json()["message"]
