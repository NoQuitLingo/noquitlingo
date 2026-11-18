from zipfile import ZIP_DEFLATED, ZipFile

from pypdf import PdfWriter

from app.services.content.reading.local_book_library import parse_calibre_metadata_opf
from app.services.content.upload.validation import (
    build_metadata_opf,
    detect_upload_format,
    sanitize_original_filename,
    validate_upload_file,
)
from tests.helpers.epub_fixtures import (
    EpubDocument,
    EpubFixtureSpec,
    write_epub_fixture,
)


def _write_pdf(path, *, title="Fixture PDF", password=None):
    writer = PdfWriter()
    writer.add_blank_page(width=612, height=792)
    writer.add_metadata({"/Title": title})
    if password:
        writer.encrypt(password)
    with path.open("wb") as output:
        writer.write(output)
    return path


def _write_mobi(
    path,
    *,
    title="Fixture MOBI",
    encryption_type=0,
    mobi_version=6,
):
    title_bytes = title.encode("utf-8")
    text_bytes = b"This is a useful sentence for a learning-content fixture."
    record_count = 2
    first_record_offset = 78 + record_count * 8 + 2
    title_offset = 132
    first_record_size = title_offset + len(title_bytes)
    second_record_offset = first_record_offset + first_record_size

    database_header = bytearray(78)
    database_header[:32] = b"Fixture".ljust(32, b"\0")
    database_header[60:68] = b"BOOKMOBI"
    database_header[76:78] = record_count.to_bytes(2, "big")
    record_table = bytearray(record_count * 8)
    record_table[0:4] = first_record_offset.to_bytes(4, "big")
    record_table[8:12] = second_record_offset.to_bytes(4, "big")

    first_record = bytearray(first_record_size)
    first_record[0:2] = (1).to_bytes(2, "big")
    first_record[4:8] = len(text_bytes).to_bytes(4, "big")
    first_record[8:10] = (1).to_bytes(2, "big")
    first_record[10:12] = (4096).to_bytes(2, "big")
    first_record[12:14] = encryption_type.to_bytes(2, "big")
    first_record[16:20] = b"MOBI"
    first_record[20:24] = (116).to_bytes(4, "big")
    first_record[24:28] = (2).to_bytes(4, "big")
    first_record[28:32] = (65_001).to_bytes(4, "big")
    first_record[32:36] = (1).to_bytes(4, "big")
    first_record[36:40] = mobi_version.to_bytes(4, "big")
    first_record[84:88] = title_offset.to_bytes(4, "big")
    first_record[88:92] = len(title_bytes).to_bytes(4, "big")
    first_record[title_offset:] = title_bytes

    path.write_bytes(
        bytes(database_header)
        + bytes(record_table)
        + b"\0\0"
        + bytes(first_record)
        + text_bytes
    )
    return path


def test_sanitizes_private_filename_and_detects_supported_format():
    assert sanitize_original_filename(r"C:\Users\Alice\private-book.EPUB") == (
        "private-book.EPUB"
    )
    assert detect_upload_format(r"C:\Users\Alice\private-book.EPUB") == "epub"
    assert detect_upload_format("kindle-book.MOBI") == "mobi"
    assert detect_upload_format("kindle-book.AZW") == "azw"
    assert detect_upload_format("kindle-book.AZW3") == "azw3"
    assert detect_upload_format("book.txt") is None


def test_validates_epub_and_extracts_document_title(tmp_path):
    path = write_epub_fixture(
        tmp_path / "private-name.epub",
        EpubFixtureSpec(
            title="  Shared\nBook Title  ",
            documents=[
                EpubDocument(
                    item_id="chapter",
                    href="chapter.xhtml",
                    title="Chapter",
                    body="<p>Hello world.</p>",
                )
            ],
        ),
    )

    result = validate_upload_file(
        path,
        original_filename="alice-private.epub",
        declared_content_type="application/octet-stream",
    )

    assert result.ok
    assert result.document is not None
    assert result.document.format == "epub"
    assert result.document.media_type == "application/epub+zip"
    assert result.document.title == "Shared Book Title"


def test_validates_mobi_and_extracts_document_title(tmp_path):
    path = _write_mobi(tmp_path / "private-name.mobi", title="Shared MOBI Title")

    result = validate_upload_file(path, original_filename="private-name.mobi")

    assert result.ok
    assert result.document is not None
    assert result.document.format == "mobi"
    assert result.document.media_type == "application/x-mobipocket-ebook"
    assert result.document.title == "Shared MOBI Title"


