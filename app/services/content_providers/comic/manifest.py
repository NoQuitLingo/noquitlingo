from __future__ import annotations

from pathlib import Path, PurePosixPath
from zipfile import ZipFile

from app.services.content_providers.comic.archive_reader import (
    ComicArchiveError,
    list_zip_pages,
)
from app.services.content_providers.comic.comic_info import parse_comic_info_xml
from app.services.content_providers.comic.image_metadata import (
    read_image_dimensions_from_stream,
)
from app.services.content_providers.comic.revision import build_comic_fingerprint
from app.services.content_providers.comic.types import (
    ComicArchiveFingerprint,
    ComicManifest,
    ComicMetadata,
    ComicPageEntry,
)


COVER_TOKENS = ("cover", "front", "folder")


def build_fingerprint(path: Path) -> ComicArchiveFingerprint:
    return build_comic_fingerprint(path)


def _load_comic_info(path: Path) -> ComicMetadata:
    with ZipFile(path) as zf:
        for info in zf.infolist():
            if PurePosixPath(info.filename).name.lower() == "comicinfo.xml":
                return parse_comic_info_xml(zf.read(info.filename))
    return ComicMetadata()


def _cover_index(pages: list[ComicPageEntry]) -> int | None:
    for page in pages:
        basename = PurePosixPath(page.entry_name).name.lower()
        if any(token in basename for token in COVER_TOKENS):
            return page.index
    return pages[0].index if pages else None


def _page_dimensions(
    path: Path, pages: list[ComicPageEntry]
) -> dict[str, tuple[int, int]]:
    dimensions: dict[str, tuple[int, int]] = {}
    with ZipFile(path) as zf:
        for page in pages:
            with zf.open(page.entry_name) as stream:
                size = read_image_dimensions_from_stream(stream)
            if size is not None:
                dimensions[page.entry_name] = size
    return dimensions


def build_comic_manifest_from_pages(
    *,
    archive_path: Path,
    filename: str,
    item_id: str,
    pages: list[ComicPageEntry],
    title: str | None = None,
    metadata: ComicMetadata | None = None,
    format_name: str | None = None,
) -> ComicManifest:
    if not pages:
        raise ComicArchiveError(
            "Comic archive contains no supported image pages",
            diagnostic_code="no_readable_pages",
        )
    resolved_metadata = metadata or ComicMetadata()
    cover_index = _cover_index(pages)
    normalized_pages = tuple(
        ComicPageEntry(
            index=page.index,
            entry_name=page.entry_name,
            asset_path=page.asset_path,
            media_type=page.media_type,
            byte_size=page.byte_size,
            width=page.width,
            height=page.height,
            roles=tuple((*page.roles, "cover"))
            if page.index == cover_index
            else page.roles,
        )
        for page in pages
    )
    resolved_title = (
        title
        or resolved_metadata.title
        or resolved_metadata.series
        or Path(filename).stem
    )
    cover_asset_path = f"pages/{cover_index}" if cover_index is not None else None
    return ComicManifest(
        item_id=item_id,
        filename=filename,
        title=resolved_title,
        archive_path=archive_path,
        fingerprint=build_fingerprint(archive_path),
        format=(format_name or Path(filename).suffix.lower().lstrip(".")),
        page_count=len(normalized_pages),
        pages=normalized_pages,
        cover_asset_path=cover_asset_path,
        metadata=resolved_metadata,
    )


def build_comic_manifest(
    *, archive_path: Path, filename: str, item_id: str
) -> ComicManifest:
    raw_pages = list_zip_pages(archive_path)
    if not raw_pages:
        raise ComicArchiveError(
            "Comic archive contains no supported image pages",
            diagnostic_code="no_readable_pages",
        )
    metadata = _load_comic_info(archive_path)
    dimensions = _page_dimensions(archive_path, raw_pages)
    pages = [
        ComicPageEntry(
            index=page.index,
            entry_name=page.entry_name,
            asset_path=page.asset_path,
            media_type=page.media_type,
            byte_size=page.byte_size,
            width=dimensions[page.entry_name][0]
            if page.entry_name in dimensions
            else None,
            height=dimensions[page.entry_name][1]
            if page.entry_name in dimensions
            else None,
            roles=page.roles,
        )
        for page in raw_pages
    ]
    return build_comic_manifest_from_pages(
        archive_path=archive_path,
        filename=filename,
        item_id=item_id,
        pages=pages,
        metadata=metadata,
    )
