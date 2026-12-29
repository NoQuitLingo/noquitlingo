"""Issue and consume one-use beta signup invitations."""

import hmac
import re
import secrets
from datetime import timedelta

from sqlalchemy import delete, insert, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.core.datetime_utils import utc_now
from app.models.auth.signup_invite_orm import SignupInvite
from app.services.core.observability import ApplicationError

_CODE = re.compile(r"[A-Za-z0-9_-]{32}")


def invite_signup_enabled() -> bool:
    return (
        settings.AUTH_INVITE_SIGNUP_ENABLED
        and not settings.NOQUITLINGO_EMBEDDED_BACKEND
    )


def _code_digest(code: str) -> str:
    return hmac.digest(
        settings.SECRET_KEY.encode(),
        f"signup-invite:bearer:{code}".encode(),
        "sha256",
    ).hex()


def _invite_error(*, missing: bool = False) -> ApplicationError:
    return ApplicationError(
        code="auth.invite.required" if missing else "auth.invite.invalid",
        status_code=403,
        safe_message=(
            "Use an invitation code to create an account."
            if missing
            else "That invitation code is not valid for this signup."
        ),
        expected=True,
    )


def require_invitation_code(value: str | None) -> str:
    code = (value or "").strip()
    if not code:
        raise _invite_error(missing=True)
    if not _CODE.fullmatch(code):
        raise _invite_error()
    return code


async def issue_signup_invite(db: AsyncSession, *, valid_for: timedelta) -> str:
    now = utc_now()
    code = secrets.token_urlsafe(24)
    await db.execute(delete(SignupInvite).where(SignupInvite.expires_at <= now))
    await db.execute(
        insert(SignupInvite).values(
            code_digest=_code_digest(code), expires_at=now + valid_for
        )
    )
    return code


async def revoke_signup_invite(db: AsyncSession, code: str) -> bool:
    revoked = await db.scalar(
        delete(SignupInvite)
        .where(SignupInvite.code_digest == _code_digest(code.strip()))
        .returning(SignupInvite.code_digest)
    )
    return revoked is not None


async def check_signup_invite(db: AsyncSession, value: str) -> None:
    """Check availability without reserving an invitation or authorizing signup."""
    if not invite_signup_enabled():
        raise _invite_error()
    available = await db.scalar(
        select(SignupInvite.expires_at).where(
            SignupInvite.code_digest == signup_invitation_digest(value),
            SignupInvite.expires_at > utc_now(),
        )
    )
    if available is None:
        raise _invite_error()


def signup_invitation_digest(value: str | None) -> str:
    return _code_digest(require_invitation_code(value))


async def consume_signup_invite(db: AsyncSession, code: str) -> None:
    await consume_signup_invite_digest(db, _code_digest(code))


async def consume_signup_invite_digest(db: AsyncSession, code_digest: str) -> None:
    # This delete commits only with the new account. A retry, cancellation, or
    # failed insert must not spend an invite. Only one concurrent attempt wins.
    redeemed = await db.scalar(
        delete(SignupInvite)
        .where(
            SignupInvite.code_digest == code_digest,
            SignupInvite.expires_at > utc_now(),
        )
        .returning(SignupInvite.code_digest)
    )
    if redeemed is None:
        raise _invite_error()
