from __future__ import annotations

import hashlib
import mimetypes
import posixpath
import re
from dataclasses import dataclass
from io import BytesIO
from pathlib import Path
from typing import Any

from PIL import Image, ImageOps

from app.services.content.reading.local_book_cache_names import (
    build_local_book_cache_path,
    legacy_local_book_cache_path,
)
from app.services.content.reading.local_book_library import (
    LocalBookRecord,
    scan_local_book_library,
)
from app.services.content.library_folders import discover_user_library_folders
from app.services.content.core.resource_paths import content_paths
from app.services.content_providers.epub.asset_service import read_resource_bytes
from app.services.content_providers.epub.package_reader import read_epub_package
from app.services.content_providers.epub.types import EpubPackage
from app.services.content_providers.epub_provider import _compute_book_cover_path
from app.services.content_providers.pdf import runtime as pdf_runtime


LOCAL_BOOK_SOURCE_TYPE = "local-book"
LOCAL_BOOK_COVER_ASSET_PATH = "cover"
LOCAL_BOOK_COVER_THUMB_ASSET_PATH = "cover-thumb"
LOCAL_BOOK_COVER_LARGE_ASSET_PATH = "cover-large"
LOCAL_BOOK_THUMB_MAX_SIZE = (320, 480)
LOCAL_BOOK_LARGE_MAX_SIZE = (768, 1152)
_PDF_COVER_RENDER_SCALE = 1.5
_PDF_COVER_MAX_PIXELS = 8_000_000
_PDF_COVER_MAX_OUTPUT_BYTES = 10 * 1024 * 1024


@dataclass(frozen=True)
class LocalBookCoverResult:
    cover_url: str | None
    metadata: dict[str, Any] | None


def build_local_book_cover_url(record: LocalBookRecord) -> str | None:
    if not local_book_record_has_cover(record):
        return None
    return (
        f"/api/content/asset?source_id={LOCAL_BOOK_SOURCE_TYPE}:{record.id}:0"
        f"&path={LOCAL_BOOK_COVER_ASSET_PATH}"
    )


def reuse_local_book_cover_metadata(
    record: LocalBookRecord,
    existing: dict[str, Any] | None,
) -> dict[str, Any] | None:
    if not isinstance(existing, dict):
        return None
    source_fingerprint = existing.get("source_fingerprint")
    if not isinstance(source_fingerprint, str) or not source_fingerprint:
        return None
    if not _cover_metadata_assets_exist(existing):
        return None

    current_source_version = _cover_source_version(record)
    existing_source_version = existing.get("source_version")
    if (
        current_source_version
        and isinstance(existing_source_version, str)
        and existing_source_version == current_source_version
    ):
        return dict(existing)
    if isinstance(existing_source_version, str) and existing_source_version:
        return None

    # Metadata created before source-version tracking needs one cheap source read.
    # Once verified, later scans can use only filesystem stat identity.
    source = _read_cover_source(record)
    if source is None:
        return None
    image_data, _image_mime = source
    if hashlib.sha256(image_data).hexdigest() != source_fingerprint:
        return None
    reused = dict(existing)
    if current_source_version:
        reused["source_version"] = current_source_version
    return reused


def prepare_local_book_cover(
    record: LocalBookRecord,
    *,
    existing_metadata: dict[str, Any] | None = None,
    detected_cover_url: str | None = None,
) -> LocalBookCoverResult:
    cover_url = detected_cover_url or build_local_book_cover_url(record)
    if cover_url is None:
        return LocalBookCoverResult(cover_url=None, metadata=None)

    metadata = reuse_local_book_cover_metadata(record, existing_metadata)
    if metadata is None:
        metadata = generate_local_book_cover_metadata(record)
    return LocalBookCoverResult(cover_url=cover_url, metadata=metadata)


