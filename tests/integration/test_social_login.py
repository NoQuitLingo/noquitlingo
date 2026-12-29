"""Credential-free provider journeys with real HTTP endpoints, JWT checks and database."""

import asyncio
from datetime import UTC, datetime, timedelta
import hashlib
import json
import re
import secrets
from urllib.parse import parse_qs, urlsplit

from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
import pytest
import pytest_asyncio
from sqlalchemy import insert, select
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.api.routers.core.social_login import router
from app.app_factory import register_exception_handlers
from app.config import settings
from app.core.db import Base, get_async_session_factory
from app.core.native_api import NativeApiMiddleware
from app.db.social_login_v2 import downgrade_social_login_v2, upgrade_social_login_v2
from app.main import app
from app.models.auth.social_login_orm import SocialIdentity, SocialLoginAttempt
from app.models.auth.user_orm import AuthRetryLimit
from app.models.core.managed_storage_orm import ManagedObject
from app.models.orm import User
from app.services.core import social_login, social_providers
from app.services.core.auth import create_token_pair, get_password_hash
from app.services.core.signup_invites import issue_signup_invite, revoke_signup_invite
from app.services.policy.contract import Decision, Policies
from tests.helpers import library_runtime
from tests.helpers.social_provider_fixtures import (
    APPLE_IOS,
    APPLE_WEB,
    GOOGLE_CLIENT,
    SyntheticProviders,
    encode,
)

pytestmark = pytest.mark.integration
library_database = library_runtime.library_database
ORIGIN = "https://web.test"
NATIVE = "https://native.test"


@pytest.fixture
def provider_edge(monkeypatch):
    fake = SyntheticProviders(ORIGIN)
    for name, value in fake.settings().items():
        monkeypatch.setattr(settings, name, value)
    monkeypatch.setattr(settings, "AUTH_INVITE_SIGNUP_ENABLED", False)
    monkeypatch.setattr(social_providers, "_http", fake.client)
    monkeypatch.setattr(social_providers, "_key_sets", {})
    return fake


async def start(
    client, provider, channel="web", *, terms_version="1.0", invitation_code=None
):
    verifier = secrets.token_hex(32)
    response = await client.post(
        "/api/auth/social/start",
        json={
            "provider": provider,
            "channel": channel,
            "challenge": hashlib.sha256(verifier.encode()).hexdigest(),
            **({"terms_version": terms_version} if terms_version is not None else {}),
            **(
                {"invitation_code": invitation_code}
                if invitation_code is not None
                else {}
            ),
        },
    )
    assert response.status_code == 200, response.text
    return response.json(), {
        "attempt_id": response.json()["attempt_id"],
        "verifier": verifier,
    }


def browser_payload(
    provider, started, *, origin=ORIGIN, cancelled=False, **code_fields
):
    url = urlsplit(started["authorization_url"])
    fields = {key: values[0] for key, values in parse_qs(url.query).items()}
    assert fields["redirect_uri"] == f"{origin}/api/auth/social/{provider}/callback"
    assert fields["state"] == started["attempt_id"]
    if provider == "google":
        assert (
            url.netloc == "accounts.google.com"
            and fields["code_challenge_method"] == "S256"
        )
    else:
        assert (
            url.netloc == "appleid.apple.com" and fields["response_mode"] == "form_post"
        )
    code = encode(
        json.dumps(
            {
                "nonce": fields["nonce"],
                "challenge": fields.get("code_challenge"),
                **code_fields,
            }
        ).encode()
    )
    cancellation = (
        "access_denied" if provider == "google" else "user_cancelled_authorize"
    )
    return {
        "state": fields["state"],
        **({"error": cancellation} if cancelled else {"code": code}),
    }


async def return_from_browser(
    client, provider, started, *, cancelled=False, channel="web", **code_fields
):
    payload = browser_payload(provider, started, cancelled=cancelled, **code_fields)
    code = payload["error"] if cancelled else payload["code"]
    path = f"/api/auth/social/{provider}/callback"
    response = (
        await client.get(path, params=payload)
        if provider == "google"
        else await client.post(path, data=payload)
    )
    assert "no-store" in response.headers["cache-control"]
    assert response.headers["referrer-policy"] == "no-referrer"
    if channel == "desktop":
        assert response.status_code == 200
        assert "Return to NoQuitLingo" in response.text
        assert code not in response.text
        assert (
            "location" not in response.headers and "set-cookie" not in response.headers
        )
        return None
    if channel == "android":
        assert response.status_code == 200
        match = re.search(
            r'href="noquitlingo://auth/provider-return\?receipt=([\w-]{43})"',
            response.text,
        )
        assert match and code not in response.text
        return match[1]
    assert response.status_code == 303
    target = urlsplit(response.headers["location"])
    assert code not in response.headers["location"]
    if channel == "ios":
        assert (target.scheme, target.netloc, target.path) == (
            "noquitlingo",
            "auth",
            "/provider-return",
        )
        return parse_qs(target.query)["receipt"][0]
    assert (target.netloc, target.path, target.query) == (
        "web.test",
        "/login",
        "mode=add-account",
    )
    return target.fragment.removeprefix("provider-return=")


