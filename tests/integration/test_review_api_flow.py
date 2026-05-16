from __future__ import annotations

import pytest

pytestmark = pytest.mark.integration


@pytest.mark.asyncio
async def test_create_complete_and_undo_review_flow(client):
    create_response = await client.post(
        "/api/review/create",
        json={
            "source_id": "manual:integration-review",
            "sentence_index": 0,
            "sentence_text": "Integration tests protect review behavior.",
            "highlighted_items": ["protect"],
            "difficulty_type": "vocabulary",
        },
    )
    assert create_response.status_code == 200
    item_id = create_response.json()["id"]

    random_response = await client.get("/api/review/random?limit=10")
    assert random_response.status_code == 200
    random_items = random_response.json()["items"]
    assert any(item["id"] == item_id for item in random_items)

    complete_response = await client.post(
        "/api/review/complete",
        json={"item_id": item_id, "quality": 3, "duration_ms": 100},
    )
    assert complete_response.status_code == 200
    complete_payload = complete_response.json()
    assert complete_payload["repetition"] >= 1
    assert complete_payload["new_interval"] > 0

    undo_response = await client.post("/api/review/undo")
    assert undo_response.status_code == 200
    assert undo_response.json()["id"] == item_id
