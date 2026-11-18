from __future__ import annotations

import hashlib
import os
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from pathlib import Path


SUPPORTED_BOOK_FORMATS = {"epub", "mobi", "azw", "azw3", "pdf"}
FORMAT_PREFERENCE = ("epub", "mobi", "azw3", "azw", "pdf")
CONVERTIBLE_FORMATS = {"mobi", "azw", "azw3"}
SUPPORTED_COVER_STEMS = ("cover", "folder", "poster", "thumbnail", "front")
SUPPORTED_COVER_SUFFIXES = (".jpg", ".jpeg", ".png", ".webp")
IGNORED_DIR_NAMES = {".caltrash", "__pycache__"}
IGNORED_DIR_SUFFIXES = (".tmp", ".download", ".part")
MANAGED_UPLOADS_DIR_NAME = "managed-uploads"


@dataclass(frozen=True)
class LocalBookFormat:
    format: str
    path: Path
    size_bytes: int


@dataclass(frozen=True)
class LocalBookRecord:
    id: str
    root: Path
    folder: Path
    title: str
    author: str | None
    language: str | None
    formats: tuple[LocalBookFormat, ...]
    primary_format: str | None
    primary_path: Path | None
    cover_path: Path | None
    metadata_path: Path | None
    status: str
    library_root_kind: str = "canonical"
    library_folder_key: str | None = None
    library_rel_path: str | None = None
    original_parent_dirs: tuple[str, ...] = ()
    ingest_origin: str | None = None
    upload_asset_sha256: str | None = None


def parse_calibre_metadata_opf(path: Path) -> dict[str, str | None]:
    try:
        root = ET.parse(path).getroot()
    except (ET.ParseError, OSError):
        return {
            "title": None,
            "author": None,
            "language": None,
            "uuid": None,
            "calibre_id": None,
        }

    metadata: dict[str, str | None] = {
        "title": None,
        "author": None,
        "language": None,
        "uuid": None,
        "calibre_id": None,
    }
    for element in root.iter():
        tag = _local_xml_name(element.tag)
        text = (element.text or "").strip() or None
        if not text:
            continue
        if tag == "title" and not metadata["title"]:
            metadata["title"] = text
        elif tag == "creator" and not metadata["author"]:
            metadata["author"] = text
        elif tag == "language" and not metadata["language"]:
            metadata["language"] = text
        elif tag == "identifier":
            scheme = _find_attr(element, "scheme")
            identifier_id = _find_attr(element, "id")
            if scheme and scheme.lower() == "uuid" and not metadata["uuid"]:
                metadata["uuid"] = text
            elif scheme and scheme.lower() == "calibre" and not metadata["calibre_id"]:
                metadata["calibre_id"] = text
            elif identifier_id == "uuid_id" and not metadata["uuid"]:
                metadata["uuid"] = text
            elif identifier_id == "calibre_id" and not metadata["calibre_id"]:
                metadata["calibre_id"] = text
    return metadata


def scan_local_book_library(
    root: Path,
    *,
    library_root_kind: str = "canonical",
    library_folder_prefix: str | None = None,
) -> list[LocalBookRecord]:
    library_root = Path(root).expanduser()
    if not library_root.exists():
        return []
    library_root = library_root.resolve()

    records: list[LocalBookRecord] = []
    seen_metadata_folders: set[Path] = set()

    for current_dir, dir_names, file_names in os.walk(library_root):
        dir_path = Path(current_dir)
        dir_names[:] = sorted(
            name for name in dir_names if not _is_ignored_dir_name(name)
        )
        file_paths = [dir_path / name for name in sorted(file_names)]
        metadata_path = _find_metadata_path(file_paths)
        supported_files = _supported_files(file_paths)
        if not supported_files:
            continue

        if metadata_path:
            records.append(
                _record_from_group(
                    library_root,
                    dir_path,
                    supported_files,
                    metadata_path=metadata_path,
                    metadata=parse_calibre_metadata_opf(metadata_path),
                    library_root_kind=library_root_kind,
                    library_folder_prefix=library_folder_prefix,
                )
            )
            seen_metadata_folders.add(dir_path)
            continue

        if dir_path in seen_metadata_folders:
            continue

        if len(supported_files) == 1:
            records.append(
                _record_from_group(
                    library_root,
                    dir_path,
                    supported_files,
                    metadata_path=None,
                    metadata={},
                    library_root_kind=library_root_kind,
                    library_folder_prefix=library_folder_prefix,
                )
            )
        else:
            for file_path in supported_files:
                records.append(
                    _record_from_group(
                        library_root,
                        dir_path,
                        (file_path,),
                        metadata_path=None,
                        metadata={"title": file_path.stem},
                        library_root_kind=library_root_kind,
                        library_folder_prefix=library_folder_prefix,
                    )
                )

    return sorted(
        records, key=lambda record: (record.title.lower(), str(record.folder))
    )