def test_validates_drm_free_azw_container(tmp_path):
    path = _write_mobi(tmp_path / "private-name.azw", title="Shared AZW Title")

    result = validate_upload_file(path, original_filename="private-name.azw")

    assert result.ok
    assert result.document is not None
    assert result.document.format == "azw"
    assert result.document.media_type == "application/vnd.amazon.ebook"
    assert result.document.title == "Shared AZW Title"


def test_validates_kf8_azw3_container(tmp_path):
    path = _write_mobi(
        tmp_path / "private-name.azw3",
        title="Shared AZW3 Title",
        mobi_version=8,
    )

    result = validate_upload_file(path, original_filename="private-name.azw3")

    assert result.ok
    assert result.document is not None
    assert result.document.format == "azw3"
    assert result.document.media_type == "application/vnd.amazon.ebook"
    assert result.document.title == "Shared AZW3 Title"


def test_rejects_legacy_mobi_container_renamed_to_azw3(tmp_path):
    path = _write_mobi(tmp_path / "legacy.azw3", mobi_version=6)

    result = validate_upload_file(path, original_filename="legacy.azw3")

    assert result.error_code == "content_upload.invalid_azw3"
    assert result.document is None


def test_validates_pdf_and_extracts_document_title(tmp_path):
    path = _write_pdf(tmp_path / "private-name.pdf", title="English Grammar")

    result = validate_upload_file(path, original_filename="private-name.pdf")

    assert result.ok
    assert result.document is not None
    assert result.document.format == "pdf"
    assert result.document.media_type == "application/pdf"
    assert result.document.title == "English Grammar"
    assert result.document.page_count == 1


def test_uses_sanitized_filename_stem_when_document_title_is_missing(tmp_path):
    path = _write_pdf(tmp_path / "fallback.pdf", title="")

    result = validate_upload_file(path, original_filename="My Private Copy.pdf")

    assert result.ok
    assert result.document is not None
    assert result.document.title == "My Private Copy"


def test_rejects_extension_magic_mismatch(tmp_path):
    path = tmp_path / "not-a-pdf.pdf"
    path.write_bytes(b"PK fake zip")

    result = validate_upload_file(path, original_filename="not-a-pdf.pdf")

    assert result.error_code == "content_upload.format_mismatch"
    assert result.document is None


def test_rejects_drm_protected_mobi(tmp_path):
    path = _write_mobi(tmp_path / "protected.mobi", encryption_type=2)

    result = validate_upload_file(path, original_filename="protected.mobi")

    assert result.error_code == "content_upload.protected_file"
    assert result.document is None


def test_rejects_mobi_with_unsafe_record_offsets(tmp_path):
    path = _write_mobi(tmp_path / "broken.mobi")
    payload = bytearray(path.read_bytes())
    payload[78:82] = (1).to_bytes(4, "big")
    path.write_bytes(payload)

    result = validate_upload_file(path, original_filename="broken.mobi")

    assert result.error_code == "content_upload.invalid_mobi"
    assert result.document is None


def test_rejects_password_protected_pdf(tmp_path):
    path = _write_pdf(tmp_path / "protected.pdf", password="secret")

    result = validate_upload_file(path, original_filename="protected.pdf")

    assert result.error_code == "content_upload.protected_file"
    assert result.document is None


def test_rejects_epub_rights_document_as_protected(tmp_path):
    path = write_epub_fixture(
        tmp_path / "protected.epub",
        EpubFixtureSpec(
            documents=[
                EpubDocument(
                    item_id="chapter",
                    href="chapter.xhtml",
                    title="Chapter",
                    body="<p>Hello.</p>",
                )
            ]
        ),
    )
    with ZipFile(path, "a", compression=ZIP_DEFLATED) as archive:
        archive.writestr("META-INF/rights.xml", "<rights />")

    result = validate_upload_file(path, original_filename="protected.epub")

    assert result.error_code == "content_upload.protected_file"


def test_rejects_epub_with_no_usable_linear_spine(tmp_path):
    path = write_epub_fixture(
        tmp_path / "empty.epub",
        EpubFixtureSpec(
            documents=[
                EpubDocument(
                    item_id="chapter",
                    href="chapter.xhtml",
                    title="Chapter",
                    body="<p>Hello.</p>",
                )
            ],
            non_linear_spine_ids={"chapter"},
        ),
    )

    result = validate_upload_file(path, original_filename="empty.epub")

    assert result.error_code == "content_upload.invalid_epub"


def test_generated_metadata_opf_round_trips_title_and_stable_identifier(tmp_path):
    path = tmp_path / "metadata.opf"
    path.write_bytes(build_metadata_opf(title='A <Book> & "Title"', sha256="a" * 64))

    metadata = parse_calibre_metadata_opf(path)

    assert metadata["title"] == 'A <Book> & "Title"'
    assert metadata["uuid"] == f"upload-sha256-{'a' * 64}"
