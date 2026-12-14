from __future__ import annotations

import uuid
from urllib.parse import quote

import pytest

from app.api.routers.core import auth as auth_router

pytestmark = pytest.mark.integration


async def _auth_headers(db_only_client) -> dict[str, str]:
    email = f"integration-{uuid.uuid4().hex}@example.com"
    password = "abc12345"
    register_response = await db_only_client.post(
        "/api/auth/register",
        json={
            "email": email,
            "password": password,
            "username": "basket_user",
            "terms_version": "1.0",
        },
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
                "key": f'["v2","en","word","{word}"]',
                "learning_language": "en",
                "canonical_text": word,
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


def _audiobook_scope(book_id: str, track_id: str) -> str:
    return (
        f"audiobook-chapter-v1|remote|{len(book_id)}:{book_id}|"
        f"{len(track_id)}:{track_id}"
    )


def _audiobook_payload(
    *,
    track_id: str,
    keys: list[str],
    base_version: int,
    mutation_id: str,
    removed: list[str] | None = None,
    revived: list[str] | None = None,
) -> dict:
    return {
        "lookup_items": [],
        "bookmarked_sentences": [
            {
                "key": key,
                "sentence": f"Sentence {key}",
                "sentence_index": index,
                "source_id": f"stable:{track_id}:{index}",
                "chapter_id": track_id,
                "media_revision": "media-v1",
                "transcript_revision": "transcript-v1",
                "start_time": float(index),
                "end_time": float(index + 1),
            }
            for index, key in enumerate(keys)
        ],
        "unclear_marks": [],
        "base_version": base_version,
        "mutation_id": mutation_id,
        "removed_items": [
            {"collection": "bookmarked_sentences", "key": key}
            for key in (removed or [])
        ],
        "revived_items": [
            {"collection": "bookmarked_sentences", "key": key}
            for key in (revived or [])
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
    assert saved_payload["lookup_items"][0]["learning_language"] == "en"
    for mismatch in (
        {"learning_language": "fr"},
        {"canonical_text": "bad"},
        {"key": "word:pivot"},
    ):
        invalid = _basket_payload()
        invalid["lookup_items"][0].update(mismatch)
        assert (
            await db_only_client.put(
                "/api/study-basket/podcast/episode-1", json=invalid, headers=headers
            )
        ).status_code == 422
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
    assert replaced_payload["lookup_items"][0]["key"] == '["v2","en","word","strategy"]'


@pytest.mark.asyncio
async def test_audiobook_basket_merges_devices_and_preserves_tombstones(
    db_only_client, monkeypatch
):
    monkeypatch.setattr(auth_router.settings, "ALLOW_REGISTRATION", True)
    headers = await _auth_headers(db_only_client)
    track_id = "atrk_stable_chapter"
    scope = _audiobook_scope("rss-book", track_id)
    path = f"/api/study-basket/audiobook/{quote(scope, safe='')}"

    first = await db_only_client.put(
        path,
        json=_audiobook_payload(
            track_id=track_id,
            keys=["bookmark:a"],
            base_version=0,
            mutation_id="device-a-add",
        ),
        headers=headers,
    )
    assert first.status_code == 200
    assert first.json()["version"] == 1

    concurrent = await db_only_client.put(
        path,
        json=_audiobook_payload(
            track_id=track_id,
            keys=["bookmark:b"],
            base_version=0,
            mutation_id="device-b-add",
        ),
        headers=headers,
    )
    assert concurrent.status_code == 200
    assert concurrent.json()["version"] == 2
    assert {item["key"] for item in concurrent.json()["bookmarked_sentences"]} == {
        "bookmark:a",
        "bookmark:b",
    }

    replay = await db_only_client.put(
        path,
        json=_audiobook_payload(
            track_id=track_id,
            keys=["bookmark:b"],
            base_version=0,
            mutation_id="device-b-add",
        ),
        headers=headers,
    )
    assert replay.status_code == 200
    assert replay.json()["version"] == 2

    removed = await db_only_client.put(
        path,
        json=_audiobook_payload(
            track_id=track_id,
            keys=["bookmark:b"],
            base_version=2,
            mutation_id="device-a-remove",
            removed=["bookmark:a"],
        ),
        headers=headers,
    )
    assert removed.status_code == 200
    assert [item["key"] for item in removed.json()["bookmarked_sentences"]] == [
        "bookmark:b"
    ]

    stale = await db_only_client.put(
        path,
        json=_audiobook_payload(
            track_id=track_id,
            keys=["bookmark:a"],
            base_version=1,
            mutation_id="stale-resurrection",
        ),
        headers=headers,
    )
    assert stale.status_code == 200
    assert [item["key"] for item in stale.json()["bookmarked_sentences"]] == [
        "bookmark:b"
    ]

    # A late ACK can advance a stale device's basis without removing its old
    # local item. Neither an equal nor a later basis is an explicit revival.
    for basis in (removed.json()["version"], stale.json()["version"]):
        rebased = await db_only_client.put(
            path,
            json=_audiobook_payload(
                track_id=track_id,
                keys=["bookmark:a"],
                base_version=basis,
                mutation_id=f"rebased-resurrection-{basis}",
            ),
            headers=headers,
        )
        assert rebased.status_code == 200
        assert [item["key"] for item in rebased.json()["bookmarked_sentences"]] == [
            "bookmark:b"
        ]

    revived = await db_only_client.put(
        path,
        json=_audiobook_payload(
            track_id=track_id,
            keys=["bookmark:a"],
            base_version=stale.json()["version"],
            mutation_id="explicit-revival",
            revived=["bookmark:a"],
        ),
        headers=headers,
    )
    assert revived.status_code == 200
    assert {item["key"] for item in revived.json()["bookmarked_sentences"]} == {
        "bookmark:a",
        "bookmark:b",
    }


@pytest.mark.asyncio
async def test_audiobook_basket_lookup_retry_does_not_double_count(
    db_only_client, monkeypatch
):
    monkeypatch.setattr(auth_router.settings, "ALLOW_REGISTRATION", True)
    headers = await _auth_headers(db_only_client)
    track_id = "atrk_lookup_chapter"
    scope = _audiobook_scope("rss-book", track_id)
    path = f"/api/study-basket/audiobook/{quote(scope, safe='')}"
    payload = _audiobook_payload(
        track_id=track_id,
        keys=[],
        base_version=0,
        mutation_id="lookup-once",
    )
    payload["lookup_items"] = [
        {
            "key": '["v2","en","word","pivot"]',
            "learning_language": "en",
            "canonical_text": "pivot",
            "kind": "word",
            "text": "pivot",
            "sentence": "We pivot.",
            "sentence_index": 1,
            "source_id": f"stable:{track_id}:1",
            "chapter_id": track_id,
            "media_revision": "media-v1",
            "transcript_revision": "transcript-v1",
            "start_time": 1,
            "end_time": 2,
            "count": 2,
        }
    ]

    saved = await db_only_client.put(path, json=payload, headers=headers)
    assert saved.status_code == 200
    assert saved.json()["lookup_items"][0]["count"] == 2

    retried_payload = {**payload}
    retried_payload["lookup_items"] = [{**payload["lookup_items"][0], "count": 99}]
    retried = await db_only_client.put(path, json=retried_payload, headers=headers)
    assert retried.status_code == 200
    assert retried.json()["version"] == saved.json()["version"]
    assert retried.json()["lookup_items"][0]["count"] == 2
