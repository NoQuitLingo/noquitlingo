from __future__ import annotations

import math
import re
import unicodedata
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from pathlib import Path, PurePosixPath
from zipfile import BadZipFile, ZipFile

from app.services.content_providers.epub.package_reader import (
    EpubArchivePreflightError,
    read_epub_package,
)


_FORMAT_BY_EXTENSION = {
    ".azw": "azw",
    ".azw3": "azw3",
    ".epub": "epub",
    ".mobi": "mobi",
    ".pdf": "pdf",
}
_MEDIA_TYPE_BY_FORMAT = {
    "azw": "application/vnd.amazon.ebook",
    "azw3": "application/vnd.amazon.ebook",
    "epub": "application/epub+zip",
    "mobi": "application/x-mobipocket-ebook",
    "pdf": "application/pdf",
}
_ALLOWED_EPUB_OBFUSCATION_ALGORITHMS = {
    "http://www.idpf.org/2008/embedding",
    "http://ns.adobe.com/pdf/enc#rc",
}
_MAX_PDF_PAGE_COUNT = 10_000
_MAX_PDF_PAGE_DIMENSION = 100_000
_MAX_MOBI_HEADER_BYTES = 4096
_MAX_MOBI_TITLE_BYTES = 4096
_MOBI_COMPRESSION_TYPES = {1, 2, 17_480}
_MOBI_TEXT_ENCODINGS = {1252: "cp1252", 65_001: "utf-8"}
_CONTROL_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
_WHITESPACE_RE = re.compile(r"\s+")


@dataclass(frozen=True, slots=True)
class ValidatedUpload:
    format: str
    media_type: str
    title: str
    page_count: int | None = None
    author: str | None = None


@dataclass(frozen=True, slots=True)
class UploadValidationResult:
    document: ValidatedUpload | None = None
    error_code: str | None = None
    retryable: bool = False

    @property
    def ok(self) -> bool:
        return self.document is not None and self.error_code is None


def sanitize_original_filename(filename: str | None) -> str:
    raw = str(filename or "").replace("\\", "/")
    basename = PurePosixPath(raw).name
    normalized = unicodedata.normalize("NFKC", basename)
    normalized = _CONTROL_RE.sub("", normalized).strip().strip(".")
    if not normalized:
        return "upload"
    return normalized[:260]


def detect_upload_format(filename: str | None) -> str | None:
    safe_name = sanitize_original_filename(filename)
    return _FORMAT_BY_EXTENSION.get(Path(safe_name).suffix.lower())


def upload_media_type(format_name: str) -> str:
    try:
        return _MEDIA_TYPE_BY_FORMAT[str(format_name).strip().lower()]
    except KeyError as exc:
        raise ValueError("unsupported content upload format") from exc


def _normalize_metadata_text(value: object) -> str | None:
    if value is None:
        return None
    normalized = unicodedata.normalize("NFKC", str(value))
    normalized = _CONTROL_RE.sub("", normalized)
    normalized = _WHITESPACE_RE.sub(" ", normalized).strip()
    if not normalized:
        return None
    return normalized[:200]


def fallback_title(filename: str | None) -> str:
    safe_name = sanitize_original_filename(filename)
    title = _normalize_metadata_text(Path(safe_name).stem)
    return title or "Untitled document"


def build_metadata_opf(*, title: str, sha256: str) -> bytes:
    safe_title = _normalize_metadata_text(title) or "Untitled document"
    digest = str(sha256 or "").strip().lower()
    if not re.fullmatch(r"[0-9a-f]{64}", digest):
        raise ValueError("invalid upload SHA-256")

    package = ET.Element(
        "package",
        {
            "xmlns": "http://www.idpf.org/2007/opf",
            "unique-identifier": "book-id",
            "version": "2.0",
        },
    )
    metadata = ET.SubElement(
        package,
        "metadata",
        {
            "xmlns:dc": "http://purl.org/dc/elements/1.1/",
            "xmlns:opf": "http://www.idpf.org/2007/opf",
        },
    )
    title_element = ET.SubElement(metadata, "{http://purl.org/dc/elements/1.1/}title")
    title_element.text = safe_title
    identifier = ET.SubElement(
        metadata,
        "{http://purl.org/dc/elements/1.1/}identifier",
        {
            "id": "book-id",
            "{http://www.idpf.org/2007/opf}scheme": "UUID",
        },
    )
    identifier.text = f"upload-sha256-{digest}"
    return ET.tostring(package, encoding="utf-8", xml_declaration=True)


