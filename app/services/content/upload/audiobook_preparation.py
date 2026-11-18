"""Bounded admission evidence for an accepted audiobook's temporary preparation.

This does not reserve receiving sessions or replace package validation. ZIP
inspection reads only the directory, in a fresh supervised process, before the
validator may extract anything. The caller retains the resulting workspace lease
through all component publication and native work.
"""

from dataclasses import dataclass
from pathlib import Path
from zipfile import BadZipFile, ZipFile

from app.services.content.upload.audiobook_validation import AudiobookPackageFile

# Two bounded 20 MiB embedded-cover copies, two 8 MiB directories and scratch.
AUDIOBOOK_PREPARATION_OVERHEAD = 64 * 1024 * 1024


@dataclass(frozen=True)
class AudiobookPreparationSize:
    max_bytes: int = 0
    error_code: str | None = None


def audiobook_preparation_size(
    files: list[AudiobookPackageFile], input_kind: str, max_bytes: int
) -> AudiobookPreparationSize:
    """Conservative size preflight; the existing validator remains authoritative."""
    try:
        if not files or input_kind not in {"file", "folder", "zip"}:
            return AudiobookPreparationSize(
                error_code="content_upload.invalid_audiobook_package"
            )
        received = 0
        for entry in files:
            size = Path(entry.physical_path).stat().st_size
            if size != entry.size_bytes or size < 0:
                return AudiobookPreparationSize(
                    error_code="content_upload.invalid_audiobook_package"
                )
            received += size
        if received > max_bytes:
            return AudiobookPreparationSize(error_code="content_upload.too_large")
        expanded = received
        if input_kind == "zip":
            if len(files) != 1:
                return AudiobookPreparationSize(
                    error_code="content_upload.invalid_audiobook_package"
                )
            with ZipFile(files[0].physical_path) as archive:
                entries = archive.infolist()
                # Match the existing validator's directory/expansion/ratio bounds.
                if len(entries) > 4096:
                    return AudiobookPreparationSize(
                        error_code="content_upload.too_many_files"
                    )
                expanded = 0
                for entry in entries:
                    if entry.is_dir():
                        continue
                    expanded += entry.file_size
                    if expanded > max_bytes:
                        return AudiobookPreparationSize(
                            error_code="content_upload.too_large"
                        )
                    if (
                        entry.file_size > 1024 * 1024
                        and entry.file_size / max(1, entry.compress_size) > 200
                    ):
                        return AudiobookPreparationSize(
                            error_code="content_upload.unsafe_archive"
                        )
        # ZIP holds expanded .source and copied accepted output concurrently.
        # Direct/folder input is external, so twice its size is conservative too.
        return AudiobookPreparationSize(2 * expanded + AUDIOBOOK_PREPARATION_OVERHEAD)
    except (BadZipFile, OSError, ValueError):
        return AudiobookPreparationSize(
            error_code="content_upload.invalid_audiobook_package"
        )
