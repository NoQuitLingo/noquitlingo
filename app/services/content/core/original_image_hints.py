"""Provider-neutral hints for a bounded ORIGINAL image transport candidate.

These URLs are neither edge eligibility nor an authorization grant. The delivery
owner re-admits the account, publication, revision and representation on every
request. Larger/other originals keep their existing authorized asset transport.
"""

import re
from urllib.parse import urlencode

from app.models.content.content_publication_schemas import ZipMemberDelivery

ORIGINAL_IMAGE_HINT_MAX_BYTES = 2 * 1024 * 1024
_TYPES = frozenset({"image/jpeg", "image/png", "image/webp"})
_KEY = re.compile(r"^(?:pages/(?:0|[1-9][0-9]{0,3})|images/[a-f0-9]{64})$")
_REVISION = re.compile(r"^(?:sha256:)?[a-f0-9]{64}$")


def bounded_original_image_url(
    *,
    item_id: int,
    key: str,
    revision: str,
    media_type: str,
    member: ZipMemberDelivery | None,
    prepared_size: int | None,
) -> str | None:
    """Advertise only a bounded candidate; never transform or inspect its bytes."""
    if (
        type(item_id) is not int
        or not 0 < item_id <= 2147483647
        or not _KEY.fullmatch(key)
        or not _REVISION.fullmatch(revision)
        or key.startswith("pages/") != revision.startswith("sha256:")
    ):
        raise ValueError("invalid original-image hint identity")
    if (member is None) == (prepared_size is None):
        raise ValueError("original-image hint requires one representation")
    decoded = member.decoded_length if member is not None else prepared_size
    transferred = member.length if member is not None else prepared_size
    if media_type not in _TYPES or not (
        0 < decoded <= ORIGINAL_IMAGE_HINT_MAX_BYTES
        and 0 < transferred <= ORIGINAL_IMAGE_HINT_MAX_BYTES
    ):
        return None
    return f"/api/content/delivery/image/{item_id}/{key}?" + urlencode(
        {"revision": revision}
    )
