from __future__ import annotations

import hashlib
import os
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from pathlib import Path


SUPPORTED_BOOK_FORMATS = {"epub", "mobi", "azw", "azw3", "pdf"}
FORMAT_PREFERENCE = ("epub", "mobi", "azw3", "azw", "pdf")
CONVERTIBLE_FORMATS = {"mobi", "azw", "azw3"}
IGNORED_DIR_NAMES = {".caltrash", "__pycache__"}
IGNORED_DIR_SUFFIXES = (".tmp", ".download", ".part")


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


def scan_local_book_library(root: Path) -> list[LocalBookRecord]:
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
                    )
                )

    return sorted(records, key=lambda record: (record.title.lower(), str(record.folder)))


def _record_from_group(
    root: Path,
    folder: Path,
    file_paths: tuple[Path, ...] | list[Path],
    *,
    metadata_path: Path | None,
    metadata: dict[str, str | None],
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
    return LocalBookRecord(
        id=_build_record_id(root, folder, metadata, primary_path),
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
    )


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


def _pick_primary_format(formats: tuple[LocalBookFormat, ...]) -> LocalBookFormat | None:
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
    for name in ("cover.jpg", "cover.jpeg", "cover.png"):
        candidate = folder / name
        if candidate.is_file():
            return candidate
    return None


def _build_record_id(
    root: Path,
    folder: Path,
    metadata: dict[str, str | None],
    primary_path: Path | None,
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
        key = f"path:{relative.as_posix()}"
    digest = hashlib.sha1(key.encode("utf-8")).hexdigest()[:16]
    return f"local-book-{digest}"