def generate_local_book_cover_metadata(
    record: LocalBookRecord,
) -> dict[str, Any] | None:
    source = _read_cover_source(record)
    if source is None:
        return None
    image_data, image_mime = source
    try:
        thumbnail_data, width, height = _build_cover_variant_bytes(
            image_data,
            max_size=LOCAL_BOOK_THUMB_MAX_SIZE,
        )
        large_data, large_width, large_height = _build_cover_variant_bytes(
            image_data,
            max_size=LOCAL_BOOK_LARGE_MAX_SIZE,
        )
    except Exception:
        return None

    source_hash = hashlib.sha256(image_data).hexdigest()
    thumbnail_hash = hashlib.sha256(thumbnail_data).hexdigest()
    version = thumbnail_hash[:16]
    thumbnail_asset_key = _local_book_cover_variant_asset_key(
        record.id,
        version=version,
        variant="thumb",
    )
    large_asset_key = _local_book_cover_variant_asset_key(
        record.id,
        version=version,
        variant="large",
    )
    if not _write_cached_cover_variant(thumbnail_asset_key, thumbnail_data):
        return None
    if not _write_cached_cover_variant(large_asset_key, large_data):
        return None

    return {
        "thumbnail_asset_key": thumbnail_asset_key,
        "large_asset_key": large_asset_key,
        "version": version,
        "thumbnail_mime": "image/webp",
        "large_mime": "image/webp",
        "image_mime": image_mime,
        "width": width,
        "height": height,
        "large_width": large_width,
        "large_height": large_height,
        "source_fingerprint": source_hash,
        "source_version": _cover_source_version(record),
    }


def get_local_book_cover_asset(
    record_id: str,
    asset_path: str,
    *,
    cover_metadata: dict[str, Any] | None = None,
) -> tuple[bytes, str] | None:
    if asset_path == LOCAL_BOOK_COVER_THUMB_ASSET_PATH:
        return _read_cached_cover_variant_asset(
            cover_metadata,
            key_field="thumbnail_asset_key",
            mime_field="thumbnail_mime",
        )

    if asset_path == LOCAL_BOOK_COVER_LARGE_ASSET_PATH:
        cached = _read_cached_cover_variant_asset(
            cover_metadata,
            key_field="large_asset_key",
            mime_field="large_mime",
        )
        if cached is not None:
            return cached

        record = _find_local_book_record(record_id)
        if record is None:
            return None
        return _get_or_create_large_cover_asset(record, cover_metadata)

    if asset_path != LOCAL_BOOK_COVER_ASSET_PATH:
        return None

    record = _find_local_book_record(record_id)
    if record is None:
        return None

    external_cover = _safe_existing_cover_path(record)
    if external_cover is not None:
        return external_cover.read_bytes(), _guess_image_mime(external_cover)

    pdf_cover = _read_pdf_first_page_cover(record)
    if pdf_cover is not None:
        return pdf_cover

    epub_path = _safe_cover_epub_path(record)
    if epub_path is None:
        return None
    return _read_epub_cover_asset(epub_path)


def _read_cover_source(record: LocalBookRecord) -> tuple[bytes, str] | None:
    external_cover = _safe_existing_cover_path(record)
    if external_cover is not None:
        return external_cover.read_bytes(), _guess_image_mime(external_cover)

    pdf_cover = _read_pdf_first_page_cover(record)
    if pdf_cover is not None:
        return pdf_cover

    epub_path = _safe_cover_epub_path(record)
    if epub_path is None:
        return None
    return _read_epub_cover_asset(epub_path)


def _build_cover_variant_bytes(
    image_data: bytes,
    *,
    max_size: tuple[int, int],
) -> tuple[bytes, int, int]:
    with Image.open(BytesIO(image_data)) as image:
        normalized = ImageOps.exif_transpose(image)
        if normalized.mode not in {"RGB", "RGBA"}:
            normalized = normalized.convert(
                "RGBA" if "transparency" in image.info else "RGB"
            )
        normalized.thumbnail(max_size)
        output = BytesIO()
        normalized.save(output, format="WEBP", quality=82, method=4)
        return output.getvalue(), normalized.width, normalized.height


