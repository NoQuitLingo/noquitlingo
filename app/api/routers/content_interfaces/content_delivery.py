"""Account-authorized ticket issuance and independent server byte fallback."""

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
from pydantic import ValidationError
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
    ChapterCoreSelection,
    DeliveryResolution,
    DeliveryResolveRequest,
    Digest,
    OriginalImageSelection,
    OriginalImageVariant,
    PdfDocumentSelection,
    Revision,
)
from app.services.content.core.content_delivery import (
    ContentDelivery,
    DeliveryActor,
    delivery_error,
)
from app.services.content.core.local_retention import LOCAL_RETENTION_HEADERS


_ACCEPT_DELIVERY = "X-NoQuitLingo-Accept-Delivery"


def _finalize_delivery_headers(headers: MutableHeaders, status_code: int) -> None:
    # Only the admitted content owner grants retention. Control/error responses
    # never inherit it, even if a lazy body changed status after construction.
    if (
        status_code not in {200, 206, 304}
        or headers.get("X-NoQuitLingo-Local-Retention") != "v1"
    ):
        headers["Cache-Control"] = "private, no-store"
        for name in LOCAL_RETENTION_HEADERS:
            if name in headers:
                del headers[name]
    vary = {value.strip().lower() for value in headers.get("Vary", "").split(",")}
    if _ACCEPT_DELIVERY.lower() not in vary:
        headers.add_vary_header(_ACCEPT_DELIVERY)


class _PrivateDeliveryRoute(APIRoute):
    async def handle(self, scope, receive, send):
        # Wrap the ASGI route, not just the endpoint: auth/validation and lazy
        # stream-open errors are rendered by Starlette after handler return.
        async def private_send(message):
            if message["type"] == "http.response.start":
                _finalize_delivery_headers(
                    MutableHeaders(scope=message), message["status"]
                )
            await send(message)

        await super().handle(scope, receive, private_send)

    def get_route_handler(self):
        handler = super().get_route_handler()

        async def private_handler(request: Request):
            # Bound before JSON parsing and never echo credentials/unknown input
            # values in validation errors, including when mounted in a small App.
            if request.method == "POST":
                body = bytearray()
                limit = 24 * 1024
                async for chunk in request.stream():
                    if len(body) + len(chunk) > limit:
                        raise delivery_error("content.delivery.invalid_request", 413)
                    body.extend(chunk)
                request._body = bytes(body)
            try:
                if self.path.endswith(
                    (
                        "/image/{item_id}/{variant:path}",
                        "/pdf/{item_id}",
                        "/read/{kind}/{item_id}/{variant:path}",
                        "/chapter/{item_id}/{variant}",
                    )
                ):
                    _validate_read_controls(request)
                response = await handler(request)
            except RequestValidationError:
                raise delivery_error("content.delivery.invalid_request", 422) from None
            except HTTPException as exc:
                exc.headers = {
                    **(exc.headers or {}),
                    "Cache-Control": "private, no-store",
                }
                raise
            # Chapter response owners may still finalize retention during their
            # first body read. The ASGI wrapper above sees those final headers.
            _finalize_delivery_headers(response.headers, response.status_code)
            if self.path.endswith("/resolve"):
                # Match negotiated GET controls: Fetch's decoded body must have
                # the same bounded length advertised on the wire.
                response.headers["Content-Encoding"] = "identity"
            return response

        return private_handler


def _validate_read_controls(request: Request) -> None:
    # Run before dependencies: ambiguous or unbounded controls must not reach
    # auth, SQL, signing, or byte work. Values never appear in product errors.
    header_limits = {
        _ACCEPT_DELIVERY: 2,
        "Range": 1024,
        "If-None-Match": 8192,
        "If-Range": 8192,
        "Authorization": 8192,
        "Cookie": 16384,
        "X-NoQuitLingo-Local-Profile-Id": 256,
    }
    query_limits = {
        "revision": 200,
        "validator": 64,
        "binding": 64,
        "source_id": 1024,
        "requested_source_id": 1024,
        "token": 8192,
        "access_token": 8192,
        "local_profile_id": 256,
    }
    if len(request.scope.get("query_string", b"")) > 24 * 1024:
        raise delivery_error("content.delivery.invalid_request", 422)
    for key, limit in header_limits.items():
        values = request.headers.getlist(key)
        if len(values) > 1 or any(len(value) > limit for value in values):
            raise delivery_error("content.delivery.invalid_request", 422)
    for key in request.query_params:
        values = request.query_params.getlist(key)
        if len(values) > 1 or any(
            len(value) > query_limits.get(key, 256) for value in values
        ):
            raise delivery_error("content.delivery.invalid_request", 422)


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


