from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

from app.services.content.reading.book_conversion_service import (
    BookConversionError,
    ensure_local_book_epub,
    is_ebook_converter_available,
)
from app.services.content.reading.local_book_cache_names import (
    build_local_book_cache_filename,
    build_local_book_cache_path,
)
from app.services.content.reading.local_book_cover_service import build_local_book_cover_url
from app.services.content.reading.local_book_library import CONVERTIBLE_FORMATS, LocalBookRecord


@dataclass(frozen=True)
class LocalBookMetadataResult:
    cover_url: str | None
    epub_filename: str | None
    metadata_status: str
    metadata_message: str | None


def enrich_local_book_metadata(
    record: LocalBookRecord,
    *,
    local_epub_dir: Path,
    converted_epub_dir: Path,
    converter_binary: str,
    timeout_seconds: int,
    allow_conversion: bool = True,
    runner: Callable[[list[str], int], str] | None = None,
) -> LocalBookMetadataResult:
    if record.primary_format in CONVERTIBLE_FORMATS:
        cached_path = build_local_book_cache_path(record, converted_epub_dir)
        if _has_cached_epub(cached_path):
            return LocalBookMetadataResult(
                cover_url=build_local_book_cover_url(record),
                epub_filename=build_local_book_cache_filename(record),
                metadata_status="ready",
                metadata_message=None,
            )

    cover_url = build_local_book_cover_url(record)
    if cover_url:
        if record.primary_format in CONVERTIBLE_FORMATS:
            if not is_ebook_converter_available(converter_binary):
                return LocalBookMetadataResult(
                    cover_url=cover_url,
                    epub_filename=None,
                    metadata_status="needs_tool",
                    metadata_message=(
                        "ebook-convert is required to convert MOBI/AZW/AZW3 local books "
                        "to EPUB."
                    ),
                )
            if not allow_conversion:
                return LocalBookMetadataResult(
                    cover_url=cover_url,
                    epub_filename=None,
                    metadata_status="needs_conversion",
                    metadata_message=None,
                )

        return LocalBookMetadataResult(
            cover_url=cover_url,
            epub_filename=None,
            metadata_status="ready",
            metadata_message=None,
        )

    if record.primary_format in CONVERTIBLE_FORMATS and not allow_conversion:
        if not is_ebook_converter_available(converter_binary):
            return LocalBookMetadataResult(
                cover_url=None,
                epub_filename=None,
                metadata_status="needs_tool",
                metadata_message=(
                    "ebook-convert is required to convert MOBI/AZW/AZW3 local books "
                    "to EPUB."
                ),
            )
        return LocalBookMetadataResult(
            cover_url=None,
            epub_filename=None,
            metadata_status="needs_conversion",
            metadata_message=None,
        )

    if record.primary_format == "pdf":
        return LocalBookMetadataResult(
            cover_url=None,
            epub_filename=None,
            metadata_status="unsupported",
            metadata_message="Cover extraction is not supported for PDF yet.",
        )

    if record.primary_format not in CONVERTIBLE_FORMATS:
        return LocalBookMetadataResult(
            cover_url=cover_url,
            epub_filename=None,
            metadata_status="ready" if record.primary_format == "epub" else "unsupported",
            metadata_message=None
            if record.primary_format == "epub"
            else "Metadata extraction is not supported for this format yet.",
        )

    try:
        epub_filename = ensure_local_book_epub(
            record,
            local_epub_dir=local_epub_dir,
            converted_epub_dir=converted_epub_dir,
            converter_binary=converter_binary,
            timeout_seconds=timeout_seconds,
            runner=runner,
        )
    except BookConversionError as exc:
        message = str(exc)
        return LocalBookMetadataResult(
            cover_url=None,
            epub_filename=None,
            metadata_status=(
                "needs_tool" if _is_missing_converter_error(message) else "failed"
            ),
            metadata_message=message,
        )

    return LocalBookMetadataResult(
        cover_url=build_local_book_cover_url(record),
        epub_filename=epub_filename,
        metadata_status="ready",
        metadata_message=None,
    )


def _has_cached_epub(path: Path) -> bool:
    return path.is_file() and path.stat().st_size > 0


def _is_missing_converter_error(message: str) -> bool:
    lowered = message.lower()
    return "ebook-convert is required" in lowered or (
        "ebook-convert" in lowered and "not found" in lowered
    )
