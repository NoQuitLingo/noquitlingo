"""Account-bound email codes and durable, independent send/guess backoff.

The User row serializes sends/guesses and keeps one challenge. SQL closes before
provider I/O; uncertain delivery keeps the challenge and consumed send budgets.
"""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import re
import secrets
from datetime import datetime, timedelta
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
from app.services.core.auth_retry import AuthRetry, remaining_seconds, retry_seconds
from app.services.core.observability import ApplicationError
from app.services.core.operations_health import observe
from app.services.core.registration_challenge import verify_protected_challenge

CODE_TTL = timedelta(minutes=10)
SEND_WINDOW = timedelta(hours=1)
MAX_SENDS = 10
MAX_ATTEMPTS = 3
CONFIRM_RETRY_SECONDS = (0, 60, 60)
_EMAIL = TypeAdapter(EmailStr)


def _record_confirmation_failure(user: User, now: datetime) -> int:
    user.email_verification_failures = min(
        user.email_verification_failures + 1, len(CONFIRM_RETRY_SECONDS)
    )
    wait = CONFIRM_RETRY_SECONDS[user.email_verification_failures - 1]
    user.email_verification_retry_at = now + timedelta(seconds=wait) if wait else None
    return wait


def verification_error(
    reason: str, status: int, *, retry_after: int | None = None, **params
):
    headers = {"Cache-Control": "private, no-store"}
    # An explicit zero permits immediate correction, even after a client-side failure.
    if retry_after is not None:
        headers["Retry-After"] = str(retry_after)
        params["retry_after_seconds"] = retry_after
    return ApplicationError(
        code=f"auth.email.verification.{reason}",
        status_code=status,
        safe_message={
            "unavailable": "We couldn't send the code. Check your inbox or try again after the wait.",
            "invalid": "This code is invalid or expired. Check it or request a new one.",
            "rate.limited": "Please wait before requesting another code.",
            "retry": "Please wait before checking another code.",
            "session": "Sign in again to verify your email.",
            "required": "Verify your email before continuing to learning.",
        }[reason],
        retryable=reason in {"unavailable", "rate.limited", "retry"},
        safe_params=params,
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
                        "User-Agent": "NoQuitLingo",
                        "Idempotency-Key": f"email-verification/{nonce}",
                    },
                    json={
                        "from": settings.AUTH_EMAIL_FROM.strip(),
                        "to": [email],
                        "subject": "Your NoQuitLingo verification code",
                        "text": (
                            f"Your NoQuitLingo verification code is {code}.\n\n"
                            "It expires in 10 minutes. Enter it in the app to verify "
                            "your account email and start learning.\n\n"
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
        raise verification_error("unavailable", 503) from None


class EmailVerification:
    def __init__(self, sessions, *, sender=None, clock=utc_now):
        self.sessions = sessions
        self.sender = sender or deliver_verification_code
        self.clock = clock
        self.retries = AuthRetry(sessions, clock=clock)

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
        last_sent = ensure_utc_datetime(user.email_verification_last_sent_at)
        window = ensure_utc_datetime(user.email_verification_window_started_at)
        deadlines = []
        if last_sent is not None:
            attempt = max(
                1,
                user.email_verification_send_attempts,
                user.email_verification_send_count,
            )
            deadlines.append(last_sent + timedelta(seconds=retry_seconds(attempt)))
        if window is not None and user.email_verification_send_count >= MAX_SENDS:
            deadlines.append(window + SEND_WINDOW)
        return max([0, *(remaining_seconds(deadline, now) for deadline in deadlines)])

    async def status(
        self, user_id: int, token_version: int, *, client_ip=None
    ) -> EmailVerificationStatus:
        async with open_async_session(self.sessions) as db:
            user = await self._user(db, user_id, token_version)
            now = self.clock()
            expires = ensure_utc_datetime(user.email_verification_expires_at)
            active = bool(
                expires
                and now < expires
                and user.email_verification_digest
                and user.email_verification_attempts < MAX_ATTEMPTS
            )
            result = EmailVerificationStatus(
                is_verified=user.is_verified,
                available=email_verification_available(),
                retry_after_seconds=0
                if user.is_verified
                else self._retry_after(user, now),
                verification_retry_after_seconds=0
                if user.is_verified
                else remaining_seconds(user.email_verification_retry_at, now),
                attempts_remaining=max(
                    0, MAX_ATTEMPTS - user.email_verification_attempts
                )
                if active
                else 0,
                code_active=active and not user.is_verified,
                turnstile_required=settings.AUTH_TURNSTILE_REQUIRED,
                turnstile_site_key=settings.TURNSTILE_SITE_KEY
                if settings.AUTH_TURNSTILE_REQUIRED
                else None,
                challenge_page_url=settings.AUTH_CHALLENGE_PAGE_URL
                if settings.AUTH_TURNSTILE_REQUIRED
                else None,
            )
        if not result.is_verified:
            result.retry_after_seconds = max(
                result.retry_after_seconds, await self.retries.mail_wait(client_ip)
            )
        return result

    async def send(
        self, user_id: int, token_version: int, *, turnstile_token=None, client_ip=None
    ) -> EmailVerificationSent:
        return await self._send(
            user_id, token_version, turnstile_token=turnstile_token, client_ip=client_ip
        )

    async def send_initial(
        self, user_id: int, token_version: int, *, client_ip=None
    ) -> EmailVerificationSent:
        """Only the protected registration operation calls this, never public input."""
        return await self._send(
            user_id, token_version, client_ip=client_ip, security_verified=True
        )

    async def _send(
        self,
        user_id,
        token_version,
        *,
        turnstile_token=None,
        client_ip=None,
        security_verified=False,
    ):
        async with observe("verification_send", user_id=user_id) as observation:
            result = await self._send_owned(
                user_id,
                token_version,
                turnstile_token=turnstile_token,
                client_ip=client_ip,
                security_verified=security_verified,
            )
            if result.is_verified:
                observation.ignore()
            return result

    async def _send_owned(
        self,
        user_id,
        token_version,
        *,
        turnstile_token=None,
        client_ip=None,
        security_verified=False,
    ):
        async with open_async_session(self.sessions) as db:
            user = await self._user(db, user_id, token_version)
            if user.is_verified:
                return EmailVerificationSent(
                    is_verified=True, expires_in=0, retry_after_seconds=0
                )
            wait = self._retry_after(user, self.clock())
            if wait:
                raise verification_error("rate.limited", 429, retry_after=wait)
        if not email_verification_available():
            raise verification_error("unavailable", 503)
        budget_wait = await self.retries.mail_wait(client_ip)
        if budget_wait:
            raise verification_error("rate.limited", 429, retry_after=budget_wait)
        if not security_verified:
            await verify_protected_challenge(turnstile_token, client_ip, self.retries)
        async with open_async_session(self.sessions) as db:
            user = await self._user(db, user_id, token_version, lock=True)
            if user.is_verified:
                return EmailVerificationSent(
                    is_verified=True, expires_in=0, retry_after_seconds=0
                )
            now = self.clock()
            wait = self._retry_after(user, now)
            if wait:
                raise verification_error("rate.limited", 429, retry_after=wait)
            await self.retries.reserve_mail(db, client_ip)
            # Preserve known pre-migration sends when initializing the new counter.
            user.email_verification_send_attempts = (
                max(
                    user.email_verification_send_attempts,
                    user.email_verification_send_count,
                )
                + 1
            )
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
            # Do not clear the account's wrong-guess backoff when replacing a code.
            email = user.email
            wait = self._retry_after(user, now)
            await db.commit()
        try:
            await self.sender(email, code, nonce)
        except ApplicationError:
            raise verification_error("unavailable", 503, retry_after=wait) from None
        return EmailVerificationSent(
            expires_in=int(CODE_TTL.total_seconds()), retry_after_seconds=wait
        )

    async def confirm(
        self, user_id: int, token_version: int, code: str
    ) -> EmailVerificationConfirmed:
        async with observe("verification_confirm", user_id=user_id) as observation:
            return await self._confirm_owned(user_id, token_version, code, observation)

    async def _confirm_owned(self, user_id, token_version, code, observation):
        invalid = False
        wait = 0
        attempts_left = 0
        async with open_async_session(self.sessions) as db:
            user = await self._user(db, user_id, token_version, lock=True)
            if user.is_verified:
                observation.ignore()
                return EmailVerificationConfirmed()
            now = self.clock()
            wait = remaining_seconds(user.email_verification_retry_at, now)
            if wait:
                raise verification_error(
                    "retry",
                    429,
                    retry_after=wait,
                    attempts_remaining=max(
                        0, MAX_ATTEMPTS - user.email_verification_attempts
                    ),
                )
            expires = ensure_utc_datetime(user.email_verification_expires_at)
            active = bool(
                expires
                and now < expires
                and user.email_verification_nonce
                and user.email_verification_digest
                and user.email_verification_attempts < MAX_ATTEMPTS
            )
            if not active or not re.fullmatch(r"[0-9]{6}", code):
                # An unusable code consumes no guess, but a failed verification
                # request still receives the same durable progressive retry wait.
                wait = _record_confirmation_failure(user, now)
                await db.commit()
                raise verification_error(
                    "invalid",
                    400,
                    retry_after=wait,
                    attempts_remaining=max(
                        0, MAX_ATTEMPTS - user.email_verification_attempts
                    )
                    if active
                    else 0,
                    code_active=active,
                )
            expected = _digest(user, user.email_verification_nonce, code)
            if not hmac.compare_digest(expected, user.email_verification_digest):
                user.email_verification_attempts += 1
                wait = _record_confirmation_failure(user, now)
                attempts_left = max(0, MAX_ATTEMPTS - user.email_verification_attempts)
                invalid = True
            else:
                user.is_verified = True
                user.email_verification_nonce = user.email_verification_digest = None
                user.email_verification_expires_at = (
                    user.email_verification_retry_at
                ) = None
                user.email_verification_attempts = 0
            # Failed guesses must commit before raising; an exception inside the
            # session would roll back the retry deadline and permit rapid guessing.
            await db.commit()
        if invalid:
            raise verification_error(
                "invalid",
                400,
                retry_after=wait,
                attempts_remaining=attempts_left,
                code_active=attempts_left > 0,
            )
        return EmailVerificationConfirmed()
