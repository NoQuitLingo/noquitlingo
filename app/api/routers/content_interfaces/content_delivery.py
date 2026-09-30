"""Logical resolution and service-only live authority; no provider proxy routes."""

from typing import Literal

from fastapi import (
    APIRouter,
    Depends,
    Header,
    HTTPException,
    Path,
    Query,
    Request,
    Response,
)
from fastapi.exceptions import RequestValidationError
from fastapi.routing import APIRoute
from starlette.datastructures import MutableHeaders

from app.api.deps.auth import (
    AuthenticatedAssetPrincipal,
    get_current_asset_principal,
    get_current_user_id,
)
from app.api.deps.content_runtime import get_content_delivery
from app.api.security.auth_deps import AuthenticatedPrincipal, get_current_user
from app.models.content.content_delivery_schemas import (
    BookCoverSelection,
    DeliveryAuthorityRequest,
    DeliveryAuthorityResponse,
    DeliveryResolution,
    DeliveryResolveRequest,
    Digest,
    PdfDocumentSelection,
    Revision,
)
from app.services.content.core.content_delivery import (
    ContentDelivery,
    DeliveryActor,
    delivery_error,
)


_ACCEPT_DELIVERY = "X-Lumora-Accept-Delivery"


class _PrivateDeliveryRoute(APIRoute):
    async def handle(self, scope, receive, send):
        # Wrap the ASGI route, not just the endpoint: auth/validation and lazy
        # stream-open errors are rendered by Starlette after handler return.
        if self.path.endswith("/cover/{item_id}/{variant}"):

            async def private_send(message):
                if message["type"] == "http.response.start":
                    headers = MutableHeaders(scope=message)
                    headers["Cache-Control"] = "private, no-store"
                    headers.add_vary_header(_ACCEPT_DELIVERY)
                await send(message)

            await super().handle(scope, receive, private_send)
        else:
            await super().handle(scope, receive, send)

    def get_route_handler(self):
        handler = super().get_route_handler()

        async def private_handler(request: Request):
            # Bound before JSON parsing and never echo credentials/unknown input
            # values in validation errors, including when mounted in a small App.
            if request.method == "POST":
                body = bytearray()
                async for chunk in request.stream():
                    if len(body) + len(chunk) > 24 * 1024:
                        raise delivery_error("content.delivery.invalid_request", 413)
                    body.extend(chunk)
                request._body = bytes(body)
            try:
                response = await handler(request)
            except RequestValidationError:
                raise delivery_error("content.delivery.invalid_request", 422) from None
            except HTTPException as exc:
                exc.headers = {
                    **(exc.headers or {}),
                    "Cache-Control": "private, no-store",
                }
                raise
            response.headers["Cache-Control"] = "private, no-store"
            return response

        return private_handler


router = APIRouter(prefix="/api/content/delivery", route_class=_PrivateDeliveryRoute)


def _owner(owner: ContentDelivery | None) -> ContentDelivery:
    if owner is None:
        raise delivery_error("content.delivery.unavailable", 503, retryable=True)
    return owner


def _actor(user_id: str, principal: AuthenticatedPrincipal | None) -> DeliveryActor:
    if principal is None:
        return DeliveryActor(user_id)
    return DeliveryActor(user_id, principal.token_version, principal.token_expires_at)


@router.post("/resolve", response_model=DeliveryResolution)
async def resolve_delivery(
    payload: DeliveryResolveRequest,
    user_id: str = Depends(get_current_user_id),
    principal: AuthenticatedPrincipal | None = Depends(get_current_user),
    owner: ContentDelivery | None = Depends(get_content_delivery),
):
    return await _owner(owner).resolve(_actor(user_id, principal), payload)


@router.get("/read/{kind}/{item_id}/{variant}", response_class=Response)
@router.head(
    "/read/{kind}/{item_id}/{variant}", response_class=Response, include_in_schema=False
)
async def read_delivery(
    request: Request,
    kind: Literal["book-cover", "pdf-document"],
    item_id: int,
    variant: Literal["cover-thumb", "cover-large", "document"],
    revision: Revision,
    validator: Digest,
    user_id: str = Depends(get_current_user_id),
    principal: AuthenticatedPrincipal | None = Depends(get_current_user),
    owner: ContentDelivery | None = Depends(get_content_delivery),
    range_header: str | None = Header(None, alias="Range", max_length=1024),
    if_none_match: str | None = Header(None, alias="If-None-Match", max_length=8192),
    if_range: str | None = Header(None, alias="If-Range", max_length=8192),
):
    selection_type = (
        BookCoverSelection if kind == "book-cover" else PdfDocumentSelection
    )
    if not 0 < item_id <= 2**31 - 1 or (kind == "pdf-document") != (
        variant == "document"
    ):
        raise delivery_error("content.delivery.invalid_request", 422)
    selection = selection_type(item_id=item_id, variant=variant, revision=revision)
    return await _owner(owner).server_response(
        _actor(user_id, principal),
        selection,
        validator=validator,
        method=request.method,
        range_header=range_header,
        if_none_match=if_none_match,
        if_range=if_range,
    )


@router.get("/cover/{item_id}/{variant}", response_class=Response)
@router.head(
    "/cover/{item_id}/{variant}", response_class=Response, include_in_schema=False
)
async def read_cover_delivery(
    request: Request,
    variant: Literal["cover-thumb", "cover-large"],
    item_id: str = Path(..., pattern=r"^[1-9][0-9]{0,9}$", max_length=10),
    revision: Revision | None = None,
    validator: Digest | None = None,
    v: str | None = Query(
        None, min_length=1, max_length=256, pattern=r"^[a-zA-Z0-9:_@.\-]+$"
    ),
    accept_delivery: Literal["v1"] | None = Header(None, alias=_ACCEPT_DELIVERY),
    principal: AuthenticatedAssetPrincipal = Depends(get_current_asset_principal),
    owner: ContentDelivery | None = Depends(get_content_delivery),
    range_header: str | None = Header(None, alias="Range", max_length=1024),
    if_none_match: str | None = Header(None, alias="If-None-Match", max_length=8192),
    if_range: str | None = Header(None, alias="If-Range", max_length=8192),
):
    # `v` is only an opaque cache buster, never a publication revision. Explicit
    # renewal instead binds both the revision and original transport validator.
    if (
        int(item_id) > 2**31 - 1
        or (revision is None) != (validator is None)
        or len(request.headers.getlist(_ACCEPT_DELIVERY)) > 1
        or any(
            len(request.query_params.getlist(key)) > 1
            for key in ("revision", "validator", "v")
        )
    ):
        raise delivery_error("content.delivery.invalid_request", 422)
    return await _owner(owner).cover_response(
        DeliveryActor(
            principal.user_id, principal.token_version, principal.token_expires_at
        ),
        BookCoverSelection(item_id=int(item_id), variant=variant, revision=revision),
        validator=validator,
        negotiate=accept_delivery == "v1",
        method=request.method,
        range_header=range_header,
        if_none_match=if_none_match,
        if_range=if_range,
    )


@router.post(
    "/authority", response_model=DeliveryAuthorityResponse, include_in_schema=False
)
async def authorize_delivery(
    payload: DeliveryAuthorityRequest,
    service_credential: str | None = Header(None, alias="X-Lumora-Delivery-Service"),
    owner: ContentDelivery | None = Depends(get_content_delivery),
):
    # This is not ordinary account authentication. Both the deployment credential
    # and the scope-bound capability are required, followed by live SQL admission.
    return await _owner(owner).authorize(payload, service_credential=service_credential)
