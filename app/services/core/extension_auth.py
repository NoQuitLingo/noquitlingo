"""Mobile consent, one-use browser pairing and rotating extension sessions."""

from __future__ import annotations

import hashlib
import hmac
import re
import secrets
import string
from datetime import timedelta
from uuid import uuid4

import jwt
from sqlalchemy import and_, delete, or_, select, update

from app.config import settings
from app.core.datetime_utils import ensure_utc_datetime, utc_now
from app.core.db import open_async_session
from app.db.upsert import (
    insert_for_session,
    on_conflict_do_nothing_for_session,
    with_for_update_if_supported,
)
from app.models.auth.auth_schemas import TokenData
from app.models.auth.extension_auth_orm import (
    ExtensionPairingRequest as Pairing,
    ExtensionSession,
)
from app.models.auth.extension_auth_schemas import ExtensionDevice
from app.models.auth.user_orm import User
from app.services.core.auth import create_access_token, verify_token
from app.services.core.auth_retry import AuthRetry, remaining_seconds

SCOPE = "extension:learning"
PAIRING_SECONDS = 120
SESSION_DAYS = 30


class ExtensionOAuthError(Exception):
    def __init__(self, code="invalid_grant", status=400):
        self.code = code
        self.status = status
        super().__init__(code)


def digest(value: str) -> str:
    return hashlib.sha256(value.encode("ascii")).hexdigest()


def _code_digest(code: str) -> str:
    # The human-readable code has a much smaller search space than the proofs.
    return hmac.digest(
        settings.SECRET_KEY.encode(),
        f"extension-pairing:code:{code}".encode(),
        "sha256",
    ).hex()


def _registered(client_id: str, extension_id: str) -> bool:
    return extension_id in settings.AUTH_EXTENSION_PAIRING_CLIENTS.get(client_id, [])


def require_client(client_id: str, extension_id: str | None = None) -> None:
    if not settings.AUTH_EXTENSION_PAIRING_CLIENTS.get(client_id) or (
        extension_id is not None and not _registered(client_id, extension_id)
    ):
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
        and _registered(session.client_id, session.extension_id)
    )


