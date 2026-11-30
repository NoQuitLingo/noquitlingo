"""Persisted, one-use provider sign-in transactions and first-login enrolment."""

import hashlib
import json
import secrets
from dataclasses import dataclass
from datetime import timedelta

from pydantic import EmailStr, TypeAdapter, ValidationError
from sqlalchemy import delete, func, select, update
from sqlalchemy.exc import IntegrityError

from app.config import settings
from app.core.datetime_utils import utc_now
from app.core.db import open_async_session
from app.db.upsert import with_for_update_if_supported
from app.models.auth.auth_schemas import (
    SocialLoginFinish,
    SocialLoginStart,
    SocialLoginStarted,
)
from app.models.auth.social_login_orm import SocialIdentity, SocialLoginAttempt
from app.models.auth.user_orm import User
from app.services.core import social_providers as upstream
from app.services.core.auth import AuthenticatedUser
from app.services.core.email_verification import email_verification_available
from app.services.core.signup_invites import (
    consume_signup_invite,
    invite_signup_enabled,
    require_invitation_code,
)
from app.services.core.signup_terms import require_signup_terms

EMAIL = TypeAdapter(EmailStr)
ATTEMPT_TTL = timedelta(minutes=10)


@dataclass(frozen=True)
class SocialLoginResult:
    user: AuthenticatedUser
    send_verification: bool
    account_created: bool


