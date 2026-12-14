from __future__ import annotations

import posixpath
import re
import xml.etree.ElementTree as ET
from collections.abc import Iterable
from pathlib import Path
from urllib.parse import unquote
from zipfile import ZipFile, ZipInfo

from app.services.content_providers.epub.types import (
    EpubManifestResource,
    EpubPackage,
    EpubSpineItem,
    EpubTocItem,
    normalize_package_path,
)


# The August 2026 reference corpus peaks at 5,211 entries, 119.4 MiB
# expanded, a 64.2:1 entry ratio, a 3.5 MiB entry, and 2.6 MiB XHTML.
# These fixed limits leave explicit headroom while rejecting archive bombs.
MAX_EPUB_ENTRY_COUNT = 10_000
MAX_EPUB_EXPANDED_BYTES = 512 * 1024 * 1024
MAX_EPUB_COMPRESSION_RATIO = 100
MAX_EPUB_ENTRY_BYTES = 64 * 1024 * 1024
# Large XHTML uses worker-private disk-backed DOM/records, not a whole
# BeautifulSoup chapter in RAM. Keep the same hard expanded-entry ceiling.
MAX_EPUB_XHTML_BYTES = MAX_EPUB_ENTRY_BYTES
_XHTML_SUFFIXES = (".xhtml", ".html", ".htm")
_WINDOWS_DRIVE_PATH_RE = re.compile(r"^[A-Za-z]:")


class EpubArchivePreflightError(ValueError):
    """Raised when an EPUB ZIP is unsafe or exceeds fixed parser limits."""


def read_epub_package(epub_path: str | Path) -> EpubPackage:
    with ZipFile(epub_path) as zf:
        _validate_archive_entries(zf.infolist())
        opf_path = _read_container_rootfile(zf)
        return _parse_opf(zf, opf_path)


def _validate_archive_entries(entries: Iterable[ZipInfo]) -> None:
    infos = list(entries)
    if len(infos) > MAX_EPUB_ENTRY_COUNT:
        raise EpubArchivePreflightError(
            f"EPUB entry count exceeds {MAX_EPUB_ENTRY_COUNT}"
        )

    expanded_bytes = 0
    for entry in infos:
        name = entry.filename
        if _is_unsafe_archive_path(name):
            raise EpubArchivePreflightError(f"EPUB has unsafe entry path: {name!r}")
        if entry.flag_bits & 0x1:
            raise EpubArchivePreflightError(f"EPUB has encrypted entry: {name!r}")

        file_size = max(0, int(entry.file_size))
        compressed_size = max(0, int(entry.compress_size))
        if file_size > MAX_EPUB_ENTRY_BYTES:
            raise EpubArchivePreflightError(
                f"EPUB entry size exceeds {MAX_EPUB_ENTRY_BYTES}: {name!r}"
            )
        if name.lower().endswith(_XHTML_SUFFIXES) and file_size > MAX_EPUB_XHTML_BYTES:
            raise EpubArchivePreflightError(
                f"EPUB XHTML size exceeds {MAX_EPUB_XHTML_BYTES}: {name!r}"
            )
        if file_size and (
            compressed_size == 0
            or file_size / compressed_size > MAX_EPUB_COMPRESSION_RATIO
        ):
            raise EpubArchivePreflightError(
                "EPUB entry compression ratio exceeds "
                f"{MAX_EPUB_COMPRESSION_RATIO}: {name!r}"
            )

        expanded_bytes += file_size
        if expanded_bytes > MAX_EPUB_EXPANDED_BYTES:
            raise EpubArchivePreflightError(
                f"EPUB expanded size exceeds {MAX_EPUB_EXPANDED_BYTES}"
            )


def _is_unsafe_archive_path(path: str) -> bool:
    if not path or "\\" in path or path.startswith("/"):
        return True
    if _WINDOWS_DRIVE_PATH_RE.match(path):
        return True
    return any(part == ".." for part in path.split("/"))


def _read_container_rootfile(zf: ZipFile) -> str:
    root = ET.fromstring(zf.read("META-INF/container.xml"))
    for element in root.iter():
        if _local_name(element.tag) == "rootfile":
            full_path = element.attrib.get("full-path")
            if full_path:
                return _normalize_rootfile_path(full_path)
    raise ValueError("EPUB container.xml does not declare a rootfile")


