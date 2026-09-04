from __future__ import annotations

import uuid

import pytest

from app.api.routers.core import auth as auth_router

pytestmark = pytest.mark.integration


async def _auth_headers(db_only_client) -> dict[str, str]:
    email = f"integration-{uuid.uuid4().hex}@example.com"
    password = "abc12345"
    register_response = await db_only_client.post(
        "/api/auth/register",
        json={"email": email, "password": password, "username": "basket_user"},
    )
    assert register_response.status_code == 201

    login_response = await db_only_client.post(
        "/api/auth/login",
        json={"email": email, "password": password},
    )
    assert login_response.status_code == 200
    return {"Authorization": f"Bearer {login_response.json()['access_token']}"}


def _basket_payload(word: str = "pivot") -> dict:
    return {
        "lookup_items": [
            {
                "key": f"word:{word}",
                "kind": "word",
                "text": word,
                "sentence": "We need to pivot quickly.",
                "sentence_index": 4,
                "source_id": "podcast:episode-1",
                "count": 2,
            }
        ],
        "bookmarked_sentences": [
            {
                "key": "sentence:4",
                "sentence": "We need to pivot quickly.",
                "sentence_index": 4,
                "source_id": "podcast:episode-1",
            }
        ],
        "unclear_marks": [
            {
                "key": "segment:4",
                "sentence": "We need to pivot quickly.",
                "sentence_index": 4,
                "source_id": "podcast:episode-1",
                "marked_at_time": 12.5,
                "start_time": 10.0,
                "end_time": 15.0,
                "mark_count": 1,
                "jump_count": 3,
                "last_marked_at": "2025-01-03T10:00:00Z",
                "auto_replay_count_used": 2,
            }
        ],
    }


@pytest.mark.asyncio
async def test_study_basket_requires_auth(db_only_client):
    response = await db_only_client.get("/api/study-basket/podcast/episode-1")

    assert response.status_code == 401
    error = response.json()
    assert error["error"] == "auth.authentication_required"
    assert error["message"] == "Sign-in is required."
    assert "Not authenticated" not in response.text


@pytest.mark.asyncio
async def test_study_basket_save_get_and_replace_flow(db_only_client, monkeypatch):
    monkeypatch.setattr(auth_router.settings, "ALLOW_REGISTRATION", True)
    headers = await _auth_headers(db_only_client)

    empty_response = await db_only_client.get(
        "/api/study-basket/podcast/episode-1", headers=headers
    )
    assert empty_response.status_code == 200
    empty_payload = empty_response.json()
    assert empty_payload["source_type"] == "podcast"
    assert empty_payload["content_id"] == "episode-1"
    assert empty_payload["lookup_items"] == []
    assert empty_payload["bookmarked_sentences"] == []
    assert empty_payload["unclear_marks"] == []
    assert empty_payload["updated_at"] is None

    save_response = await db_only_client.put(
        "/api/study-basket/podcast/episode-1",
        json=_basket_payload(),
        headers=headers,
    )
    assert save_response.status_code == 200
    saved_payload = save_response.json()
    assert saved_payload["lookup_items"][0]["text"] == "pivot"
    assert saved_payload["lookup_items"][0]["count"] == 2
    assert saved_payload["bookmarked_sentences"][0]["sentence_index"] == 4
    assert saved_payload["unclear_marks"][0]["jump_count"] == 3
    assert saved_payload["updated_at"] is not None

    get_response = await db_only_client.get(
        "/api/study-basket/podcast/episode-1", headers=headers
    )
    assert get_response.status_code == 200
    assert get_response.json()["lookup_items"] == saved_payload["lookup_items"]
    assert get_response.json()["unclear_marks"] == saved_payload["unclear_marks"]

    replace_response = await db_only_client.put(
        "/api/study-basket/podcast/episode-1",
        json=_basket_payload("strategy"),
        headers=headers,
    )
    assert replace_response.status_code == 200
    replaced_payload = replace_response.json()
    assert len(replaced_payload["lookup_items"]) == 1
    assert replaced_payload["lookup_items"][0]["text"] == "strategy"
    assert replaced_payload["lookup_items"][0]["key"] == "word:strategy"