def digest(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


async def start(sessions, request: SocialLoginStart) -> SocialLoginStarted:
    config = upstream.provider_config(request.provider, request.channel)
    if config is None:
        raise upstream.unavailable()
    attempt_id, nonce = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
    url = config.authorization_url(attempt_id, nonce)
    async with open_async_session(sessions) as db:
        now = utc_now()
        await db.execute(
            delete(SocialLoginAttempt).where(SocialLoginAttempt.expires_at <= now)
        )
        db.add(
            SocialLoginAttempt(
                id=attempt_id,
                nonce=nonce,
                provider=request.provider,
                channel=request.channel,
                challenge=request.challenge,
                terms_version=request.terms_version,
                expires_at=now + ATTEMPT_TTL,
            )
        )
        await db.commit()
    return SocialLoginStarted(
        attempt_id=attempt_id, authorization_url=url, nonce=nonce if not url else None
    )


async def record_callback(
    sessions, provider: str, state: str, code: str | None, *, cancelled: bool
):
    receipt = secrets.token_urlsafe(32)
    async with open_async_session(sessions) as db:
        statement = update(SocialLoginAttempt).where(
            SocialLoginAttempt.id == state,
            SocialLoginAttempt.provider == provider,
            SocialLoginAttempt.expires_at > utc_now(),
            SocialLoginAttempt.callback_digest.is_(None),
        )
        if provider == "apple":
            statement = statement.where(SocialLoginAttempt.channel != "ios")
        channel = await db.scalar(
            statement.values(
                callback_digest=digest(receipt),
                callback_code=upstream.seal(code)
                if code
                else ""
                if cancelled
                else None,
            ).returning(SocialLoginAttempt.channel)
        )
        await db.commit()
    if channel is None:
        raise upstream.invalid()
    return channel, receipt


async def finish(sessions, request: SocialLoginFinish) -> SocialLoginResult:
    if bool(request.native_code) == bool(request.callback_receipt):
        raise upstream.invalid()
    async with open_async_session(sessions) as db:
        claim = delete(SocialLoginAttempt).where(
            SocialLoginAttempt.id == request.attempt_id,
            SocialLoginAttempt.challenge == digest(request.verifier),
            SocialLoginAttempt.expires_at > utc_now(),
        )
        if request.native_code:
            claim = claim.where(
                SocialLoginAttempt.channel == "ios",
                SocialLoginAttempt.provider == "apple",
            )
        else:
            claim = claim.where(
                SocialLoginAttempt.callback_digest == digest(request.callback_receipt)
            )
        attempt = (
            await db.execute(
                claim.returning(
                    SocialLoginAttempt.provider,
                    SocialLoginAttempt.channel,
                    SocialLoginAttempt.nonce,
                    SocialLoginAttempt.callback_code,
                    SocialLoginAttempt.terms_version,
                )
            )
        ).one_or_none()
        await db.commit()
    if attempt is None:
        raise upstream.invalid()
    if not request.native_code:
        if attempt.callback_code == "":
            raise upstream.social_error("cancelled", 400, "Sign-in was cancelled.")
        if attempt.callback_code is None:
            raise upstream.unavailable()
    config = upstream.provider_config(attempt.provider, attempt.channel)
    if config is None:
        raise upstream.unavailable()
    identity = await upstream.exchange(
        config,
        request.attempt_id,
        attempt.nonce,
        request.native_code or upstream.unseal(attempt.callback_code),
    )
    return await _resolve_account(
        sessions,
        config,
        identity,
        request.expected_user_id,
        attempt.terms_version,
        request.invitation_code,
    )


def _normalized_email(email: str | None) -> str | None:
    if not email:
        return None
    try:
        return EMAIL.validate_python(email).lower()
    except ValidationError:
        return None


def provider_registration_allowed() -> bool:
    # Provider-backed signup is an explicit alternative anti-abuse policy. It
    # neither changes nor bypasses Turnstile for the password registration route.
    return (
        settings.AUTH_SOCIAL_ALLOW_REGISTRATION
        and settings.ALLOW_REGISTRATION
        and not invite_signup_enabled()
    )


def provider_invite_signup_available() -> bool:
    return settings.AUTH_SOCIAL_ALLOW_REGISTRATION and invite_signup_enabled()


async def _resolve_account(
    sessions, config, claims, expected_user_id, terms_version, invitation_code
) -> SocialLoginResult:
    # A concurrent first sign-in can win either the email or issuer/subject
    # constraint. Roll back the entire losing write, then read the winner.
    for attempt in range(2):
        async with open_async_session(sessions) as db:
            try:
                result = await _admit_account(
                    db, config, claims, expected_user_id, terms_version, invitation_code
                )
                await db.commit()
                return result
            except IntegrityError:
                await db.rollback()
                if attempt:
                    raise
    raise AssertionError("unreachable")


async def _admit_account(
    db, config, claims, expected_user_id, terms_version, invitation_code
) -> SocialLoginResult:
    now = utc_now()
    identity_key = (config.name, claims.subject)
    owner = await db.scalar(
        select(SocialIdentity.user_id).where(
            SocialIdentity.provider == config.name,
            SocialIdentity.subject == claims.subject,
        )
    )
    if expected_user_id is not None and owner != expected_user_id:
        raise upstream.social_error(
            "wrong_account",
            403,
            "Choose the provider account you originally signed in with.",
        )
    needs_verification = False
    if owner is None:
        invite_signup = provider_invite_signup_available()
        if not (invite_signup or provider_registration_allowed()):
            raise upstream.social_error(
                "registration_closed", 403, "Provider registration is closed."
            )
        invite = require_invitation_code(invitation_code) if invite_signup else None
        email = _normalized_email(claims.email)
        if not email or len(email) > 255:
            raise upstream.social_error(
                "email_required",
                403,
                "The provider did not share a verified email address.",
            )
        if invite is not None:
            await consume_signup_invite(db, invite)
        existing = await db.scalar(
            select(User.id).where(func.lower(User.email) == email).limit(1)
        )
        if existing is not None:
            # Never add a provider to an existing profile based on email, even
            # for a verified address; it could be a managed/reassigned mailbox.
            raise upstream.social_error(
                "existing_account",
                409,
                "Sign in with the method you originally used for this account.",
            )
        needs_verification = (
            settings.AUTH_EMAIL_VERIFICATION_ENABLED and not claims.email_authoritative
        )
        if needs_verification and not email_verification_available():
            raise upstream.unavailable()
        accepted_version = require_signup_terms(terms_version)
        user = User(
            email=email,
            hashed_password=f"!social:{config.name}",
            is_verified=claims.email_authoritative,
            last_login_at=now,
            terms_version=accepted_version,
            terms_accepted_at=now,
        )
        db.add(user)
        await db.flush()
        identity = SocialIdentity(
            provider=config.name, subject=claims.subject, user_id=user.id
        )
        db.add(identity)
    else:
        # Same lock order as erasure (User before writing identity). The initial
        # read didn't lock the child, which avoids FK/row lock inversion.
        user = await db.scalar(
            with_for_update_if_supported(select(User).where(User.id == owner), db)
        )
        if (
            user is None
            or not user.is_active
            or user.deleted_at is not None
            or (user.locked_until is not None and user.locked_until > now)
        ):
            raise upstream.social_error(
                "account_unavailable", 403, "This account is unavailable."
            )
        identity = await db.get(SocialIdentity, identity_key)
        if identity is None or identity.user_id != user.id:
            raise upstream.invalid()
        user.last_login_at = now
    if config.name == "apple" and claims.apple_refresh_token:
        saved = (
            json.loads(upstream.unseal(identity.revocation_tokens))
            if identity.revocation_tokens
            else {}
        )
        saved[config.client_id] = claims.apple_refresh_token
        identity.revocation_tokens = upstream.seal(json.dumps(saved))
    return SocialLoginResult(
        user=AuthenticatedUser(
            id=user.id,
            email=user.email,
            role=user.role,
            is_active=user.is_active,
            locked_until=user.locked_until,
            token_version=user.token_version,
            is_verified=user.is_verified,
        ),
        send_verification=needs_verification,
        account_created=owner is None,
    )


async def apple_revocation_envelope(db, user_id: int) -> str | None:
    return await db.scalar(
        select(SocialIdentity.revocation_tokens).where(
            SocialIdentity.user_id == user_id,
            SocialIdentity.provider == "apple",
        )
    )
