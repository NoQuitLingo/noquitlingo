"""Browser extension authorization. Token operations never use website cookies."""

from typing import Annotated
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, Form, HTTPException, Query, Request, Response
from fastapi.responses import JSONResponse

from app.api.security.auth_deps import AuthenticatedPrincipal, require_current_user
from app.config import settings
from app.core.db import AsyncSessionFactory, get_async_session_factory
from app.models.auth.auth_schemas import TokenResponse
from app.models.auth.extension_auth_schemas import (
    ExtensionAuthorizationApproval,
    ExtensionAuthorizationContext,
    ExtensionAuthorizationRequest,
    ExtensionAuthorizationResult,
    ExtensionRevocationRequest,
    ExtensionTokenRequest,
)
from app.services.core.auth_retry import AuthRetry
from app.services.core.extension_auth import ExtensionAuthorization, ExtensionOAuthError

PRIVATE_HEADERS = {"Cache-Control": "no-store", "Pragma": "no-cache"}


async def private_request(
    request: Request,
    response: Response,
    sessions: AsyncSessionFactory = Depends(get_async_session_factory),
):
    response.headers.update(PRIVATE_HEADERS)
    await AuthRetry(sessions).reserve_request(
        "extension", request.client.host if request.client else None
    )


router = APIRouter(
    prefix="/api/auth/extension", tags=["auth"], dependencies=[Depends(private_request)]
)


def authorization(sessions: AsyncSessionFactory = Depends(get_async_session_factory)):
    return ExtensionAuthorization(sessions)


def failure(error: ExtensionOAuthError):
    return JSONResponse(
        {"error": error.code}, status_code=error.status, headers=PRIVATE_HEADERS
    )


@router.get("/authorization-context", response_model=ExtensionAuthorizationContext)
async def context(
    query: Annotated[ExtensionAuthorizationRequest, Query()],
    owner: ExtensionAuthorization = Depends(authorization),
):
    try:
        return owner.context(query)
    except ExtensionOAuthError as error:
        return failure(error)


@router.post("/authorize", response_model=ExtensionAuthorizationResult)
async def approve(
    payload: ExtensionAuthorizationApproval,
    request: Request,
    principal: AuthenticatedPrincipal = Depends(require_current_user),
    owner: ExtensionAuthorization = Depends(authorization),
):
    # Explicit bearer authentication, never ambient refresh-cookie authority.
    origin = request.headers.get("origin")
    base = urlsplit(str(request.base_url))
    allowed = {f"{base.scheme}://{base.netloc}", *settings.CORS_ALLOWED_ORIGINS}
    if origin and origin not in allowed:
        raise HTTPException(status_code=403, detail="Origin not allowed")
    try:
        return await owner.approve(payload.request_token, principal)
    except ExtensionOAuthError as error:
        return failure(error)


@router.post("/token", response_model=TokenResponse)
async def token(
    payload: Annotated[ExtensionTokenRequest, Form()],
    owner: ExtensionAuthorization = Depends(authorization),
):
    try:
        if payload.grant_type == "authorization_code":
            return await owner.exchange(payload)
        return await owner.refresh(payload)
    except ExtensionOAuthError as error:
        return failure(error)


@router.post("/revoke", status_code=204)
async def revoke(
    payload: Annotated[ExtensionRevocationRequest, Form()],
    owner: ExtensionAuthorization = Depends(authorization),
):
    try:
        await owner.revoke(payload.client_id, payload.token)
    except ExtensionOAuthError as error:
        return failure(error)
    return Response(status_code=204, headers=PRIVATE_HEADERS)