def _read_cached_cover_variant_asset(
    cover_metadata: dict[str, Any] | None,
    *,
    key_field: str,
    mime_field: str,
) -> tuple[bytes, str] | None:
    if not isinstance(cover_metadata, dict):
        return None
    asset_key = cover_metadata.get(key_field)
    if not isinstance(asset_key, str) or not asset_key.strip():
        return None
    asset_path = _safe_cover_cache_asset_path(asset_key)
    if asset_path is None or not asset_path.is_file():
        return None
    mime = cover_metadata.get(mime_field)
    return asset_path.read_bytes(), mime if isinstance(mime, str) else "image/webp"


def _get_or_create_large_cover_asset(
    record: LocalBookRecord,
    cover_metadata: dict[str, Any] | None,
) -> tuple[bytes, str] | None:
    source = _read_cover_source(record)
    if source is None:
        return None
    image_data, _image_mime = source
    try:
        large_data, _width, _height = _build_cover_variant_bytes(
            image_data,
            max_size=LOCAL_BOOK_LARGE_MAX_SIZE,
        )
    except Exception:
        return None

    version = _cover_metadata_version(cover_metadata)
    if version is None:
        version = hashlib.sha256(large_data).hexdigest()[:16]
    asset_key = _local_book_cover_variant_asset_key(
        record.id,
        version=version,
        variant="large",
    )
    if not _write_cached_cover_variant(asset_key, large_data):
        return None
    asset_path = _safe_cover_cache_asset_path(asset_key)
    if asset_path is None or not asset_path.is_file():
        return None
    return asset_path.read_bytes(), "image/webp"


def _write_cached_cover_variant(asset_key: str, image_data: bytes) -> bool:
    asset_path = _safe_cover_cache_asset_path(asset_key)
    if asset_path is None:
        return False
    asset_path.parent.mkdir(parents=True, exist_ok=True)
    if not asset_path.is_file():
        asset_path.write_bytes(image_data)
    return True


def _local_book_cover_variant_asset_key(
    record_id: str,
    *,
    version: str,
    variant: str,
) -> str:
    safe_record_id = _safe_cache_segment(record_id)
    safe_version = _safe_cache_segment(version)
    return f"local-book/{safe_record_id}/{safe_version}-{variant}.webp"


def _cover_metadata_version(cover_metadata: dict[str, Any] | None) -> str | None:
    if not isinstance(cover_metadata, dict):
        return None
    version = cover_metadata.get("version")
    if not isinstance(version, str):
        return None
    trimmed = version.strip()
    return trimmed or None


def _cover_source_version(record: LocalBookRecord) -> str | None:
    external_cover = _safe_existing_cover_path(record)
    if external_cover is not None:
        source_kind = "external"
        source_path = external_cover
    elif record.primary_format == "pdf" and record.primary_path is not None:
        source_kind = "pdf"
        source_path = record.primary_path
    else:
        source_kind = "epub"
        source_path = _safe_cover_epub_path(record)
    if source_path is None:
        return None
    try:
        stat = source_path.stat()
    except OSError:
        return None
    return f"{source_kind}:{stat.st_size}:{stat.st_mtime_ns}"


def _cover_metadata_assets_exist(metadata: dict[str, Any]) -> bool:
    for key in ("thumbnail_asset_key", "large_asset_key"):
        asset_key = metadata.get(key)
        if not isinstance(asset_key, str):
            return False
        asset_path = _safe_cover_cache_asset_path(asset_key)
        if asset_path is None or not asset_path.is_file():
            return False
    return True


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
    if record.primary_format == "pdf" and _safe_primary_pdf_path(record) is not None:
        return True
    epub_path = _safe_cover_epub_path(record)
    if epub_path is None:
        return False
    return _resolve_epub_cover_asset(epub_path) is not None