async def finish(client, payload, **extras):
    return await client.post("/api/auth/social/finish", json={**payload, **extras})


def bearer(tokens):
    return {"Authorization": f"Bearer {tokens['access_token']}"}


@pytest.mark.asyncio
async def test_google_login_handoff_is_single_use_and_keeps_the_subject(
    db_only_client, db_session, provider_edge, monkeypatch
):
    client = db_only_client
    started, proof = await start(client, "google")
    receipt = await return_from_browser(client, "google", started)
    proof["callback_receipt"] = receipt
    assert (await finish(client, proof, verifier="0" * 64)).status_code == 400
    assert (await finish(client, proof, callback_receipt="a" * 43)).status_code == 400
    before = datetime.now(UTC)
    first = await finish(client, proof)
    assert first.status_code == 200, first.text
    acceptance = select(User.terms_version, User.terms_accepted_at).where(
        User.id == first.json()["user_id"]
    )
    version, accepted = (await db_session.execute(acceptance)).one()
    assert version == "1.0"
    assert accepted.tzinfo == UTC and before <= accepted <= datetime.now(UTC)
    assert "set-cookie" not in first.headers
    assert (await finish(client, proof)).status_code == 400
    profile = await client.get("/api/auth/me", headers=bearer(first.json()))
    assert profile.json()["passwordless_provider"] == "google"
    assert profile.json()["is_verified"] is True
    assert profile.json()["id"] == first.json()["user_id"]

    monkeypatch.setattr(settings, "AUTH_SOCIAL_ALLOW_REGISTRATION", False)
    started, proof = await start(client, "google", "ios", terms_version=None)
    receipt = await return_from_browser(
        client,
        "google",
        started,
        channel="ios",
        claims={"email": "different@gmail.com"},
    )
    returning = await finish(client, proof, callback_receipt=receipt)
    assert returning.status_code == 200
    assert returning.json()["user_id"] == first.json()["user_id"]
    assert returning.json()["email"] == first.json()["email"]
    assert (await db_session.execute(acceptance)).one() == (version, accepted)

    started, proof = await start(client, "google")
    receipt = await return_from_browser(
        client, "google", started, claims={"sub": "new-subject"}
    )
    assert (await finish(client, proof, callback_receipt=receipt)).json()[
        "error"
    ] == "auth.social.registration.closed"


@pytest.mark.parametrize("provider", ["google", "apple"])
@pytest.mark.asyncio
async def test_desktop_finishes_the_existing_mobile_account_only_after_callback(
    db_only_client, provider_edge, monkeypatch, provider
):
    client = db_only_client
    started, proof = await start(client, provider, "android")
    receipt = await return_from_browser(client, provider, started, channel="android")
    mobile = await finish(client, proof, callback_receipt=receipt)
    assert mobile.status_code == 200, mobile.text
    subject = mobile.json()["user_id"]

    monkeypatch.setattr(settings, "AUTH_SOCIAL_MOBILE_SCHEME", "")
    providers = await client.get("/api/auth/social/providers?channel=desktop")
    assert provider in providers.json()["providers"]
    assert providers.json()["provider_registration_allowed"] is False

    started, proof = await start(client, provider, "desktop", terms_version=None)
    endpoint = "/api/auth/social/desktop/finish"
    pending = await client.post(endpoint, json=proof)
    assert pending.status_code == 200 and pending.json() is None
    assert (
        await client.post(endpoint, json={**proof, "verifier": "0" * 64})
    ).status_code == 400
    await return_from_browser(client, provider, started, channel="desktop")
    desktop = await client.post(endpoint, json={**proof, "expected_user_id": subject})
    assert desktop.status_code == 200, desktop.text
    assert desktop.json()["user_id"] == subject
    assert desktop.json()["account_created"] is False
    assert "set-cookie" not in desktop.headers
    assert (await client.post(endpoint, json=proof)).status_code == 400

    started, proof = await start(client, provider, "desktop", terms_version=None)
    await return_from_browser(
        client, provider, started, channel="desktop", claims={"sub": "wrong-account"}
    )
    rejected = await client.post(endpoint, json={**proof, "expected_user_id": subject})
    assert rejected.status_code == 403
    assert rejected.json()["error"] == "auth.social.wrong.account"

    started, proof = await start(client, provider, "desktop", terms_version=None)
    await return_from_browser(
        client, provider, started, channel="desktop", cancelled=True
    )
    cancelled = await client.post(endpoint, json=proof)
    assert cancelled.status_code == 400
    assert cancelled.json()["error"] == "auth.social.cancelled"

    started, proof = await start(client, provider, "desktop")
    await return_from_browser(
        client, provider, started, channel="desktop", claims={"sub": "unknown-account"}
    )
    unknown = await client.post(endpoint, json=proof)
    assert unknown.status_code == 403
    assert unknown.json()["error"] == "auth.social.registration.closed"