def validate_upload_file(
    path: str | Path,
    *,
    original_filename: str | None,
    declared_content_type: str | None = None,
) -> UploadValidationResult:
    del declared_content_type  # Client MIME is an untrusted hint only.
    file_path = Path(path)
    format_name = detect_upload_format(original_filename)
    if format_name is None:
        return UploadValidationResult(error_code="content_upload.unsupported_format")
    author = None
    try:
        if format_name == "epub":
            title, author = _validate_epub(file_path)
            page_count = None
        elif format_name == "pdf":
            title, author, page_count = _validate_pdf(file_path)
        else:
            title = _validate_mobipocket(file_path, expected_format=format_name)
            page_count = None
    except _ExpectedValidationFailure as exc:
        return UploadValidationResult(error_code=exc.code, retryable=False)
    except (OSError, ValueError, KeyError, ET.ParseError, BadZipFile):
        return UploadValidationResult(
            error_code=f"content_upload.invalid_{format_name}", retryable=False
        )

    return UploadValidationResult(
        document=ValidatedUpload(
            format=format_name,
            media_type=upload_media_type(format_name),
            title=_normalize_metadata_text(title) or fallback_title(original_filename),
            page_count=page_count,
            author=_normalize_metadata_text(author),
        )
    )


class _ExpectedValidationFailure(Exception):
    def __init__(self, code: str):
        self.code = code
        super().__init__(code)


def _read_prefix(path: Path, byte_count: int = 1024) -> bytes:
    with path.open("rb") as stream:
        return stream.read(byte_count)


def _validate_epub(path: Path) -> tuple[str | None, str | None]:
    if not _read_prefix(path, 4).startswith(b"PK"):
        raise _ExpectedValidationFailure("content_upload.format_mismatch")

    try:
        with ZipFile(path) as archive:
            entries = archive.infolist()
            names = [entry.filename for entry in entries]
            folded_names = [name.casefold() for name in names]
            if len(names) != len(set(names)) or len(folded_names) != len(
                set(folded_names)
            ):
                raise _ExpectedValidationFailure("content_upload.unsafe_archive")
            if any(entry.flag_bits & 0x1 for entry in entries):
                raise _ExpectedValidationFailure("content_upload.protected_file")
            lowered_names = {name.casefold(): name for name in names}
            if "meta-inf/rights.xml" in lowered_names:
                raise _ExpectedValidationFailure("content_upload.protected_file")
            encryption_name = lowered_names.get("meta-inf/encryption.xml")
            if encryption_name:
                _validate_epub_encryption_document(archive.read(encryption_name))
    except _ExpectedValidationFailure:
        raise
    except BadZipFile as exc:
        raise _ExpectedValidationFailure("content_upload.invalid_epub") from exc

    try:
        package = read_epub_package(path)
    except EpubArchivePreflightError as exc:
        code = (
            "content_upload.protected_file"
            if "encrypted entry" in str(exc).lower()
            else "content_upload.unsafe_archive"
        )
        raise _ExpectedValidationFailure(code) from exc
    except (BadZipFile, KeyError, ET.ParseError, ValueError) as exc:
        raise _ExpectedValidationFailure("content_upload.invalid_epub") from exc

    usable_spine = [
        item
        for item in package.spine
        if item.linear
        and (
            (item.media_type or "").lower() in {"application/xhtml+xml", "text/html"}
            or item.normalized_path.lower().endswith((".xhtml", ".html", ".htm"))
        )
    ]
    if not usable_spine:
        raise _ExpectedValidationFailure("content_upload.invalid_epub")
    return package.title, package.author


def _validate_epub_encryption_document(payload: bytes) -> None:
    try:
        root = ET.fromstring(payload)
    except ET.ParseError as exc:
        raise _ExpectedValidationFailure("content_upload.protected_file") from exc
    algorithms = {
        str(value).strip().lower()
        for element in root.iter()
        for key, value in element.attrib.items()
        if key.rsplit("}", 1)[-1].lower() == "algorithm" and str(value).strip()
    }
    if not algorithms or not algorithms <= _ALLOWED_EPUB_OBFUSCATION_ALGORITHMS:
        raise _ExpectedValidationFailure("content_upload.protected_file")


def _read_exact_at(path: Path, *, offset: int, byte_count: int) -> bytes:
    if offset < 0 or byte_count < 0:
        raise ValueError("invalid binary range")
    with path.open("rb") as stream:
        stream.seek(offset)
        payload = stream.read(byte_count)
    if len(payload) != byte_count:
        raise ValueError("truncated binary range")
    return payload


def _uint16(payload: bytes, offset: int) -> int:
    return int.from_bytes(payload[offset : offset + 2], "big")


def _uint32(payload: bytes, offset: int) -> int:
    return int.from_bytes(payload[offset : offset + 4], "big")


