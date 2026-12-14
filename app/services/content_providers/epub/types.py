from __future__ import annotations

import posixpath
from dataclasses import dataclass, field


@dataclass(frozen=True)
class EpubManifestResource:
    item_id: str
    href: str
    normalized_path: str
    media_type: str | None = None
    properties: tuple[str, ...] = ()


@dataclass(frozen=True)
class EpubSpineItem:
    item_id: str
    href: str
    normalized_path: str
    media_type: str | None = None
    linear: bool = True


@dataclass(frozen=True)
class EpubTocItem:
    id: str
    title: str
    href: str | None = None
    children: tuple["EpubTocItem", ...] = ()


@dataclass(frozen=True)
class EpubPackage:
    epub_path: str
    opf_path: str
    opf_dir: str
    title: str | None
    layout: str | None
    manifest: dict[str, EpubManifestResource]
    resources_by_path: dict[str, EpubManifestResource]
    spine: list[EpubSpineItem]
    cover_resource_id: str | None = None
    toc: list[EpubTocItem] = field(default_factory=list)
    # Source OPF metadata for imports, not part of the stored reader artifact.
    author: str | None = None
    language_tags: tuple[str, ...] = ()
    page_progression_direction: str | None = None


def normalize_package_path(base_dir: str, href: str) -> str:
    if "\\" in base_dir or "\\" in href or href.startswith("/"):
        raise ValueError(f"Unsafe EPUB path: {href}")

    normalized = posixpath.normpath(posixpath.join(base_dir, href))
    if normalized == ".." or normalized.startswith("../") or normalized.startswith("/"):
        raise ValueError(f"Unsafe EPUB path: {href}")
    return normalized


def package_document_path(package: EpubPackage, normalized_path: str) -> str:
    """Use the same reader-relative path frame for canonical documents and owners."""
    prefix = f"{package.opf_dir}/" if package.opf_dir else ""
    if prefix and normalized_path.startswith(prefix):
        return normalized_path[len(prefix) :]
    return normalized_path