@pytest.mark.parametrize(
    ("provider", "version", "expected"),
    [("google", None, 409), ("apple", "0.9", 409), ("apple", "1.0", 200)],
)
@pytest.mark.asyncio
async def test_provider_signup_uses_version_bound_to_browser_attempt(
    db_only_client, db_session, provider_edge, provider, version, expected
):
    client = db_only_client
    started, proof = await start(client, provider, terms_version=version)
    assert await db_session.scalar(select(User.id).limit(1)) is None
    receipt = await return_from_browser(client, provider, started)
    # The callback receipt is bound to the original attempt. A finish payload
    # cannot claim to have displayed a newer version.
    invalid = await finish(client, proof, callback_receipt=receipt, terms_version="1.0")
    assert invalid.status_code == 422
    assert "no-store" in invalid.headers["cache-control"]
    assert receipt not in invalid.text and proof["verifier"] not in invalid.text
    before = datetime.now(UTC)
    result = await finish(client, proof, callback_receipt=receipt)
    assert result.status_code == expected
    if expected == 409:
        assert result.json()["error"] == "auth.terms.version.required"
        assert await db_session.scalar(select(User.id).limit(1)) is None
        assert await db_session.scalar(select(SocialIdentity.user_id).limit(1)) is None
    else:
        user = await db_session.get(User, result.json()["user_id"])
        assert user.terms_version == "1.0"
        assert user.terms_accepted_at.tzinfo == UTC
        assert before <= user.terms_accepted_at <= datetime.now(UTC)


@pytest.mark.parametrize(
    "code_fields",
    [
        {"claims": {"aud": "another-client"}},
        {"claims": {"nonce": "different-attempt"}},
        {"bad_signature": True},
    ],
)
@pytest.mark.asyncio
async def test_google_rejects_invalid_signed_identity(
    db_only_client, provider_edge, code_fields
):
    started, proof = await start(db_only_client, "google")
    receipt = await return_from_browser(
        db_only_client, "google", started, **code_fields
    )
    response = await finish(db_only_client, proof, callback_receipt=receipt)
    assert response.status_code == 400
    assert response.json()["error"] == "auth.social.invalid"


@pytest.mark.asyncio
async def test_google_does_not_link_an_existing_password_account(
    db_only_client, db_session, provider_edge
):
    user = User(
        email="Fixture-Provider@Gmail.com",
        hashed_password=get_password_hash("DoNotLink345!"),
    )
    db_session.add(user)
    await db_session.flush()
    started, proof = await start(db_only_client, "google")
    receipt = await return_from_browser(db_only_client, "google", started)
    result = await finish(db_only_client, proof, callback_receipt=receipt)
    assert result.status_code == 409
    assert result.json()["error"] == "auth.social.existing.account"
    assert (
        await db_session.scalar(
            select(SocialIdentity).where(SocialIdentity.user_id == user.id)
        )
        is None
    )
    assert (
        await db_only_client.get(
            "/api/auth/me", headers=bearer(create_token_pair(user))
        )
    ).json()["passwordless_provider"] is None


