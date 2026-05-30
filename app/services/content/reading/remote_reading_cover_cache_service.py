from __future__ import annotations

import base64
import hashlib
import hmac
import re
from io import BytesIO
from pathlib import Path
from typing import Any
from urllib.parse import quote

from PIL import Image, ImageOps

from app.config import settings
from app.services.content.core.resource_paths import content_paths


REMOTE_READING_CACHE_SCOPE = "remote-reading-item"
REMOTE_READING_ACCESS_POLICY = "subscription_required"
REMOTE_READING_THUMB_MAX_SIZE = (320, 480)
REMOTE_READING_COVER_ID_PREFIX = "remote-reading-item"
_DATA_IMAGE_RE = re.compile(r"^data:(image/[A-Za-z0-9.+-]+);base64,(.+)$", re.DOTALL)
_ALLOWED_MIME_TYPES = {"image/jpeg", "image/png", "image/webp", "image/gif"}
_MAX_DECODED_BYTES = 5 * 1024 * 1024


def is_remote_reading_data_image_uri(value: Any) -> bool:
    return isinstance(value, str) and _DATA_IMAGE_RE.match(value.strip()) is not None


def generate_remote_reading_cover_metadata(
    *,
    item_db_id: int,
    cover_url: str,
    existing_metadata: dict[str, Any] | None = None,
) -> dict[str, Any] | None:
    decoded = _decode_data_image_uri(cover_url)
    if decoded is None:
        return None
    image_data, image_mime = decoded
    source_hash = hashlib.sha256(image_data).hexdigest()
    if _can_reuse_metadata(existing_metadata, source_hash):
        return dict(existing_metadata or {})

    try:
        thumbnail_data, width, height = _build_thumbnail_bytes(image_data)
    except Exception:
        return None

    version = hashlib.sha256(thumbnail_data).hexdigest()[:16]
    safe_item_id = _safe_cache_segment(str(item_db_id))
    asset_key = f"remote-reading/items/{safe_item_id}/{version}-thumb.webp"
    thumbnail_path = _safe_cover_cache_asset_path(asset_key)
    if thumbnail_path is None:
        return None
    thumbnail_path.parent.mkdir(parents=True, exist_ok=True)
    if not thumbnail_path.is_file():
        thumbnail_path.write_bytes(thumbnail_data)

    return {
        "cache_scope": REMOTE_READING_CACHE_SCOPE,
        "cover_id": sign_remote_reading_cover_id(item_db_id, version),
        "thumbnail_asset_key": asset_key,
        "version": version,
        "thumbnail_mime": "image/webp",
        "image_mime": image_mime,
        "width": width,
        "height": height,
        "source_fingerprint": source_hash,
        "access_policy": REMOTE_READING_ACCESS_POLICY,
    }


def sign_remote_reading_cover_id(item_db_id: int, version: str) -> str:
    payload = f"{int(item_db_id)}:{version}"
    signature = hmac.new(
        settings.SECRET_KEY.encode("utf-8"),
        payload.encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()[:24]
    return f"{REMOTE_READING_COVER_ID_PREFIX}:{payload}:{signature}"


def resolve_remote_reading_cover_id(cover_id: str) -> tuple[int, str] | None:
    parts = cover_id.split(":")
    if len(parts) != 4 or parts[0] != REMOTE_READING_COVER_ID_PREFIX:
        return None
    try:
        item_db_id = int(parts[1])
    except ValueError:
        return None
    version = parts[2]
    if not version:
        return None
    expected = sign_remote_reading_cover_id(item_db_id, version)
    if not hmac.compare_digest(cover_id, expected):
        return None
    return item_db_id, version


def build_remote_reading_cover_asset_url(cover_id: str, version: str | None) -> str:
    suffix = f"&v={quote(version, safe='')}" if version else ""
    return (
        "/api/content/cover-asset"
        f"?cover_id={quote(cover_id, safe='')}&variant=thumb{suffix}"
    )


def get_remote_reading_cover_asset(
    cover_metadata: dict[str, Any] | None,
) -> tuple[bytes, str] | None:
    if not isinstance(cover_metadata, dict):
        return None
    asset_key = cover_metadata.get("thumbnail_asset_key")
    if not isinstance(asset_key, str) or not asset_key.strip():
        return None
    thumbnail_path = _safe_cover_cache_asset_path(asset_key)
    if thumbnail_path is None or not thumbnail_path.is_file():
        return None
    mime = cover_metadata.get("thumbnail_mime")
    return thumbnail_path.read_bytes(), mime if isinstance(mime, str) else "image/webp"


def is_remote_reading_cover_metadata(value: Any) -> bool:
    return isinstance(value, dict) and value.get("cache_scope") == REMOTE_READING_CACHE_SCOPE


def _decode_data_image_uri(value: str) -> tuple[bytes, str] | None:
    match = _DATA_IMAGE_RE.match(value.strip())
    if match is None:
        return None
    mime = match.group(1).lower()
    if mime not in _ALLOWED_MIME_TYPES:
        return None
    try:
        image_data = base64.b64decode(match.group(2), validate=True)
    except Exception:
        return None
    if not image_data or len(image_data) > _MAX_DECODED_BYTES:
        return None
    return image_data, mime


def _build_thumbnail_bytes(image_data: bytes) -> tuple[bytes, int, int]:
    with Image.open(BytesIO(image_data)) as image:
        normalized = ImageOps.exif_transpose(image)
        normalized.thumbnail(REMOTE_READING_THUMB_MAX_SIZE)
        if normalized.mode not in {"RGB", "RGBA"}:
            normalized = normalized.convert("RGB")
        output = BytesIO()
        normalized.save(output, format="WEBP", quality=82, method=4)
        return output.getvalue(), normalized.width, normalized.height


def _can_reuse_metadata(
    existing_metadata: dict[str, Any] | None,
    source_hash: str,
) -> bool:
    if not is_remote_reading_cover_metadata(existing_metadata):
        return False
    if existing_metadata.get("source_fingerprint") != source_hash:
        return False
    return get_remote_reading_cover_asset(existing_metadata) is not None


def _safe_cover_cache_asset_path(asset_key: str) -> Path | None:
    relative = Path(asset_key)
    if relative.is_absolute() or any(part in {"", ".."} for part in relative.parts):
        return None
    root = content_paths.cover_cache.resolve()
    target = (root / relative).resolve()
    try:
        target.relative_to(root)
    except ValueError:
        return None
    return target


def _safe_cache_segment(value: str) -> str:
    return re.sub(r"[^A-Za-z0-9._-]", "_", value).strip("._") or "cover"
