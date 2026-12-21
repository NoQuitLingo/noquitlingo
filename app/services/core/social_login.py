"""Persisted, one-use provider sign-in transactions and first-login enrolment."""

import hashlib
import json
import secrets
from dataclasses import dataclass
from datetime import timedelta

from pydantic import EmailStr, TypeAdapter, ValidationError
from sqlalchemy import and_, case, delete, func, select, update
from sqlalchemy.sql.elements import ColumnElement
from sqlalchemy.exc import IntegrityError

from app.config import settings
from app.core.datetime_utils import utc_now
from app.core.db import open_async_session
from app.db.upsert import with_for_update_if_supported
from app.models.auth.auth_schemas import (
    DesktopSocialLoginFinish,
    SocialLoginFinish,
    SocialLoginStart,
    SocialLoginStarted,
    SocialProvider,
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
from app.services.policy import Admission

EMAIL = TypeAdapter(EmailStr)
ATTEMPT_TTL = timedelta(minutes=10)
MOBILE_RECEIPT_TTL = timedelta(minutes=2)


@dataclass(frozen=True)
class SocialLoginResult:
    user: AuthenticatedUser
    send_verification: bool
    account_created: bool


def digest(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


async def start(
    sessions, request: SocialLoginStart, config: upstream.Provider
) -> SocialLoginStarted:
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
                provider=config.name,
                channel=request.channel,
                surface=config.surface,
                flow=config.flow,
                client_id=config.client_id,
                redirect_uri=config.redirect_uri,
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
    sessions,
    provider: SocialProvider,
    state: str,
    code: str | None,
    *,
    surface: upstream.Surface,
    cancelled: bool,
):
    config = upstream.browser_provider(provider, surface)
    if config is None:
        raise upstream.unavailable()
    receipt = secrets.token_urlsafe(32)
    async with open_async_session(sessions) as db:
        now = utc_now()
        deadline = now + MOBILE_RECEIPT_TTL
        mobile = SocialLoginAttempt.channel.in_(("ios", "android"))
        # The state is the random attempt ID. Check the complete browser binding
        # in the one-shot update, including for cancellation and upstream errors.
        statement = update(SocialLoginAttempt).where(
            SocialLoginAttempt.id == state,
            SocialLoginAttempt.surface == surface,
            SocialLoginAttempt.provider == provider,
            SocialLoginAttempt.flow == "browser",
            SocialLoginAttempt.client_id == config.client_id,
            SocialLoginAttempt.redirect_uri == config.redirect_uri,
            SocialLoginAttempt.expires_at > now,
            SocialLoginAttempt.callback_digest.is_(None),
        )
        if upstream.mobile_redirect() is None:
            statement = statement.where(~mobile)
        channel = await db.scalar(
            statement.values(
                expires_at=case(
                    (and_(mobile, SocialLoginAttempt.expires_at > deadline), deadline),
                    else_=SocialLoginAttempt.expires_at,
                ),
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


def _attempt_proof(request: DesktopSocialLoginFinish, surface: upstream.Surface):
    if upstream.public_origin(surface) is None:
        raise upstream.unavailable()
    return (
        SocialLoginAttempt.id == request.attempt_id,
        SocialLoginAttempt.surface == surface,
        SocialLoginAttempt.client_id.is_not(None),
        SocialLoginAttempt.challenge == digest(request.verifier),
        SocialLoginAttempt.expires_at > utc_now(),
    )


async def finish_desktop(
    sessions, request: DesktopSocialLoginFinish, *, surface: upstream.Surface
) -> SocialLoginResult | None:
    desktop = and_(
        SocialLoginAttempt.channel == "desktop",
        SocialLoginAttempt.flow == "browser",
        SocialLoginAttempt.redirect_uri.is_not(None),
    )
    async with open_async_session(sessions) as db:
        attempt = (
            await db.execute(
                select(SocialLoginAttempt.callback_digest).where(
                    *_attempt_proof(request, surface), desktop
                )
            )
        ).one_or_none()
    if attempt is None:
        raise upstream.invalid()
    if attempt.callback_digest is None:
        return None
    return await _finish(
        sessions,
        request,
        and_(desktop, SocialLoginAttempt.callback_digest.is_not(None)),
        surface=surface,
    )


async def finish(
    sessions,
    request: SocialLoginFinish,
    *,
    surface: upstream.Surface,
    admission: Admission | None,
) -> SocialLoginResult:
    if request.native_code and not request.callback_receipt:
        return await _finish(
            sessions,
            request,
            and_(
                SocialLoginAttempt.channel == "ios",
                SocialLoginAttempt.provider == "apple",
                SocialLoginAttempt.flow == "apple_native",
                SocialLoginAttempt.redirect_uri.is_(None),
            ),
            surface=surface,
            native_code=request.native_code,
            invitation_code=request.invitation_code,
            admission=admission,
        )
    if request.callback_receipt and not request.native_code:
        return await _finish(
            sessions,
            request,
            and_(
                SocialLoginAttempt.channel != "desktop",
                SocialLoginAttempt.flow == "browser",
                SocialLoginAttempt.redirect_uri.is_not(None),
                SocialLoginAttempt.callback_digest == digest(request.callback_receipt),
            ),
            surface=surface,
            invitation_code=request.invitation_code,
            admission=admission,
        )
    raise upstream.invalid()


async def _finish(
    sessions,
    request: DesktopSocialLoginFinish,
    handoff: ColumnElement[bool],
    *,
    surface: upstream.Surface,
    native_code: str | None = None,
    invitation_code: str | None = None,
    admission: Admission | None = None,
) -> SocialLoginResult:
    async with open_async_session(sessions) as db:
        claim = delete(SocialLoginAttempt).where(
            *_attempt_proof(request, surface), handoff
        )
        attempt = (
            await db.execute(
                claim.returning(
                    SocialLoginAttempt.provider,
                    SocialLoginAttempt.channel,
                    SocialLoginAttempt.client_id,
                    SocialLoginAttempt.redirect_uri,
                    SocialLoginAttempt.nonce,
                    SocialLoginAttempt.callback_code,
                    SocialLoginAttempt.terms_version,
                )
            )
        ).one_or_none()
        if attempt is None:
            raise upstream.invalid()
        # Credentials may rotate, but a different client must not claim this
        # handoff. Use the exact redirect persisted before opening the browser.
        config = upstream.Provider(
            attempt.provider, attempt.client_id, attempt.redirect_uri, surface
        )
        if upstream.configured_client_id(config.name, config.flow) != config.client_id:
            raise upstream.unavailable()
        await db.commit()
    code = native_code
    if code is None:
        if attempt.callback_code == "":
            raise upstream.social_error("cancelled", 400, "Sign-in was cancelled.")
        if attempt.callback_code is None:
            raise upstream.unavailable()
        code = upstream.unseal(attempt.callback_code)
    identity = await upstream.exchange(
        config,
        request.attempt_id,
        attempt.nonce,
        code,
    )
    return await _resolve_account(
        sessions,
        config,
        identity,
        request.expected_user_id,
        attempt.terms_version,
        invitation_code,
        allow_registration=attempt.channel != "desktop",
        admission=admission,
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
    sessions,
    config,
    claims,
    expected_user_id,
    terms_version,
    invitation_code,
    *,
    allow_registration: bool,
    admission: Admission | None,
) -> SocialLoginResult:
    # A concurrent first sign-in can win either the email or issuer/subject
    # constraint. Roll back the entire losing write, then read the winner.
    for attempt in range(2):
        async with open_async_session(sessions) as db:
            try:
                result = await _admit_account(
                    db,
                    config,
                    claims,
                    expected_user_id,
                    terms_version,
                    invitation_code,
                    allow_registration=allow_registration,
                    admission=admission,
                )
                await db.commit()
                return result
            except IntegrityError:
                await db.rollback()
                if attempt:
                    raise
    raise AssertionError("unreachable")


async def _admit_account(
    db,
    config,
    claims,
    expected_user_id,
    terms_version,
    invitation_code,
    *,
    allow_registration: bool,
    admission: Admission | None,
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
    invite = None
    if owner is None:
        invite_signup = provider_invite_signup_available()
        if not allow_registration or not (
            invite_signup or provider_registration_allowed()
        ):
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
    if owner is None and admission is not None:
        await db.flush()
        await admission(
            db,
            email=user.email,
            invitation_applied=invite is not None,
            provider=config.name,
        )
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