def _parse_opf(zf: ZipFile, opf_path: str) -> EpubPackage:
    root = ET.fromstring(zf.read(opf_path))
    opf_dir = posixpath.dirname(opf_path)

    title = None
    layout = None
    language_tags: list[str] = []
    epub2_cover_id = None
    manifest: dict[str, EpubManifestResource] = {}

    metadata = _first_child(root, "metadata")
    if metadata is not None:
        for element in metadata.iter():
            if _local_name(element.tag) == "language" and (value := _xml_text(element)):
                language_tags.append(value)
            if title is None and _local_name(element.tag) == "title":
                title = _xml_text(element)
            if layout is None and _local_name(element.tag) == "meta":
                layout = _metadata_layout_value(element)
            if (
                _local_name(element.tag) == "meta"
                and element.attrib.get("name") == "cover"
            ):
                epub2_cover_id = element.attrib.get("content") or epub2_cover_id

    manifest_element = _first_child(root, "manifest")
    epub3_cover_ids: list[str] = []
    epub3_nav_id: str | None = None
    ncx_resource_id: str | None = None
    if manifest_element is not None:
        for item in manifest_element:
            if _local_name(item.tag) != "item":
                continue
            item_id = item.attrib.get("id")
            href = item.attrib.get("href")
            if not item_id or not href:
                continue
            decoded_href = _decode_uri_path(href)
            properties = tuple(item.attrib.get("properties", "").split())
            media_type = item.attrib.get("media-type")
            if "cover-image" in properties:
                epub3_cover_ids.append(item_id)
            if "nav" in properties and epub3_nav_id is None:
                epub3_nav_id = item_id
            if (
                media_type
                and media_type.lower() == "application/x-dtbncx+xml"
                and ncx_resource_id is None
            ):
                ncx_resource_id = item_id
            manifest[item_id] = EpubManifestResource(
                item_id=item_id,
                href=href,
                normalized_path=normalize_package_path(opf_dir, decoded_href),
                media_type=media_type,
                properties=properties,
            )

    cover_resource_id = _resolve_cover_resource_id(
        manifest, epub2_cover_id, epub3_cover_ids
    )

    spine: list[EpubSpineItem] = []
    spine_toc_id: str | None = None
    spine_element = _first_child(root, "spine")
    if spine_element is not None:
        spine_toc_id = spine_element.attrib.get("toc")
        for itemref in spine_element:
            if _local_name(itemref.tag) != "itemref":
                continue
            resource = manifest.get(itemref.attrib.get("idref", ""))
            if resource is None:
                continue
            spine.append(
                EpubSpineItem(
                    item_id=resource.item_id,
                    href=resource.href,
                    normalized_path=resource.normalized_path,
                    media_type=resource.media_type,
                    linear=itemref.attrib.get("linear") != "no",
                )
            )

    toc = _read_package_toc(zf, manifest, epub3_nav_id, spine_toc_id, ncx_resource_id)

    return EpubPackage(
        epub_path=str(zf.filename or ""),
        opf_path=opf_path,
        opf_dir=opf_dir,
        title=title,
        layout=layout,
        manifest=manifest,
        resources_by_path={item.normalized_path: item for item in manifest.values()},
        spine=spine,
        cover_resource_id=cover_resource_id,
        toc=toc,
        language_tags=tuple(language_tags),
        page_progression_direction=spine_element.get("page-progression-direction")
        if spine_element is not None
        else None,
        author=_metadata_author(metadata) if metadata is not None else None,
    )


def _metadata_author(metadata: ET.Element) -> str | None:
    # EPUB 3 refines creators with a role; EPUB 2 uses an OPF role attribute.
    roles = {
        refines: _xml_text(element)
        for element in metadata
        if _local_name(element.tag) == "meta"
        and element.get("property") == "role"
        and (refines := element.get("refines"))
    }
    unqualified_creator = None
    for element in metadata:
        if _local_name(element.tag) != "creator" or not (name := _xml_text(element)):
            continue
        role = roles.get(f"#{element.get('id', '')}") or _attribute_value(
            element, "role"
        )
        role = (role or "").strip().lower()
        if role == "aut":
            return name
        if not role and unqualified_creator is None:
            unqualified_creator = name
    return unqualified_creator