@pytest.mark.asyncio
async def test_apple_native_and_browser_share_subject_but_not_audience(
    db_only_client, db_session, provider_edge
):
    client = db_only_client
    started, proof = await start(client, "apple", "ios")
    assert started["authorization_url"] is None
    wrong_client = encode(
        json.dumps({"nonce": started["nonce"], "claims": {"aud": APPLE_WEB}}).encode()
    )
    assert (await finish(client, proof, native_code=wrong_client)).status_code == 400
    started, proof = await start(client, "apple", "ios")
    native_code = encode(json.dumps({"nonce": started["nonce"]}).encode())
    before = datetime.now(UTC)
    first = await finish(client, proof, native_code=native_code)
    assert first.status_code == 200, first.text
    user = await db_session.get(User, first.json()["user_id"])
    assert user.terms_version == "1.0"
    assert user.terms_accepted_at.tzinfo == UTC
    assert before <= user.terms_accepted_at <= datetime.now(UTC)
    profile = await client.get("/api/auth/me", headers=bearer(first.json()))
    assert profile.json()["passwordless_provider"] == "apple"
    assert profile.json()["email"].endswith("@privaterelay.appleid.com")

    user_id = first.json()["user_id"]
    started, proof = await start(client, "apple", "desktop")
    await return_from_browser(
        client, "apple", started, channel="desktop", claims={"email": None}
    )
    linked = await client.post(
        "/api/auth/social/desktop/finish",
        json={**proof, "expected_user_id": user_id},
    )
    assert linked.status_code == 200
    assert linked.json()["user_id"] == user_id
    assert provider_edge.exchanged[-2:] == [("apple", APPLE_IOS), ("apple", APPLE_WEB)]

    identity = await db_session.get(SocialIdentity, ("apple", "fixture-apple"))
    assert "fixture-refresh" not in identity.revocation_tokens
    assert await social_providers.revoke_apple(identity.revocation_tokens)
    assert set(provider_edge.revoked) == {
        (aud, f"fixture-refresh-{aud}") for aud in (APPLE_IOS, APPLE_WEB)
    }

    started, proof = await start(client, "apple")
    receipt = await return_from_browser(
        client, "apple", started, claims={"sub": "wrong-apple-account"}
    )
    mismatch = await finish(
        client, proof, callback_receipt=receipt, expected_user_id=user_id
    )
    assert mismatch.status_code == 403
    assert mismatch.json()["error"] == "auth.social.wrong.account"


@pytest.mark.parametrize("provider", ["apple", "google"])
@pytest.mark.asyncio
async def test_mobile_provider_creation_requires_an_invite_but_returning_login_does_not(
    db_only_client, db_session, provider_edge, monkeypatch, provider
):
    # Invite mode wins even if a stale configuration still enables public signup.
    monkeypatch.setattr(settings, "AUTH_INVITE_SIGNUP_ENABLED", True)
    client = db_only_client
    code = await issue_signup_invite(db_session, valid_for=timedelta(hours=1))
    provider_email = None if provider == "apple" else "tester@gmail.com"

    async def submit(*, invite=None, terms_version=None, email=None):
        channel = "ios" if provider == "apple" else "android"
        started, proof = await start(
            client, provider, channel, terms_version=terms_version
        )
        claims = {"email": email} if email is not None else {}
        if provider == "apple":
            proof["native_code"] = encode(
                json.dumps({"nonce": started["nonce"], "claims": claims}).encode()
            )
        else:
            proof["callback_receipt"] = await return_from_browser(
                client, provider, started, channel=channel, claims=claims
            )
        return await finish(client, proof, invitation_code=invite)

    missing = await submit(terms_version="1.0", email=provider_email)
    assert (
        missing.status_code == 403 and missing.json()["error"] == "auth.invite.required"
    )
    invalid_terms = await submit(invite=code, terms_version="0.9", email=provider_email)
    assert invalid_terms.status_code == 409
    assert await db_session.scalar(select(User.id)) is None

    first = await submit(invite=code, terms_version="1.0", email=provider_email)
    assert first.status_code == 200, first.text
    assert first.json()["account_created"] is True
    user_id = first.json()["user_id"]
    if provider == "apple":
        assert first.json()["email"].endswith("@privaterelay.appleid.com")
        # The same code cannot subsequently be used by the password path.
        replay = await client.post(
            "/api/auth/register",
            json={
                "email": "another@example.com",
                "password": "abc12345",
                "terms_version": "1.0",
                "invitation_code": code,
            },
        )
        assert (
            replay.status_code == 403
            and replay.json()["error"] == "auth.invite.invalid"
        )
    else:
        assert first.json()["email"] == provider_email
    returning = await submit()
    assert returning.status_code == 200 and returning.json()["user_id"] == user_id
    assert returning.json()["account_created"] is False
    user = await db_session.get(User, user_id)
    assert user.terms_version == "1.0" and user.terms_accepted_at is not None


