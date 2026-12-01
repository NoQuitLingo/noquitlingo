"""First-party authorization-code + S256 PKCE and rotating extension sessions."""

from __future__ import annotations

import base64
import hashlib
import hmac
import re
import secrets
from datetime import timedelta
from urllib.parse import urlencode
from uuid import uuid4

import jwt
from pydantic import ValidationError
from sqlalchemy import delete, select, update
from sqlalchemy.exc import IntegrityError

from app.config import settings
from app.core.db import open_async_session
from app.core.datetime_utils import ensure_utc_datetime, utc_now
from app.db.upsert import with_for_update_if_supported
from app.models.auth.auth_schemas import TokenData
from app.models.auth.extension_auth_orm import (
    ExtensionAuthorizationCode,
    ExtensionSession,
)
from app.models.auth.extension_auth_schemas import ExtensionAuthorizationRequest
from app.models.auth.user_orm import User
from app.services.core.auth import create_access_token, verify_token

SCOPE = "extension:learning"
CONTEXT_SECONDS = 15 * 60
CODE_SECONDS = 90
SESSION_DAYS = 30


class ExtensionOAuthError(Exception):
    def __init__(self, code="invalid_grant", status=400):
        self.code = code
        self.status = status
        super().__init__(code)


def digest(value: str) -> str:
    return hashlib.sha256(value.encode("ascii")).hexdigest()


def require_client(client_id: str, redirect_uri: str | None = None) -> None:
    redirects = settings.AUTH_EXTENSION_CLIENTS.get(client_id)
    if not redirects or (redirect_uri is not None and redirect_uri not in redirects):
        raise ExtensionOAuthError("invalid_client")


def extension_request_allowed(method: str, path: str) -> bool:
    """Fixed permission set for the first-party extension; default deny."""
    exact = {
        "GET": {
            "/api/auth/me",
            "/api/learning/highlight-state",
            "/api/dictionary/sources",
            "/api/settings/ai-consent",
            "/api/settings/preferences",
            "/api/settings/wordbooks",
            "/api/vocabulary/logs",
        },
        "POST": {
            "/api/settings/wordbooks/import",
            "/api/vocabulary/log",
            "/api/content/activity",
            "/api/dictionary/explain-selection",
            "/api/sentence-study/explain-word",
            "/api/reading/wordwise/extension",
        },
        "PUT": {"/api/vocabulary/mastery"},
    }
    if path in exact.get(method, set()):
        return True
    patterns = {
        "GET": r"/api/dictionary/sources/lookup/[^/]+",
        "PATCH": r"/api/settings/wordbooks/[^/]+/active",
        "DELETE": r"/api/settings/wordbooks/[^/]+",
    }
    return bool(method in patterns and re.fullmatch(patterns[method], path))


async def extension_session_is_active(db, token: TokenData) -> bool:
    if not token.session_id:
        return True
    session = await db.get(ExtensionSession, token.session_id)
    return bool(
        session
        and session.user_id == token.user_id
        and session.client_id == token.client_id
        and session.token_version == token.token_version
        and session.revoked_at is None
        and ensure_utc_datetime(session.expires_at) > utc_now()
        and session.redirect_uri
        in settings.AUTH_EXTENSION_CLIENTS.get(session.client_id, [])
    )


def callback(uri: str, **params) -> str:
    return uri + "?" + urlencode(params)


