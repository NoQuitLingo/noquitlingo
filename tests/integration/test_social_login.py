"""Credential-free provider journeys with real HTTP endpoints, JWT checks and database."""

from datetime import UTC, datetime, timedelta
import hashlib
import json
import re
import secrets
from urllib.parse import parse_qs, urlsplit

import pytest
from sqlalchemy import select

from app.config import settings
from app.main import app
from app.models.auth.social_login_orm import SocialIdentity
from app.models.orm import User
from app.services.core import social_providers
from app.services.core.auth import create_token_pair, get_password_hash
from app.services.core.signup_invites import issue_signup_invite
from app.services.policy.contract import Decision, Policies
from tests.helpers.social_provider_fixtures import (
    APPLE_IOS,
    APPLE_WEB,
    SyntheticProviders,
    encode,
)

pytestmark = pytest.mark.integration
ORIGIN = "https://app.example.com"


@pytest.fixture
def provider_edge(monkeypatch):
    fake = SyntheticProviders(ORIGIN)
    for name, value in fake.settings().items():
        monkeypatch.setattr(settings, name, value)
    monkeypatch.setattr(social_providers, "_http", fake.client)
    monkeypatch.setattr(social_providers, "_key_sets", {})
    return fake


async def start(client, provider, channel="web", *, terms_version="1.0"):
    verifier = secrets.token_hex(32)
    response = await client.post(
        "/api/auth/social/start",
        json={
            "provider": provider,
            "channel": channel,
            "challenge": hashlib.sha256(verifier.encode()).hexdigest(),
            **({"terms_version": terms_version} if terms_version is not None else {}),
        },
    )
    assert response.status_code == 200, response.text
    return response.json(), {
        "attempt_id": response.json()["attempt_id"],
        "verifier": verifier,
    }


async def return_from_browser(
    client, provider, started, *, cancelled=False, channel="web", **code_fields
):
    url = urlsplit(started["authorization_url"])
    fields = {key: values[0] for key, values in parse_qs(url.query).items()}
    assert fields["redirect_uri"] == f"{ORIGIN}/api/auth/social/{provider}/callback"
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
    payload = {
        "state": fields["state"],
        **({"error": cancellation} if cancelled else {"code": code}),
    }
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
        assert "Return to LumoraLingo" in response.text
        assert code not in response.text
        assert (
            "location" not in response.headers and "set-cookie" not in response.headers
        )
        return None
    if channel == "android":
        assert response.status_code == 200
        match = re.search(
            r'href="lumoralingo://auth/provider-return\?receipt=([\w-]{43})"',
            response.text,
        )
        assert match and code not in response.text
        return match[1]
    assert response.status_code == 303
    target = urlsplit(response.headers["location"])
    assert code not in response.headers["location"]
    if channel == "ios":
        assert (target.scheme, target.netloc, target.path) == (
            "lumoralingo",
            "auth",
            "/provider-return",
        )
        return parse_qs(target.query)["receipt"][0]
    assert (target.netloc, target.path, target.query) == (
        "app.example.com",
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
    }

    monkeypatch.setattr(settings, "ALLOW_REGISTRATION", False)
    closed = {
        "providers": ["google", "apple"],
        "email_registration_allowed": False,
        "provider_registration_allowed": False,
        "email_invite_signup_available": False,
        "provider_invite_signup_available": False,
    }
    assert (await db_only_client.get(path)).json() == closed

    monkeypatch.setattr(settings, "AUTH_INVITE_SIGNUP_ENABLED", True)
    assert (await db_only_client.get(path)).json() == {
        **closed,
        "provider_invite_signup_available": True,
    }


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
