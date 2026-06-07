from __future__ import annotations

import posixpath
import re
import xml.etree.ElementTree as ET
from pathlib import Path, PurePosixPath
from zipfile import ZipFile

from app.services.content_providers.comic.archive_reader import ComicArchiveError
from app.services.content_providers.comic.manifest import build_comic_manifest_from_pages
from app.services.content_providers.comic.types import (
    ComicManifest,
    ComicMetadata,
    ComicPageEntry,
)
from app.services.content_providers.epub.asset_service import (
    read_resource_bytes,
    resolve_document_href,
)
from app.services.content_providers.epub.package_reader import read_epub_package
from app.services.content_providers.epub.types import EpubManifestResource, EpubPackage


SUBSTANTIAL_PROSE_TEXT_CHARS = 200
FALLBACK_IMAGE_PAGE_MIN_COUNT = 3


def build_epub_comic_manifest(
    *,
    archive_path: Path,
    filename: str,
    item_id: str,
) -> ComicManifest:
    package = read_epub_package(archive_path)
    with ZipFile(archive_path) as zf:
        spine_image_paths = _spine_image_paths(zf, package)
        spine_text_chars = _linear_spine_text_chars(zf, package)

    image_paths = spine_image_paths
    if image_paths and not _looks_page_dominant(package, image_paths, spine_text_chars):
        raise ComicArchiveError(
            "EPUB appears to be prose or mixed content, not an image-page comic",
            diagnostic_code="epub_not_image_page_comic",
        )

    if not image_paths and _can_use_manifest_image_fallback(package, spine_text_chars):
        image_paths = sorted(_manifest_image_paths(package), key=lambda value: value.lower())

    if not image_paths:
        raise ComicArchiveError(
            "EPUB does not contain readable image pages",
            diagnostic_code="epub_no_image_pages",
        )

    pages = [
        ComicPageEntry(
            index=index,
            entry_name=path,
            asset_path=f"pages/{index}",
            media_type=_media_type_for_resource(package, path),
            byte_size=None,
        )
        for index, path in enumerate(image_paths)
    ]
    display_title = _display_title(package.title, filename)
    return build_comic_manifest_from_pages(
        archive_path=archive_path,
        filename=filename,
        item_id=item_id,
        pages=pages,
        title=display_title,
        metadata=ComicMetadata(title=display_title),
        format_name="epub",
    )


def read_epub_comic_page_bytes(
    manifest: ComicManifest,
    asset_path: str,
) -> tuple[bytes, str]:
    page = next((page for page in manifest.pages if page.asset_path == asset_path), None)
    if page is None:
        raise ComicArchiveError("Invalid comic page asset path")
    return read_resource_bytes(manifest.archive_path, page.entry_name), page.media_type


def _spine_image_paths(zf: ZipFile, package: EpubPackage) -> list[str]:
    paths: list[str] = []
    seen: set[str] = set()
    for spine_item in package.spine:
        if not spine_item.linear:
            continue
        if not _is_xhtml_media_type(spine_item.media_type):
            continue
        try:
            root = ET.fromstring(zf.read(spine_item.normalized_path))
        except (KeyError, ET.ParseError):
            continue
        base_dir = posixpath.dirname(spine_item.normalized_path)
        for href in _image_hrefs(root):
            try:
                resolved = resolve_document_href(base_dir, href)
            except ValueError:
                continue
            resource = package.resources_by_path.get(resolved)
            if not _is_image_resource(resource):
                continue
            if resolved not in seen:
                seen.add(resolved)
                paths.append(resolved)
    return paths


def _image_hrefs(root: ET.Element) -> list[str]:
    hrefs: list[str] = []
    for element in root.iter():
        name = _local_name(element.tag)
        if name == "img":
            src = element.attrib.get("src")
            if src:
                hrefs.append(src)
        elif name == "image":
            href = _attribute_by_local_name(element, "href")
            if href:
                hrefs.append(href)
    return hrefs


def _linear_spine_text_chars(zf: ZipFile, package: EpubPackage) -> int:
    total = 0
    for spine_item in package.spine:
        if not spine_item.linear or not _is_xhtml_media_type(spine_item.media_type):
            continue
        try:
            root = ET.fromstring(zf.read(spine_item.normalized_path))
        except (KeyError, ET.ParseError):
            continue
        total += len(" ".join(root.itertext()).strip())
    return total


def _looks_page_dominant(
    package: EpubPackage,
    image_paths: list[str],
    spine_text_chars: int,
) -> bool:
    if _is_fixed_layout(package):
        return True
    if len(image_paths) >= FALLBACK_IMAGE_PAGE_MIN_COUNT:
        return True
    return spine_text_chars < SUBSTANTIAL_PROSE_TEXT_CHARS


def _can_use_manifest_image_fallback(package: EpubPackage, spine_text_chars: int) -> bool:
    image_paths = _manifest_image_paths(package)
    if not image_paths:
        return False
    if _is_fixed_layout(package):
        return True
    return len(image_paths) >= FALLBACK_IMAGE_PAGE_MIN_COUNT and spine_text_chars < SUBSTANTIAL_PROSE_TEXT_CHARS


def _manifest_image_paths(package: EpubPackage) -> list[str]:
    return [
        resource.normalized_path
        for resource in package.manifest.values()
        if _is_image_resource(resource)
    ]


def _media_type_for_resource(package: EpubPackage, path: str) -> str:
    resource = package.resources_by_path.get(path)
    if resource and resource.media_type:
        return resource.media_type
    suffix = PurePosixPath(path).suffix.lower()
    if suffix in {".jpg", ".jpeg"}:
        return "image/jpeg"
    if suffix == ".png":
        return "image/png"
    if suffix == ".webp":
        return "image/webp"
    if suffix == ".gif":
        return "image/gif"
    if suffix == ".avif":
        return "image/avif"
    if suffix == ".svg":
        return "image/svg+xml"
    return "application/octet-stream"


def _display_title(package_title: str | None, filename: str) -> str | None:
    raw_title = (package_title or "").strip()
    if raw_title:
        return _prettify_compact_title(raw_title)

    filename_title = PurePosixPath(filename).stem.replace("_", " ").strip()
    return _prettify_compact_title(filename_title) or None


def _prettify_compact_title(value: str) -> str:
    title = re.sub(r"(?<=[A-Z])(?=[A-Z][a-z])", " ", value)
    title = re.sub(r"(?<=[a-z])(?=[A-Z])", " ", title)
    title = re.sub(r"(?<=[A-Za-z)])(?=\d)", " ", title)
    title = re.sub(r"(?<=\d)(?=[A-Za-z])", " ", title)
    return re.sub(r"\s+", " ", title).strip()


def _is_image_resource(resource: EpubManifestResource | None) -> bool:
    return bool(
        resource
        and resource.media_type
        and resource.media_type.lower().startswith("image/")
    )


def _is_xhtml_media_type(media_type: str | None) -> bool:
    lowered = (media_type or "").lower()
    return lowered in {"application/xhtml+xml", "text/html", "application/xml", "text/xml"}


def _is_fixed_layout(package: EpubPackage) -> bool:
    return (package.layout or "").strip().lower() in {"pre-paginated", "fixed"}


def _attribute_by_local_name(element: ET.Element, name: str) -> str | None:
    for key, value in element.attrib.items():
        if _local_name(key) == name:
            return value
    return None


def _local_name(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]