@pytest.mark.asyncio
async def test_browser_signup_binds_invitation_across_redirect_and_rechecks_on_finish(
    db_only_client, db_session, provider_edge, monkeypatch
):
    monkeypatch.setattr(settings, "AUTH_INVITE_SIGNUP_ENABLED", True)
    client = db_only_client
    original = await issue_signup_invite(db_session, valid_for=timedelta(hours=1))
    replacement = await issue_signup_invite(db_session, valid_for=timedelta(hours=1))
    await db_session.commit()
    started, proof = await start(client, "google", invitation_code=original)
    assert original not in json.dumps(started)
    assert await revoke_signup_invite(db_session, original)
    await db_session.commit()
    receipt = await return_from_browser(client, "google", started)
    # A second code cannot replace the one bound to this browser attempt.
    rejected = await finish(
        client, proof, callback_receipt=receipt, invitation_code=replacement
    )
    assert (
        rejected.status_code == 403
        and rejected.json()["error"] == "auth.invite.invalid"
    )
    assert await db_session.scalar(select(User.id)) is None

    started, proof = await start(client, "google", invitation_code=replacement)
    receipt = await return_from_browser(client, "google", started)
    accepted = await finish(client, proof, callback_receipt=receipt)
    assert accepted.status_code == 200 and accepted.json()["account_created"] is True
    assert not await revoke_signup_invite(db_session, replacement)


@pytest.mark.parametrize("channel", ["android", "web"])
@pytest.mark.asyncio
async def test_invitation_continuation_is_retryable_and_single_use(
    db_only_client, db_session, provider_edge, monkeypatch, channel
):
    monkeypatch.setattr(settings, "AUTH_INVITE_SIGNUP_ENABLED", True)
    client = db_only_client
    started, proof = await start(client, "google", channel, terms_version=None)
    receipt = await return_from_browser(client, "google", started, channel=channel)
    challenge = await finish(
        client, proof, callback_receipt=receipt, allow_invitation_continuation=True
    )
    assert challenge.status_code == 200, challenge.text
    assert set(challenge.json()) == {"continuation_id", "provider"}
    assert challenge.json()["provider"] == "google"
    assert await db_session.scalar(select(User.id)) is None

    path = "/api/auth/social/continue-signup"
    payload = {
        "continuation_id": challenge.json()["continuation_id"],
        "verifier": proof["verifier"],
        "terms_version": "1.0",
        "invitation_code": await issue_signup_invite(
            db_session, valid_for=timedelta(hours=1)
        ),
    }
    wrong = await client.post(path, json={**payload, "verifier": "0" * 64})
    assert wrong.status_code == 400
    rejected = await client.post(path, json={**payload, "invitation_code": "x" * 32})
    assert (
        rejected.status_code == 403
        and rejected.json()["error"] == "auth.invite.invalid"
    )
    old_terms = await client.post(path, json={**payload, "terms_version": "0.9"})
    assert old_terms.status_code == 409
    assert await db_session.scalar(select(User.id)) is None

    accepted = await client.post(path, json=payload)
    assert accepted.status_code == 200 and accepted.json()["account_created"] is True
    assert (await client.post(path, json=payload)).status_code == 400
    assert provider_edge.exchanged == [("google", GOOGLE_CLIENT)]


@pytest.mark.asyncio
async def test_registration_policy_failure_rolls_back_signup_but_not_the_handoff(
    db_only_client, db_session, provider_edge, monkeypatch
):
    client = db_only_client
    monkeypatch.setattr(settings, "AUTH_INVITE_SIGNUP_ENABLED", True)
    staged = []

    class Policy:
        available = False

        async def admit(self, *, event, context, db):
            staged.append(
                (
                    event,
                    await db.scalar(select(SocialIdentity.provider)),
                    context.signup_method,
                    context.provider,
                    context.invitation_applied,
                )
            )
            if not self.available:
                raise RuntimeError("private provider failure")
            return Decision()

    async def web_proof():
        started, proof = await start(client, "apple")
        proof["callback_receipt"] = await return_from_browser(client, "apple", started)
        return proof

    policy = Policy()
    monkeypatch.setattr(
        app.state, "policies", Policies(registration=policy), raising=False
    )
    code = await issue_signup_invite(db_session, valid_for=timedelta(hours=1))
    proof = await web_proof()
    rejected = await finish(client, proof, invitation_code=code)
    assert rejected.status_code == 503
    assert "private provider failure" not in rejected.text
    assert await db_session.scalar(select(User.id)) is None
    assert await db_session.scalar(select(SocialIdentity.user_id)) is None
    replay = await finish(client, proof, invitation_code=code)
    assert replay.status_code == 400

    policy.available = True
    started, proof = await start(client, "apple", "ios")
    native_code = encode(json.dumps({"nonce": started["nonce"]}).encode())
    first = await finish(client, proof, native_code=native_code, invitation_code=code)
    assert first.status_code == 200, first.text
    assert first.json()["account_created"] is True

    policy.available = False
    returning = await finish(client, await web_proof())
    assert returning.status_code == 200, returning.text
    assert returning.json()["user_id"] == first.json()["user_id"]
    assert returning.json()["account_created"] is False
    assert staged == [("registration", "apple", "social", "apple", True)] * 2


