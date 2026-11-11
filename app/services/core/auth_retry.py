"""Durable retry deadlines and send budgets. SQL never spans a provider wait."""

from __future__ import annotations

import hashlib
import hmac
import math
from datetime import timedelta

from sqlalchemy import delete, select

from app.config import settings
from app.core.datetime_utils import ensure_utc_datetime, utc_now
from app.core.db import open_async_session
from app.db.upsert import (
    insert_for_session,
    on_conflict_do_nothing_for_session,
    with_for_update_if_supported,
)
from app.models.auth.user_orm import AuthRetryLimit
from app.services.core.observability import ApplicationError

RETRY_SECONDS = (60, 120, 300)
WINDOW = timedelta(hours=1)
RETENTION = timedelta(days=1)


def retry_seconds(attempt: int) -> int:
    return RETRY_SECONDS[min(max(attempt - 1, 0), len(RETRY_SECONDS) - 1)]


def remaining_seconds(deadline, now) -> int:
    deadline = ensure_utc_datetime(deadline)
    return max(0, math.ceil((deadline - now).total_seconds())) if deadline else 0


def retry_error(
    action: str, seconds: int, *, infrastructure_failure: bool = False
) -> ApplicationError:
    return ApplicationError(
        code=f"auth.{action}.retry",
        status_code=429,
        infrastructure_failure=infrastructure_failure,
        safe_message="Please wait before trying again. Your entries have been kept.",
        retryable=True,
        safe_params={"retry_after_seconds": seconds},
        headers={"Retry-After": str(seconds), "Cache-Control": "private, no-store"},
    )


class AuthRetry:
    def __init__(self, sessions, *, clock=utc_now):
        self.sessions = sessions
        self.clock = clock

    @staticmethod
    def key(action: str, identity: str | None) -> str:
        # Only trusted ASGI/proxy peer addresses enter the IP identity. Never
        # accept an arbitrary Forwarded header, or store a raw address/email.
        return hmac.new(
            settings.SECRET_KEY.encode(),
            f"auth-retry-v1\0{action}\0{identity or 'unknown'}".encode(),
            hashlib.sha256,
        ).hexdigest()

    async def _locked(self, db, key: str, now) -> AuthRetryLimit:
        statement = insert_for_session(db, AuthRetryLimit).values(
            key=key, updated_at=now
        )
        await db.execute(
            on_conflict_do_nothing_for_session(statement, db, index_elements=["key"])
        )
        row = await db.scalar(
            with_for_update_if_supported(
                select(AuthRetryLimit).where(AuthRetryLimit.key == key), db
            )
        )
        return row

    async def wait(self, action: str, identity: str | None) -> int:
        async with open_async_session(self.sessions) as db:
            deadline = await db.scalar(
                select(AuthRetryLimit.retry_at).where(
                    AuthRetryLimit.key == self.key(action, identity)
                )
            )
        return remaining_seconds(deadline, self.clock())

    async def check(self, action: str, identity: str | None) -> None:
        wait = await self.wait(action, identity)
        if wait:
            raise retry_error(action, wait)

    async def fail(self, action: str, identity: str | None) -> int:
        now = self.clock()
        async with open_async_session(self.sessions) as db:
            # Indexed expiry keeps anonymous buckets bounded. Expiry never
            # shortens an active deadline or the one-hour mail allowance.
            await db.execute(
                delete(AuthRetryLimit).where(
                    AuthRetryLimit.updated_at < now - RETENTION
                )
            )
            bucket = await self._locked(db, self.key(action, identity), now)
            wait = remaining_seconds(bucket.retry_at, now)
            if not wait:
                bucket.failures = min(3, bucket.failures + 1)
                wait = retry_seconds(bucket.failures)
                bucket.retry_at = now + timedelta(seconds=wait)
                bucket.updated_at = now
            await db.commit()
        return wait

    async def reserve_request(
        self, action: str, identity: str | None, maximum: int = 60
    ) -> None:
        """Bound anonymous protocol traffic without retaining raw peer addresses."""
        now = self.clock()
        wait = 0
        async with open_async_session(self.sessions) as db:
            await db.execute(
                delete(AuthRetryLimit).where(
                    AuthRetryLimit.updated_at < now - RETENTION
                )
            )
            bucket = await self._locked(db, self.key(action, identity), now)
            started = ensure_utc_datetime(bucket.window_started_at)
            if started is None or now >= started + timedelta(minutes=1):
                bucket.window_started_at = now
                bucket.window_count = 0
            if bucket.window_count >= maximum:
                wait = remaining_seconds(
                    bucket.window_started_at + timedelta(minutes=1), now
                )
            else:
                bucket.window_count += 1
            bucket.updated_at = now
            await db.commit()
        if wait:
            raise retry_error(action, wait)

    async def mail_wait(self, identity: str | None) -> int:
        now = self.clock()
        maxima = {
            self.key("mail-global", "global"): settings.AUTH_EMAIL_GLOBAL_SENDS_PER_HOUR
        }
        if identity:
            maxima[self.key("mail-ip", identity)] = (
                settings.AUTH_EMAIL_IP_SENDS_PER_HOUR
            )
        async with open_async_session(self.sessions) as db:
            buckets = (
                await db.scalars(
                    select(AuthRetryLimit).where(AuthRetryLimit.key.in_(maxima))
                )
            ).all()
            waits = []
            for bucket in buckets:
                started = ensure_utc_datetime(bucket.window_started_at)
                if started and bucket.window_count >= maxima[bucket.key]:
                    waits.append(remaining_seconds(started + WINDOW, now))
        return max([0, *waits])

    async def reserve_mail(self, db, identity: str | None) -> None:
        """Caller owns the account lock/transaction; failed sends spend budget too."""
        now = self.clock()
        specifications = [
            (
                self.key("mail-global", "global"),
                settings.AUTH_EMAIL_GLOBAL_SENDS_PER_HOUR,
            )
        ]
        if identity:
            specifications.append(
                (self.key("mail-ip", identity), settings.AUTH_EMAIL_IP_SENDS_PER_HOUR)
            )
        buckets = []
        wait = 0
        # Fixed key order avoids lock inversion between accounts/peers.
        for key, maximum in sorted(specifications):
            bucket = await self._locked(db, key, now)
            started = ensure_utc_datetime(bucket.window_started_at)
            if started is None or now >= started + WINDOW:
                bucket.window_started_at = now
                bucket.window_count = 0
            if bucket.window_count >= maximum:
                wait = max(
                    wait, remaining_seconds(bucket.window_started_at + WINDOW, now)
                )
            buckets.append(bucket)
        if wait:
            raise retry_error("email.verification", wait)
        for bucket in buckets:
            bucket.window_count += 1
            bucket.updated_at = now
