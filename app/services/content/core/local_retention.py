"""Authenticated content retention metadata, never a credential or live grant.

The content owner calls this only after admitting an exact representation. HTTP
caches must partition credentials and revalidate; the scoped application store
may open its verified copy using auth-owned retained local access.
"""

import hashlib
import re
from urllib.parse import quote

from fastapi import Response
from fastapi.concurrency import run_in_threadpool

LOCAL_RETENTION_HEADERS = (
    "X-NoQuitLingo-Local-Retention",
    "X-NoQuitLingo-Content-Key",
    "X-NoQuitLingo-Content-Revision",
)


def chapter_content_key(requested_source_id: str, include_sentences: bool) -> str:
    # Match encodeURIComponent exactly; never put raw Unicode in HTTP headers.
    source = quote(requested_source_id, safe="-_.!~*'()")
    variant = "core-sentences" if include_sentences else "core"
    return f"chapter-core/{source}/{variant}"


def selection_content_key(selection) -> str:
    return f"{selection.kind}/{selection.item_id}/{selection.variant}"


def local_retention_headers(*, key: str, revision: str) -> dict[str, str]:
    if not re.fullmatch(r"[\x21-\x7e]{1,8192}", key) or not re.fullmatch(
        r"[a-zA-Z0-9:_@.\-]{1,200}", revision
    ):
        raise ValueError("Invalid local content identity")
    return {
        "Cache-Control": "private, max-age=0",
        "Vary": "Authorization, X-NoQuitLingo-Local-Profile-ID, X-NoQuitLingo-Delivery-Capability, Accept-Encoding, X-NoQuitLingo-Accept-Delivery",
        "X-NoQuitLingo-Local-Retention": "v1",
        "X-NoQuitLingo-Content-Key": key,
        "X-NoQuitLingo-Content-Revision": revision,
    }


def page_image_content_key(source_id: str, path: str, document_revision: str) -> str:
    encoded_source = quote(source_id, safe="-_.!~*'()")
    encoded_path = quote(path, safe="-_.!~*'()")
    return f"page-image/{encoded_source}/{encoded_path}/{document_revision}"


async def retained_image_response(
    payload: bytes,
    media_type: str,
    *,
    key: str,
    is_head: bool = False,
    if_none_match: str | None = None,
) -> Response:
    revision = await run_in_threadpool(lambda: hashlib.sha256(payload).hexdigest())
    etag = f'"{revision}"'
    headers = {
        **local_retention_headers(key=key, revision=revision),
        "ETag": etag,
        "Content-Length": str(len(payload)),
        "X-Content-Type-Options": "nosniff",
    }
    candidates = [
        value.strip().removeprefix("W/") for value in (if_none_match or "").split(",")
    ]
    if etag in candidates or "*" in candidates:
        headers.pop("Content-Length")
        return Response(status_code=304, headers=headers)
    return Response(b"" if is_head else payload, media_type=media_type, headers=headers)


def retain_response(response, *, key: str, revision: str):
    if response.status_code in {200, 206, 304}:
        response.headers.update(local_retention_headers(key=key, revision=revision))
    return response
