from __future__ import annotations

import posixpath
import re
from pathlib import Path
from urllib.parse import unquote
from zipfile import ZipFile

from app.services.content_providers.epub.types import EpubPackage


_URL_OR_DRIVE_PATH_RE = re.compile(r"^[A-Za-z][A-Za-z0-9+.-]*:")


def resolve_document_href(document_base_path: str, href: str) -> str:
    href_without_fragment = href.split("#", 1)[0].split("?", 1)[0]
    decoded_href = _decode_epub_path(href_without_fragment, "resource href", allow_parent=True)
    _validate_relative_path(document_base_path, "document base path")
    joined = posixpath.normpath(posixpath.join(document_base_path, decoded_href))
    return _validate_relative_path(joined, "resource href")


def read_resource_bytes(epub_path: str | Path, resource_path: str) -> bytes:
    safe_resource_path = _validate_relative_path(
        _decode_epub_path(resource_path, "resource path"),
        "resource path",
    )
    with ZipFile(epub_path) as zf:
        try:
            return zf.read(safe_resource_path)
        except KeyError as exc:
            raise FileNotFoundError(safe_resource_path) from exc


def get_resource_media_type(package: EpubPackage | None, resource_path: str) -> str | None:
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
    encoded_parent = decoded != path and ".." in decoded_parts
    if _URL_OR_DRIVE_PATH_RE.match(decoded):
        raise ValueError(f"Unsafe EPUB {label}: {path}")
    if "\\" in decoded or encoded_parent or (not allow_parent and ".." in decoded_parts):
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
