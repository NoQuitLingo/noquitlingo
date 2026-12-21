"""Bind server-validated facts to the optional policies selected at startup."""

from ipaddress import IPv6Address, ip_address

from fastapi import Request
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.services.core.auth_retry import retry_error
from app.services.core.observability import ApplicationError
from app.services.policy.contract import (
    Admission,
    Decision,
    Policies,
    RegistrationContext,
    WordbookContext,
    WordbookLimits,
)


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


def _unavailable(*, wordbook: bool = False) -> ApplicationError:
    return ApplicationError(
        code="wordbook.unavailable" if wordbook else "auth.signup.unavailable",
        status_code=503,
        safe_message=(
            "Wordbook import is temporarily unavailable."
            if wordbook
            else "Registration is temporarily unavailable. Please try again later."
        ),
        retryable=True,
        infrastructure_failure=True,
        headers={"Cache-Control": "private, no-store"},
    )


def registration_admission(request: Request) -> Admission | None:
    policies: Policies | None = getattr(request.app.state, "policies", None)
    if policies is None:
        if not settings.POLICY_PLUGIN_PATH:
            return None
    elif policies.registration is None:
        return None
    client_ip = _client_ip(request)

    async def admit(
        db: AsyncSession,
        *,
        email: str,
        invitation_applied: bool,
        provider: str | None = None,
    ) -> None:
        # Defer even a load failure until we know this is a new account, not sign-in.
        if policies is None or policies.registration is None:
            raise _unavailable()
        context = RegistrationContext(
            client_ip=client_ip,
            signup_method="email" if provider is None else "social",
            provider=provider,
            invitation_applied=invitation_applied,
            email_domain=email.rpartition("@")[2].strip().casefold() or None,
        )
        try:
            decision = await policies.registration.admit(
                event="registration", context=context, db=db
            )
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


def wordbook_limits(
    request: Request, user_id: str, learning_language: str, defaults: WordbookLimits
) -> WordbookLimits:
    policies: Policies | None = getattr(request.app.state, "policies", None)
    if policies is None and settings.POLICY_PLUGIN_PATH:
        raise _unavailable(wordbook=True)
    if policies is None or policies.wordbook is None:
        return defaults
    context = WordbookContext(
        client_ip=_client_ip(request),
        actor_id=user_id,
        learning_language=learning_language,
    )
    try:
        result = policies.wordbook.limits(context=context, defaults=defaults)
        if not isinstance(result, WordbookLimits):
            raise TypeError("Expected WordbookLimits")
        result.validate_override()
        return result
    except Exception:
        raise _unavailable(wordbook=True) from None
