"""App-owned live delivery authority, separate from transport and byte liveness.

Only prepared book covers are edge eligible in this first contract. PDF documents
have an independently authorized server route until their Worker lifecycle gate
is qualified. Chapters, archive members, account assets and all audio continue to
use their existing server owners; they cannot be selected through this API.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
from datetime import datetime, timezone
import hashlib
import json
import re
import time
from urllib.parse import parse_qs, urlencode, urlsplit

import anyio
from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import select
from starlette.responses import JSONResponse, Response

from app.config import Settings
from app.core.db import AsyncSessionFactory, open_async_session
from app.models.auth.user_orm import User
from app.models.content.content_orm import SourceItem
from app.models.content.content_publication_schemas import WholeObjectDelivery
from app.models.content.content_delivery_schemas import (
    BookCoverSelection,
    DeliveryAuthorityRequest,
    DeliveryAuthorityResponse,
    DeliveryResolution,
    DeliveryResolveRequest,
    DeliveryRoute,
    DeliverySelection,
    DeliverySource,
    PdfDocumentSelection,
)
from app.services.content.core.content_delivery_security import (
    DeliverySecurity,
    DeliverySecurityError,
)
from app.services.content.core.content_publications import (
    ContentPublicationError,
    ContentResourceRead,
    resolve_content_resource,
)
from app.services.content.core.managed_byte_response import _byte_read
from app.services.content.index.content_index_query_service import (
    resolve_indexed_pdf_resource,
)
from app.services.content.reading.managed_pdf_read import resolve_pdf_resource
from app.services.core.managed_byte_response import (
    ManagedStreamingResponse,
    _check_receipt,
    _etag,
    _storage_error,
    managed_object_iterator,
    managed_object_response,
    plan_managed_object_response,
)
from app.services.core.managed_files import ManagedFiles
from app.services.core.managed_storage import ObjectReceipt, StorageError
from app.services.core.observability import ApplicationError
from app.services.core.storage_work import drain_task

_PRIVATE = {"Cache-Control": "private, no-store"}
_B2_HOST = re.compile(r"s3\.[a-z0-9-]+\.backblazeb2\.com")
_MAX_COVER_BYTES = 2 * 1024 * 1024


@dataclass(frozen=True, repr=False)
class DeliveryActor:
    """Detached verified request identity; never construct from public JSON."""

    user_id: str
    token_version: int | None = None
    token_expires_at: int | None = None


@dataclass(frozen=True)
class _Admission:
    selection: DeliverySelection
    resource: ContentResourceRead
    validator: str


def delivery_error(code: str, status: int, *, retryable: bool = False):
    return ApplicationError(
        code=code,
        status_code=status,
        safe_message="This content is unavailable. Reopen it and try again.",
        retryable=retryable,
        headers=_PRIVATE,
    )


def _security_error(exc: DeliverySecurityError):
    status = {
        "content.delivery.service_denied": 401,
        "content.delivery.invalid_capability": 401,
        "content.delivery.capability_expired": 401,
        "content.delivery.route_retired": 410,
    }.get(exc.code, 401)
    return delivery_error(exc.code, status)


def _sign_source(store, receipt, *, start, end, capability_expires_at):
    # Evaluate after worker admission, not before a possible queue wait. Verify
    # the actual SigV4 expiry too: a slow signer/clock boundary must never extend
    # a source grant past the application capability that authorized it.
    remaining = min(60, capability_expires_at - int(time.time()))
    if remaining <= 0:
        raise delivery_error("content.delivery.capability_expired", 401)
    signed = store.presign_exact_read(
        receipt.as_s3(), start=start, end=end, expires_seconds=remaining
    )
    try:
        query = parse_qs(urlsplit(signed.url.get_secret_value()).query)
        dates, durations = query["X-Amz-Date"], query["X-Amz-Expires"]
        if len(dates) != 1 or len(durations) != 1:
            raise ValueError("Invalid signed expiry")
        issued_at = int(
            datetime.strptime(dates[0], "%Y%m%dT%H%M%SZ")
            .replace(tzinfo=timezone.utc)
            .timestamp()
        )
        duration = int(durations[0])
        if not 1 <= duration <= 60:
            raise ValueError("Invalid signed expiry")
        expires_at = issued_at + duration
    except (KeyError, ValueError, OverflowError):
        raise delivery_error("content.resource.integrity.failed", 502) from None
    if not int(time.time()) < expires_at <= capability_expires_at:
        raise delivery_error("content.delivery.capability_expired", 401)
    return signed, expires_at


def _server_route(admitted: _Admission) -> DeliveryRoute:
    selection = admitted.selection
    query = urlencode({"revision": selection.revision, "validator": admitted.validator})
    return DeliveryRoute(
        url=(
            f"/api/content/delivery/read/{selection.kind}/"
            f"{selection.item_id}/{selection.variant}?{query}"
        ),
        authorization="session",
    )


class ContentDelivery:
    def __init__(
        self,
        files: ManagedFiles,
        session_factory: AsyncSessionFactory,
        config: Settings,
    ):
        self.files = files
        self._sessions = session_factory
        self.security = DeliverySecurity(config)
        self._operations: set[asyncio.Task] = set()
        self._closed = False

    async def _run(self, operation, *args, **kwargs):
        if self._closed or len(self._operations) >= 32:
            raise delivery_error("content.delivery.busy", 503, retryable=True)
        task = asyncio.create_task(operation(*args, **kwargs))
        self._operations.add(task)
        try:
            return await asyncio.shield(task)
        except asyncio.CancelledError:
            # These bounded operations contain only short SQL and local signing,
            # never a provider body. Drain the entire checkout/lease before exit.
            with anyio.CancelScope(shield=True):
                try:
                    await drain_task(task)
                except Exception:
                    pass
            raise
        except DeliverySecurityError as exc:
            raise _security_error(exc) from None
        except StorageError as exc:
            raise _storage_error(exc) from None
        finally:
            self._operations.discard(task)

    async def aclose(self):
        self._closed = True
        with anyio.CancelScope(shield=True):
            for task in tuple(self._operations):
                try:
                    await drain_task(task)
                except Exception:
                    pass

    def authenticate_service(self, credential: str | None) -> None:
        try:
            self.security.authenticate_service(credential)
        except DeliverySecurityError as exc:
            raise _security_error(exc) from None

    async def _check_account(self, db, actor: DeliveryActor) -> None:
        if actor.user_id.startswith("local:") and actor.token_version is None:
            # Only the ordinary Local-Only authentication dependency constructs
            # this actor. Local identities are never minted into capabilities.
            return
        if not actor.user_id.isascii() or not actor.user_id.isdecimal():
            raise delivery_error("content.delivery.access_denied", 401)
        row = (
            await db.execute(
                select(User.token_version).where(
                    User.id == int(actor.user_id),
                    User.is_active.is_(True),
                    User.deleted_at.is_(None),
                )
            )
        ).one_or_none()
        if row is None or row.token_version != actor.token_version:
            raise delivery_error("content.delivery.access_denied", 401)

    async def _admit(
        self,
        actor: DeliveryActor,
        selection: DeliverySelection,
        expected_validator: str | None = None,
    ) -> _Admission:
        try:
            async with open_async_session(self._sessions) as db:
                await self._check_account(db, actor)
                # Membership precedes item metadata hydration and provider work.
                resource = await resolve_content_resource(
                    db,
                    user_id=actor.user_id,
                    item_id=selection.item_id,
                    resource_key=selection.variant,
                    expected_revision=selection.revision,
                )
                item = (
                    await db.execute(
                        select(
                            SourceItem.item_id,
                            SourceItem.item_type,
                            SourceItem.detail_json["storage_mode"]
                            .as_string()
                            .label("storage_mode"),
                            SourceItem.detail_json["source_format"]
                            .as_string()
                            .label("source_format"),
                        ).where(SourceItem.id == selection.item_id)
                    )
                ).one_or_none()
                if item is None or item.storage_mode != "managed":
                    raise delivery_error("content.delivery.unavailable", 404)
                if isinstance(selection, BookCoverSelection):
                    # The resource owner already bound the active indexed revision
                    # and membership. Check the cover domain without resolving the
                    # same publication a second time.
                    kind = "pdf" if item.source_format == "pdf" else "epub"
                    if (
                        item.item_type != "book"
                        or resource.kind != kind
                        or resource.resource.role != "cover"
                    ):
                        raise delivery_error("content.delivery.unavailable", 404)
                else:
                    if resource.kind != "pdf":
                        raise delivery_error("content.delivery.unavailable", 404)
                    indexed = await resolve_indexed_pdf_resource(
                        db, user_id=actor.user_id, item_reference=item.item_id
                    )
                    if indexed is None or indexed.managed_item_id != selection.item_id:
                        raise delivery_error("content.delivery.unavailable", 404)
                    resource = await resolve_pdf_resource(
                        db,
                        user_id=actor.user_id,
                        item_id=selection.item_id,
                        revision=indexed.document_revision,
                    )
        except ContentPublicationError as exc:
            if exc.code == "content.revision_changed":
                raise delivery_error(exc.code, 409) from None
            raise delivery_error("content.delivery.unavailable", 404) from None
        except ApplicationError:
            # Our own finite auth/domain errors are already safe; ApplicationError
            # subclasses HTTPException and must not be collapsed into a 404.
            raise
        except HTTPException as exc:
            # Domain index errors may carry historical filenames; never copy them.
            raise delivery_error(
                "content.delivery.unavailable", 409 if exc.status_code == 409 else 404
            ) from None
        if not isinstance(resource.resource.delivery, WholeObjectDelivery):
            raise delivery_error("content.delivery.unsupported", 409)
        if isinstance(selection, BookCoverSelection) and (
            resource.resource.media_type != "image/webp"
            or not 0 < resource.object_size <= _MAX_COVER_BYTES
        ):
            raise delivery_error("content.resource.integrity.failed", 502)
        if isinstance(selection, PdfDocumentSelection) and (
            resource.resource.media_type != "application/pdf"
            or resource.resource.role != "source"
        ):
            raise delivery_error("content.resource.integrity.failed", 502)
        validator = _etag(_byte_read(resource))[1:-1]
        if expected_validator is not None and expected_validator != validator:
            raise delivery_error("content.revision_changed", 409)
        return _Admission(
            selection.model_copy(update={"revision": resource.revision}),
            resource,
            validator,
        )

    def _edge_eligible(self, admitted: _Admission, receipt: ObjectReceipt) -> bool:
        # Qualification is deliberately narrower than storage support. The PDF
        # terminal-event gate and member/chapter projection are not enabled here.
        if (
            not self.security.enabled
            or admitted.selection.kind != "book-cover"
            or receipt.backend != "s3"
            or self.files.storage.s3 is None
        ):
            return False
        try:
            location = urlsplit(receipt.location)
            port = location.port
        except ValueError:
            raise StorageError("storage.invalid_reference") from None
        if (
            location.scheme != "https"
            or location.username is not None
            or location.password is not None
            or port not in (None, 443)
            or location.path not in ("", "/")
            or location.query
            or location.fragment
            or not _B2_HOST.fullmatch(location.hostname or "")
        ):
            return False
        self.files.storage.s3.validate_location(receipt.as_s3())
        return True

    async def resolve(
        self, actor: DeliveryActor, request: DeliveryResolveRequest
    ) -> DeliveryResolution:
        return await self._run(self._resolve, actor, request)

    async def _resolve(self, actor, request):
        admitted = await self._admit(
            actor, request.selection, request.expected_validator
        )
        async with self.files.lease(admitted.resource.resource.object_id) as receipt:
            _check_receipt(_byte_read(admitted.resource), receipt)
            edge = (
                request.preference == "auto"
                and actor.token_expires_at is not None
                and actor.token_version is not None
                and self._edge_eligible(admitted, receipt)
            )
            return self._resolution(actor, admitted, edge=edge)

    def _resolution(self, actor, admitted, *, edge: bool) -> DeliveryResolution:
        server = _server_route(admitted)
        read = server
        if edge:
            issued = self.security.mint(
                user_id=int(actor.user_id),
                token_version=actor.token_version,
                token_expires_at=actor.token_expires_at,
                kind=admitted.selection.kind,
                item_id=admitted.selection.item_id,
                variant=admitted.selection.variant,
                revision=admitted.selection.revision,
                validator=admitted.validator,
            )
            read = DeliveryRoute(
                url=self.security.edge_url + "/v1/read",
                authorization="capability",
                capability=issued.value.get_secret_value(),
                expires_at=issued.expires_at,
            )
        return DeliveryResolution(
            selection=admitted.selection,
            validator=admitted.validator,
            read=read,
            server=server,
        )

    async def cover_response(
        self,
        actor: DeliveryActor,
        selection: BookCoverSelection,
        *,
        validator: str | None = None,
        negotiate: bool = False,
        method: str,
        range_header: str | None = None,
        if_none_match: str | None = None,
        if_range: str | None = None,
    ) -> Response:
        """One live cover admission, then negotiated metadata or lazy server bytes."""
        return await self._run(
            self._cover_response,
            actor,
            selection,
            validator=validator,
            negotiate=negotiate,
            method=method,
            range_header=range_header,
            if_none_match=if_none_match,
            if_range=if_range,
        )

    async def _cover_response(
        self, actor, selection, *, validator, negotiate, method, **headers
    ) -> Response:
        if (selection.revision is None) != (validator is None):
            raise delivery_error("content.delivery.invalid_request", 422)
        admitted = await self._admit(actor, selection, validator)
        byte_read = _byte_read(admitted.resource)
        resolution = None
        async with self.files.lease(byte_read.object_id) as receipt:
            _check_receipt(byte_read, receipt)
            # Authenticate and validate the live receipt before conditionals or
            # invalid ranges. HEAD/304 must never mint a grant or open any body.
            plan = plan_managed_object_response(byte_read, method=method, **headers)
            if (
                negotiate
                and method == "GET"
                and plan.has_body
                and actor.token_expires_at is not None
                and actor.token_version is not None
                and self._edge_eligible(admitted, receipt)
            ):
                resolution = self._resolution(actor, admitted, edge=True)
        # Release metadata ownership before returning. The ordinary transport
        # opens its own single lazy stream, with the original content validator.
        if resolution is not None:
            return JSONResponse(
                resolution.model_dump(mode="json"),
                media_type="application/vnd.lumora.delivery+json",
                headers=_PRIVATE,
            )
        if not plan.has_body:
            return Response(status_code=plan.status_code, headers=plan.headers)
        return ManagedStreamingResponse(
            managed_object_iterator(
                self.files,
                byte_read,
                start=plan.start,
                end=plan.end,
                length=plan.length,
            ),
            buffer_budget=self.files.read_cache,
            status_code=plan.status_code,
            headers=plan.headers,
        )

    async def server_response(
        self,
        actor: DeliveryActor,
        selection: DeliverySelection,
        *,
        validator: str,
        method: str,
        range_header: str | None = None,
        if_none_match: str | None = None,
        if_range: str | None = None,
    ):
        return await self._run(
            self._server_response,
            actor,
            selection,
            validator=validator,
            method=method,
            range_header=range_header,
            if_none_match=if_none_match,
            if_range=if_range,
        )

    async def _server_response(self, actor, selection, *, validator, **headers):
        admitted = await self._admit(actor, selection, validator)
        return await managed_object_response(
            _byte_read(admitted.resource), self.files, **headers
        )

    async def authorize(
        self, request: DeliveryAuthorityRequest, *, service_credential: str | None
    ) -> DeliveryAuthorityResponse:
        # Method is intentionally not an admission parameter. Both GET and HEAD
        # always authenticate, even when a cache/validator would avoid body IO.
        self.authenticate_service(service_credential)
        return await self._run(self._authorize, request)

    async def _authorize(self, request):
        claims = self.security.verify(request.capability)
        selection_type = (
            BookCoverSelection if claims.kind == "book-cover" else PdfDocumentSelection
        )
        try:
            if not 0 < claims.user_id <= 2**31 - 1:
                raise ValueError("Invalid account identity")
            selection = selection_type(
                kind=claims.kind,
                item_id=claims.item_id,
                variant=claims.variant,
                revision=claims.revision,
            )
        except (ValidationError, ValueError):
            raise delivery_error("content.delivery.invalid_capability", 401) from None
        admitted = await self._admit(
            DeliveryActor(str(claims.user_id), claims.token_version),
            selection,
            claims.validator,
        )
        byte_read = _byte_read(admitted.resource)
        source = None
        async with self.files.lease(byte_read.object_id) as receipt:
            _check_receipt(byte_read, receipt)
            if not self._edge_eligible(admitted, receipt):
                raise delivery_error("content.delivery.route_retired", 410)
            plan = plan_managed_object_response(
                byte_read,
                method=request.method,
                range_header=request.range_header,
                if_none_match=request.if_none_match,
                if_range=request.if_range,
            )
            if plan.has_body:
                # SQL/metadata leases have released their connections; signing is
                # CPU/SDK work only, in the existing finite drained worker pool.
                signed, source_expires_at = await self.files.work.run(
                    _sign_source,
                    self.files.storage.s3,
                    receipt,
                    start=plan.start,
                    end=plan.end,
                    capability_expires_at=claims.expires_at,
                )
                source = DeliverySource(
                    url=signed.url.get_secret_value(),
                    method=signed.method,
                    headers=dict(signed.headers),
                    etag=receipt.etag,
                    version_id=receipt.version_id,
                    expires_at=source_expires_at,
                )
        # No account ID, auth epoch, capability or signed URL is part of the key.
        cache_key = hashlib.sha256(
            json.dumps(
                [self.security.deployment_id, "whole-object-v1", admitted.validator],
                separators=(",", ":"),
            ).encode("ascii")
        ).hexdigest()
        return DeliveryAuthorityResponse(
            cache_key=cache_key,
            cache_mode="complete-image" if plan.status_code == 200 else "bypass",
            status_code=plan.status_code,
            headers=plan.headers,
            object_size=byte_read.size_bytes,
            object_sha256=byte_read.sha256,
            body_length=plan.length,
            source=source,
        )
