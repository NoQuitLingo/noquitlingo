from __future__ import annotations

import pytest

from app.models.orm import UserMasteredLexicalItem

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
            "enrollment_reason": "explicit_sentence",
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


@pytest.mark.asyncio
async def test_duplicate_review_create_merges_highlights(client):
    first_response = await client.post(
        "/api/review/create",
        json={
            "source_id": "manual:integration-review-merge",
            "sentence_index": 7,
            "sentence_text": "Review creation should merge duplicate sentence items.",
            "highlighted_items": ["Protect", " protect "],
            "difficulty_type": "vocabulary",
            "enrollment_reason": "lookup",
        },
    )
    assert first_response.status_code == 200
    item_id = first_response.json()["id"]

    duplicate_response = await client.post(
        "/api/review/create",
        json={
            "source_id": "manual:integration-review-merge",
            "sentence_index": 7,
            "sentence_text": "Review creation should merge duplicate sentence items.",
            "highlighted_items": ["behavior", "protect"],
            "difficulty_type": "vocabulary",
            "enrollment_reason": "lookup",
        },
    )
    assert duplicate_response.status_code == 200
    assert duplicate_response.json()["id"] == item_id

    random_response = await client.get("/api/review/random?limit=20")
    assert random_response.status_code == 200
    merged_item = next(
        item for item in random_response.json()["items"] if item["id"] == item_id
    )
    assert set(merged_item["highlighted_items"]) == {"protect", "behavior"}


@pytest.mark.asyncio
async def test_create_review_filters_mastered_highlights(client, db_session):
    db_session.add(
        UserMasteredLexicalItem(
            user_id="default_user",
            item_type="word",
            canonical_text="known",
        )
    )
    await db_session.flush()

    create_response = await client.post(
        "/api/review/create",
        json={
            "source_id": "manual:integration-review-mastered",
            "sentence_index": 3,
            "sentence_text": "Known words should not be reintroduced into review.",
            "highlighted_items": ["known", "fresh"],
            "difficulty_type": "vocabulary",
            "enrollment_reason": "lookup",
        },
    )
    assert create_response.status_code == 200
    item_id = create_response.json()["id"]

    random_response = await client.get("/api/review/random?limit=20")
    assert random_response.status_code == 200
    created_item = next(
        item for item in random_response.json()["items"] if item["id"] == item_id
    )
    assert created_item["highlighted_items"] == ["fresh"]


@pytest.mark.asyncio
async def test_complete_review_rejects_invalid_quality(client):
    response = await client.post(
        "/api/review/complete",
        json={"item_id": 999999, "quality": 4, "duration_ms": 0},
    )

    assert response.status_code == 400
    assert response.json()["detail"] == "Quality must be 1, 2, 3, or 5"