def _validate_mobipocket(path: Path, *, expected_format: str) -> str | None:
    prefix = _read_prefix(path, 78)
    if len(prefix) < 68 or prefix[60:68] != b"BOOKMOBI":
        raise _ExpectedValidationFailure("content_upload.format_mismatch")
    if len(prefix) < 78:
        raise _ExpectedValidationFailure(f"content_upload.invalid_{expected_format}")

    file_size = path.stat().st_size
    record_count = _uint16(prefix, 76)
    record_table_size = record_count * 8
    record_table_end = 78 + record_table_size + 2
    if record_count < 2 or record_table_end > file_size:
        raise _ExpectedValidationFailure(f"content_upload.invalid_{expected_format}")

    record_table = _read_exact_at(path, offset=78, byte_count=record_table_size)
    record_offsets = [_uint32(record_table, index * 8) for index in range(record_count)]
    if (
        record_offsets[0] < record_table_end
        or record_offsets[-1] >= file_size
        or any(
            current >= following
            for current, following in zip(record_offsets, record_offsets[1:])
        )
    ):
        raise _ExpectedValidationFailure(f"content_upload.invalid_{expected_format}")

    first_record_offset = record_offsets[0]
    first_record_end = record_offsets[1]
    first_record_size = first_record_end - first_record_offset
    if first_record_size < 92:
        raise _ExpectedValidationFailure(f"content_upload.invalid_{expected_format}")
    record_prefix = _read_exact_at(
        path,
        offset=first_record_offset,
        byte_count=min(first_record_size, 92),
    )

    compression = _uint16(record_prefix, 0)
    text_length = _uint32(record_prefix, 4)
    text_record_count = _uint16(record_prefix, 8)
    text_record_size = _uint16(record_prefix, 10)
    encryption_type = _uint16(record_prefix, 12)
    if encryption_type != 0:
        raise _ExpectedValidationFailure("content_upload.protected_file")
    if (
        compression not in _MOBI_COMPRESSION_TYPES
        or text_length <= 0
        or text_record_count <= 0
        or text_record_count > record_count - 1
        or text_record_size <= 0
        or text_length > text_record_count * text_record_size
        or record_prefix[16:20] != b"MOBI"
    ):
        raise _ExpectedValidationFailure(f"content_upload.invalid_{expected_format}")

    mobi_header_length = _uint32(record_prefix, 20)
    mobi_type = _uint32(record_prefix, 24)
    text_encoding = _uint32(record_prefix, 28)
    mobi_version = _uint32(record_prefix, 36)
    if (
        mobi_header_length < 76
        or mobi_header_length > _MAX_MOBI_HEADER_BYTES
        or 16 + mobi_header_length > first_record_size
        or mobi_type != 2
        or text_encoding not in _MOBI_TEXT_ENCODINGS
        or mobi_version <= 0
        or (expected_format == "azw3" and mobi_version < 8)
    ):
        raise _ExpectedValidationFailure(f"content_upload.invalid_{expected_format}")

    title_offset = _uint32(record_prefix, 84)
    title_length = _uint32(record_prefix, 88)
    if title_length == 0:
        return None
    if (
        title_length > _MAX_MOBI_TITLE_BYTES
        or title_offset < 16
        or title_offset + title_length > first_record_size
    ):
        raise _ExpectedValidationFailure(f"content_upload.invalid_{expected_format}")
    title_payload = _read_exact_at(
        path,
        offset=first_record_offset + title_offset,
        byte_count=title_length,
    )
    return title_payload.decode(_MOBI_TEXT_ENCODINGS[text_encoding], errors="replace")


def _validate_pdf(path: Path) -> tuple[str | None, str | None, int]:
    if b"%PDF-" not in _read_prefix(path):
        raise _ExpectedValidationFailure("content_upload.format_mismatch")

    title: str | None = None
    author: str | None = None
    try:
        from pypdf import PdfReader

        reader = PdfReader(str(path), strict=False)
        if reader.is_encrypted:
            raise _ExpectedValidationFailure("content_upload.protected_file")
        metadata = reader.metadata
        if metadata is not None:
            title = metadata.title
            author = metadata.author
    except _ExpectedValidationFailure:
        raise
    except Exception:
        # PDFium remains the product reader authority. Metadata extraction is
        # best effort after a valid non-encrypted document passes below.
        pass

    try:
        import pypdfium2 as pdfium

        document = pdfium.PdfDocument(str(path))
    except Exception as exc:
        message = str(exc).lower()
        code = (
            "content_upload.protected_file"
            if "password" in message or "encrypted" in message
            else "content_upload.invalid_pdf"
        )
        raise _ExpectedValidationFailure(code) from exc

    try:
        page_count = len(document)
        if page_count <= 0 or page_count > _MAX_PDF_PAGE_COUNT:
            raise _ExpectedValidationFailure("content_upload.invalid_pdf")
        for page_index in range(page_count):
            width, height = document.get_page_size(page_index)
            if (
                not math.isfinite(width)
                or not math.isfinite(height)
                or width <= 0
                or height <= 0
                or width > _MAX_PDF_PAGE_DIMENSION
                or height > _MAX_PDF_PAGE_DIMENSION
            ):
                raise _ExpectedValidationFailure("content_upload.invalid_pdf")
    finally:
        document.close()
    return title, author, page_count
