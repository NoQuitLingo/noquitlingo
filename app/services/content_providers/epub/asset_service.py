from __future__ import annotations

import posixpath
from contextlib import contextmanager
import re
from pathlib import Path
from urllib.parse import unquote
from zipfile import ZipFile

from app.services.content_providers.epub.types import EpubPackage


_URL_OR_DRIVE_PATH_RE = re.compile(r"^[A-Za-z][A-Za-z0-9+.-]*:")


def resolve_document_href(document_base_path: str, href: str) -> str:
    href_without_fragment = href.split("#", 1)[0].split("?", 1)[0]
    decoded_href = _decode_epub_path(
        href_without_fragment, "resource href", allow_parent=True
    )
    _validate_relative_path(document_base_path, "document base path")
    joined = posixpath.normpath(posixpath.join(document_base_path, decoded_href))
    return _validate_relative_path(joined, "resource href")


def _resource_member_path(resource_path: str) -> str:
    return _validate_relative_path(
        _decode_epub_path(resource_path, "resource path"),
        "resource path",
    )


def _read_resource_member(archive, safe_resource_path):
    try:
        return archive.read(safe_resource_path)
    except KeyError as exc:
        raise FileNotFoundError(safe_resource_path) from exc


def read_resource_bytes(epub_path: str | Path, resource_path: str) -> bytes:
    safe_resource_path = _resource_member_path(resource_path)
    with ZipFile(epub_path) as archive:
        return _read_resource_member(archive, safe_resource_path)


@contextmanager
def scoped_resource_reader(epub_path: str | Path, read_resource):
    # Preserve injected readers and provider test seams exactly as before.
    if read_resource is not read_resource_bytes:
        yield read_resource
        return
    archive = None
    closed = False

    def read_scoped(source_path, resource_path):
        nonlocal archive
        if closed:
            raise ValueError("EPUB resource reader is closed")
        if Path(source_path) != Path(epub_path):
            return read_resource_bytes(source_path, resource_path)
        safe_resource_path = _resource_member_path(resource_path)
        if archive is None:
            archive = ZipFile(epub_path)
        return _read_resource_member(archive, safe_resource_path)

    try:
        yield read_scoped
    finally:
        closed = True
        if archive is not None:
            try:
                archive.close()
            finally:
                archive = None  # release directory entries before planning/hashing


def select_cover_resource(package: EpubPackage):
    """Prefer the declared cover, then the existing named/first-image fallback."""
    images = [
        resource
        for resource in package.manifest.values()
        if resource.media_type and resource.media_type.lower().startswith("image/")
    ]
    if not images:
        return None
    declared = package.manifest.get(package.cover_resource_id or "")
    if declared in images:
        return declared
    tokens = ("cover", "front", "title", "folder", "poster", "thumbnail")
    for resource in images:
        name = f"{resource.item_id} {resource.href} {resource.normalized_path}".lower()
        if any(token in name for token in tokens):
            return resource
    return images[0]


def get_resource_media_type(
    package: EpubPackage | None, resource_path: str
) -> str | None:
    if package is None:
        return None
    resource = package.resources_by_path.get(resource_path)
    if resource is None:
        return None
    return resource.media_type


def _decode_epub_path(path: str, label: str, *, allow_parent: bool = False) -> str:
    lowered = path.lower()
    if "%2f" in lowered or "%5c" in lowered:
        raise ValueError(f"Unsafe EPUB {label}: {path}")
    decoded = unquote(path)
    decoded_parts = decoded.split("/")
    # Reject an encoded traversal component, not an unrelated escaped filename
    # combined with an already-literal parent step in a valid relative href.
    encoded_parent = any(
        part != ".." and unquote(part) == ".." for part in path.split("/")
    )
    if _URL_OR_DRIVE_PATH_RE.match(decoded):
        raise ValueError(f"Unsafe EPUB {label}: {path}")
    if (
        "\\" in decoded
        or encoded_parent
        or (not allow_parent and ".." in decoded_parts)
    ):
        raise ValueError(f"Unsafe EPUB {label}: {path}")
    return decoded


def _validate_relative_path(path: str, label: str) -> str:
    if path == "" and label == "document base path":
        return ""
    if "\\" in path or path.startswith("/"):
        raise ValueError(f"Unsafe EPUB {label}: {path}")
    if _URL_OR_DRIVE_PATH_RE.match(path):
        raise ValueError(f"Unsafe EPUB {label}: {path}")
    normalized = posixpath.normpath(path)
    if normalized == "." or normalized == ".." or normalized.startswith("../"):
        raise ValueError(f"Unsafe EPUB {label}: {path}")
    return normalized