@pytest.mark.asyncio
async def test_discovery_advertises_email_and_provider_signup_separately(
    db_only_client, provider_edge, monkeypatch
):
    monkeypatch.setattr(settings, "AUTH_TURNSTILE_REQUIRED", True)
    monkeypatch.setattr(settings, "TURNSTILE_SITE_KEY", "")
    path = "/api/auth/social/providers?channel=ios"
    assert (await db_only_client.get(path)).json() == {
        "providers": ["google", "apple"],
        "email_registration_allowed": False,
        "provider_registration_allowed": True,
        "email_invite_signup_available": False,
        "provider_invite_signup_available": False,
        "invite_continuation_available": False,
    }

    monkeypatch.setattr(settings, "ALLOW_REGISTRATION", False)
    closed = {
        "providers": ["google", "apple"],
        "email_registration_allowed": False,
        "provider_registration_allowed": False,
        "email_invite_signup_available": False,
        "provider_invite_signup_available": False,
        "invite_continuation_available": False,
    }
    assert (await db_only_client.get(path)).json() == closed

    monkeypatch.setattr(settings, "AUTH_INVITE_SIGNUP_ENABLED", True)
    assert (await db_only_client.get(path)).json() == {
        **closed,
        "provider_invite_signup_available": True,
        "invite_continuation_available": True,
    }
    web = await db_only_client.get("/api/auth/social/providers?channel=web")
    assert web.json()["invite_continuation_available"] is True
    desktop = await db_only_client.get("/api/auth/social/providers?channel=desktop")
    assert desktop.json()["invite_continuation_available"] is False


@pytest.mark.asyncio
async def test_cancel_and_unconfigured_providers_do_not_exchange_or_sign_in(
    db_only_client, db_session, provider_edge, monkeypatch
):
    client = db_only_client
    assert (await client.get("/api/auth/social/providers?channel=web")).json()[
        "providers"
    ] == ["google", "apple"]
    started, proof = await start(client, "apple")
    receipt = await return_from_browser(client, "apple", started, cancelled=True)
    assert (await finish(client, proof, callback_receipt=receipt)).json()[
        "error"
    ] == "auth.social.cancelled"
    assert provider_edge.exchanged == []
    assert await db_session.scalar(select(User.id).limit(1)) is None
    monkeypatch.setattr(settings, "AUTH_SOCIAL_PUBLIC_ORIGIN", "")
    discovery = (await client.get("/api/auth/social/providers?channel=ios")).json()
    assert discovery["providers"] == []
    assert discovery["provider_registration_allowed"] is False
    not_configured = await client.post(
        "/api/auth/social/start",
        json={"provider": "apple", "channel": "ios", "challenge": "0" * 64},
    )
    assert not_configured.status_code == 503


@pytest_asyncio.fixture(loop_scope="function")
async def social_clients(library_database, provider_edge, monkeypatch):
    """Fresh ASGI and SQL owners sharing only the disposable database and settings."""
    engine, _ = library_database
    models = (ManagedObject, User, AuthRetryLimit, SocialIdentity, SocialLoginAttempt)
    async with engine.begin() as conn:
        await conn.run_sync(
            Base.metadata.create_all, tables=[model.__table__ for model in models]
        )
    monkeypatch.setattr(settings, "AUTH_SOCIAL_NATIVE_PUBLIC_ORIGIN", NATIVE)
    provider_edge.origin = NATIVE

    def client(origin=NATIVE):
        sessions = async_sessionmaker(engine, expire_on_commit=False, autoflush=False)
        service = FastAPI()
        register_exception_handlers(service)
        service.include_router(router)
        service.add_middleware(
            NativeApiMiddleware, native_origin=NATIVE, web_origin=ORIGIN
        )
        service.dependency_overrides[get_async_session_factory] = lambda: sessions
        return AsyncClient(transport=ASGITransport(app=service), base_url=origin)

    return client


def rejected_callback(response, *, native=True):
    assert response.status_code == 400
    assert "location" not in response.headers and "set-cookie" not in response.headers
    assert "no-store" in response.headers["cache-control"]
    assert response.headers["referrer-policy"] == "no-referrer"
    if native:
        assert "html" not in response.headers["content-type"]
    assert "noquitlingo://" not in response.text


