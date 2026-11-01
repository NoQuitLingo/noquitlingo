"""Account-bound email codes. Delivery is never proof of email ownership.

The User row serializes sends/guesses and keeps just one challenge. SQL closes
before Resend I/O; uncertain delivery keeps the challenge and send limits intact.
"""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import math
import secrets
from datetime import timedelta
from email.utils import parseaddr
from uuid import uuid4

import httpx
from pydantic import EmailStr, TypeAdapter, ValidationError
from sqlalchemy import select

from app.config import settings
from app.core.datetime_utils import ensure_utc_datetime, utc_now
from app.core.db import open_async_session
from app.db.upsert import with_for_update_if_supported
from app.models.auth.auth_schemas import (
    EmailVerificationConfirmed,
    EmailVerificationSent,
    EmailVerificationStatus,
)
from app.models.auth.user_orm import User
from app.services.core.observability import ApplicationError

CODE_TTL = timedelta(minutes=10)
SEND_COOLDOWN = timedelta(minutes=1)
SEND_WINDOW = timedelta(hours=1)
MAX_SENDS = 10
MAX_ATTEMPTS = 5
_EMAIL = TypeAdapter(EmailStr)


def verification_error(reason: str, status: int, *, retry_after: int = 0):
    headers = {"Cache-Control": "private, no-store"}
    if retry_after:
        headers["Retry-After"] = str(retry_after)
    return ApplicationError(
        code=f"auth.email.verification.{reason}",
        status_code=status,
        safe_message={
            "unavailable": "Email verification is temporarily unavailable. Try again later.",
            "invalid": "This code is invalid or expired. Check it or request a new one.",
            "rate.limited": "Please wait before requesting another code.",
            "session": "Sign in again to verify your email.",
        }[reason],
        retryable=reason == "unavailable",
        safe_params={"retry_after_seconds": retry_after} if retry_after else {},
        headers=headers,
    )


def email_verification_available() -> bool:
    sender = settings.AUTH_EMAIL_FROM.strip()
    if (
        not settings.AUTH_EMAIL_VERIFICATION_ENABLED
        or not settings.RESEND_API_KEY.get_secret_value().strip()
        or not sender
        or len(sender) > 320
        or "\r" in sender
        or "\n" in sender
        or not settings.SECRET_KEY
        or (not settings.DEBUG and settings.SECRET_KEY.startswith("dev-secret-key-"))
    ):
        return False
    try:
        _EMAIL.validate_python(parseaddr(sender)[1])
    except (ValidationError, ValueError):
        return False
    return True


def _digest(user: User, nonce: str, code: str) -> str:
    # A keyed digest protects low-entropy codes from offline database guessing.
    # Purpose, account, email and credential generation prevent cross-use.
    payload = json.dumps(
        ["email-verification-v1", user.id, user.email, user.token_version, nonce, code],
        separators=(",", ":"),
    ).encode()
    return hmac.new(settings.SECRET_KEY.encode(), payload, hashlib.sha256).hexdigest()


async def deliver_verification_code(email: str, code: str, nonce: str) -> None:
    try:
        async with asyncio.timeout(10):
            async with httpx.AsyncClient(timeout=10, trust_env=False) as client:
                response = await client.post(
                    "https://api.resend.com/emails",
                    headers={
                        "Authorization": f"Bearer {settings.RESEND_API_KEY.get_secret_value()}",
                        "User-Agent": "LumoraLingo",
                        "Idempotency-Key": f"email-verification/{nonce}",
                    },
                    json={
                        "from": settings.AUTH_EMAIL_FROM.strip(),
                        "to": [email],
                        "subject": "Your LumoraLingo verification code",
                        "text": (
                            f"Your LumoraLingo verification code is {code}.\n\n"
                            "It expires in 10 minutes. Enter it in the app to verify "
                            "your account email.\n\n"
                            "If you did not request this code, you can ignore this email."
                        ),
                    },
                )
                response.raise_for_status()
                result = response.json()
                if (
                    not isinstance(result, dict)
                    or not isinstance(result.get("id"), str)
                    or not result["id"]
                ):
                    raise ValueError("Missing delivery receipt")
    except (httpx.HTTPError, ValueError, TimeoutError):
        # Never expose provider bodies, recipients, codes or credentials.
        raise verification_error("unavailable", 503) from None