def _read_package_toc(
    zf: ZipFile,
    manifest: dict[str, EpubManifestResource],
    epub3_nav_id: str | None,
    spine_toc_id: str | None,
    ncx_resource_id: str | None,
) -> list[EpubTocItem]:
    nav_resource = manifest.get(epub3_nav_id or "")
    if nav_resource is not None:
        try:
            toc = _parse_epub3_nav_toc(zf, nav_resource)
        except (KeyError, ET.ParseError):
            toc = []
        if toc:
            return toc

    ncx_resource = manifest.get(spine_toc_id or "") or manifest.get(
        ncx_resource_id or ""
    )
    if ncx_resource is not None:
        try:
            return _parse_ncx_toc(zf, ncx_resource)
        except (KeyError, ET.ParseError):
            return []

    return []


def _parse_epub3_nav_toc(
    zf: ZipFile, resource: EpubManifestResource
) -> list[EpubTocItem]:
    root = ET.fromstring(zf.read(resource.normalized_path))
    nav = _find_toc_nav(root)
    if nav is None:
        return []
    ordered_list = _first_child(nav, "ol")
    if ordered_list is None:
        return []
    return list(_parse_nav_list(ordered_list, resource.normalized_path, ()))


def _find_toc_nav(root: ET.Element) -> ET.Element | None:
    first_nav = None
    for element in root.iter():
        if _local_name(element.tag) != "nav":
            continue
        first_nav = first_nav or element
        nav_type = _attribute_value(element, "type")
        if nav_type and "toc" in nav_type.split():
            return element
    return first_nav


def _parse_nav_list(
    ordered_list: ET.Element,
    base_path: str,
    parent_path: tuple[int, ...],
) -> tuple[EpubTocItem, ...]:
    items: list[EpubTocItem] = []
    position = 0
    for child in ordered_list:
        if _local_name(child.tag) != "li":
            continue
        position += 1
        item = _parse_nav_list_item(child, base_path, (*parent_path, position))
        if item is not None:
            items.append(item)
    return tuple(items)


def _parse_nav_list_item(
    list_item: ET.Element,
    base_path: str,
    item_path: tuple[int, ...],
) -> EpubTocItem | None:
    label = _first_child_by_names(list_item, {"a", "span"})
    href = (
        label.attrib.get("href")
        if label is not None and _local_name(label.tag) == "a"
        else None
    )
    title = _xml_text(label) if label is not None else None

    children: tuple[EpubTocItem, ...] = ()
    for child in list_item:
        if _local_name(child.tag) == "ol":
            children = _parse_nav_list(child, base_path, item_path)
            break

    if title is None and href:
        title = href
    if title is None and not children:
        return None

    return EpubTocItem(
        id=_source_element_id(list_item, label, "toc", item_path),
        title=title or "Untitled",
        href=_normalize_toc_href(base_path, href) if href else None,
        children=children,
    )


def _parse_ncx_toc(zf: ZipFile, resource: EpubManifestResource) -> list[EpubTocItem]:
    root = ET.fromstring(zf.read(resource.normalized_path))
    nav_map = _first_descendant(root, "navMap")
    if nav_map is None:
        return []
    return list(_parse_ncx_nav_points(nav_map, resource.normalized_path, ()))


def _parse_ncx_nav_points(
    parent: ET.Element,
    base_path: str,
    parent_path: tuple[int, ...],
) -> tuple[EpubTocItem, ...]:
    items: list[EpubTocItem] = []
    position = 0
    for child in parent:
        if _local_name(child.tag) != "navPoint":
            continue
        position += 1
        item = _parse_ncx_nav_point(child, base_path, (*parent_path, position))
        if item is not None:
            items.append(item)
    return tuple(items)


