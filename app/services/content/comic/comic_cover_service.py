from __future__ import annotations

import hashlib
import re
from io import BytesIO
from pathlib import Path
from typing import Any
from urllib.parse import quote
from zipfile import ZipFile

from PIL import Image, ImageOps

from app.config import settings
from app.services.content.core.resource_paths import content_paths
from app.services.content_providers.comic import archive_tool as comic_archive_tool
from app.services.content_providers.comic.archive_reader import read_rar_page_bytes
from app.services.content_providers.comic.epub_comic_adapter import (
    read_epub_comic_page_bytes,
)
from app.services.content_providers.comic.types import ComicManifest


COMIC_COVER_THUMB_ASSET_PATH = "cover-thumb"
COMIC_COVER_THUMB_MAX_SIZE = (320, 480)
COMIC_COVER_GENERATOR = "comic-cover-v1"


def generate_comic_cover_metadata(manifest: ComicManifest) -> dict[str, Any] | None:
    cover_asset_path = manifest.cover_asset_path
    if not cover_asset_path:
        return None
    page = next(
        (entry for entry in manifest.pages if entry.asset_path == cover_asset_path),
        None,
    )
    if page is None:
        return None
    try:
        image_data = _read_cover_page_bytes(manifest, page.entry_name)
        thumbnail_data, width, height = _build_thumbnail_bytes(image_data)
    except Exception:
        return None

    fingerprint = _source_fingerprint(manifest, cover_asset_path)
    version = hashlib.sha256(
        f"{COMIC_COVER_GENERATOR}:{fingerprint}".encode("utf-8") + thumbnail_data
    ).hexdigest()[:16]
    safe_item_id = _safe_cache_segment(manifest.item_id)
    asset_key = f"comic/{safe_item_id}/{version}-thumb.webp"
    thumbnail_path = _safe_cover_cache_asset_path(asset_key)
    if thumbnail_path is None:
        return None
    thumbnail_path.parent.mkdir(parents=True, exist_ok=True)
    if not thumbnail_path.is_file():
        thumbnail_path.write_bytes(thumbnail_data)
    return {
        "thumbnail_asset_key": asset_key,
        "version": version,
        "thumbnail_mime": "image/webp",
        "width": width,
        "height": height,
        "source_fingerprint": fingerprint,
        "generator": COMIC_COVER_GENERATOR,
    }


def build_comic_cover_asset_url(item_id: str, path="cover", version=None) -> str:
    suffix = f"&v={quote(version, safe='')}" if version else ""
    return (
        f"/api/content/asset?source_id=comic:{quote(item_id, safe='')}:0"
        f"&path={path}{suffix}"
    )


def build_comic_cover_thumbnail_url(item_id: str, version: str | None) -> str:
    return build_comic_cover_asset_url(item_id, COMIC_COVER_THUMB_ASSET_PATH, version)


def get_comic_cover_thumbnail_asset(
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


def get_or_create_comic_cover_thumbnail_asset(
    manifest: ComicManifest,
) -> tuple[bytes, str] | None:
    metadata = generate_comic_cover_metadata(manifest)
    return get_comic_cover_thumbnail_asset(metadata)


def _read_cover_page_bytes(manifest: ComicManifest, entry_name: str) -> bytes:
    if manifest.format == "epub":
        image_data, _media_type = read_epub_comic_page_bytes(
            manifest,
            manifest.cover_asset_path or entry_name,
        )
        return image_data

    if manifest.format in {"cbr", "rar"}:
        tool = comic_archive_tool.resolve_archive_tool(
            comic_archive_tool.ArchiveToolConfig(
                explicit_tool=settings.COMIC_ARCHIVE_TOOL,
                bundled_tool=settings.COMIC_ARCHIVE_BUNDLED_TOOL,
            )
        )
        if tool is None:
            raise RuntimeError("CBR/RAR cover thumbnail support is unavailable")
        image_data, _media_type = read_rar_page_bytes(
            manifest.archive_path,
            entry_name,
            tool_command=tool.command,
            timeout_seconds=settings.COMIC_ARCHIVE_TIMEOUT_SECONDS,
            max_page_bytes=settings.COMIC_ARCHIVE_MAX_PAGE_BYTES,
        )
        return image_data

    with ZipFile(manifest.archive_path) as zf:
        return zf.read(entry_name)


def _build_thumbnail_bytes(image_data: bytes) -> tuple[bytes, int, int]:
    with Image.open(BytesIO(image_data)) as image:
        normalized = ImageOps.exif_transpose(image)
        normalized.thumbnail(COMIC_COVER_THUMB_MAX_SIZE)
        if normalized.mode not in {"RGB", "RGBA"}:
            normalized = normalized.convert("RGB")
        output = BytesIO()
        normalized.save(output, format="WEBP", quality=82, method=4)
        return output.getvalue(), normalized.width, normalized.height


def _source_fingerprint(manifest: ComicManifest, cover_asset_path: str) -> str:
    fingerprint = manifest.fingerprint
    value = "|".join(
        [
            COMIC_COVER_GENERATOR,
            fingerprint.document_revision,
            fingerprint.resolved_path,
            str(fingerprint.size_bytes),
            str(fingerprint.modified_ns),
            cover_asset_path,
        ]
    )
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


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
