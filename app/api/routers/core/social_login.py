"""Start and finish from the client; provider callbacks never issue application tokens."""

import html
import re
import time
from urllib.parse import parse_qs

from fastapi import APIRouter, Depends, Request
from fastapi.responses import HTMLResponse, PlainTextResponse, RedirectResponse
from fastapi.routing import APIRoute
from starlette.datastructures import MutableHeaders

from app.core.db import AsyncSessionFactory, get_async_session_factory
from app.core.native_api import NATIVE_API_SCOPE
from app.models.auth.auth_schemas import (
    DesktopSocialLoginFinish,
    SocialChannel,
    SocialInviteChallenge,
    SocialInviteSignup,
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


class _PrivateSocialRoute(APIRoute):
    async def handle(self, scope, receive, send):
        # Include validation and policy errors, not only successful handoffs.
        async def private_send(message):
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                headers["Cache-Control"] = "private, no-store"
                headers["Referrer-Policy"] = "no-referrer"
            await send(message)

        await super().handle(scope, receive, private_send)


router = APIRouter(
    prefix="/api/auth/social", tags=["auth"], route_class=_PrivateSocialRoute
)


def _surface(request: Request) -> upstream.Surface:
    return "native" if request.scope.get(NATIVE_API_SCOPE) is True else "web"


@router.get("/providers", response_model=SocialLoginProviders)
async def list_providers(channel: SocialChannel, request: Request):
    surface = _surface(request)
    providers: list[SocialProvider] = [
        name
        for name in ("google", "apple")
        if upstream.provider_config(name, channel, surface=surface)
    ]
    signup = registration_status()
    can_offer_provider_signup = bool(providers) and channel != "desktop"
    invite_signup = (
        can_offer_provider_signup and social_login.provider_invite_signup_available()
    )
    return SocialLoginProviders(
        providers=providers,
        email_registration_allowed=signup.registration_allowed,
        provider_registration_allowed=can_offer_provider_signup
        and social_login.provider_registration_allowed(),
        email_invite_signup_available=signup.invite_signup_available,
        provider_invite_signup_available=invite_signup,
        invite_continuation_available=invite_signup and channel in {"ios", "android"},
    )


@router.post("/start", response_model=SocialLoginStarted)
async def start_login(
    payload: SocialLoginStart,
    request: Request,
    sessions: AsyncSessionFactory = Depends(get_async_session_factory),
):
    config = upstream.provider_config(
        payload.provider, payload.channel, surface=_surface(request)
    )
    if config is None:
        raise upstream.unavailable()
    await AuthRetry(sessions).reserve_request(
        "social", request.client.host if request.client else None, maximum=30
    )
    return await social_login.start(sessions, payload, config)


@router.post("/finish", response_model=SocialLoginSession | SocialInviteChallenge)
async def finish_login(
    payload: SocialLoginFinish,
    request: Request,
    sessions: AsyncSessionFactory = Depends(get_async_session_factory),
):
    result = await social_login.finish(
        sessions,
        payload,
        surface=_surface(request),
        admission=registration_admission(request),
    )
    if isinstance(result, SocialInviteChallenge):
        return result
    return await _issue_session(result, request, sessions)


@router.post("/continue-signup", response_model=SocialLoginSession)
async def continue_signup(
    payload: SocialInviteSignup,
    request: Request,
    sessions: AsyncSessionFactory = Depends(get_async_session_factory),
):
    await AuthRetry(sessions).reserve_request(
        "social.invite", request.client.host if request.client else None, maximum=10
    )
    result = await social_login.continue_signup(
        sessions,
        payload,
        surface=_surface(request),
        admission=registration_admission(request),
    )
    return await _issue_session(result, request, sessions)


@router.post("/desktop/finish", response_model=SocialLoginSession | None)
async def finish_desktop_login(
    payload: DesktopSocialLoginFinish,
    request: Request,
    sessions: AsyncSessionFactory = Depends(get_async_session_factory),
):
    result = await social_login.finish_desktop(
        sessions, payload, surface=_surface(request)
    )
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
        **create_token_pair(
            user, provider_auth_at=result.provider_auth_at or int(time.time())
        ),
        user_id=user.id,
        email=user.email,
        account_created=result.account_created,
    )


def _browser_page(title: str, *, location: str = "", status: int = 200):
    link = (
        f'<p><a href="{html.escape(location, quote=True)}">Return to NoQuitLingo</a></p>'
        if location
        else ""
    )
    return HTMLResponse(
        '<!doctype html><html lang="en"><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width, initial-scale=1">'
        f"<title>{title}</title><main><h1>{title}</h1>{link}</main></html>",
        status_code=status,
        headers={
            "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
        },
    )


async def _callback(
    request: Request, provider: SocialProvider, sessions: AsyncSessionFactory
):
    surface = _surface(request)
    message = "Sign-in expired or unavailable. Return to NoQuitLingo and try again."
    bad = (
        PlainTextResponse(message, status_code=400)
        if surface == "native"
        else _browser_page(message, status=400)
    )
    origin = upstream.public_origin(surface)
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
            request.scope["query_string"]
            or request.headers.get("content-type", "").split(";", 1)[0].strip().lower()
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
            and code[0].strip()
            and not error
            or not code
            and len(error) == 1
            and error[0].strip()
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
            surface=surface,
            cancelled=error == [cancel_code],
        )
    except ApplicationError:
        return bad
    if surface == "native" and not code:
        # Desktop can poll for the recorded cancellation/error, but a failed
        # browser return must never launch an app or advertise a receipt.
        return bad
    if channel == "desktop":
        if surface == "native":
            return RedirectResponse("noquitlingo://auth/complete", status_code=303)
        return _browser_page("Return to NoQuitLingo to finish signing in.")
    if channel == "web":
        return RedirectResponse(
            f"{origin}/login?mode=add-account#provider-return={receipt}",
            status_code=303,
        )
    mobile = upstream.mobile_redirect()
    if mobile is None:
        return bad
    target = f"{mobile}?receipt={receipt}"
    if channel == "android" and surface == "web":
        # Preserve the legacy gesture-based Android handoff on the web host.
        return _browser_page("Continue to NoQuitLingo", location=target)
    return RedirectResponse(target, status_code=303)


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
