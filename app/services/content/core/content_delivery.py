"""App-owned live delivery authority, separate from transport and byte liveness.

Prepared book covers, small original images and exact PDF bytes can use edge
transport. PDF is uncached and retains its independently authorized server route. Admission uses
only live SQL maps; import activation owns their immutable byte qualification.
Bounded EPUB cores negotiate a separate immutable context/member lane; account
assets and audio retain their existing server owners.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, replace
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
from app.models.content.content_orm import SourceItem, SourceItemUnit
from app.models.content.content_publication_schemas import (
    WholeObjectDelivery,
    ZipMemberDelivery,
)
from app.models.content.content_delivery_schemas import (
    BookCoverSelection,
    ChapterContextRequest,
    ChapterCoreResolution,
    ChapterCoreScope,
    ChapterCoreSelection,
    PackedChapterCoreAuthorityResponse,
    DeliveryAuthorityRequest,
    DeliveryAuthorityResponse,
    DeliveryAuthorityResult,
    DeliveryResolution,
    DeliveryResolveRequest,
    DeliveryRoute,
    DeliverySelection,
    DeliverySource,
    OriginalImageSelection,
    PdfDocumentSelection,
    PdfDocumentAuthorityResponse,
    WholeOriginalImageAuthorityResponse,
    ZipMemberImageAuthorityResponse,
)
from app.services.content.core.content_delivery_security import (
    DeliveryCapabilityClaims,
    DeliverySecurity,
    DeliverySecurityError,
)
from app.services.content.core.content_publications import (
    ContentPublicationError,
    ContentResourceRead,
    resolve_content_resource,
)
from app.services.content.core.managed_byte_response import _byte_read
from app.services.content.core.managed_resource_read import _span, decoded_size
from app.services.content.core.managed_resource_response import (
    managed_resource_response,
)
from app.services.content.index.content_index_query_service import (
    resolve_indexed_pdf_resource,
)
from app.services.content.reading.managed_pdf_read import resolve_pdf_resource
from app.services.content.reading.epub_core_delivery import (
    ChapterAdmission,
    chapter_admission,
    chapter_context_response,
    projection_error,
)
from app.services.content.reading.epub_delivery_projection import (
    EpubCoreProjectionError,
)
from app.services.content.reading.epub_core_response import epub_core_response
from app.services.content.reading.managed_epub_read import (
    EpubRead,
    resolve_managed_epub_read,
)
from app.services.core.managed_byte_response import (
    ManagedStreamingResponse,
    _check_metadata,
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
from app.services.core.source_id import parse_strict_source_id

_PRIVATE = {"Cache-Control": "private, no-store"}
_EDGE_STORAGE_HOST = re.compile(
    r"(?:s3\.[a-z0-9-]+\.backblazeb2\.com|cos\.[a-z]{2}-[a-z]+(?:-[0-9]+)?\.myqcloud\.com)"
)
_MAX_COVER_BYTES = 2 * 1024 * 1024
_MAX_EDGE_IMAGE_BYTES = 2 * 1024 * 1024
_IMAGE_MEDIA_TYPES = {"image/jpeg", "image/png", "image/webp"}
# Existing server image ceilings, not edge eligibility limits.
_MAX_ORIGINAL_BYTES = {"epub": 64 * 1024**2, "comic": 2 * 1024**3}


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


def _response_plan(admitted: _Admission, *, method: str, **headers):
    byte_read = _byte_read(admitted.resource)
    delivery = admitted.resource.resource.delivery
    if isinstance(delivery, ZipMemberDelivery):
        # HTTP describes the decoded original, never client offsets into the ZIP.
        # Preserve its existing content validator and ignore Range/If-Range.
        _check_metadata(byte_read)
        plan = plan_managed_object_response(
            replace(byte_read, size_bytes=delivery.decoded_length),
            method=method,
            if_none_match=headers.get("if_none_match"),
        )
        plan.headers["Accept-Ranges"] = "none"
        return replace(
            plan, start=delivery.offset, end=delivery.offset + delivery.length - 1
        )
    return plan_managed_object_response(byte_read, method=method, **headers)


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
                elif isinstance(selection, OriginalImageSelection):
                    if resource.resource.role != "image" or not (
                        (
                            resource.kind == "epub"
                            and item.item_type == "book"
                            and selection.variant.startswith("images/")
                        )
                        or (
                            resource.kind == "comic"
                            and item.item_type == "comic_book"
                            and selection.variant.startswith("pages/")
                        )
                    ):
                        raise delivery_error("content.delivery.unavailable", 404)
                    if resource.kind == "comic":
                        # Re-admit the existing single indexed unit, not a guessed
                        # chapter or a manifest/provider-derived identity.
                        units = (
                            await db.execute(
                                select(
                                    SourceItemUnit.source_id, SourceItemUnit.unit_index
                                )
                                .where(
                                    SourceItemUnit.source_item_id == selection.item_id,
                                    SourceItemUnit.source_type == "comic",
                                    SourceItemUnit.status == "active",
                                )
                                .limit(2)
                            )
                        ).all()
                        parsed = (
                            parse_strict_source_id(units[0].source_id)
                            if len(units) == 1
                            else None
                        )
                        if (
                            parsed is None
                            or parsed.source_type != "comic"
                            or parsed.item_id != item.item_id
                            or parsed.unit_index != 0
                            or units[0].unit_index != 0
                            or units[0].source_id != f"comic:{parsed.item_id}:0"
                        ):
                            raise delivery_error("content.delivery.unavailable", 404)
                        indexed = await resolve_content_resource(
                            db,
                            user_id=actor.user_id,
                            item_id=selection.item_id,
                            source_id=units[0].source_id,
                            expected_revision=resource.revision,
                        )
                        if (indexed.item_id, indexed.publication_id, indexed.kind) != (
                            resource.item_id,
                            resource.publication_id,
                            resource.kind,
                        ) or indexed.resource.role != "resource_manifest":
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
        if isinstance(selection, OriginalImageSelection):
            if not isinstance(
                resource.resource.delivery, (WholeObjectDelivery, ZipMemberDelivery)
            ):
                raise delivery_error("content.delivery.unsupported", 409)
            _check_metadata(_byte_read(resource))
            _span(resource, _MAX_ORIGINAL_BYTES[resource.kind])
        elif not isinstance(resource.resource.delivery, WholeObjectDelivery):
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
        # Qualification never narrows otherwise supported server content.
        # PDF streams exact bytes without an image-size or cache admission limit.
        if admitted.selection.kind not in {
            "book-cover",
            "original-image",
            "pdf-document",
        }:
            return False
        if isinstance(admitted.selection, OriginalImageSelection):
            resource = admitted.resource
            span = (
                resource.object_size
                if isinstance(resource.resource.delivery, WholeObjectDelivery)
                else resource.resource.delivery.length
            )
            if (
                resource.resource.media_type not in _IMAGE_MEDIA_TYPES
                or not 0 < decoded_size(resource) <= _MAX_EDGE_IMAGE_BYTES
                or not 0 < span <= _MAX_EDGE_IMAGE_BYTES
            ):
                return False
        return self._edge_receipt_eligible(receipt)

    def _edge_receipt_eligible(self, receipt: ObjectReceipt) -> bool:
        if (
            not self.security.enabled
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
            or not _EDGE_STORAGE_HOST.fullmatch(location.hostname or "")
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

    async def image_response(
        self,
        actor: DeliveryActor,
        selection: OriginalImageSelection,
        *,
        validator: str | None = None,
        negotiate: bool = False,
        method: str,
        range_header: str | None = None,
        if_none_match: str | None = None,
        if_range: str | None = None,
    ) -> Response:
        """One admitted GET: exact original bytes, or an opted-in edge selection."""
        return await self._run(
            self._negotiated_resource_response,
            actor,
            selection,
            validator=validator,
            negotiate=negotiate,
            method=method,
            range_header=range_header,
            if_none_match=if_none_match,
            if_range=if_range,
        )

    async def pdf_response(
        self,
        actor: DeliveryActor,
        selection: PdfDocumentSelection,
        *,
        validator: str | None = None,
        negotiate: bool = False,
        method: str,
        range_header: str | None = None,
        if_none_match: str | None = None,
        if_range: str | None = None,
    ) -> Response:
        return await self._run(
            self._negotiated_resource_response,
            actor,
            selection,
            validator=validator,
            negotiate=negotiate,
            method=method,
            range_header=range_header,
            if_none_match=if_none_match,
            if_range=if_range,
        )

    async def _negotiated_resource_response(
        self, actor, selection, *, validator, negotiate, method, **headers
    ) -> Response:
        if selection.revision is None:
            raise delivery_error("content.delivery.invalid_request", 422)
        admitted = await self._admit(actor, selection, validator)
        byte_read = _byte_read(admitted.resource)
        resolution = None
        async with self.files.lease(byte_read.object_id) as receipt:
            _check_receipt(byte_read, receipt)
            plan = _response_plan(admitted, method=method, **headers)
            if (
                negotiate
                and plan.has_body
                and actor.token_expires_at is not None
                and actor.token_version is not None
                and self._edge_eligible(admitted, receipt)
            ):
                resolution = self._resolution(actor, admitted, edge=True)
        if resolution is not None:
            return JSONResponse(
                resolution.model_dump(mode="json"),
                media_type="application/vnd.lumora.delivery+json",
                headers=_PRIVATE,
            )
        if not plan.has_body:
            return Response(status_code=plan.status_code, headers=plan.headers)
        return await self._server_bytes(admitted, method=method, **headers)

    async def _server_bytes(self, admitted, *, method, **headers):
        if isinstance(admitted.resource.resource.delivery, ZipMemberDelivery):
            # Reuse bounded file/byte ownership through final send; no image
            # optimization, native decoder, manifest, or whole-source hydration.
            response = await managed_resource_response(
                admitted.resource,
                self.files,
                method=method,
                maximum=_MAX_ORIGINAL_BYTES[admitted.resource.kind],
                if_none_match=headers.get("if_none_match"),
            )
            response.headers["Accept-Ranges"] = "none"
            return response
        return await managed_object_response(
            _byte_read(admitted.resource), self.files, method=method, **headers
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
        return await self._server_bytes(admitted, **headers)

    async def _admit_chapter(
        self,
        actor: DeliveryActor,
        selection: ChapterCoreSelection,
        binding: str,
    ) -> ChapterAdmission:
        try:
            async with open_async_session(self._sessions) as db:
                await self._check_account(db, actor)
                read = await resolve_managed_epub_read(
                    db, user_id=actor.user_id, source_id=selection.source_id
                )
                if read is None or read.chapter.item_id != selection.item_id:
                    raise delivery_error("content.delivery.unavailable", 404)
                if (
                    read.source_id != selection.source_id
                    or read.chapter.revision != selection.revision
                ):
                    raise delivery_error("content.revision_changed", 409)
        except ApplicationError:
            raise
        except HTTPException as exc:
            raise delivery_error(
                "content.delivery.unavailable", 409 if exc.status_code == 409 else 404
            ) from None
        try:
            admitted = chapter_admission(
                read,
                deployment_id=self.security.deployment_id,
                requested_source_id=selection.requested_source_id,
                include_sentences=selection.variant == "core-sentences",
            )
        except EpubCoreProjectionError as exc:
            if exc.profile:
                raise delivery_error("content.revision_changed", 409) from None
            raise projection_error(exc) from None
        if admitted.binding != binding or admitted.selection != selection:
            raise delivery_error("content.revision_changed", 409)
        return admitted

    async def negotiate_chapter(
        self,
        actor: DeliveryActor,
        read: EpubRead,
        *,
        requested_source_id: str,
        include_sentences: bool,
    ) -> Response | None:
        """Optional transport only; caller has closed its ordinary read session.

        No chapter/context body is fetched to decide this route. Well-formed
        values outside the portable profile retain the ordinary server owner.
        """
        return await self._run(
            self._negotiate_chapter,
            actor,
            read,
            requested_source_id=requested_source_id,
            include_sentences=include_sentences,
        )

    async def _negotiate_chapter(
        self, actor, read, *, requested_source_id, include_sentences
    ):
        if (
            not self.security.enabled
            or actor.token_version is None
            or actor.token_expires_at is None
        ):
            return None
        try:
            initial = chapter_admission(
                read,
                deployment_id=self.security.deployment_id,
                requested_source_id=requested_source_id,
                include_sentences=include_sentences,
            )
        except EpubCoreProjectionError as exc:
            if exc.profile:
                return None
            raise projection_error(exc) from None
        admitted = await self._admit_chapter(actor, initial.selection, initial.binding)
        byte_read = _byte_read(admitted.read.chapter)
        async with self.files.lease(byte_read.object_id) as receipt:
            _check_receipt(byte_read, receipt)
            if not self._edge_receipt_eligible(receipt):
                return None
        try:
            issued = self.security.mint(
                user_id=int(actor.user_id),
                token_version=actor.token_version,
                token_expires_at=actor.token_expires_at,
                kind="chapter-core",
                item_id=admitted.selection.item_id,
                variant=admitted.selection.variant,
                revision=admitted.selection.revision,
                validator=admitted.binding,
                chapter=ChapterCoreScope(
                    source_id=admitted.selection.source_id,
                    requested_source_id=admitted.selection.requested_source_id,
                ),
            )
        except DeliverySecurityError as exc:
            # Long but otherwise valid identities may exceed the signed-envelope
            # budget. They stay on the already authorized server lane, never get
            # truncated or rebound. Expiry/retirement are not profile refusals.
            if exc.code == "content.delivery.invalid_capability":
                return None
            raise
        query = urlencode(
            {
                "source_id": admitted.selection.source_id,
                "requested_source_id": admitted.selection.requested_source_id,
                "revision": admitted.selection.revision,
                "binding": admitted.binding,
            }
        )
        resolution = ChapterCoreResolution(
            selection=admitted.selection,
            binding=admitted.binding,
            read=DeliveryRoute(
                url=self.security.edge_url + "/v1/read",
                authorization="capability",
                capability=issued.value.get_secret_value(),
                expires_at=issued.expires_at,
            ),
            server=DeliveryRoute(
                url=f"/api/content/delivery/chapter/{admitted.selection.item_id}/"
                f"{admitted.selection.variant}?{query}",
                authorization="session",
            ),
        )
        return JSONResponse(
            resolution.model_dump(mode="json"),
            media_type="application/vnd.lumora.chapter-delivery+json",
            headers={**_PRIVATE, "Vary": "Authorization, X-Lumora-Accept-Delivery"},
        )

    async def chapter_server_response(
        self,
        actor: DeliveryActor,
        selection: ChapterCoreSelection,
        *,
        binding: str,
        if_none_match: str | None = None,
        negotiate: bool = False,
    ) -> Response:
        return await self._run(
            self._chapter_server_response,
            actor,
            selection,
            binding=binding,
            if_none_match=if_none_match,
            negotiate=negotiate,
        )

    async def _chapter_server_response(
        self, actor, selection, *, binding, if_none_match, negotiate
    ):
        admitted = await self._admit_chapter(actor, selection, binding)
        if negotiate and if_none_match is None:
            response = await self._negotiate_chapter(
                actor,
                admitted.read,
                requested_source_id=selection.requested_source_id,
                include_sentences=selection.variant == "core-sentences",
            )
            if response is not None:
                return response

        async def recheck():
            await self._admit_chapter(actor, selection, binding)

        # The existing file-backed owner is complete for valid unqualified values;
        # this is a fresh session read, never a proxy or splice of Worker output.
        response = epub_core_response(
            self.files,
            admitted.read,
            requested_source_id=selection.requested_source_id,
            include_sentences=selection.variant == "core-sentences",
            if_none_match=if_none_match,
            session_factory=self._sessions,
            user_id=actor.user_id,
            recheck=recheck,
        )
        response.headers.add_vary_header("X-Lumora-Accept-Delivery")
        return response

    async def _chapter_grant(
        self, capability: str
    ) -> tuple[DeliveryCapabilityClaims, ChapterAdmission]:
        claims = self.security.verify(capability)
        if (
            claims.kind != "chapter-core"
            or claims.chapter is None
            or not 0 < claims.user_id <= 2**31 - 1
        ):
            raise delivery_error("content.delivery.invalid_capability", 401)
        selection = ChapterCoreSelection(
            item_id=claims.item_id,
            variant=claims.variant,
            revision=claims.revision,
            source_id=claims.chapter.source_id,
            requested_source_id=claims.chapter.requested_source_id,
        )
        admitted = await self._admit_chapter(
            DeliveryActor(str(claims.user_id), claims.token_version),
            selection,
            claims.validator,
        )
        return claims, admitted

    async def chapter_context_response(
        self,
        request: ChapterContextRequest,
        *,
        service_credential: str | None,
    ) -> Response:
        self.authenticate_service(service_credential)
        return await self._run(self._chapter_context_response, request)

    async def _chapter_context_response(self, request):
        _, admitted = await self._chapter_grant(request.capability)
        if admitted.context_key != request.context_key:
            raise delivery_error("content.revision_changed", 409)

        async def recheck():
            _, current = await self._chapter_grant(request.capability)
            if current.context_key != request.context_key:
                raise delivery_error("content.revision_changed", 409)

        return chapter_context_response(
            self.files,
            admitted,
            deployment_id=self.security.deployment_id,
            recheck=recheck,
        )

    async def _authorize_chapter(self, claims):
        if claims.chapter is None or not 0 < claims.user_id <= 2**31 - 1:
            raise delivery_error("content.delivery.invalid_capability", 401)
        selection = ChapterCoreSelection(
            item_id=claims.item_id,
            variant=claims.variant,
            revision=claims.revision,
            source_id=claims.chapter.source_id,
            requested_source_id=claims.chapter.requested_source_id,
        )
        admitted = await self._admit_chapter(
            DeliveryActor(str(claims.user_id), claims.token_version),
            selection,
            claims.validator,
        )
        byte_read = _byte_read(admitted.read.chapter)
        member = admitted.read.chapter.resource.delivery
        async with self.files.lease(byte_read.object_id) as receipt:
            _check_receipt(byte_read, receipt)
            if not self._edge_receipt_eligible(receipt):
                raise delivery_error("content.delivery.route_retired", 410)
            # Even HEAD/conditional requests need a complete projected body (or
            # its immutable cache entry) before deriving its actual HTTP metadata.
            # Signing never opens provider bytes; client Range cannot widen it.
            signed, expires_at = await self.files.work.run(
                _sign_source,
                self.files.storage.s3,
                receipt,
                start=member.offset,
                end=member.offset + member.length - 1,
                capability_expires_at=claims.expires_at,
            )
        cache_key = hashlib.sha256(
            json.dumps(
                [
                    self.security.deployment_id,
                    "packed-gzip-chapter-core-v1",
                    admitted.binding,
                ],
                separators=(",", ":"),
            ).encode("ascii")
        ).hexdigest()
        return PackedChapterCoreAuthorityResponse(
            cache_key=cache_key,
            cache_mode="complete-chapter",
            context_key=admitted.context_key,
            controls=admitted.controls,
            object_size=byte_read.size_bytes,
            object_sha256=byte_read.sha256,
            member=member,
            source=DeliverySource(
                url=signed.url.get_secret_value(),
                method=signed.method,
                headers=dict(signed.headers),
                etag=receipt.etag,
                version_id=receipt.version_id,
                expires_at=expires_at,
            ),
        )

    async def authorize(
        self, request: DeliveryAuthorityRequest, *, service_credential: str | None
    ) -> DeliveryAuthorityResult:
        # Method is intentionally not an admission parameter. Both GET and HEAD
        # always authenticate, even when a cache/validator would avoid body IO.
        self.authenticate_service(service_credential)
        return await self._run(self._authorize, request)

    async def _authorize(self, request):
        claims = self.security.verify(request.capability)
        if claims.kind == "chapter-core":
            return await self._authorize_chapter(claims)
        selection_type = {
            "book-cover": BookCoverSelection,
            "pdf-document": PdfDocumentSelection,
            "original-image": OriginalImageSelection,
        }[claims.kind]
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
            plan = _response_plan(
                admitted,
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
        member = admitted.resource.resource.delivery
        is_member = isinstance(member, ZipMemberDelivery)
        response_type = (
            ZipMemberImageAuthorityResponse
            if is_member
            else WholeOriginalImageAuthorityResponse
            if isinstance(admitted.selection, OriginalImageSelection)
            else PdfDocumentAuthorityResponse
            if isinstance(admitted.selection, PdfDocumentSelection)
            else DeliveryAuthorityResponse
        )
        representation = response_type.model_fields["representation"].default
        # No account ID, auth epoch, capability or signed URL is part of the key.
        cache_key = hashlib.sha256(
            json.dumps(
                [self.security.deployment_id, representation, admitted.validator],
                separators=(",", ":"),
            ).encode("ascii")
        ).hexdigest()
        return response_type(
            **({"member": member} if is_member else {}),
            cache_key=cache_key,
            cache_mode="complete-image"
            if plan.status_code == 200
            and not isinstance(admitted.selection, PdfDocumentSelection)
            else "bypass",
            status_code=plan.status_code,
            headers=plan.headers,
            object_size=byte_read.size_bytes,
            object_sha256=byte_read.sha256,
            body_length=plan.length,
            source=source,
        )
