"""One bounded native job for a received Reading generation, without discovery.

The caller owns the intake and workspace through publication. Only small summary
metadata crosses IPC; inputs, converted EPUB and packed bodies remain in the
workspace until the managed publisher has verified its receipts.
"""

from dataclasses import dataclass
from pathlib import Path
import shutil
import subprocess

from app.services.content.reading.book_conversion_service import (
    BookConversionError,
    _resolve_converter_binary,
)
from app.services.content.reading.epub_import_builder import (
    EpubImportError,
    EpubImportSummary,
    build_epub_import_candidate,
)
from app.services.content.reading.epub_parse_report_files import PARSE_REPORT_NAME
from app.services.content.reading.pdf_import_summary import PdfImportSummary
from app.services.content.upload.validation import validate_upload_file
from app.services.core.managed_storage import FileIdentity, StorageError, fingerprint

# Includes original working copy, converted input, canonical, image fallbacks,
# compact metadata and native/SQLite scratch. Shared disk admission, not a cache.
READING_PREPARATION_BYTES = 2 * 1024 * 1024 * 1024


@dataclass(frozen=True)
class ReadingPreparation:
    title: str = ""
    format: str = ""
    summary: EpubImportSummary | PdfImportSummary | None = None
    error_code: str | None = None
    retryable: bool = False
    author: str | None = None


class ReadingPreparationError(ValueError):
    def __init__(self, code: str, *, retryable: bool = False):
        self.code, self.retryable = code, retryable
        super().__init__(code)


def build_pdf_import_candidate(
    source: Path,
    output_dir: Path,
    *,
    item_id: str,
    filename: str,
    title: str,
    cover_path: Path | None = None,
) -> PdfImportSummary:
    """Keep the PDF entry point available without loading it for EPUB jobs."""
    from app.services.content.reading.pdf_import import (
        build_pdf_import_candidate as build_candidate,
    )

    return build_candidate(
        source,
        output_dir,
        item_id=item_id,
        filename=filename,
        title=title,
        cover_path=cover_path,
    )


def prepare_reading_generation(*args, **kwargs) -> ReadingPreparation:
    try:
        return _prepare_reading_generation(*args, **kwargs)
    except ReadingPreparationError as exc:
        return ReadingPreparation(error_code=exc.code, retryable=exc.retryable)


def _prepare_reading_generation(
    staged_path: Path,
    workspace_root: Path,
    *,
    identity: FileIdentity,
    format_name: str,
    item_id: str,
    epub_item_id: str,
    filename: str,
    converter_binary: str,
    converter_timeout: int,
) -> ReadingPreparation:
    """Called only in a supervised fresh process with this admitted workspace."""
    original = workspace_root / f"original.{format_name}"
    with staged_path.open("rb") as source, original.open("xb") as output:
        shutil.copyfileobj(source, output, 1024 * 1024)
    if fingerprint(original) != identity:
        raise StorageError("storage.integrity_failed")
    # Private picker names never become shared fallback titles or converter input.
    validated = validate_upload_file(
        original, original_filename=f"document.{format_name}"
    )
    if not validated.ok or validated.document is None:
        raise ReadingPreparationError(
            validated.error_code or "content_upload.storage_failed",
            retryable=validated.retryable,
        )
    title = validated.document.title
    candidate_dir = workspace_root / "candidate"
    if format_name == "pdf":
        summary = build_pdf_import_candidate(
            original, candidate_dir, item_id=item_id, filename=filename, title=title
        )
    else:
        render = original
        if format_name != "epub":
            render = workspace_root / "render.epub"
            try:
                executable = _resolve_converter_binary(converter_binary)
                result = subprocess.run(
                    [executable, str(original), str(render), "--flow-size", "0"],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    timeout=converter_timeout,
                    check=False,
                )
                if result.returncode or not render.is_file():
                    raise BookConversionError("conversion failed")
            except (OSError, subprocess.TimeoutExpired, BookConversionError):
                raise ReadingPreparationError(
                    "content_upload.index_failed", retryable=True
                ) from None
            converted = validate_upload_file(render, original_filename="document.epub")
            if not converted.ok:
                raise ReadingPreparationError(
                    "content_upload.index_failed", retryable=True
                )
        try:
            summary = build_epub_import_candidate(
                render,
                candidate_dir,
                filename=filename,
                source_item_id=epub_item_id,
                report_path=workspace_root / PARSE_REPORT_NAME,
            )
        except EpubImportError:
            # Candidate rejection is a content preparation failure. Repeating the
            # same bytes cannot make an empty or out-of-bounds candidate usable.
            raise ReadingPreparationError("content_upload.index_failed") from None
    return ReadingPreparation(
        title=title,
        format=format_name,
        summary=summary,
        author=validated.document.author,
    )