class EmailVerification:
    def __init__(self, sessions, *, sender=None, clock=utc_now):
        self.sessions = sessions
        self.sender = sender or deliver_verification_code
        self.clock = clock

    async def _user(self, db, user_id: int, token_version: int, *, lock=False):
        query = select(User).where(User.id == user_id)
        if lock:
            query = with_for_update_if_supported(query, db)
        user = await db.scalar(query)
        if (
            user is None
            or not user.is_active
            or user.deleted_at is not None
            or user.token_version != token_version
        ):
            raise verification_error("session", 401)
        return user

    def _retry_after(self, user: User, now) -> int:
        deadlines = []
        last_sent = ensure_utc_datetime(user.email_verification_last_sent_at)
        window = ensure_utc_datetime(user.email_verification_window_started_at)
        if last_sent is not None:
            deadlines.append(last_sent + SEND_COOLDOWN)
        if window is not None and user.email_verification_send_count >= MAX_SENDS:
            deadlines.append(window + SEND_WINDOW)
        return max(
            [
                0,
                *(
                    math.ceil((deadline - now).total_seconds())
                    for deadline in deadlines
                ),
            ]
        )

    async def status(self, user_id: int, token_version: int) -> EmailVerificationStatus:
        async with open_async_session(self.sessions) as db:
            user = await self._user(db, user_id, token_version)
            return EmailVerificationStatus(
                is_verified=user.is_verified,
                available=email_verification_available(),
                retry_after_seconds=0
                if user.is_verified
                else self._retry_after(user, self.clock()),
            )

    async def send(self, user_id: int, token_version: int) -> EmailVerificationSent:
        if not email_verification_available():
            raise verification_error("unavailable", 503)
        async with open_async_session(self.sessions) as db:
            user = await self._user(db, user_id, token_version, lock=True)
            if user.is_verified:
                return EmailVerificationSent(
                    is_verified=True, expires_in=0, retry_after_seconds=0
                )
            now = self.clock()
            retry_after = self._retry_after(user, now)
            if retry_after:
                raise verification_error("rate.limited", 429, retry_after=retry_after)
            window = ensure_utc_datetime(user.email_verification_window_started_at)
            if window is None or now >= window + SEND_WINDOW:
                user.email_verification_window_started_at = now
                user.email_verification_send_count = 0
            nonce = uuid4().hex
            code = f"{secrets.randbelow(1_000_000):06d}"
            user.email_verification_nonce = nonce
            user.email_verification_digest = _digest(user, nonce, code)
            user.email_verification_expires_at = now + CODE_TTL
            user.email_verification_attempts = 0
            user.email_verification_last_sent_at = now
            user.email_verification_send_count += 1
            email = user.email
            await db.commit()
        await self.sender(email, code, nonce)
        return EmailVerificationSent(
            expires_in=int(CODE_TTL.total_seconds()),
            retry_after_seconds=int(SEND_COOLDOWN.total_seconds()),
        )

    async def confirm(
        self, user_id: int, token_version: int, code: str
    ) -> EmailVerificationConfirmed:
        invalid = False
        async with open_async_session(self.sessions) as db:
            user = await self._user(db, user_id, token_version, lock=True)
            if user.is_verified:
                return EmailVerificationConfirmed()
            expires = ensure_utc_datetime(user.email_verification_expires_at)
            if (
                expires is None
                or self.clock() >= expires
                or not user.email_verification_nonce
                or not user.email_verification_digest
                or user.email_verification_attempts >= MAX_ATTEMPTS
            ):
                raise verification_error("invalid", 400)
            expected = _digest(user, user.email_verification_nonce, code)
            if not hmac.compare_digest(expected, user.email_verification_digest):
                user.email_verification_attempts += 1
                invalid = True
            else:
                user.is_verified = True
                user.email_verification_nonce = user.email_verification_digest = None
                user.email_verification_expires_at = None
                user.email_verification_attempts = 0
            # Persist failed attempts too; raising inside the session would roll back.
            await db.commit()
        if invalid:
            raise verification_error("invalid", 400)
        return EmailVerificationConfirmed()
