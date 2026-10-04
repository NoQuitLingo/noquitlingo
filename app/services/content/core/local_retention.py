"""Authenticated content retention metadata, never a credential or live grant.

The content owner calls this only after admitting an exact representation. HTTP
caches must partition credentials and revalidate; the scoped application store
may open its verified copy using auth-owned retained local access.
"""

import re
from urllib.parse import quote

LOCAL_RETENTION_HEADERS = (
    "X-Lumora-Local-Retention",
    "X-Lumora-Content-Key",
    "X-Lumora-Content-Revision",
)


def chapter_content_key(requested_source_id: str, include_sentences: bool) -> str:
    # Match encodeURIComponent exactly; never put raw Unicode in HTTP headers.
    source = quote(requested_source_id, safe="-_.!~*'()")
    variant = "core-sentences" if include_sentences else "core"
    return f"chapter-core/{source}/{variant}"


def selection_content_key(selection) -> str:
    return f"{selection.kind}/{selection.item_id}/{selection.variant}"


def local_retention_headers(*, key: str, revision: str) -> dict[str, str]:
    if (
        not re.fullmatch(r"[\x21-\x7e]{1,8192}", key)
        or not re.fullmatch(r"[a-zA-Z0-9:_@.\-]{1,200}", revision)
    ):
        raise ValueError("Invalid local content identity")
    return {
        "Cache-Control": "private, max-age=0",
        "Vary": "Authorization, X-Lumora-Delivery-Capability, Accept-Encoding, X-Lumora-Accept-Delivery",
        "X-Lumora-Local-Retention": "v1",
        "X-Lumora-Content-Key": key,
        "X-Lumora-Content-Revision": revision,
    }


def retain_response(response, *, key: str, revision: str):
    if response.status_code in {200, 206, 304}:
        response.headers.update(local_retention_headers(key=key, revision=revision))
    return response
