"""Turnstile gates email signup; it never owns account creation or sessions."""

import asyncio
import re
from ipaddress import ip_address
from urllib.parse import urlsplit

import httpx
from fastapi import HTTPException

from app.config import settings
from app.models.auth.auth_schemas import RegistrationStatusResponse
from app.services.core.signup_invites import invite_signup_enabled

SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify"
REGISTRATION_ACTION = "registration"


class SecurityCheckFailure(HTTPException):
    """Preserve the public denial while classifying infrastructure privately."""

    def __init__(self, *, infrastructure_failure=False):
        super().__init__(403, "Registration security check failed.")
        self.infrastructure_failure = infrastructure_failure


def _configuration_ready() -> bool:
    secret = settings.TURNSTILE_SECRET_KEY.get_secret_value()
    hosts = settings.TURNSTILE_ALLOWED_HOSTNAMES
    if not settings.TURNSTILE_SITE_KEY or not secret or not hosts:
        return False
    if any(
        not re.fullmatch(r"[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?", host) for host in hosts
    ):
        return False
    try:
        page = urlsplit(settings.AUTH_CHALLENGE_PAGE_URL)
        if page.username or page.password or page.hostname not in hosts:
            return False
        if page.scheme != "https" and not (
            settings.DEBUG
            and page.scheme == "http"
            and page.hostname in {"localhost", "127.0.0.1"}
        ):
            return False
    except ValueError:
        return False
    if not settings.DEBUG:
        # Cloudflare's published dummy keys must never enable production signup.
        if any(
            re.match(r"^[123]x0{10,}", key)
            for key in (secret, settings.TURNSTILE_SITE_KEY)
        ):
            return False
        if any(host in {"localhost", "127.0.0.1"} for host in hosts):
            return False
    return True


def registration_status() -> RegistrationStatusResponse:
    from app.services.core.email_verification import email_verification_available

    ready = not settings.AUTH_TURNSTILE_REQUIRED or _configuration_ready()
    mail_ready = (
        not settings.AUTH_EMAIL_VERIFICATION_ENABLED or email_verification_available()
    )
    invite_enabled = invite_signup_enabled()
    public_signup = (
        settings.ALLOW_REGISTRATION and not invite_enabled and ready and mail_ready
    )
    invite_signup = invite_enabled and ready and mail_ready
    challenge = (public_signup or invite_signup) and settings.AUTH_TURNSTILE_REQUIRED
    return RegistrationStatusResponse(
        registration_allowed=public_signup,
        invite_signup_available=invite_signup,
        message=(
            "Registration requires an invitation"
            if invite_signup
            else "Registration is open"
            if public_signup
            else "Registration is closed"
        ),
        turnstile_required=settings.AUTH_TURNSTILE_REQUIRED,
        email_verification_required=settings.AUTH_EMAIL_VERIFICATION_ENABLED,
        turnstile_site_key=settings.TURNSTILE_SITE_KEY if challenge else None,
        challenge_page_url=settings.AUTH_CHALLENGE_PAGE_URL if challenge else None,
    )


async def verify_registration_challenge(
    token: str | None, client_ip: str | None
) -> None:
    if not settings.AUTH_TURNSTILE_REQUIRED:
        return
    forbidden = SecurityCheckFailure()
    if not _configuration_ready():
        raise SecurityCheckFailure(infrastructure_failure=True)
    if not token or len(token) > 2048:
        raise forbidden
    data = {
        "secret": settings.TURNSTILE_SECRET_KEY.get_secret_value(),
        "response": token,
    }
    if client_ip:
        # Only ASGI / trusted-proxy IPs, never raw Forwarded headers. A private
        # proxy/loopback peer is not the visitor's public IP; remoteip is optional.
        try:
            if ip_address(client_ip).is_global:
                data["remoteip"] = client_ip
        except ValueError:
            pass
    try:
        async with asyncio.timeout(10.0):
            async with httpx.AsyncClient(timeout=10.0, trust_env=False) as client:
                response = await client.post(SITEVERIFY_URL, data=data)
                response.raise_for_status()
                result = response.json()
    except (httpx.HTTPError, ValueError, TimeoutError):
        raise SecurityCheckFailure(infrastructure_failure=True) from None
    if not isinstance(result, dict) or not isinstance(result.get("success"), bool):
        raise SecurityCheckFailure(infrastructure_failure=True)
    if result["success"] is False:
        codes = result.get("error-codes")
        expected_codes = {
            "missing-input-response",
            "invalid-input-response",
            "timeout-or-duplicate",
        }
        expected = (
            isinstance(codes, list)
            and bool(codes)
            and all(isinstance(code, str) and code in expected_codes for code in codes)
        )
        raise SecurityCheckFailure(infrastructure_failure=not expected)
    if (
        result.get("action") != REGISTRATION_ACTION
        or result.get("hostname") not in settings.TURNSTILE_ALLOWED_HOSTNAMES
    ):
        raise forbidden


async def verify_protected_challenge(token, client_ip, retries) -> None:
    """Persist failure backoff without retaining SQL across Siteverify."""
    if not settings.AUTH_TURNSTILE_REQUIRED:
        return
    from app.services.core.auth_retry import retry_error

    await retries.check("security", client_ip)
    try:
        await verify_registration_challenge(token, client_ip)
    except HTTPException as exc:
        seconds = await retries.fail("security", client_ip)
        raise retry_error(
            "security",
            seconds,
            infrastructure_failure=getattr(exc, "infrastructure_failure", False),
        ) from None
