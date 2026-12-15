"""Start and finish from the client; provider callbacks never issue application tokens."""

import html
import re
import time
from urllib.parse import parse_qs

from fastapi import APIRouter, Depends, Request, Response
from fastapi.responses import HTMLResponse, RedirectResponse

from app.core.db import AsyncSessionFactory, get_async_session_factory
from app.models.auth.auth_schemas import (
    DesktopSocialLoginFinish,
    SocialChannel,
    SocialLoginFinish,
    SocialLoginProviders,
    SocialLoginSession,
    SocialLoginStart,
    SocialLoginStarted,
    SocialProvider,
)
from app.services.core import social_login, social_providers as upstream
from app.services.core.auth import create_token_pair
from app.services.core.auth_retry import AuthRetry
from app.services.core.email_verification import EmailVerification
from app.services.core.observability import ApplicationError
from app.services.core.registration_challenge import registration_status
from app.services.core.operations_health import bind_login_identity
from app.services.policy import registration_admission

router = APIRouter(prefix="/api/auth/social", tags=["auth"])
_HEADERS = {"Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer"}


@router.get("/providers", response_model=SocialLoginProviders)
async def list_providers(channel: SocialChannel, response: Response):
    response.headers.update(_HEADERS)
    providers: list[SocialProvider] = [
        name for name in ("google", "apple") if upstream.provider_config(name, channel)
    ]
    signup = registration_status()
    can_offer_provider_signup = bool(providers) and channel != "desktop"
    return SocialLoginProviders(
        providers=providers,
        email_registration_allowed=signup.registration_allowed,
        provider_registration_allowed=can_offer_provider_signup
        and social_login.provider_registration_allowed(),
        email_invite_signup_available=signup.invite_signup_available,
        provider_invite_signup_available=can_offer_provider_signup
        and social_login.provider_invite_signup_available(),
    )


@router.post("/start", response_model=SocialLoginStarted)
async def start_login(
    payload: SocialLoginStart,
    request: Request,
    response: Response,
    sessions: AsyncSessionFactory = Depends(get_async_session_factory),
):
    if upstream.provider_config(payload.provider, payload.channel) is None:
        raise upstream.unavailable()
    await AuthRetry(sessions).reserve_request(
        "social", request.client.host if request.client else None, maximum=30
    )
    response.headers.update(_HEADERS)
    return await social_login.start(sessions, payload)


@router.post("/finish", response_model=SocialLoginSession)
async def finish_login(
    payload: SocialLoginFinish,
    request: Request,
    response: Response,
    sessions: AsyncSessionFactory = Depends(get_async_session_factory),
):
    response.headers.update(_HEADERS)
    result = await social_login.finish(
        sessions, payload, admission=registration_admission(request)
    )
    return await _issue_session(result, request, sessions)


@router.post("/desktop/finish", response_model=SocialLoginSession | None)
async def finish_desktop_login(
    payload: DesktopSocialLoginFinish,
    request: Request,
    response: Response,
    sessions: AsyncSessionFactory = Depends(get_async_session_factory),
):
    response.headers.update(_HEADERS)
    result = await social_login.finish_desktop(sessions, payload)
    if result is None:
        return None
    return await _issue_session(result, request, sessions)


async def _issue_session(
    result: social_login.SocialLoginResult,
    request: Request,
    sessions: AsyncSessionFactory,
) -> SocialLoginSession:
    user = result.user
    bind_login_identity(user.email)
    if result.send_verification:
        try:
            await EmailVerification(sessions).send_initial(
                user.id,
                user.token_version,
                client_ip=request.client.host if request.client else None,
            )
        except ApplicationError:
            # The new account is committed; the verification screen can resend.
            pass
    # Storage/admission belongs to the initiating client. Do not replace a
    # different browser account's cookie before that client admits this result.
    return SocialLoginSession(
        **create_token_pair(user, provider_auth_at=int(time.time())),
        user_id=user.id,
        email=user.email,
        account_created=result.account_created,
    )


def _browser_page(title: str, *, location: str = "", status: int = 200):
    link = (
        f'<p><a href="{html.escape(location, quote=True)}">Return to LumoraLingo</a></p>'
        if location
        else ""
    )
    return HTMLResponse(
        '<!doctype html><html lang="en"><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width, initial-scale=1">'
        f"<title>{title}</title><main><h1>{title}</h1>{link}</main></html>",
        status_code=status,
        headers={
            **_HEADERS,
            "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
        },
    )


async def _callback(
    request: Request, provider: SocialProvider, sessions: AsyncSessionFactory
):
    bad = _browser_page(
        "Sign-in expired or unavailable. Return to LumoraLingo and try again.",
        status=400,
    )
    origin = upstream.public_origin()
    if origin is None:
        return bad
    if request.method == "GET":
        if len(request.scope["query_string"]) > 8192:
            return bad
        params = {
            name: request.query_params.getlist(name) for name in request.query_params
        }
    else:
        if (
            request.headers.get("content-type", "").split(";", 1)[0].strip().lower()
            != "application/x-www-form-urlencoded"
        ):
            return bad
        body = bytearray()
        async for chunk in request.stream():
            body.extend(chunk)
            if len(body) > 8192:
                return bad
        try:
            params = parse_qs(body.decode(), max_num_fields=12, keep_blank_values=True)
        except ValueError:
            return bad
    state, code, error = (params.get(key, []) for key in ("state", "code", "error"))
    if (
        len(state) != 1
        or not re.fullmatch(r"[A-Za-z0-9_-]{43}", state[0])
        or not (
            len(code) == 1
            and 0 < len(code[0]) <= 2048
            and not error
            or not code
            and len(error) == 1
        )
    ):
        return bad
    try:
        cancel_code = (
            "access_denied" if provider == "google" else "user_cancelled_authorize"
        )
        channel, receipt = await social_login.record_callback(
            sessions,
            provider,
            state[0],
            code[0] if code else None,
            cancelled=error == [cancel_code],
        )
    except ApplicationError:
        return bad
    if channel == "desktop":
        return _browser_page("Return to LumoraLingo to finish signing in.")
    if channel == "web":
        return RedirectResponse(
            f"{origin}/login?mode=add-account#provider-return={receipt}",
            status_code=303,
            headers=_HEADERS,
        )
    mobile = upstream.mobile_redirect()
    if mobile is None:
        return bad
    target = f"{mobile}?receipt={receipt}"
    if channel == "android":
        # Browser apps may require a user gesture to leave for a custom scheme.
        return _browser_page("Continue to LumoraLingo", location=target)
    return RedirectResponse(target, status_code=303, headers=_HEADERS)


@router.get("/google/callback", include_in_schema=False)
async def google_callback(
    request: Request, sessions: AsyncSessionFactory = Depends(get_async_session_factory)
):
    return await _callback(request, "google", sessions)


@router.post("/apple/callback", include_in_schema=False)
async def apple_callback(
    request: Request, sessions: AsyncSessionFactory = Depends(get_async_session_factory)
):
    return await _callback(request, "apple", sessions)
