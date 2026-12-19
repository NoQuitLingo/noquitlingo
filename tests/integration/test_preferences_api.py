from __future__ import annotations

import uuid

import pytest

from app.api.routers.core import auth as auth_router


pytestmark = pytest.mark.integration


async def _auth_headers(db_only_client, monkeypatch) -> dict[str, str]:
    monkeypatch.setattr(auth_router.settings, "ALLOW_REGISTRATION", True)
    email = f"preferences-{uuid.uuid4().hex}@example.com"
    password = "abc12345"
    register_response = await db_only_client.post(
        "/api/auth/register",
        json={
            "email": email,
            "password": password,
            "username": "preferences_user",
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


@pytest.mark.asyncio
async def test_preferences_defaults(db_only_client, monkeypatch):
    headers = await _auth_headers(db_only_client, monkeypatch)

    response = await db_only_client.get("/api/settings/preferences", headers=headers)

    assert response.status_code == 200
    data = response.json()
    assert data["schema_version"] == 1
    assert data["revision"] == 0
    assert data["preferences"]["betaFeaturesEnabled"] is False
    assert data["preferences"]["theme"] == "system"
    assert data["preferences"]["uiLocalePreference"] == "system"
    assert data["preferences"]["autoPronounce"] is True
    assert data["preferences"]["podcastClipShakeEnabled"] is True
    assert data["preferences"]["podcastClipShakeStrength"] == 3
    assert data["preferences"]["lookupPronunciationSource"] == "client"
    assert data["preferences"]["lookupPronunciationServerProvider"] == "default"
    assert (
        data["preferences"]["readingWordWiseIncludeUnhighlightedCollocations"] is False
    )
    assert data["preferences"]["collocationDisplayLevel"] == "core"
    assert data["preferences"]["contextualLookupMaxTurns"] == 10
    assert data["preferences"]["learningLanguage"] == "en"
    assert data["preferences"]["unclearMarkRevealContextOnFinalReplay"] is True
    assert "backendBaseUrl" not in data["preferences"]
    assert "podcastSubtitleOffsetSeconds" not in data["preferences"]


@pytest.mark.asyncio
async def test_preferences_patch_valid_keys(db_only_client, monkeypatch):
    headers = await _auth_headers(db_only_client, monkeypatch)

    response = await db_only_client.patch(
        "/api/settings/preferences",
        json={
            "base_revision": 0,
            "changes": {
                "betaFeaturesEnabled": True,
                "liveAssistantModel": "gpt-realtime-2.1",
                "theme": "system",
                "uiLocalePreference": "ar-SA",
                "explanationLocale": "th-TH",
                "podcastSpeed": 1.25,
                "podcastClipShakeStrength": 4,
                "lookupPronunciationSource": "server",
                "lookupPronunciationServerProvider": "kitten",
                "collocationDisplayLevel": "full",
                "contextualLookupMaxTurns": 7,
                "learningLanguage": " EN ",
                "unclearMarkRevealContextOnFinalReplay": False,
            },
        },
        headers=headers,
    )

    assert response.status_code == 200
    data = response.json()
    assert data["revision"] == 1
    assert data["preferences"]["betaFeaturesEnabled"] is True
    assert data["preferences"]["theme"] == "system"
    assert data["preferences"]["uiLocalePreference"] == "ar-SA"
    assert data["preferences"]["explanationLocale"] == "th-TH"
    assert data["preferences"]["podcastSpeed"] == 1.25
    subsequent_client = await db_only_client.get(
        "/api/settings/preferences", headers=headers
    )
    assert (
        subsequent_client.json()["preferences"]["lookupPronunciationSource"] == "server"
    )
    assert (
        subsequent_client.json()["preferences"]["lookupPronunciationServerProvider"]
        == "kitten"
    )
    assert (
        subsequent_client.json()["preferences"]["liveAssistantModel"]
        == "gpt-realtime-2.1"
    )
    assert subsequent_client.json()["preferences"]["podcastClipShakeStrength"] == 4
    assert data["field_updated_at"]["lookupPronunciationSource"]
    assert data["field_updated_at"]["lookupPronunciationServerProvider"]
    assert data["preferences"]["collocationDisplayLevel"] == "full"
    assert data["preferences"]["contextualLookupMaxTurns"] == 7
    assert data["preferences"]["learningLanguage"] == "en"
    assert data["preferences"]["unclearMarkRevealContextOnFinalReplay"] is False
    assert data["field_updated_at"]["podcastSpeed"]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "key",
    [
        "betaFeaturesEnabled",
        "podcastClipShakeEnabled",
        "readingWordWiseIncludeUnhighlightedCollocations",
    ],
)
async def test_boolean_preference_persists_for_subsequent_clients(
    db_only_client, monkeypatch, key
):
    headers = await _auth_headers(db_only_client, monkeypatch)
    for revision, value in enumerate((True, False), start=1):
        saved = await db_only_client.patch(
            "/api/settings/preferences",
            json={"changes": {key: value}},
            headers=headers,
        )
        assert saved.status_code == 200
        fetched = await db_only_client.get("/api/settings/preferences", headers=headers)
        assert fetched.status_code == 200
        data = fetched.json()
        assert data["preferences"][key] is value
        assert data["revision"] == revision
        assert data["field_updated_at"][key]
        assert data["preferences"]["readingWordWiseEnabled"] is False
        assert data["preferences"]["collocationDisplayLevel"] == "core"


@pytest.mark.asyncio
async def test_preferences_ignores_retired_podcast_offset(db_only_client, monkeypatch):
    headers = await _auth_headers(db_only_client, monkeypatch)

    response = await db_only_client.patch(
        "/api/settings/preferences",
        json={"changes": {"podcastSubtitleOffsetSeconds": 1.2}},
        headers=headers,
    )

    assert response.status_code == 200
    data = response.json()
    assert data["revision"] == 0
    assert "podcastSubtitleOffsetSeconds" not in data["preferences"]
    assert "podcastSubtitleOffsetSeconds" not in data["field_updated_at"]


@pytest.mark.asyncio
async def test_preferences_reject_unknown_and_local_only_keys(
    db_only_client, monkeypatch
):
    headers = await _auth_headers(db_only_client, monkeypatch)

    for key in (
        "unknownPreference",
        "backendBaseUrl",
        "podcastProxyPlaybackEnabled",
        "lastReviewMode",
    ):
        response = await db_only_client.patch(
            "/api/settings/preferences",
            json={"changes": {key: "bad"}},
            headers=headers,
        )
        assert response.status_code == 422


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "changes",
    [
        {"betaFeaturesEnabled": "true"},
        {"liveAssistantModel": "unlisted-model"},
        {"podcastClipShakeEnabled": "false"},
        {"podcastClipShakeStrength": 0},
        {"podcastClipShakeStrength": 6},
        {"podcastClipShakeStrength": 2.5},
        {"podcastClipShakeStrength": True},
        {"theme": "auto"},
        {"lookupPronunciationSource": "auto"},
        {"lookupPronunciationSource": ["server"]},
        {"lookupPronunciationServerProvider": "https://untrusted.example"},
        {"lookupPronunciationServerProvider": None},
        {"uiLocalePreference": "en-GB"},
        {"explanationLocale": "en-GB"},
        {"collocationDisplayLevel": "expert"},
        {"readingWordWiseIncludeUnhighlightedCollocations": "true"},
        {"readingWordWiseIncludeUnhighlightedCollocations": 1},
        {"readingWordWiseIncludeUnhighlightedCollocations": None},
        {"contextualLookupMaxTurns": 0},
        {"contextualLookupMaxTurns": 11},
        {"contextualLookupMaxTurns": 2.5},
    ],
)
async def test_preferences_reject_invalid_value(db_only_client, monkeypatch, changes):
    headers = await _auth_headers(db_only_client, monkeypatch)

    response = await db_only_client.patch(
        "/api/settings/preferences",
        json={"changes": changes},
        headers=headers,
    )

    assert response.status_code == 422


@pytest.mark.asyncio
async def test_preferences_reject_unsupported_learning_language(
    db_only_client, monkeypatch
):
    headers = await _auth_headers(db_only_client, monkeypatch)

    response = await db_only_client.patch(
        "/api/settings/preferences",
        json={"changes": {"learningLanguage": "pt-br"}},
        headers=headers,
    )

    assert response.status_code == 422


@pytest.mark.asyncio
async def test_preferences_stale_base_revision_is_advisory(db_only_client, monkeypatch):
    headers = await _auth_headers(db_only_client, monkeypatch)

    first = await db_only_client.patch(
        "/api/settings/preferences",
        json={"base_revision": 0, "changes": {"autoPronounce": False}},
        headers=headers,
    )
    assert first.status_code == 200

    second = await db_only_client.patch(
        "/api/settings/preferences",
        json={
            "base_revision": 0,
            "changes": {"markerModePrefetchExplanation": False},
        },
        headers=headers,
    )

    assert second.status_code == 200
    data = second.json()
    assert data["revision"] == 2
    assert data["preferences"]["autoPronounce"] is False
    assert data["preferences"]["markerModePrefetchExplanation"] is False