class ExtensionAuth:
    def __init__(self, sessions, *, clock=utc_now):
        self.sessions = sessions
        self.clock = clock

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

    def _remaining(self, pairing: Pairing | None) -> int:
        # Check after acquiring any row locks, before committing a transition.
        if not pairing or not _registered(pairing.client_id, pairing.extension_id):
            raise ExtensionOAuthError()
        seconds = remaining_seconds(pairing.expires_at, self.clock())
        if not seconds:
            raise ExtensionOAuthError()
        return seconds

    async def start(self, client_id: str, extension_id: str) -> dict:
        require_client(client_id, extension_id)
        async with open_async_session(self.sessions) as db:
            now = self.clock()
            await db.execute(delete(Pairing).where(Pairing.expires_at <= now))
            await db.execute(
                delete(ExtensionSession).where(ExtensionSession.expires_at <= now)
            )
            secret = secrets.token_urlsafe(32)
            for _ in range(4):
                code = "".join(secrets.choice(string.ascii_uppercase) for _ in range(8))
                insert = insert_for_session(db, Pairing).values(
                    secret_digest=digest(secret),
                    code_digest=_code_digest(code),
                    client_id=client_id,
                    extension_id=extension_id,
                    expires_at=self.clock() + timedelta(seconds=PAIRING_SECONDS),
                )
                statement = on_conflict_do_nothing_for_session(
                    insert, db, index_elements=["code_digest"]
                )
                if await db.scalar(statement.returning(Pairing.code_digest)):
                    await db.commit()
                    return {
                        "code": code,
                        "secret": secret,
                        "expires_in": PAIRING_SECONDS,
                    }
            raise ExtensionOAuthError("temporarily_unavailable", 503)

    async def inspect(self, code: str, principal) -> dict:
        await AuthRetry(self.sessions, clock=self.clock).reserve_request(
            "extension.pairing.code", str(principal.user_id), maximum=8
        )
        async with open_async_session(self.sessions) as db:
            user = await self._user(db, principal.user_id, principal.token_version)
            token = secrets.token_urlsafe(32)
            # Only the same account generation can retry a lost inspection. A
            # retry rotates the proof without extending the original deadline.
            pairing = await db.scalar(
                update(Pairing)
                .where(
                    Pairing.code_digest == _code_digest(code),
                    Pairing.expires_at > self.clock(),
                    Pairing.approved.is_(None),
                    or_(
                        Pairing.user_id.is_(None),
                        and_(
                            Pairing.user_id == user.id,
                            Pairing.token_version == user.token_version,
                        ),
                    ),
                )
                .values(
                    user_id=user.id,
                    token_version=user.token_version,
                    approval_digest=digest(token),
                )
                .returning(Pairing)
            )
            expires_in = self._remaining(pairing)
            await db.commit()
            return {"approval_token": token, "expires_in": expires_in}

    async def decide(self, approval_token: str, principal, *, approve: bool) -> None:
        async with open_async_session(self.sessions) as db:
            user = await self._user(db, principal.user_id, principal.token_version)
            pairing = await db.scalar(
                update(Pairing)
                .where(
                    Pairing.approval_digest == digest(approval_token),
                    Pairing.expires_at > self.clock(),
                    Pairing.user_id == user.id,
                    Pairing.token_version == user.token_version,
                    Pairing.approved.is_(None),
                )
                .values(approved=approve, approval_digest=None)
                .returning(Pairing)
            )
            self._remaining(pairing)
            await db.commit()

    async def claim(self, secret: str, *, confirm: bool = False) -> dict:
        async with open_async_session(self.sessions) as db:
            pairing = await db.get(Pairing, digest(secret))
            self._remaining(pairing)
            if pairing.approved is False:
                raise ExtensionOAuthError("access_denied")
            if pairing.user_id is None:
                return {"status": "pending"}

            user = await self._user(db, pairing.user_id, pairing.token_version)
            if pairing.approved is None:
                self._remaining(pairing)
                return {"status": "pending"}

            # Recheck after the account lock. Only an explicit confirmation
            # consumes the grant, atomically with inserting its new session.
            statement = (
                delete(Pairing).returning(Pairing)
                if confirm is True
                else select(Pairing)
            )
            grant = await db.scalar(
                statement.where(
                    Pairing.secret_digest == pairing.secret_digest,
                    Pairing.expires_at > self.clock(),
                    Pairing.user_id == user.id,
                    Pairing.token_version == user.token_version,
                    Pairing.approved.is_(True),
                )
            )
            self._remaining(grant)
            if confirm is not True:
                return {"status": "approved", "email": user.email}

            now = self.clock()
            session = ExtensionSession(
                id=uuid4().hex,
                user_id=user.id,
                token_version=user.token_version,
                client_id=grant.client_id,
                extension_id=grant.extension_id,
                created_at=now,
                expires_at=now + timedelta(days=SESSION_DAYS),
            )
            tokens = self._tokens(user, session, now)
            session.refresh_digest = digest(tokens["refresh_token"])
            db.add(session)
            await db.commit()
            return tokens

    async def devices(self, principal) -> list[ExtensionDevice]:
        async with open_async_session(self.sessions) as db:
            user = await self._user(db, principal.user_id, principal.token_version)
            rows = await db.execute(
                select(
                    ExtensionSession.id,
                    ExtensionSession.client_id,
                    ExtensionSession.extension_id,
                    ExtensionSession.created_at,
                    ExtensionSession.expires_at,
                )
                .where(
                    ExtensionSession.user_id == user.id,
                    ExtensionSession.token_version == user.token_version,
                    ExtensionSession.revoked_at.is_(None),
                    ExtensionSession.expires_at > self.clock(),
                )
                .order_by(ExtensionSession.created_at.desc(), ExtensionSession.id)
            )
            return [
                ExtensionDevice.model_validate(row, from_attributes=True)
                for row in rows
                if _registered(row.client_id, row.extension_id)
            ]

    async def remove_device(self, device_id: str, principal) -> None:
        async with open_async_session(self.sessions) as db:
            user = await self._user(db, principal.user_id, principal.token_version)
            await db.execute(
                update(ExtensionSession)
                .where(
                    ExtensionSession.id == device_id,
                    ExtensionSession.user_id == user.id,
                    ExtensionSession.token_version == user.token_version,
                    ExtensionSession.revoked_at.is_(None),
                )
                .values(revoked_at=self.clock())
            )
            await db.commit()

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

    async def refresh(self, payload):
        require_client(payload.client_id)
        proof = verify_token(payload.refresh_token, expected_type="extension_refresh")
        if not proof or not proof.session_id or proof.client_id != payload.client_id:
            raise ExtensionOAuthError()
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
            now = self.clock()
            if (
                not session
                or session.user_id != user.id
                or session.client_id != payload.client_id
                or session.token_version != proof.token_version
                or session.revoked_at is not None
                or ensure_utc_datetime(session.expires_at) <= now
            ):
                raise ExtensionOAuthError()
            require_client(session.client_id, session.extension_id)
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
