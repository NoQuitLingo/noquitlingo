from __future__ import annotations

import posixpath
import xml.etree.ElementTree as ET
from pathlib import Path
from urllib.parse import unquote
from zipfile import ZipFile

from app.services.content_providers.epub.types import (
    EpubManifestResource,
    EpubPackage,
    EpubSpineItem,
    normalize_package_path,
)


def read_epub_package(epub_path: str | Path) -> EpubPackage:
    with ZipFile(epub_path) as zf:
        opf_path = _read_container_rootfile(zf)
        return _parse_opf(zf, opf_path)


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
    epub2_cover_id = None
    manifest: dict[str, EpubManifestResource] = {}

    metadata = _first_child(root, "metadata")
    if metadata is not None:
        for element in metadata.iter():
            if title is None and _local_name(element.tag) == "title":
                title = _xml_text(element)
            if layout is None and _local_name(element.tag) == "meta":
                layout = _metadata_layout_value(element)
            if _local_name(element.tag) == "meta" and element.attrib.get("name") == "cover":
                epub2_cover_id = element.attrib.get("content") or epub2_cover_id

    manifest_element = _first_child(root, "manifest")
    epub3_cover_ids: list[str] = []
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
            if "cover-image" in properties:
                epub3_cover_ids.append(item_id)
            manifest[item_id] = EpubManifestResource(
                item_id=item_id,
                href=href,
                normalized_path=normalize_package_path(opf_dir, decoded_href),
                media_type=item.attrib.get("media-type"),
                properties=properties,
            )

    cover_resource_id = _resolve_cover_resource_id(manifest, epub2_cover_id, epub3_cover_ids)

    spine: list[EpubSpineItem] = []
    spine_element = _first_child(root, "spine")
    if spine_element is not None:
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
    if decoded != path and ".." in decoded.split("/"):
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
    return bool(resource and resource.media_type and resource.media_type.lower().startswith("image/"))


def _first_child(element: ET.Element, name: str) -> ET.Element | None:
    for child in element:
        if _local_name(child.tag) == name:
            return child
    return None


def _local_name(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]