class ExtensionAuthorization:
    def __init__(self, sessions, *, clock=utc_now):
        self.sessions = sessions
        self.clock = clock

    def context(self, request: ExtensionAuthorizationRequest) -> dict:
        require_client(request.client_id, request.redirect_uri)
        now = self.clock()
        expiry = int(now.timestamp()) + CONTEXT_SECONDS
        payload = {
            **request.model_dump(),
            "type": "extension_authorization_request",
            "jti": uuid4().hex,
            "iat": int(now.timestamp()),
            "exp": expiry,
        }
        return {
            "request_token": jwt.encode(
                payload, settings.SECRET_KEY, algorithm=settings.ALGORITHM
            ),
            "expires_at": expiry,
            "cancel_url": callback(
                request.redirect_uri, error="access_denied", state=request.state
            ),
        }

    def _request(self, token: str):
        try:
            claims = jwt.decode(
                token,
                settings.SECRET_KEY,
                algorithms=[settings.ALGORITHM],
                options={"require": ["exp", "iat", "jti", "type"]},
            )
            if claims["type"] != "extension_authorization_request" or not re.fullmatch(
                r"[a-f0-9]{32}", claims["jti"]
            ):
                raise ValueError()
            request = ExtensionAuthorizationRequest.model_validate(
                {key: claims[key] for key in ExtensionAuthorizationRequest.model_fields}
            )
        except (
            jwt.InvalidTokenError,
            ValueError,
            TypeError,
            KeyError,
            ValidationError,
        ):
            raise ExtensionOAuthError("invalid_request") from None
        require_client(request.client_id, request.redirect_uri)
        return request, claims["jti"]

    async def _user(self, db, user_id, version):
        user = await db.scalar(
            with_for_update_if_supported(select(User).where(User.id == user_id), db)
        )
        if (
            user is None
            or not user.is_active
            or user.deleted_at is not None
            or user.token_version != version
            or (settings.AUTH_EMAIL_VERIFICATION_ENABLED and not user.is_verified)
            or (
                user.locked_until
                and ensure_utc_datetime(user.locked_until) > self.clock()
            )
        ):
            raise ExtensionOAuthError()
        return user

    async def approve(self, request_token: str, principal) -> dict:
        request, request_id = self._request(request_token)
        now = self.clock()
        code = secrets.token_urlsafe(32)
        async with open_async_session(self.sessions) as db:
            await self._user(db, principal.user_id, principal.token_version)
            # Keep spent request IDs until every signed context has expired.
            await db.execute(
                delete(ExtensionAuthorizationCode).where(
                    ExtensionAuthorizationCode.expires_at
                    < now - timedelta(seconds=CONTEXT_SECONDS)
                )
            )
            await db.execute(
                delete(ExtensionSession).where(ExtensionSession.expires_at < now)
            )
            db.add(
                ExtensionAuthorizationCode(
                    digest=digest(code),
                    request_id=request_id,
                    user_id=principal.user_id,
                    token_version=principal.token_version,
                    client_id=request.client_id,
                    redirect_uri=request.redirect_uri,
                    code_challenge=request.code_challenge,
                    expires_at=now + timedelta(seconds=CODE_SECONDS),
                )
            )
            try:
                await db.commit()
            except IntegrityError:
                await db.rollback()
                raise ExtensionOAuthError("invalid_request") from None
        return {
            "redirect_url": callback(
                request.redirect_uri, code=code, state=request.state
            )
        }

    def _tokens(self, user, session, now):
        claims = {
            "sub": str(user.id),
            "email": user.email,
            "role": "user",
            "token_version": user.token_version,
            "sid": session.id,
            "client_id": session.client_id,
            "scope": SCOPE,
            "client_type": "extension",
        }
        access_expiry = min(
            now + timedelta(minutes=settings.ACCESS_TOKEN_EXPIRE_MINUTES),
            ensure_utc_datetime(session.expires_at),
        )
        access, _ = create_access_token(claims, expires_delta=access_expiry - utc_now())
        refresh_expiry = min(
            now + timedelta(days=settings.REFRESH_TOKEN_EXPIRE_DAYS),
            ensure_utc_datetime(session.expires_at),
        )
        refresh = jwt.encode(
            {
                **claims,
                "type": "extension_refresh",
                "jti": uuid4().hex,
                "iat": int(now.timestamp()),
                "exp": refresh_expiry,
            },
            settings.SECRET_KEY,
            algorithm=settings.ALGORITHM,
        )
        return {
            "access_token": access,
            "refresh_token": refresh,
            "token_type": "bearer",
            "expires_in": max(0, int((access_expiry - now).total_seconds())),
        }

    async def exchange(self, payload):
        require_client(payload.client_id, payload.redirect_uri)
        if not payload.code or not re.fullmatch(r"[A-Za-z0-9_-]{43}", payload.code):
            raise ExtensionOAuthError()
        if not payload.code_verifier or not re.fullmatch(
            r"[A-Za-z0-9._~-]{43,128}", payload.code_verifier
        ):
            raise ExtensionOAuthError()
        if not payload.redirect_uri or payload.refresh_token:
            raise ExtensionOAuthError("invalid_request")
        challenge = (
            base64.urlsafe_b64encode(
                hashlib.sha256(payload.code_verifier.encode("ascii")).digest()
            )
            .rstrip(b"=")
            .decode()
        )
        now = self.clock()
        async with open_async_session(self.sessions) as db:
            grant = await db.get(ExtensionAuthorizationCode, digest(payload.code))
            if grant is None:
                raise ExtensionOAuthError()
            user = await self._user(db, grant.user_id, grant.token_version)
            result = await db.execute(
                update(ExtensionAuthorizationCode)
                .where(
                    ExtensionAuthorizationCode.digest == grant.digest,
                    ExtensionAuthorizationCode.client_id == payload.client_id,
                    ExtensionAuthorizationCode.redirect_uri == payload.redirect_uri,
                    ExtensionAuthorizationCode.code_challenge == challenge,
                    ExtensionAuthorizationCode.expires_at > now,
                    ExtensionAuthorizationCode.consumed_at.is_(None),
                )
                .values(consumed_at=now)
            )
            if result.rowcount != 1:
                raise ExtensionOAuthError()
            session = ExtensionSession(
                id=uuid4().hex,
                user_id=user.id,
                token_version=user.token_version,
                client_id=payload.client_id,
                redirect_uri=payload.redirect_uri,
                created_at=now,
                expires_at=now + timedelta(days=SESSION_DAYS),
            )
            tokens = self._tokens(user, session, now)
            session.refresh_digest = digest(tokens["refresh_token"])
            db.add(session)
            await db.commit()
            return tokens

    async def refresh(self, payload):
        require_client(payload.client_id)
        if payload.code or payload.code_verifier or payload.redirect_uri:
            raise ExtensionOAuthError("invalid_request")
        proof = verify_token(
            payload.refresh_token or "", expected_type="extension_refresh"
        )
        if not proof or not proof.session_id or proof.client_id != payload.client_id:
            raise ExtensionOAuthError()
        now = self.clock()
        async with open_async_session(self.sessions) as db:
            user = await self._user(db, proof.user_id, proof.token_version)
            session = await db.scalar(
                with_for_update_if_supported(
                    select(ExtensionSession).where(
                        ExtensionSession.id == proof.session_id
                    ),
                    db,
                )
            )
            if (
                not session
                or session.user_id != user.id
                or session.client_id != payload.client_id
                or session.token_version != proof.token_version
                or session.revoked_at is not None
                or ensure_utc_datetime(session.expires_at) <= now
            ):
                raise ExtensionOAuthError()
            require_client(session.client_id, session.redirect_uri)
            if not hmac.compare_digest(
                session.refresh_digest, digest(payload.refresh_token)
            ):
                # A correctly signed old token proves replay of this specific family.
                session.revoked_at = now
                await db.commit()
                raise ExtensionOAuthError()
            old_digest = session.refresh_digest
            tokens = self._tokens(user, session, now)
            result = await db.execute(
                update(ExtensionSession)
                .where(
                    ExtensionSession.id == session.id,
                    ExtensionSession.refresh_digest == old_digest,
                    ExtensionSession.revoked_at.is_(None),
                )
                .values(refresh_digest=digest(tokens["refresh_token"]))
            )
            if result.rowcount != 1:
                await db.execute(
                    update(ExtensionSession)
                    .where(
                        ExtensionSession.id == session.id,
                    )
                    .values(revoked_at=now)
                )
                await db.commit()
                raise ExtensionOAuthError()
            await db.commit()
            return tokens

    async def revoke(self, client_id: str, token: str):
        require_client(client_id)
        proof = verify_token(token, expected_type="extension_refresh")
        if not proof or not proof.session_id or proof.client_id != client_id:
            return
        async with open_async_session(self.sessions) as db:
            await db.execute(
                update(ExtensionSession)
                .where(
                    ExtensionSession.id == proof.session_id,
                    ExtensionSession.client_id == client_id,
                    ExtensionSession.user_id == proof.user_id,
                    ExtensionSession.revoked_at.is_(None),
                )
                .values(revoked_at=self.clock())
            )
            await db.commit()
