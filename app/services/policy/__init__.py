"""Bind a registration request to a decision inside the account transaction."""

from ipaddress import IPv6Address, ip_address

from fastapi import Request
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.services.core.auth_retry import retry_error
from app.services.core.observability import ApplicationError
from app.services.policy.contract import Admission, Decision, Policy, PolicyContext


def _client_ip(request: Request) -> str | None:
    # The ASGI server owns proxy trust. Never reinterpret forwarded headers here.
    if not request.client:
        return None
    try:
        address = ip_address(request.client.host)
    except ValueError:
        return None
    if isinstance(address, IPv6Address):
        if address.scope_id is not None:
            return None
        address = address.ipv4_mapped or address
    return str(address)


def _unavailable() -> ApplicationError:
    return ApplicationError(
        code="auth.signup.unavailable",
        status_code=503,
        safe_message="Registration is temporarily unavailable. Please try again later.",
        retryable=True,
        infrastructure_failure=True,
        headers={"Cache-Control": "private, no-store"},
    )


def registration_admission(request: Request) -> Admission | None:
    policy: Policy | None = getattr(request.app.state, "policy", None)
    if policy is None and not settings.POLICY_PLUGIN_PATH:
        return None
    context = PolicyContext(client_ip=_client_ip(request))

    async def admit(db: AsyncSession) -> None:
        if policy is None:
            raise _unavailable()
        try:
            decision = await policy.admit(event="registration", context=context, db=db)
        except Exception:
            raise _unavailable() from None
        if not isinstance(decision, Decision):
            raise _unavailable()
        wait = decision.retry_after_seconds
        if wait is not None:
            if type(wait) is not int or not 0 < wait <= 2**31 - 1:
                raise _unavailable()
            raise retry_error("signup", wait)

    return admit