@pytest.mark.asyncio
async def test_wrong_surface_cannot_claim_web_or_native_desktop_after_restart(
    social_clients, provider_edge, library_database, monkeypatch
):
    google = "/api/auth/social/google/callback"
    desktop = "/api/auth/social/desktop/finish"
    async with social_clients(ORIGIN) as web, social_clients() as native:
        discovery = "/api/auth/social/providers?channel=web"
        assert (await native.get(discovery)).json()["providers"] == []
        assert (await web.get(discovery)).json()["providers"] == ["google", "apple"]
        options = await native.get("/api/auth/social/providers?channel=desktop")
        assert options.json()["providers"] == ["google", "apple"]
        assert options.json()["provider_registration_allowed"] is False
        unsupported = await native.post(
            "/api/auth/social/start",
            json={"provider": "google", "channel": "web", "challenge": "a" * 64},
        )
        assert unsupported.status_code == 503
        invalid = await native.post(desktop, json={"verifier": "private-proof"})
        assert invalid.status_code == 422 and "private-proof" not in invalid.text
        assert "no-store" in invalid.headers["cache-control"]

        # Enrol on the website. A forged forwarding header cannot select a popup.
        provider_edge.origin = ORIGIN
        started, proof = await start(web, "google")
        rejected_callback(
            await native.get(
                google,
                params=browser_payload("google", started),
                headers={"X-Forwarded-Host": "web.test"},
            )
        )
        receipt = await return_from_browser(web, "google", started)
        assert (
            await finish(native, proof, callback_receipt=receipt)
        ).status_code == 400
        account = await finish(web, proof, callback_receipt=receipt)
        assert account.status_code == 200
        provider_edge.origin = NATIVE

        started, proof = await start(native, "google", "desktop", terms_version=None)
        payload = browser_payload("google", started, origin=NATIVE)
        wrong = await web.get(
            google, params=payload, headers={"X-Forwarded-Host": "native.test"}
        )
        rejected_callback(wrong, native=False)
        assert payload["code"] not in wrong.text and payload["state"] not in wrong.text
        rejected_callback(
            await native.post("/api/auth/social/apple/callback", data=payload)
        )
        rejected_callback(
            await native.get(google, params={**payload, "state": "z" * 43})
        )
        for field, value in (
            ("AUTH_SOCIAL_GOOGLE_CLIENT_ID", "other-client"),
            ("AUTH_SOCIAL_NATIVE_PUBLIC_ORIGIN", "https://other.test"),
        ):
            with monkeypatch.context() as changed:
                changed.setattr(settings, field, value)
                rejected_callback(await native.get(google, params=payload))
        pending = await native.post(desktop, json=proof)
        assert pending.status_code == 200 and pending.json() is None
        callback = await native.get(google, params=payload)
        assert callback.status_code == 303 and callback.content == b""
        assert callback.headers["location"] == "noquitlingo://auth/complete"
        assert "set-cookie" not in callback.headers
        assert "no-store" in callback.headers["cache-control"]
        rejected_callback(await native.get(google, params=payload))
        assert (await web.post(desktop, json=proof)).status_code == 400
        with monkeypatch.context() as changed:
            changed.setattr(settings, "AUTH_SOCIAL_GOOGLE_CLIENT_ID", "other-client")
            assert (await native.post(desktop, json=proof)).status_code == 503
        assert (
            await native.post(desktop, json={**proof, "verifier": "0" * 64})
        ).status_code == 400

    # No deep link needs to be opened. Reopen SQL and build separate API workers.
    engine, _ = library_database
    await engine.dispose()
    monkeypatch.setattr(social_providers, "_key_sets", {})
    # The admitted listener is the same; a new default may not rewrite the token POST.
    monkeypatch.setattr(
        settings, "AUTH_SOCIAL_NATIVE_PUBLIC_ORIGIN", "https://next.test"
    )
    async with social_clients() as first, social_clients() as second:
        results = await asyncio.gather(
            first.post(desktop, json=proof), second.post(desktop, json=proof)
        )
        assert sorted(result.status_code for result in results) == [200, 400]
        session = next(result.json() for result in results if result.status_code == 200)
        assert session["user_id"] == account.json()["user_id"]
        assert session["account_created"] is False
        assert (await first.post(desktop, json=proof)).status_code == 400
    assert provider_edge.exchanged == [("google", GOOGLE_CLIENT)] * 2


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("provider", "channel"), [("google", "ios"), ("apple", "android")]
)
async def test_native_mobile_requires_one_bound_receipt(
    social_clients, provider, channel
):
    async with social_clients() as native, social_clients(ORIGIN) as web:
        started, proof = await start(native, provider, channel)
        payload = browser_payload(provider, started, origin=NATIVE)
        path = f"/api/auth/social/{provider}/callback"
        callback = (
            await native.get(path, params=payload)
            if provider == "google"
            else await native.post(path, data=payload)
        )
        assert callback.status_code == 303 and callback.content == b""
        match = re.fullmatch(
            r"noquitlingo://auth/provider-return\?receipt=([A-Za-z0-9_-]{43})",
            callback.headers["location"],
        )
        assert match and "no-store" in callback.headers["cache-control"]
        proof["callback_receipt"] = match[1]
        assert (await finish(web, proof)).status_code == 400
        assert (await finish(native, proof, verifier="x" * 32)).status_code == 400
        assert (await finish(native, proof)).status_code == 200
        assert (await finish(native, proof)).status_code == 400


