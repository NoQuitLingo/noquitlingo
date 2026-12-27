"""Mobile-approved browser pairing. Never use website cookies as authority."""

from typing import Annotated

from fastapi import APIRouter, Depends, Form, HTTPException, Path, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute

from app.api.security.auth_deps import AuthenticatedPrincipal, require_current_user
from app.core.db import AsyncSessionFactory, get_async_session_factory
from app.models.auth.auth_schemas import TokenResponse
from app.models.auth.extension_auth_schemas import (
    ExtensionDevice,
    ExtensionPairingApproved,
    ExtensionPairingClaimRequest,
    ExtensionPairingDecisionRequest,
    ExtensionPairingInspectRequest,
    ExtensionPairingInspectResponse,
    ExtensionPairingPending,
    ExtensionPairingStartRequest,
    ExtensionPairingStartResponse,
    ExtensionRevocationRequest,
    ExtensionTokenRequest,
)
from app.services.core.auth_retry import AuthRetry
from app.services.core.extension_auth import ExtensionAuth, ExtensionOAuthError

PRIVATE_HEADERS = {"Cache-Control": "no-store", "Pragma": "no-cache"}


class _ExtensionRoute(APIRoute):
    def get_route_handler(self):
        handler = super().get_route_handler()

        async def private_handler(request: Request):
            try:
                response = await handler(request)
            except RequestValidationError:
                # Never forward rejected proofs, extra keys or JSON fragments to
                # the validation logger or the default FastAPI error renderer.
                grant = self.path.endswith(
                    ("/inspect", "/approve", "/reject", "/claim")
                )
                code = "invalid_grant" if grant else "invalid_request"
                response = JSONResponse({"error": code}, status_code=400)
            except ExtensionOAuthError as error:
                response = JSONResponse({"error": error.code}, status_code=error.status)
            except HTTPException as error:
                error.headers = {**(error.headers or {}), **PRIVATE_HEADERS}
                raise
            response.headers.update(PRIVATE_HEADERS)
            return response

        return private_handler


router = APIRouter(
    prefix="/api/auth/extension", tags=["auth"], route_class=_ExtensionRoute
)


def authorization(action: str = "extension", maximum: int = 60):
    async def owner(
        request: Request,
        sessions: AsyncSessionFactory = Depends(get_async_session_factory),
    ) -> ExtensionAuth:
        await AuthRetry(sessions).reserve_request(
            action, request.client.host if request.client else None, maximum=maximum
        )
        return ExtensionAuth(sessions)

    return owner


async def _account(
    principal: AuthenticatedPrincipal = Depends(require_current_user),
) -> AuthenticatedPrincipal:
    if principal.is_extension:
        raise HTTPException(status_code=403, detail="Account access required")
    return principal


Account = Annotated[AuthenticatedPrincipal, Depends(_account)]
Owner = Annotated[ExtensionAuth, Depends(authorization())]


@router.post("/pairing/start", response_model=ExtensionPairingStartResponse)
async def start_pairing(
    payload: ExtensionPairingStartRequest,
    request: Request,
    owner: ExtensionAuth = Depends(authorization("extension.pairing.start", 12)),
):
    # An Origin mismatch is a veto, not proof that the public ID is genuine.
    origins = request.headers.getlist("origin")
    if origins and origins != [f"chrome-extension://{payload.extension_id}"]:
        raise HTTPException(status_code=403, detail="Origin not allowed")
    return await owner.start(payload.client_id, payload.extension_id)


@router.post(
    "/pairing/claim",
    response_model=ExtensionPairingPending | ExtensionPairingApproved | TokenResponse,
)
async def claim_pairing(
    payload: ExtensionPairingClaimRequest,
    # A poll every four seconds must not exhaust the refresh or approval budget.
    owner: ExtensionAuth = Depends(authorization("extension.pairing.claim", 120)),
):
    return await owner.claim(payload.secret, confirm=payload.confirm)


@router.post("/pairing/inspect", response_model=ExtensionPairingInspectResponse)
async def inspect_pairing(
    payload: ExtensionPairingInspectRequest,
    principal: Account,
    owner: ExtensionAuth = Depends(authorization("extension.pairing.inspect", 30)),
):
    return await owner.inspect(payload.code, principal)


@router.post("/pairing/approve", status_code=204, response_class=Response)
async def approve_pairing(
    payload: ExtensionPairingDecisionRequest, principal: Account, owner: Owner
):
    await owner.decide(payload.approval_token, principal, approve=True)


@router.post("/pairing/reject", status_code=204, response_class=Response)
async def reject_pairing(
    payload: ExtensionPairingDecisionRequest, principal: Account, owner: Owner
):
    await owner.decide(payload.approval_token, principal, approve=False)


@router.get("/devices", response_model=list[ExtensionDevice])
async def list_extension_devices(principal: Account, owner: Owner):
    return await owner.devices(principal)


@router.delete("/devices/{id}", status_code=204, response_class=Response)
async def remove_extension_device(
    id: Annotated[str, Path(pattern=r"^[a-f0-9]{32}$")],
    principal: Account,
    owner: Owner,
):
    await owner.remove_device(id, principal)


@router.post("/token", response_model=TokenResponse)
async def token(payload: Annotated[ExtensionTokenRequest, Form()], owner: Owner):
    return await owner.refresh(payload)


@router.post("/revoke", status_code=204, response_class=Response)
async def revoke(payload: Annotated[ExtensionRevocationRequest, Form()], owner: Owner):
    await owner.revoke(payload.client_id, payload.token)
