from zipfile import ZipFile

import pytest

from app.services.content_providers.comic.archive_reader import ComicArchiveError
from app.services.content_providers.comic.epub_comic_adapter import (
    build_epub_comic_manifest,
    read_epub_comic_page_bytes,
)


def _write_epub(
    path,
    *,
    body_items: dict[str, str],
    images: dict[str, bytes],
    layout: str = "pre-paginated",
    title: str = "Tokyo Ghost",
):
    manifest_items = []
    spine_items = []
    for index, (name, _body) in enumerate(body_items.items(), start=1):
        item_id = f"page{index}"
        manifest_items.append(
            f'<item id="{item_id}" href="text/{name}" media-type="application/xhtml+xml" />'
        )
        spine_items.append(f'<itemref idref="{item_id}" />')
    for index, image_path in enumerate(images, start=1):
        suffix = image_path.rsplit(".", 1)[-1].lower()
        media_type = "image/png" if suffix == "png" else "image/jpeg"
        manifest_items.append(
            f'<item id="img{index}" href="{image_path}" media-type="{media_type}" />'
        )

    with ZipFile(path, "w") as zf:
        zf.writestr(
            "META-INF/container.xml",
            """
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="EPUB/package.opf" media-type="application/oebps-package+xml" /></rootfiles>
</container>
""".strip(),
        )
        zf.writestr(
            "EPUB/package.opf",
            f"""
<package version="3.0" xmlns="http://www.idpf.org/2007/opf">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>{title}</dc:title>
    <meta property="rendition:layout">{layout}</meta>
  </metadata>
  <manifest>{''.join(manifest_items)}</manifest>
  <spine>{''.join(spine_items)}</spine>
</package>
""".strip(),
        )
        for name, body in body_items.items():
            zf.writestr(f"EPUB/text/{name}", body)
        for image_path, data in images.items():
            zf.writestr(f"EPUB/{image_path}", data)


def test_build_epub_comic_manifest_uses_spine_image_order(tmp_path):
    epub = tmp_path / "comic.epub"
    _write_epub(
        epub,
        body_items={
            "page1.xhtml": '<html xmlns="http://www.w3.org/1999/xhtml"><body><img src="../images/002.png" /></body></html>',
            "page2.xhtml": '<html xmlns="http://www.w3.org/1999/xhtml"><body><img src="../images/001.png" /></body></html>',
        },
        images={"images/001.png": b"one", "images/002.png": b"two"},
    )

    manifest = build_epub_comic_manifest(
        archive_path=epub,
        filename="comic.epub",
        item_id="epub-id",
    )

    assert manifest.format == "epub"
    assert manifest.title == "Tokyo Ghost"
    assert manifest.page_count == 2
    assert [page.entry_name for page in manifest.pages] == ["EPUB/images/002.png", "EPUB/images/001.png"]
    assert [page.asset_path for page in manifest.pages] == ["pages/0", "pages/1"]


def test_build_epub_comic_manifest_prettifies_compact_metadata_title(tmp_path):
    epub = tmp_path / "Tokyo_Ghost_(Color)01_The_Atomic_Garden.epub"
    _write_epub(
        epub,
        body_items={
            "page1.xhtml": '<html xmlns="http://www.w3.org/1999/xhtml"><body><img src="../images/001.png" /></body></html>',
        },
        images={"images/001.png": b"one"},
        title="TokyoGhost - 01TheAtomicGarden",
    )

    manifest = build_epub_comic_manifest(
        archive_path=epub,
        filename=epub.name,
        item_id="epub-id",
    )

    assert manifest.title == "Tokyo Ghost - 01 The Atomic Garden"
    assert manifest.metadata.title == "Tokyo Ghost - 01 The Atomic Garden"


def test_read_epub_comic_page_bytes_reads_stored_page_entry(tmp_path):
    epub = tmp_path / "comic.epub"
    _write_epub(
        epub,
        body_items={
            "page1.xhtml": '<html xmlns="http://www.w3.org/1999/xhtml"><body><img src="../images/001.png" /></body></html>',
            "page2.xhtml": '<html xmlns="http://www.w3.org/1999/xhtml"><body><img src="../images/002.png" /></body></html>',
        },
        images={"images/001.png": b"one", "images/002.png": b"two"},
    )
    manifest = build_epub_comic_manifest(
        archive_path=epub,
        filename="comic.epub",
        item_id="epub-id",
    )

    data, media_type = read_epub_comic_page_bytes(manifest, "pages/1")

    assert data == b"two"
    assert media_type == "image/png"


def test_build_epub_comic_manifest_rejects_prose_epub_without_image_pages(tmp_path):
    epub = tmp_path / "prose.epub"
    _write_epub(
        epub,
        body_items={
            "chapter1.xhtml": "<html><body><p>This is a prose chapter.</p></body></html>",
        },
        images={},
        layout="reflowable",
    )

    with pytest.raises(ComicArchiveError) as exc_info:
        build_epub_comic_manifest(
            archive_path=epub,
            filename="prose.epub",
            item_id="prose-id",
        )

    assert exc_info.value.diagnostic_code == "epub_no_image_pages"
