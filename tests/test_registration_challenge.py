from datetime import UTC, datetime
from types import SimpleNamespace
from urllib.parse import parse_qs
from unittest.mock import AsyncMock

import httpx
import pytest
from fastapi import FastAPI, HTTPException
from pydantic import SecretStr

from app.api.routers.core import auth
from app.services.core import registration_challenge as challenge


@pytest.fixture
def configured(monkeypatch):
    for key, value in {
        "ALLOW_REGISTRATION": True,
        "AUTH_TURNSTILE_REQUIRED": True,
        "TURNSTILE_SITE_KEY": "0x4AAAAAAFqfm32397n2s46R",
        "TURNSTILE_SECRET_KEY": SecretStr("unit-secret-never-a-live-credential"),
        "TURNSTILE_ALLOWED_HOSTNAMES": ["app.noquitlingo.com"],
        "AUTH_CHALLENGE_PAGE_URL": "https://app.noquitlingo.com/auth/bot-check",
        "DEBUG": False,
    }.items():
        monkeypatch.setattr(challenge.settings, key, value)


def provider(monkeypatch, handler):
    real_client = httpx.AsyncClient
    monkeypatch.setattr(
        challenge,
        "httpx",
        SimpleNamespace(
            AsyncClient=lambda **kwargs: real_client(
                transport=httpx.MockTransport(handler), **kwargs
            ),
            HTTPError=httpx.HTTPError,
        ),
    )


@pytest.mark.asyncio
async def test_register_requires_proof_and_rejects_replay_before_account_creation(
    configured, monkeypatch
):
    seen = set()

    def siteverify(request):
        assert str(request.url) == challenge.SITEVERIFY_URL
        form = parse_qs(request.content.decode())
        assert form["secret"] == ["unit-secret-never-a-live-credential"]
        token = form["response"][0]
        success = token not in seen
        seen.add(token)
        return httpx.Response(
            200,
            json={
                "success": success,
                "hostname": "app.noquitlingo.com",
                "action": "registration",
            },
        )

    provider(monkeypatch, siteverify)
    create = AsyncMock(
        return_value=SimpleNamespace(
            id=1,
            email="signup@example.com",
            username="signup",
            avatar_url=None,
            role="user",
            is_active=True,
            created_at=datetime.now(UTC),
        )
    )
    monkeypatch.setattr(auth, "create_user", create)
    app = FastAPI()
    app.include_router(auth.router)
    app.dependency_overrides[auth._auth_retry] = lambda: SimpleNamespace(
        check=AsyncMock(),
        wait=AsyncMock(return_value=0),
        fail=AsyncMock(return_value=60),
    )

    async def no_database():
        yield object()

    app.dependency_overrides[auth.get_db] = no_database
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        body = {
            "email": "signup@example.com",
            "password": "password123",
            "terms_version": "1.0",
        }
        missing = await client.post("/api/auth/register", json=body)
        assert missing.status_code == 429
        assert not seen
        create.assert_not_awaited()
        body["turnstile_token"] = "one-time-proof"
        accepted = await client.post("/api/auth/register", json=body)
        assert accepted.status_code == 201
        assert accepted.json()["email"] == "signup@example.com"
        replay = await client.post("/api/auth/register", json=body)
        assert replay.status_code == 429
        create.assert_awaited_once()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "result",
    [
        {"success": False},
        {"success": 1, "hostname": "app.noquitlingo.com", "action": "registration"},
        {"success": True, "hostname": "attacker.example", "action": "registration"},
        {"success": True, "hostname": "app.noquitlingo.com", "action": "login"},
        [],
    ],
)
async def test_rejects_invalid_siteverify_result(configured, monkeypatch, result):
    provider(monkeypatch, lambda request: httpx.Response(200, json=result))
    with pytest.raises(HTTPException) as caught:
        await challenge.verify_registration_challenge("proof", None)
    assert caught.value.status_code == 403


@pytest.mark.asyncio
@pytest.mark.parametrize("failure", ["timeout", "deadline", "http", "json"])
async def test_provider_failures_close_signup(configured, monkeypatch, failure):
    def siteverify(request):
        if failure == "timeout":
            raise httpx.ReadTimeout("provider unavailable")
        if failure == "deadline":
            raise TimeoutError("operation deadline")
        if failure == "http":
            return httpx.Response(503)
        return httpx.Response(200, text="not-json")

    provider(monkeypatch, siteverify)
    with pytest.raises(HTTPException) as caught:
        await challenge.verify_registration_challenge("proof", None)
    assert caught.value.status_code == 403


@pytest.mark.parametrize(
    "key,value",
    [
        ("TURNSTILE_SECRET_KEY", SecretStr("")),
        ("TURNSTILE_ALLOWED_HOSTNAMES", []),
        ("TURNSTILE_ALLOWED_HOSTNAMES", ["app.noquitlingo.com", "localhost"]),
        ("TURNSTILE_SITE_KEY", "1x00000000000000000000AA"),
        ("AUTH_CHALLENGE_PAGE_URL", "https://other.example/auth/bot-check"),
    ],
)
def test_missing_or_unsafe_config_closes_signup(configured, monkeypatch, key, value):
    monkeypatch.setattr(challenge.settings, key, value)
    result = challenge.registration_status()
    assert not result.registration_allowed
    assert result.turnstile_required
    assert result.turnstile_site_key is None
    assert result.challenge_page_url is None
    assert "unit-secret" not in result.model_dump_json()


def test_status_exposes_only_public_settings(configured):
    result = challenge.registration_status()
    assert result.registration_allowed
    assert result.turnstile_site_key == "0x4AAAAAAFqfm32397n2s46R"
    assert result.challenge_page_url == "https://app.noquitlingo.com/auth/bot-check"
    assert "unit-secret" not in result.model_dump_json()


@pytest.mark.asyncio
async def test_explicit_self_host_opt_out_does_not_call_provider(
    configured, monkeypatch
):
    monkeypatch.setattr(challenge.settings, "AUTH_TURNSTILE_REQUIRED", False)
    monkeypatch.setattr(challenge.settings, "TURNSTILE_SECRET_KEY", SecretStr(""))
    await challenge.verify_registration_challenge(None, None)
    assert challenge.registration_status().registration_allowed
