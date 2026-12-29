"""Persisted, one-use provider sign-in transactions and first-login enrolment."""

import hashlib
import json
import secrets
from dataclasses import dataclass, replace
from datetime import timedelta

from pydantic import BaseModel, EmailStr, Field, TypeAdapter, ValidationError
from sqlalchemy import and_, case, delete, func, select, update
from sqlalchemy.sql.elements import ColumnElement
from sqlalchemy.exc import IntegrityError

from app.config import settings
from app.core.datetime_utils import utc_now
from app.core.db import open_async_session
from app.db.upsert import with_for_update_if_supported
from app.models.auth.auth_schemas import (
    DesktopSocialLoginFinish,
    SocialChannel,
    SocialInviteChallenge,
    SocialInviteSignup,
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
from app.services.core.observability import ApplicationError
from app.services.core.signup_invites import (
    consume_signup_invite_digest,
    invite_signup_enabled,
    signup_invitation_digest,
)
from app.services.core.signup_terms import require_signup_terms
from app.services.policy import Admission

EMAIL = TypeAdapter(EmailStr)
ATTEMPT_TTL = timedelta(minutes=10)
MOBILE_RECEIPT_TTL = timedelta(minutes=2)
INVITE_TTL = timedelta(minutes=5)


class _InviteGrant(BaseModel):
    # Seal only the verified projection (including Apple's revocation grant),
    # never the OAuth code, ID token, receipt, verifier or invitation code.
    continuation_id: str = Field(repr=False)
    channel: SocialChannel
    challenge: str = Field(repr=False)
    config: upstream.Provider
    identity: upstream.ProviderIdentity = Field(repr=False)
    authenticated_at: int


@dataclass(frozen=True)
class SocialLoginResult:
    user: AuthenticatedUser
    send_verification: bool
    account_created: bool
    provider_auth_at: int | None = None


def digest(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


async def start(
    sessions, request: SocialLoginStart, config: upstream.Provider
) -> SocialLoginStarted:
    invitation_digest = None
    if request.invitation_code is not None:
        if request.channel != "web":
            raise upstream.invalid()
        # A full-page redirect loses the in-memory draft. Bind only the digest;
        # do not reserve the code or change returning sign-in.
        invitation_digest = signup_invitation_digest(request.invitation_code)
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
                invitation_digest=invitation_digest,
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
) -> SocialLoginResult | SocialInviteChallenge:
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
) -> SocialLoginResult | SocialInviteChallenge:
    async with open_async_session(sessions) as db:
        claim = delete(SocialLoginAttempt).where(
            *_attempt_proof(request, surface), handoff
        )
        attempt = (
            await db.execute(
                claim.returning(
                    SocialLoginAttempt.provider,
                    SocialLoginAttempt.channel,
                    SocialLoginAttempt.challenge,
                    SocialLoginAttempt.client_id,
                    SocialLoginAttempt.redirect_uri,
                    SocialLoginAttempt.nonce,
                    SocialLoginAttempt.callback_code,
                    SocialLoginAttempt.terms_version,
                    SocialLoginAttempt.invitation_digest,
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
    authenticated_at = utc_now()

    async def admit(db):
        return await _admit_account(
            db,
            config,
            identity,
            request.expected_user_id,
            attempt.terms_version,
            invitation_code,
            invitation_digest=attempt.invitation_digest,
            allow_registration=attempt.channel != "desktop",
            admission=admission,
        )

    try:
        return await _resolve_account(sessions, admit)
    except ApplicationError as exc:
        # Only the ownerless, invite-only branch can reject an invitation. The
        # original handoff is already spent, even if the first code was wrong.
        if (
            exc.code not in {"auth.invite.required", "auth.invite.invalid"}
            or not isinstance(request, SocialLoginFinish)
            or not request.allow_invitation_continuation
            or request.expected_user_id is not None
            or attempt.channel not in {"web", "ios", "android"}
            or not provider_invite_signup_available()
        ):
            raise

    if (
        upstream.provider_config(config.name, attempt.channel, surface=surface)
        != config
    ):
        raise upstream.unavailable()
    grant = _InviteGrant(
        continuation_id=secrets.token_urlsafe(32),
        channel=attempt.channel,
        challenge=attempt.challenge,
        config=config,
        identity=identity,
        authenticated_at=int(authenticated_at.timestamp()),
    )
    async with open_async_session(sessions) as db:
        # An invitation cannot resolve a missing email or a method collision.
        # Check again at admission in case a concurrent signup uses this email.
        await _available_signup_email(db, identity.email)
        db.add(
            SocialLoginAttempt(
                id=grant.continuation_id,
                flow="invite",
                provider=config.name,
                channel=grant.channel,
                surface=surface,
                client_id=config.client_id,
                redirect_uri=config.redirect_uri,
                nonce=secrets.token_urlsafe(32),
                challenge=grant.challenge,
                callback_code=upstream.seal(grant.model_dump_json()),
                expires_at=authenticated_at + INVITE_TTL,
            )
        )
        await db.commit()
    return SocialInviteChallenge(
        continuation_id=grant.continuation_id, provider=config.name
    )


async def continue_signup(
    sessions,
    request: SocialInviteSignup,
    *,
    surface: upstream.Surface,
    admission: Admission | None,
) -> SocialLoginResult:
    async def admit(db):
        # DELETE RETURNING serializes contenders. Do not commit this claim
        # separately: a rejected code must leave the original deadline intact.
        attempt = await db.scalar(
            delete(SocialLoginAttempt)
            .where(
                SocialLoginAttempt.id == request.continuation_id,
                SocialLoginAttempt.flow == "invite",
                SocialLoginAttempt.surface == surface,
                SocialLoginAttempt.channel.in_(("web", "ios", "android")),
                SocialLoginAttempt.provider.in_(("google", "apple")),
                SocialLoginAttempt.challenge == digest(request.verifier),
                SocialLoginAttempt.expires_at > utc_now(),
                SocialLoginAttempt.callback_digest.is_(None),
            )
            .returning(SocialLoginAttempt)
        )
        if (
            attempt is None
            or not attempt.callback_code
            or attempt.expires_at <= utc_now()
        ):
            raise upstream.invalid()
        config = upstream.provider_config(
            attempt.provider, attempt.channel, surface=surface
        )
        if (
            config is None
            or config.client_id != attempt.client_id
            or config.redirect_uri != attempt.redirect_uri
        ):
            raise upstream.unavailable()
        try:
            grant = _InviteGrant.model_validate_json(
                upstream.unseal(attempt.callback_code)
            )
        except ValidationError:
            raise upstream.invalid() from None
        if (
            grant.continuation_id != request.continuation_id
            or grant.channel != attempt.channel
            or grant.challenge != attempt.challenge
            or grant.config != config
        ):
            raise upstream.invalid()
        result = await _admit_account(
            db,
            config,
            grant.identity,
            None,
            request.terms_version,
            request.invitation_code,
            allow_registration=True,
            invite_signup_only=True,
            admission=admission,
        )
        # Entering a code is not fresh provider authentication.
        return replace(result, provider_auth_at=grant.authenticated_at)

    return await _resolve_account(sessions, admit)


def _normalized_email(email: str | None) -> str | None:
    if not email:
        return None
    try:
        return EMAIL.validate_python(email).lower()
    except ValidationError:
        return None


async def _available_signup_email(db, value: str | None) -> str:
    email = _normalized_email(value)
    if not email or len(email) > 255:
        raise upstream.social_error(
            "email_required",
            403,
            "The provider did not share a verified email address.",
        )
    existing = await db.scalar(
        select(User.id).where(func.lower(User.email) == email).limit(1)
    )
    if existing is not None:
        # Even a verified mailbox can be managed or reassigned. Never link by email.
        raise upstream.social_error(
            "existing_account",
            409,
            "Sign in with the method you originally used for this account.",
        )
    return email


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


async def _resolve_account(sessions, admit) -> SocialLoginResult:
    # A concurrent first sign-in can win either the email or issuer/subject
    # constraint. Re-run the whole transaction, including any signup-only claim.
    for attempt in range(2):
        async with open_async_session(sessions) as db:
            try:
                result = await admit(db)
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
    invitation_digest: str | None = None,
    invite_signup_only: bool = False,
) -> SocialLoginResult:
    now = utc_now()
    identity_key = (config.name, claims.subject)
    owner = await db.scalar(
        select(SocialIdentity.user_id).where(
            SocialIdentity.provider == config.name,
            SocialIdentity.subject == claims.subject,
        )
    )
    if invite_signup_only and owner is not None:
        # A continuation cannot sign in to an identity linked in the meantime.
        raise upstream.invalid()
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
            invite_signup
            or (not invite_signup_only and provider_registration_allowed())
        ):
            raise upstream.social_error(
                "registration_closed", 403, "Provider registration is closed."
            )
        if invite_signup:
            invite = invitation_digest or signup_invitation_digest(invitation_code)
            await consume_signup_invite_digest(db, invite)
        email = await _available_signup_email(db, claims.email)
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
