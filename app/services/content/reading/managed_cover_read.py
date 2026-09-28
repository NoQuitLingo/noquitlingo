"""Local-book cover aliases over current private immutable publications."""

from contextlib import AsyncExitStack

from starlette.responses import Response

from app.models.content.content_publication_schemas import WholeObjectDelivery
from app.services.content.core.content_publications import (
    ContentPublicationError,
    resolve_content_resource,
)
from app.services.content.core.managed_byte_response import managed_byte_response
from app.services.content.core.managed_resource_read import decoded_size
from app.services.content.reading.managed_epub_read import epub_error, epub_image
from app.services.core.managed_files import ManagedFiles


async def resolve_book_cover(db, *, user_id, item, path, revision=None):
    if path not in {"cover", "cover-thumb", "cover-large"}:
        raise epub_error("content.resource.unavailable", 404)
    kind = "pdf" if (item.detail_json or {}).get("source_format") == "pdf" else "epub"
    expected = item.checksum if kind == "pdf" else item.active_epub_artifact_key
    if not expected:
        raise epub_error()
    if revision is not None and revision != expected:
        raise epub_error("content.revision_changed", 409)
    try:
        resource = await resolve_content_resource(
            db,
            user_id=user_id,
            item_id=item.id,
            resource_key=path,
            expected_revision=expected,
        )
        if resource.kind != kind or resource.resource.role != "cover":
            raise ContentPublicationError("content.invalid_publication")
        return resource
    except ContentPublicationError as exc:
        raise epub_error(
            exc.code, 409 if exc.code == "content.revision_changed" else 404
        ) from None


async def book_cover_response(
    files,
    resource,
    *,
    is_head,
    stack=None,
    range_header=None,
    if_none_match=None,
    if_range=None,
):
    """SQL must already be closed; a missing managed cover never scans legacy files."""
    if not isinstance(files, ManagedFiles):
        raise epub_error()
    if isinstance(resource.resource.delivery, WholeObjectDelivery):
        return await managed_byte_response(
            resource,
            files,
            method="HEAD" if is_head else "GET",
            range_header=range_header,
            if_none_match=if_none_match,
            if_range=if_range,
        )
    async with AsyncExitStack() as temporary:
        payload = (
            b""
            if is_head
            else await epub_image(
                files, resource, stack if stack is not None else temporary
            )
        )
        return Response(
            content=payload,
            media_type=resource.resource.media_type,
            headers={
                "Cache-Control": "private, no-store",
                "Content-Length": str(decoded_size(resource)),
                "X-Content-Type-Options": "nosniff",
            },
        )