def _parse_ncx_nav_point(
    nav_point: ET.Element,
    base_path: str,
    item_path: tuple[int, ...],
) -> EpubTocItem | None:
    nav_label = _first_child(nav_point, "navLabel")
    text_element = (
        _first_descendant(nav_label, "text") if nav_label is not None else None
    )
    title = _xml_text(text_element) if text_element is not None else None
    if title is None and nav_label is not None:
        title = _xml_text(nav_label)
    content = _first_child(nav_point, "content")
    href = content.attrib.get("src") if content is not None else None
    children = _parse_ncx_nav_points(nav_point, base_path, item_path)

    if title is None and href:
        title = href
    if title is None and not children:
        return None

    return EpubTocItem(
        id=_source_element_id(nav_point, None, "ncx", item_path),
        title=title or "Untitled",
        href=_normalize_toc_href(base_path, href) if href else None,
        children=children,
    )


def _normalize_toc_href(base_path: str, href: str) -> str:
    path, separator, fragment = href.partition("#")
    if path:
        normalized_path = normalize_package_path(
            posixpath.dirname(base_path), _decode_uri_path(path)
        )
    else:
        normalized_path = base_path
    return f"{normalized_path}{separator}{fragment}" if separator else normalized_path


def _source_element_id(
    element: ET.Element,
    fallback_element: ET.Element | None,
    prefix: str,
    item_path: tuple[int, ...],
) -> str:
    element_id = _attribute_value(element, "id")
    fallback_id = (
        _attribute_value(fallback_element, "id")
        if fallback_element is not None
        else None
    )
    return (
        element_id
        or fallback_id
        or f"{prefix}-{'-'.join(str(part) for part in item_path)}"
    )


def _xml_text(element: ET.Element) -> str | None:
    text = "".join(element.itertext()).strip()
    return text or None


def _metadata_layout_value(element: ET.Element) -> str | None:
    property_name = element.attrib.get("property", "").lower()
    name = element.attrib.get("name", "").lower()
    if property_name != "rendition:layout" and name != "rendition:layout":
        return None
    value = _xml_text(element) or element.attrib.get("content", "").strip()
    return value or None


def _normalize_rootfile_path(path: str) -> str:
    decoded_path = _decode_uri_path(path)
    if ".." in decoded_path.split("/"):
        raise ValueError(f"Unsafe EPUB path: {path}")
    return normalize_package_path("", decoded_path)


def _decode_uri_path(path: str) -> str:
    lowered = path.lower()
    if "%2f" in lowered or "%5c" in lowered:
        raise ValueError(f"Unsafe EPUB path: {path}")
    decoded = unquote(path)
    # Reject parent steps INTRODUCED by decoding, not a literal relative step
    # combined with an independently escaped filename. The caller still resolves
    # the decoded path against its owner and enforces the ZIP-root boundary.
    if any(
        original != ".." and value == ".."
        for original, value in zip(path.split("/"), decoded.split("/"), strict=True)
    ):
        raise ValueError(f"Unsafe EPUB path: {path}")
    if "\\" in decoded:
        raise ValueError(f"Unsafe EPUB path: {path}")
    return decoded


def _resolve_cover_resource_id(
    manifest: dict[str, EpubManifestResource],
    epub2_cover_id: str | None,
    epub3_cover_ids: list[str],
) -> str | None:
    for item_id in epub3_cover_ids:
        if _is_image_resource(manifest.get(item_id)):
            return item_id
    if epub2_cover_id and _is_image_resource(manifest.get(epub2_cover_id)):
        return epub2_cover_id
    return None


def _is_image_resource(resource: EpubManifestResource | None) -> bool:
    return bool(
        resource
        and resource.media_type
        and resource.media_type.lower().startswith("image/")
    )


def _first_child(element: ET.Element, name: str) -> ET.Element | None:
    for child in element:
        if _local_name(child.tag) == name:
            return child
    return None


def _first_child_by_names(element: ET.Element, names: set[str]) -> ET.Element | None:
    for child in element:
        if _local_name(child.tag) in names:
            return child
    return None


def _first_descendant(element: ET.Element, name: str) -> ET.Element | None:
    for descendant in element.iter():
        if _local_name(descendant.tag) == name:
            return descendant
    return None


def _attribute_value(element: ET.Element, name: str) -> str | None:
    for key, value in element.attrib.items():
        if _local_name(key) == name:
            return value
    return None


def _local_name(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]
