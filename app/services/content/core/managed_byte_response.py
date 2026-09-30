"""Content admission adapter for the shared managed-object HTTP transport.

Call ``resolve_content_resource`` for *every* request, including HEAD/conditional
requests, and close that database session before calling this owner. A snapshot
is not a reusable access grant. This adapter neither authorizes nor discovers a
replacement revision.
"""

from collections.abc import AsyncIterator

from starlette.responses import Response

from app.models.content.content_publication_schemas import WholeObjectDelivery
from app.services.content.core.content_publications import ContentResourceRead
from app.services.core.managed_byte_response import (
    ManagedByteRead,
    ManagedStreamingResponse as ManagedStreamingResponse,
    _PRIVATE_HEADERS as _PRIVATE_HEADERS,
    _check_method,
    _check_receipt as _check_object_receipt,
    _error,
    _etag as _object_etag,
    _finish as _finish,
    _integrity_error as _integrity_error,
    _not_modified as _not_modified,
    _storage_error as _storage_error,
    managed_object_iterator,
    managed_object_response,
)
from app.services.core.managed_files import ManagedFiles
from app.services.core.managed_storage import ObjectReceipt


def _byte_read(admitted: ContentResourceRead) -> ManagedByteRead:
    return ManagedByteRead(
        object_id=admitted.resource.object_id,
        size_bytes=admitted.object_size,
        sha256=admitted.object_sha256,
        media_type=admitted.resource.media_type,
        # Preserve the exact existing content ETag tuple and order, including
        # for decoded-member callers of _etag. This is identity, not admission.
        validator=(
            admitted.publication_id,
            admitted.item_id,
            admitted.kind,
            admitted.revision,
            admitted.resource.key,
            admitted.resource.object_id,
            admitted.resource.media_type,
            admitted.object_size,
            admitted.object_sha256,
        ),
    )


def _check_receipt(admitted: ContentResourceRead, receipt: ObjectReceipt) -> None:
    _check_object_receipt(_byte_read(admitted), receipt)


def _etag(admitted: ContentResourceRead) -> str:
    return _object_etag(_byte_read(admitted))


def managed_byte_iterator(
    files: ManagedFiles,
    admitted: ContentResourceRead,
    *,
    start: int | None,
    end: int | None,
    length: int,
) -> AsyncIterator[bytes]:
    """Return the shared lazy iterator; its response owner must drain ``aclose``.

    Bounds/length come from the freshly admitted whole-object content resource.
    The returned iterator directly owns byte teardown, without a yielding wrapper.
    """
    return managed_object_iterator(
        files, _byte_read(admitted), start=start, end=end, length=length
    )


async def managed_byte_response(
    admitted: ContentResourceRead,
    files: ManagedFiles,
    *,
    method: str,
    range_header: str | None = None,
    if_none_match: str | None = None,
    if_range: str | None = None,
) -> Response:
    """Deliver freshly admitted whole-object content after closing its SQL session.

    The shared transport owns metadata-only HEAD/304, Range, safe errors and the
    lazy GET body's complete lifetime. Content retains its delivery-type guard
    and validator identity; method rejection still precedes the delivery guard.
    """
    _check_method(method)
    if not isinstance(admitted.resource.delivery, WholeObjectDelivery):
        raise _error(
            "content.unsupported.delivery",
            409,
            "This content requires a different reader.",
        )
    return await managed_object_response(
        _byte_read(admitted),
        files,
        method=method,
        range_header=range_header,
        if_none_match=if_none_match,
        if_range=if_range,
    )
