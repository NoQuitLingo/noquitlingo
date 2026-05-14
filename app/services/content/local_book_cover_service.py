from __future__ import annotations

import mimetypes
import posixpath
from pathlib import Path

from app.services.content.local_book_cache_names import (
    build_local_book_cache_path,
    legacy_local_book_cache_path,
)
from app.services.content.local_book_library import LocalBookRecord, scan_local_book_library
from app.services.content.resource_paths import content_paths
from app.services.content_providers.epub.asset_service import read_resource_bytes
from app.services.content_providers.epub.package_reader import read_epub_package
from app.services.content_providers.epub.types import EpubPackage
from app.services.content_providers.epub_provider import _compute_book_cover_path


LOCAL_BOOK_SOURCE_TYPE = "local-book"
LOCAL_BOOK_COVER_ASSET_PATH = "cover"


def build_local_book_cover_url(record: LocalBookRecord) -> str | None:
    if not local_book_record_has_cover(record):
        return None
    return (
        f"/api/content/asset?source_id={LOCAL_BOOK_SOURCE_TYPE}:{record.id}:0"
        f"&path={LOCAL_BOOK_COVER_ASSET_PATH}"
    )


def get_local_book_cover_asset(
    record_id: str,
    asset_path: str,
) -> tuple[bytes, str] | None:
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