@router.get("/read/{kind}/{item_id}/{variant:path}", response_class=Response)
@router.head(
    "/read/{kind}/{item_id}/{variant:path}",
    response_class=Response,
    include_in_schema=False,
)
async def read_delivery(
    request: Request,
    kind: Literal["book-cover", "pdf-document", "original-image"],
    item_id: int,
    variant: str,
    revision: Revision,
    validator: Digest,
    user_id: str = Depends(get_current_user_id),
    principal: AuthenticatedPrincipal | None = Depends(get_current_user),
    owner: ContentDelivery | None = Depends(get_content_delivery),
    range_header: str | None = Header(None, alias="Range", max_length=1024),
    if_none_match: str | None = Header(None, alias="If-None-Match", max_length=8192),
    if_range: str | None = Header(None, alias="If-Range", max_length=8192),
):
    selection_type = {
        "book-cover": BookCoverSelection,
        "pdf-document": PdfDocumentSelection,
        "original-image": OriginalImageSelection,
    }[kind]
    try:
        selection = selection_type(item_id=item_id, variant=variant, revision=revision)
    except ValidationError:
        raise delivery_error("content.delivery.invalid_request", 422) from None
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
    accept_delivery: Literal["v3"] | None = Header(None, alias=_ACCEPT_DELIVERY),
    principal: AuthenticatedAssetPrincipal = Depends(get_current_asset_principal),
    owner: ContentDelivery | None = Depends(get_content_delivery),
    range_header: str | None = Header(None, alias="Range", max_length=1024),
    if_none_match: str | None = Header(None, alias="If-None-Match", max_length=8192),
    if_range: str | None = Header(None, alias="If-Range", max_length=8192),
):
    # Current catalog URLs name the immutable publication revision. Renewal
    # additionally pins its validator; a stale URL must not acquire newer bytes.
    if (
        int(item_id) > 2**31 - 1
        or (revision is None and validator is not None)
        or (v is not None and revision is not None and v != revision)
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
        BookCoverSelection(
            item_id=int(item_id), variant=variant, revision=revision or v
        ),
        validator=validator,
        negotiate=accept_delivery == "v3",
        method=request.method,
        range_header=range_header,
        if_none_match=if_none_match,
        if_range=if_range,
    )


@router.get("/pdf/{item_id}", response_class=Response)
@router.head("/pdf/{item_id}", response_class=Response, include_in_schema=False)
async def read_pdf_delivery(
    request: Request,
    revision: Revision,
    item_id: str = Path(..., pattern=r"^[1-9][0-9]{0,9}$", max_length=10),
    validator: Digest | None = None,
    accept_delivery: Literal["v3"] | None = Header(None, alias=_ACCEPT_DELIVERY),
    principal: AuthenticatedAssetPrincipal = Depends(get_current_asset_principal),
    owner: ContentDelivery | None = Depends(get_content_delivery),
    range_header: str | None = Header(None, alias="Range", max_length=1024),
    if_none_match: str | None = Header(None, alias="If-None-Match", max_length=8192),
    if_range: str | None = Header(None, alias="If-Range", max_length=8192),
):
    if int(item_id) > 2**31 - 1:
        raise delivery_error("content.delivery.invalid_request", 422)
    return await _owner(owner).pdf_response(
        DeliveryActor(
            principal.user_id, principal.token_version, principal.token_expires_at
        ),
        PdfDocumentSelection(item_id=int(item_id), revision=revision),
        validator=validator,
        negotiate=accept_delivery == "v3",
        method=request.method,
        range_header=range_header,
        if_none_match=if_none_match,
        if_range=if_range,
    )


@router.get("/image/{item_id}/{variant:path}", response_class=Response)
@router.head(
    "/image/{item_id}/{variant:path}", response_class=Response, include_in_schema=False
)
async def read_original_image_delivery(
    request: Request,
    variant: OriginalImageVariant,
    revision: Revision,
    item_id: str = Path(..., pattern=r"^[1-9][0-9]{0,9}$", max_length=10),
    validator: Digest | None = None,
    accept_delivery: Literal["v3"] | None = Header(None, alias=_ACCEPT_DELIVERY),
    principal: AuthenticatedAssetPrincipal = Depends(get_current_asset_principal),
    owner: ContentDelivery | None = Depends(get_content_delivery),
    range_header: str | None = Header(None, alias="Range", max_length=1024),
    if_none_match: str | None = Header(None, alias="If-None-Match", max_length=8192),
    if_range: str | None = Header(None, alias="If-Range", max_length=8192),
):
    if int(item_id) > 2**31 - 1:
        raise delivery_error("content.delivery.invalid_request", 422)
    return await _owner(owner).image_response(
        DeliveryActor(
            principal.user_id, principal.token_version, principal.token_expires_at
        ),
        OriginalImageSelection(
            item_id=int(item_id), variant=variant, revision=revision
        ),
        validator=validator,
        negotiate=accept_delivery == "v3",
        method=request.method,
        range_header=range_header,
        if_none_match=if_none_match,
        if_range=if_range,
    )


@router.get("/chapter/{item_id}/{variant}", response_class=Response)
async def read_chapter_delivery(
    variant: Literal["core", "core-sentences"],
    revision: Digest,
    binding: Digest,
    item_id: str = Path(..., pattern=r"^[1-9][0-9]{0,9}$", max_length=10),
    source_id: str = Query(..., min_length=1, max_length=1024),
    requested_source_id: str = Query(..., min_length=1, max_length=1024),
    accept_delivery: Literal["v3"] | None = Header(None, alias=_ACCEPT_DELIVERY),
    user_id: str = Depends(get_current_user_id),
    principal: AuthenticatedPrincipal | None = Depends(get_current_user),
    owner: ContentDelivery | None = Depends(get_content_delivery),
    if_none_match: str | None = Header(None, alias="If-None-Match", max_length=8192),
):
    try:
        selection = ChapterCoreSelection(
            item_id=int(item_id),
            variant=variant,
            revision=revision,
            source_id=source_id,
            requested_source_id=requested_source_id,
        )
    except ValidationError:
        raise delivery_error("content.delivery.invalid_request", 422) from None
    return await _owner(owner).chapter_server_response(
        _actor(user_id, principal),
        selection,
        binding=binding,
        if_none_match=if_none_match,
        negotiate=accept_delivery == "v3",
    )
