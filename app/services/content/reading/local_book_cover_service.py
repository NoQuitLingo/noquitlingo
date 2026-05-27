from __future__ import annotations

import hashlib
import mimetypes
import posixpath
import re
from io import BytesIO
from typing import Any
from pathlib import Path

from PIL import Image, ImageOps

from app.services.content.reading.local_book_cache_names import (
    build_local_book_cache_path,
    legacy_local_book_cache_path,
)
from app.services.content.reading.local_book_library import LocalBookRecord, scan_local_book_library
from app.services.content.core.resource_paths import content_paths
from app.services.content_providers.epub.asset_service import read_resource_bytes
from app.services.content_providers.epub.package_reader import read_epub_package
from app.services.content_providers.epub.types import EpubPackage
from app.services.content_providers.epub_provider import _compute_book_cover_path


LOCAL_BOOK_SOURCE_TYPE = "local-book"
LOCAL_BOOK_COVER_ASSET_PATH = "cover"
LOCAL_BOOK_COVER_THUMB_ASSET_PATH = "cover-thumb"
LOCAL_BOOK_THUMB_MAX_SIZE = (320, 480)


def build_local_book_cover_url(record: LocalBookRecord) -> str | None:
    if not local_book_record_has_cover(record):
        return None
    return (
        f"/api/content/asset?source_id={LOCAL_BOOK_SOURCE_TYPE}:{record.id}:0"
        f"&path={LOCAL_BOOK_COVER_ASSET_PATH}"
    )


def generate_local_book_cover_metadata(record: LocalBookRecord) -> dict[str, Any] | None:
    source = _read_cover_source(record)
    if source is None:
        return None
    image_data, image_mime = source
    try:
        thumbnail_data, width, height = _build_thumbnail_bytes(image_data)
    except Exception:
        return None

    source_hash = hashlib.sha256(image_data).hexdigest()
    thumbnail_hash = hashlib.sha256(thumbnail_data).hexdigest()
    version = thumbnail_hash[:16]
    safe_record_id = _safe_cache_segment(record.id)
    asset_key = f"local-book/{safe_record_id}/{version}-thumb.webp"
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
        "image_mime": image_mime,
        "width": width,
        "height": height,
        "source_fingerprint": source_hash,
    }


def get_local_book_cover_asset(
    record_id: str,
    asset_path: str,
    *,
    cover_metadata: dict[str, Any] | None = None,
) -> tuple[bytes, str] | None:
    if asset_path == LOCAL_BOOK_COVER_THUMB_ASSET_PATH:
        return _read_cached_thumbnail_asset(cover_metadata)

    if asset_path != LOCAL_BOOK_COVER_ASSET_PATH:
        return None

    record = _find_local_book_record(record_id)
    if record is None:
        return None

    external_cover = _safe_existing_cover_path(record)
    if external_cover is not None:
        return external_cover.read_bytes(), _guess_image_mime(external_cover)

    epub_path = _safe_cover_epub_path(record)
    if epub_path is None:
        return None
    return _read_epub_cover_asset(epub_path)


def _read_cover_source(record: LocalBookRecord) -> tuple[bytes, str] | None:
    external_cover = _safe_existing_cover_path(record)
    if external_cover is not None:
        return external_cover.read_bytes(), _guess_image_mime(external_cover)

    epub_path = _safe_cover_epub_path(record)
    if epub_path is None:
        return None
    return _read_epub_cover_asset(epub_path)


def _build_thumbnail_bytes(image_data: bytes) -> tuple[bytes, int, int]:
    with Image.open(BytesIO(image_data)) as image:
        normalized = ImageOps.exif_transpose(image)
        normalized.thumbnail(LOCAL_BOOK_THUMB_MAX_SIZE)
        if normalized.mode not in {"RGB", "RGBA"}:
            normalized = normalized.convert("RGB")
        output = BytesIO()
        normalized.save(output, format="WEBP", quality=82, method=4)
        return output.getvalue(), normalized.width, normalized.height


def _read_cached_thumbnail_asset(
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


def _safe_cover_cache_asset_path(asset_key: str) -> Path | None:
    relative = Path(asset_key)
    if relative.is_absolute() or any(part in {"", ".."} for part in relative.parts):
        return None
    root = content_paths.cover_cache.resolve()
    target = (root / relative).resolve()
    if not _is_relative_to(target, root):
        return None
    return target


def _safe_cache_segment(value: str) -> str:
    return re.sub(r"[^A-Za-z0-9._-]", "_", value).strip("._") or "cover"


def local_book_record_has_cover(record: LocalBookRecord) -> bool:
    if _safe_existing_cover_path(record) is not None:
        return True
    epub_path = _safe_cover_epub_path(record)
    if epub_path is None:
        return False
    return _resolve_epub_cover_asset(epub_path) is not None


def _find_local_book_record(record_id: str) -> LocalBookRecord | None:
    for record in scan_local_book_library(content_paths.local_books):
        if record.id == record_id:
            return record
    return None


def _safe_existing_cover_path(record: LocalBookRecord) -> Path | None:
    if record.cover_path is None:
        return None
    cover_path = record.cover_path.resolve()
    if not cover_path.is_file() or not _is_relative_to(cover_path, record.root):
        return None
    return cover_path


def _safe_cover_epub_path(record: LocalBookRecord) -> Path | None:
    if record.primary_format == "epub" and record.primary_path is not None:
        source_path = record.primary_path.resolve()
        if source_path.is_file() and _is_relative_to(source_path, record.root):
            return source_path

    for candidate in (
        build_local_book_cache_path(record, content_paths.converted_epub_cache),
        legacy_local_book_cache_path(record, content_paths.converted_epub_cache),
    ):
        cached_path = candidate.resolve()
        if cached_path.is_file() and _is_relative_to(
            cached_path, content_paths.converted_epub_cache
        ):
            return cached_path
    return None


def _is_relative_to(path: Path, root: Path) -> bool:
    try:
        path.resolve().relative_to(root.resolve())
    except ValueError:
        return False
    return True


def _guess_image_mime(path: Path) -> str:
    return mimetypes.guess_type(path.name)[0] or "image/jpeg"


def _read_epub_cover_asset(epub_path: Path) -> tuple[bytes, str] | None:
    resolved = _resolve_epub_cover_asset(epub_path)
    if resolved is None:
        return None
    resource_path, media_type = resolved
    try:
        data = read_resource_bytes(epub_path, resource_path)
    except (FileNotFoundError, ValueError):
        return None
    return data, media_type or _guess_image_mime(Path(resource_path))


def _resolve_epub_cover_asset(epub_path: Path) -> tuple[str, str | None] | None:
    package = _read_package_or_none(epub_path)
    if package is not None and package.cover_resource_id:
        resource = package.manifest.get(package.cover_resource_id)
        if resource is not None:
            return resource.normalized_path, resource.media_type

    cover_path = _compute_book_cover_path(epub_path)
    if not cover_path:
        return None

    candidates = [cover_path]
    if package is not None and package.opf_dir:
        candidates.append(posixpath.normpath(posixpath.join(package.opf_dir, cover_path)))

    if package is not None:
        for candidate in candidates:
            resource = package.resources_by_path.get(candidate)
            if resource is not None:
                return resource.normalized_path, resource.media_type

    for candidate in candidates:
        try:
            read_resource_bytes(epub_path, candidate)
        except (FileNotFoundError, ValueError):
            continue
        return candidate, _guess_image_mime(Path(candidate))
    return None


def _read_package_or_none(epub_path: Path) -> EpubPackage | None:
    try:
        return read_epub_package(epub_path)
    except Exception:
        return None
