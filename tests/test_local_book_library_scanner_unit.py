from pathlib import Path

from app.services.content.reading.local_book_library import scan_local_book_library


def write_calibre_opf(
    path: Path, title="The Design of Everyday Things", author="Don Norman"
):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        f"""<?xml version='1.0' encoding='utf-8'?>
<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="uuid_id" version="2.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
    <dc:identifier opf:scheme="calibre" id="calibre_id">84</dc:identifier>
    <dc:identifier opf:scheme="uuid" id="uuid_id">3884cc46-e32d-4038-ac9e-ce8aa0b90c88</dc:identifier>
    <dc:title>{title}</dc:title>
    <dc:creator opf:file-as="Norman, Don" opf:role="aut">{author}</dc:creator>
    <dc:language>eng</dc:language>
  </metadata>
</package>
""",
        encoding="utf-8",
    )


def test_scan_calibre_mobi_only_book(tmp_path):
    book_dir = tmp_path / "mobi" / "Don Norman" / "The Design of Everyday Things_ Revis (84)"
    write_calibre_opf(book_dir / "metadata.opf")
    (book_dir / "The Design of Everyday Things_ - Don Norman.mobi").write_bytes(b"mobi")
    (book_dir / "cover.jpg").write_bytes(b"cover")

    records = scan_local_book_library(tmp_path)

    assert len(records) == 1
    record = records[0]
    assert record.title == "The Design of Everyday Things"
    assert record.author == "Don Norman"
    assert record.primary_format == "mobi"
    assert record.status == "needs_conversion"
    assert record.cover_path == book_dir / "cover.jpg"


def test_scan_prefers_epub_over_mobi(tmp_path):
    book_dir = tmp_path / "Calibre" / "Example (1)"
    write_calibre_opf(book_dir / "metadata.opf", title="Example", author="Writer")
    (book_dir / "Example.mobi").write_bytes(b"mobi")
    (book_dir / "Example.epub").write_bytes(b"epub")

    [record] = scan_local_book_library(tmp_path)

    assert record.primary_format == "epub"
    assert record.status == "ready"


def test_scan_ignores_calibre_trash(tmp_path):
    trash_dir = tmp_path / ".caltrash" / "Old Book (9)"
    write_calibre_opf(trash_dir / "metadata.opf")
    (trash_dir / "Old Book.mobi").write_bytes(b"mobi")

    assert scan_local_book_library(tmp_path) == []