@pytest.mark.asyncio
async def test_native_apple_sheet_rejects_browser_and_other_surface(
    social_clients, provider_edge
):
    async with social_clients() as native, social_clients(ORIGIN) as web:
        started, proof = await start(native, "apple", "ios")
        assert started["authorization_url"] is None and started["nonce"]
        code = encode(json.dumps({"nonce": started["nonce"]}).encode())
        rejected_callback(
            await native.post(
                "/api/auth/social/apple/callback",
                data={"state": proof["attempt_id"], "code": code},
            )
        )
        assert (await finish(web, proof, native_code=code)).status_code == 400
        assert (await finish(native, proof, native_code=code)).status_code == 200
    assert provider_edge.exchanged == [("apple", APPLE_IOS)]


@pytest.mark.asyncio
async def test_native_failed_or_expired_callbacks_never_launch_or_sign_in(
    social_clients, provider_edge, monkeypatch
):
    now = datetime.now(UTC)
    monkeypatch.setattr(social_login, "utc_now", lambda: now)
    callback = "/api/auth/social/google/callback"
    desktop = "/api/auth/social/desktop/finish"
    async with social_clients() as native:
        for error, expected in (
            ("access_denied", "auth.social.cancelled"),
            ("server_error", "auth.social.unavailable"),
        ):
            _, proof = await start(native, "google", "desktop")
            response = await native.get(
                callback, params={"state": proof["attempt_id"], "error": error}
            )
            rejected_callback(response)
            assert proof["attempt_id"] not in response.text
            assert error not in response.text
            poll = await native.post(desktop, json=proof)
            assert poll.json()["error"] == expected
        started, proof = await start(native, "google", "android")
        returned = await native.get(
            callback, params=browser_payload("google", started, origin=NATIVE)
        )
        receipt = parse_qs(urlsplit(returned.headers["location"]).query)["receipt"][0]
        waiting, desktop_proof = await start(native, "google", "desktop")
        now += timedelta(minutes=2)
        assert (
            await finish(native, proof, callback_receipt=receipt)
        ).status_code == 400
        now += timedelta(minutes=8)
        rejected_callback(
            await native.get(
                callback, params=browser_payload("google", waiting, origin=NATIVE)
            )
        )
        assert (await native.post(desktop, json=desktop_proof)).status_code == 400
    assert provider_edge.exchanged == []


@pytest.mark.asyncio
async def test_upgrade_never_guesses_a_surface_for_an_old_handoff(
    social_clients, library_database, provider_edge
):
    engine, _ = library_database
    proof = {"attempt_id": "a" * 43, "verifier": "b" * 64}
    async with engine.begin() as conn:
        await conn.run_sync(downgrade_social_login_v2)
        await conn.execute(
            insert(SocialLoginAttempt.__table__).values(
                id=proof["attempt_id"],
                provider="google",
                channel="desktop",
                nonce="n" * 43,
                challenge=hashlib.sha256(proof["verifier"].encode()).hexdigest(),
                expires_at=datetime.now(UTC) + timedelta(minutes=5),
            )
        )
        await conn.run_sync(upgrade_social_login_v2)
    for origin in (ORIGIN, NATIVE):
        async with social_clients(origin) as client:
            rejected_callback(
                await client.get(
                    "/api/auth/social/google/callback",
                    params={"state": proof["attempt_id"], "code": "legacy-code"},
                ),
                native=origin == NATIVE,
            )
            poll = await client.post("/api/auth/social/desktop/finish", json=proof)
            assert poll.status_code == 400
    assert provider_edge.exchanged == []