def _record_from_group(
    root: Path,
    folder: Path,
    file_paths: tuple[Path, ...] | list[Path],
    *,
    metadata_path: Path | None,
    metadata: dict[str, str | None],
    library_root_kind: str = "canonical",
    library_folder_prefix: str | None = None,
) -> LocalBookRecord:
    formats = tuple(
        LocalBookFormat(
            format=file_path.suffix.lower().lstrip("."),
            path=file_path,
            size_bytes=file_path.stat().st_size,
        )
        for file_path in file_paths
    )
    primary = _pick_primary_format(formats)
    primary_format = primary.format if primary else None
    primary_path = primary.path if primary else None
    title = metadata.get("title") or _derive_title(folder, primary_path)
    cover_path = _find_cover_path(folder)
    folder_key, rel_path, parent_dirs = _library_folder_metadata(
        root,
        folder,
        primary_path,
        prefix=library_folder_prefix,
    )
    upload_sha256 = (
        _managed_upload_sha256(root, primary_path)
        if library_folder_prefix is None
        else None
    )
    return LocalBookRecord(
        id=_build_record_id(
            root,
            folder,
            metadata,
            primary_path,
            identity_prefix=f"folder:{library_folder_prefix}"
            if library_folder_prefix
            else None,
        ),
        root=root,
        folder=folder,
        title=title,
        author=metadata.get("author"),
        language=metadata.get("language"),
        formats=formats,
        primary_format=primary_format,
        primary_path=primary_path,
        cover_path=cover_path,
        metadata_path=metadata_path,
        status=_status_for_primary_format(primary_format),
        library_root_kind=library_root_kind,
        library_folder_key=folder_key,
        library_rel_path=rel_path,
        original_parent_dirs=parent_dirs,
        ingest_origin="user_upload" if upload_sha256 else None,
        upload_asset_sha256=upload_sha256,
    )


def _managed_upload_sha256(root: Path, primary_path: Path | None) -> str | None:
    if primary_path is None:
        return None
    try:
        relative = primary_path.resolve().relative_to(root.resolve())
    except (OSError, ValueError):
        return None
    parts = relative.parts
    if len(parts) != 4 or parts[0] != MANAGED_UPLOADS_DIR_NAME:
        return None
    prefix, digest, filename = parts[1], parts[2], parts[3]
    if filename.lower() != f"content{primary_path.suffix.lower()}":
        return None
    normalized_digest = digest.lower()
    if (
        len(prefix) != 2
        or prefix.lower() != normalized_digest[:2]
        or len(normalized_digest) != 64
        or any(character not in "0123456789abcdef" for character in normalized_digest)
    ):
        return None
    return normalized_digest


def _library_folder_metadata(
    root: Path,
    folder: Path,
    primary_path: Path | None,
    *,
    prefix: str | None,
) -> tuple[str | None, str | None, tuple[str, ...]]:
    if not prefix:
        return None, None, ()

    target = primary_path or folder
    try:
        relative = target.relative_to(root)
    except ValueError:
        relative = target
    rel_parts = tuple(part for part in relative.parts if part)
    if primary_path is not None and primary_path.name:
        parent_parts = rel_parts[:-1]
    else:
        parent_parts = rel_parts
    all_parent_parts = (prefix, *parent_parts)
    folder_key = "/".join(all_parent_parts) if all_parent_parts else prefix
    rel_path = "/".join((prefix, *rel_parts)) if rel_parts else prefix
    return folder_key, rel_path, all_parent_parts


def _local_xml_name(name: str) -> str:
    if "}" in name:
        return name.rsplit("}", 1)[1]
    return name


def _find_attr(element: ET.Element, attr_name: str) -> str | None:
    for key, value in element.attrib.items():
        if _local_xml_name(key) == attr_name:
            return value.strip() or None
    return None


def _is_ignored_dir_name(name: str) -> bool:
    lowered = name.lower()
    return (
        lowered in IGNORED_DIR_NAMES
        or name.startswith(".")
        or lowered.endswith(IGNORED_DIR_SUFFIXES)
    )


def _find_metadata_path(file_paths: list[Path]) -> Path | None:
    for file_path in file_paths:
        if file_path.name.lower() == "metadata.opf":
            return file_path
    return None


def _supported_files(file_paths: list[Path]) -> tuple[Path, ...]:
    return tuple(
        file_path
        for file_path in file_paths
        if file_path.is_file()
        and file_path.suffix.lower().lstrip(".") in SUPPORTED_BOOK_FORMATS
    )


def _pick_primary_format(
    formats: tuple[LocalBookFormat, ...],
) -> LocalBookFormat | None:
    for preferred in FORMAT_PREFERENCE:
        for item in formats:
            if item.format == preferred:
                return item
    return formats[0] if formats else None


def _status_for_primary_format(primary_format: str | None) -> str:
    if primary_format == "epub":
        return "ready"
    if primary_format in CONVERTIBLE_FORMATS:
        return "needs_conversion"
    return "unsupported"


def _derive_title(folder: Path, primary_path: Path | None) -> str:
    if primary_path:
        return primary_path.stem
    return folder.name


def _find_cover_path(folder: Path) -> Path | None:
    for stem in SUPPORTED_COVER_STEMS:
        for suffix in SUPPORTED_COVER_SUFFIXES:
            candidate = folder / f"{stem}{suffix}"
            if candidate.is_file():
                return candidate
    return None


def _build_record_id(
    root: Path,
    folder: Path,
    metadata: dict[str, str | None],
    primary_path: Path | None,
    *,
    identity_prefix: str | None = None,
) -> str:
    if metadata.get("uuid"):
        key = f"uuid:{metadata['uuid']}"
    elif metadata.get("calibre_id"):
        key = f"calibre:{metadata['calibre_id']}"
    else:
        try:
            relative = (primary_path or folder).relative_to(root)
        except ValueError:
            relative = primary_path or folder
        relative_key = relative.as_posix()
        key = (
            f"path:{identity_prefix}/{relative_key}"
            if identity_prefix
            else f"path:{relative_key}"
        )
    if identity_prefix and not key.startswith("path:"):
        key = f"{identity_prefix}/{key}"
    digest = hashlib.sha1(key.encode("utf-8")).hexdigest()[:16]
    return f"local-book-{digest}"
