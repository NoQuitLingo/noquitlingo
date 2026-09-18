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
    book_dir = (
        tmp_path / "mobi" / "Don Norman" / "The Design of Everyday Things_ Revis (84)"
    )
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


def test_scan_records_library_folder_metadata(tmp_path):
    root = tmp_path / "library" / "自建"
    book_path = root / "英语" / "神奇树屋" / "book.epub"
    book_path.parent.mkdir(parents=True)
    book_path.write_bytes(b"epub")

    [record] = scan_local_book_library(
        root,
        library_root_kind="folder",
        library_folder_prefix="自建",
    )

    assert record.library_root_kind == "folder"
    assert record.library_folder_key == "自建/英语/神奇树屋"
    assert record.library_rel_path == "自建/英语/神奇树屋/book.epub"
    assert record.original_parent_dirs == ("自建", "英语", "神奇树屋")


def test_scan_identifies_only_canonical_managed_upload_paths(tmp_path):
    digest = "ab" + "c" * 62
    managed_dir = tmp_path / "managed-uploads" / digest[:2] / digest
    managed_dir.mkdir(parents=True)
    (managed_dir / "content.epub").write_bytes(b"epub")

    [record] = scan_local_book_library(tmp_path)

    assert record.ingest_origin == "user_upload"
    assert record.upload_asset_sha256 == digest

    user_root = tmp_path / "user-folder"
    copied_dir = user_root / "managed-uploads" / digest[:2] / digest
    copied_dir.mkdir(parents=True)
    (copied_dir / "content.epub").write_bytes(b"epub")
    [copied] = scan_local_book_library(
        user_root,
        library_root_kind="folder",
        library_folder_prefix="User",
    )
    assert copied.ingest_origin is None
    assert copied.upload_asset_sha256 is None


def test_scan_user_folder_prefix_avoids_path_id_collision(tmp_path):
    canonical_root = tmp_path / "library" / "books"
    user_root = tmp_path / "library" / "自建"
    canonical_book = canonical_root / "book.epub"
    user_book = user_root / "book.epub"
    canonical_book.parent.mkdir(parents=True)
    user_book.parent.mkdir(parents=True)
    canonical_book.write_bytes(b"canonical")
    user_book.write_bytes(b"user")

    [canonical_record] = scan_local_book_library(canonical_root)
    [user_record] = scan_local_book_library(
        user_root,
        library_root_kind="folder",
        library_folder_prefix="自建",
    )

    assert canonical_record.id != user_record.id


def test_scan_user_folder_prefix_avoids_calibre_uuid_id_collision(tmp_path):
    first_root = tmp_path / "library" / "FolderA"
    second_root = tmp_path / "library" / "FolderB"
    first_dir = first_root / "Book (1)"
    second_dir = second_root / "Book (1)"
    write_calibre_opf(first_dir / "metadata.opf")
    write_calibre_opf(second_dir / "metadata.opf")
    (first_dir / "Book.epub").write_bytes(b"first")
    (second_dir / "Book.epub").write_bytes(b"second")

    [first_record] = scan_local_book_library(
        first_root,
        library_root_kind="folder",
        library_folder_prefix="FolderA",
    )
    [second_record] = scan_local_book_library(
        second_root,
        library_root_kind="folder",
        library_folder_prefix="FolderB",
    )

    assert first_record.id != second_record.id
