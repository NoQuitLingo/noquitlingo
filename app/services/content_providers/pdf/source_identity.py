"""PDF compatibility surface over the shared immutable binary snapshot owner."""

from pathlib import Path
from typing import BinaryIO

from app.services.content.core.source_snapshot import (
    SourceRevisionMismatchError as PdfDocumentRevisionMismatchError,
    SourceSnapshotSizeLimitError as PdfSnapshotSizeLimitError,
    VerifiedSourceSnapshot as VerifiedPdfSnapshot,
    acquire_verified_source_snapshot,
    validate_source_identity,
)


def acquire_verified_pdf_snapshot(
    pdf_path: str | Path,
    *,
    expected_document_revision: str,
    expected_size_bytes: int | None,
    expected_mtime_ns: int | None,
    max_bytes: int | None = None,
    file: BinaryIO | None = None,
) -> VerifiedPdfSnapshot:
    return acquire_verified_source_snapshot(
        pdf_path,
        expected_document_revision=expected_document_revision,
        expected_size_bytes=expected_size_bytes,
        expected_mtime_ns=expected_mtime_ns,
        max_bytes=max_bytes,
        file=file,
    )


def validate_pdf_source_identity(
    pdf_path: str | Path,
    *,
    expected_document_revision: str | None,
    expected_size_bytes: int | None,
    expected_mtime_ns: int | None,
    file: BinaryIO | None = None,
    max_bytes: int | None = None,
) -> None:
    validate_source_identity(
        pdf_path,
        expected_document_revision=expected_document_revision,
        expected_size_bytes=expected_size_bytes,
        expected_mtime_ns=expected_mtime_ns,
        max_bytes=max_bytes,
        file=file,
    )


__all__ = [
    "PdfDocumentRevisionMismatchError",
    "PdfSnapshotSizeLimitError",
    "VerifiedPdfSnapshot",
    "acquire_verified_pdf_snapshot",
    "validate_pdf_source_identity",
]