def _find_local_book_record(record_id: str) -> LocalBookRecord | None:
    for record in _iter_local_book_records_for_cover_lookup():
        if record.id == record_id:
            return record
    return None


def _iter_local_book_records_for_cover_lookup():
    yield from scan_local_book_library(content_paths.local_books)
    library_root = getattr(content_paths, "library", None)
    if library_root is None:
        return
    for folder in discover_user_library_folders(library_root):
        yield from scan_local_book_library(
            folder.path,
            library_root_kind=folder.root_kind,
            library_folder_prefix=folder.key,
        )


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


def _safe_primary_pdf_path(record: LocalBookRecord) -> Path | None:
    if record.primary_format != "pdf" or record.primary_path is None:
        return None
    source_path = record.primary_path.resolve()
    if source_path.is_file() and _is_relative_to(source_path, record.root):
        return source_path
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


def _read_pdf_first_page_cover(record: LocalBookRecord) -> tuple[bytes, str] | None:
    pdf_path = _safe_primary_pdf_path(record)
    if pdf_path is None:
        return None

    try:
        image_data = pdf_runtime.run_serialized_pdfium(
            _render_pdf_first_page_cover,
            pdf_path,
        )
    except Exception:
        return None
    if image_data is None:
        return None
    return image_data, "image/png"


def _render_pdf_first_page_cover(pdf_path: Path) -> bytes | None:
    import math

    import pypdfium2 as pdfium

    pdf = pdfium.PdfDocument(str(pdf_path))
    try:
        if len(pdf) == 0:
            return None
        page = pdf[0]
        try:
            width, height = (float(value) for value in page.get_size())
            if (
                not math.isfinite(width)
                or not math.isfinite(height)
                or width <= 0
                or height <= 0
                or math.ceil(width * _PDF_COVER_RENDER_SCALE)
                * math.ceil(height * _PDF_COVER_RENDER_SCALE)
                > _PDF_COVER_MAX_PIXELS
            ):
                raise ValueError("PDF cover render exceeds pixel limit")
            bitmap = page.render(scale=_PDF_COVER_RENDER_SCALE)
            try:
                image = bitmap.to_pil()
                output = pdf_runtime.LimitedBytesIO(_PDF_COVER_MAX_OUTPUT_BYTES)
                image.save(output, format="PNG")
                return output.getvalue()
            finally:
                close_bitmap = getattr(bitmap, "close", None)
                if callable(close_bitmap):
                    close_bitmap()
        finally:
            page.close()
    finally:
        pdf.close()


def _resolve_epub_cover_asset(epub_path: Path) -> tuple[str, str | None] | None:
    package = _read_package_or_none(epub_path)
    if package is not None and package.cover_resource_id:
        resource = package.manifest.get(package.cover_resource_id)
        if resource is not None:
            return resource.normalized_path, resource.media_type

    cover_path = _compute_book_cover_path(epub_path)
    if not cover_path:
        if package is not None:
            fallback = _resolve_epub_fallback_image_resource(package)
            if fallback is not None:
                return fallback.normalized_path, fallback.media_type
        return None

    candidates = [cover_path]
    if package is not None and package.opf_dir:
        candidates.append(
            posixpath.normpath(posixpath.join(package.opf_dir, cover_path))
        )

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


def _resolve_epub_fallback_image_resource(package: EpubPackage):
    image_resources = [
        resource
        for resource in package.manifest.values()
        if resource.media_type and resource.media_type.lower().startswith("image/")
    ]
    if not image_resources:
        return None

    cover_tokens = ("cover", "front", "title", "folder", "poster", "thumbnail")
    for resource in image_resources:
        haystack = (
            f"{resource.item_id} {resource.href} {resource.normalized_path}".lower()
        )
        if any(token in haystack for token in cover_tokens):
            return resource
    return image_resources[0]


def _read_package_or_none(epub_path: Path) -> EpubPackage | None:
    try:
        return read_epub_package(epub_path)
    except Exception:
        return None
