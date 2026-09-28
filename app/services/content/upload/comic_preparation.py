"""Explicit Comic-domain preparation in a supervised, leased native workspace."""

from dataclasses import dataclass
from pathlib import Path

from app.config import settings
from app.services.content.comic.comic_import import (
    ComicImportError,
    ComicImportSummary,
    build_comic_import_candidate,
)
from app.services.core.managed_storage import FileIdentity, StorageError, fingerprint
from app.services.content_providers.comic.archive_reader import ComicArchiveError

COMIC_UPLOAD_FORMATS = frozenset({"cbz", "zip", "cbr", "rar", "epub"})


@dataclass(frozen=True)
class ComicPreparation:
    summary: ComicImportSummary | None = None
    error_code: str | None = None


def prepare_comic_generation(*args, **kwargs) -> ComicPreparation:
    try:
        return ComicPreparation(summary=_prepare_comic_generation(*args, **kwargs))
    except (ComicImportError, ComicArchiveError, StorageError):
        return ComicPreparation(error_code="content_upload.invalid_comic_package")


def _prepare_comic_generation(
    source: Path,
    workspace_root: Path,
    *,
    identity: FileIdentity,
    item_id: str,
    format_name: str,
    limits: dict,
):
    # This function runs only in a fresh process. Do not alter API process settings.
    for name, value in limits.items():
        if not name.startswith("COMIC_ARCHIVE_"):
            raise ComicImportError("content.invalid_candidate")
        setattr(settings, name, value)
    if (
        format_name not in COMIC_UPLOAD_FORMATS
        or identity.size_bytes > min(settings.COMIC_ARCHIVE_MAX_BYTES, 2 * 1024**3)
        or fingerprint(source) != identity
    ):
        raise StorageError("storage.integrity_failed")
    # Existing Comic parsers validate actual containers and readable image pages;
    # an audio-only ZIP or text-only EPUB cannot silently change destination.
    return build_comic_import_candidate(
        source,
        workspace_root / "candidate",
        item_id=item_id,
        filename=f"{item_id}.{format_name}",
        fallback_title="Comic",
    )
