from __future__ import annotations

from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile

import pytest

from app.services.content_providers.epub.package_reader import read_epub_package
from tests.helpers.epub_fixtures import EpubDocument, EpubFixtureSpec, write_epub_fixture


def test_package_reader_uses_container_rootfile(tmp_path):
    epub_path = tmp_path / "custom-rootfile.epub"

    with ZipFile(epub_path, "w") as zf:
        zf.writestr("mimetype", "application/epub+zip", compress_type=ZIP_STORED)
        zf.writestr(
            "META-INF/container.xml",
            """<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OPS/book.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>
""",
            compress_type=ZIP_DEFLATED,
        )
        zf.writestr("OPS/Text/chapter.xhtml", "<html><body><p>Chapter text.</p></body></html>")
        zf.writestr(
            "OPS/book.opf",
            """<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">custom-rootfile</dc:identifier>
    <dc:title>Custom Rootfile</dc:title>
  </metadata>
  <manifest>
    <item id="chapter" href="Text/chapter.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="chapter"/></spine>
</package>
""",
            compress_type=ZIP_DEFLATED,
        )

    package = read_epub_package(epub_path)

    assert package.opf_path == "OPS/book.opf"
    assert package.opf_dir == "OPS"
    assert [item.normalized_path for item in package.spine] == ["OPS/Text/chapter.xhtml"]


def test_package_reader_extracts_manifest_and_spine_order(tmp_path):
    epub_path = write_epub_fixture(
        tmp_path / "manifest-spine.epub",
        EpubFixtureSpec(
            documents=[
                EpubDocument("intro", "Text/intro.xhtml", "Intro", "<h1>Intro</h1>"),
                EpubDocument("chapter", "Text/chapter.xhtml", "Chapter", "<h1>Chapter</h1>"),
            ],
            spine_ids=["chapter", "intro"],
        ),
    )

    package = read_epub_package(epub_path)

    assert list(package.manifest) == ["intro", "chapter"]
    assert package.manifest["intro"].item_id == "intro"
    assert package.manifest["intro"].href == "Text/intro.xhtml"
    assert package.manifest["intro"].media_type == "application/xhtml+xml"
    assert [item.item_id for item in package.spine] == ["chapter", "intro"]


def test_package_reader_resolves_spine_documents_in_spine_order(tmp_path):
    epub_path = write_epub_fixture(
        tmp_path / "spine-order.epub",
        EpubFixtureSpec(
            documents=[
                EpubDocument("chap_a", "Text/a.xhtml", "A", "<h1>A</h1><p>First chapter text.</p>"),
                EpubDocument("chap_b", "Text/b.xhtml", "B", "<h1>B</h1><p>Second chapter text.</p>"),
            ],
            spine_ids=["chap_b", "chap_a"],
        ),
    )

    package = read_epub_package(epub_path)

    assert [item.item_id for item in package.spine] == ["chap_b", "chap_a"]
    assert [item.href for item in package.spine] == ["Text/b.xhtml", "Text/a.xhtml"]
    assert [item.normalized_path for item in package.spine] == ["OEBPS/Text/b.xhtml", "OEBPS/Text/a.xhtml"]


def test_package_reader_decodes_manifest_href_before_normalizing_and_rejects_encoded_traversal(tmp_path):
    epub_path = tmp_path / "encoded-href.epub"

    with ZipFile(epub_path, "w") as zf:
        _write_container(zf, "OEBPS/content.opf")
        zf.writestr("OEBPS/Text/Chapter 1.xhtml", "<html><body>One</body></html>")
        zf.writestr(
            "OEBPS/content.opf",
            """<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Encoded</dc:title></metadata>
  <manifest>
    <item id="chapter" href="Text/Chapter%201.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="chapter"/></spine>
</package>
""",
        )

    package = read_epub_package(epub_path)

    assert package.manifest["chapter"].normalized_path == "OEBPS/Text/Chapter 1.xhtml"

    unsafe_path = tmp_path / "encoded-traversal-href.epub"
    with ZipFile(unsafe_path, "w") as zf:
        _write_container(zf, "OEBPS/content.opf")
        zf.writestr(
            "OEBPS/content.opf",
            """<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0">
  <manifest>
    <item id="chapter" href="Text/%2e%2e/%2e%2e/secret.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="chapter"/></spine>
</package>
""",
        )

    with pytest.raises(ValueError, match="Unsafe EPUB path"):
        read_epub_package(unsafe_path)


def test_package_reader_rejects_unsafe_encoded_rootfile_path(tmp_path):
    epub_path = tmp_path / "encoded-rootfile-traversal.epub"

    with ZipFile(epub_path, "w") as zf:
        _write_container(zf, "OEBPS/%2e%2e/secret.opf")

    with pytest.raises(ValueError, match="Unsafe EPUB path"):
        read_epub_package(epub_path)


def test_package_reader_only_sets_cover_id_for_existing_image_resources(tmp_path):
    epub_path = tmp_path / "covers.epub"

    with ZipFile(epub_path, "w") as zf:
        _write_container(zf, "OEBPS/content.opf")
        zf.writestr(
            "OEBPS/content.opf",
            """<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <meta name="cover" content="missing_cover"/>
  </metadata>
  <manifest>
    <item id="not_cover" href="Text/chapter.xhtml" media-type="application/xhtml+xml" properties="cover-image"/>
    <item id="cover" href="Images/cover.jpg" media-type="image/jpeg" properties="cover-image"/>
  </manifest>
</package>
""",
        )

    package = read_epub_package(epub_path)

    assert package.cover_resource_id == "cover"

    stale_path = tmp_path / "stale-cover.epub"
    with ZipFile(stale_path, "w") as zf:
        _write_container(zf, "OEBPS/content.opf")
        zf.writestr(
            "OEBPS/content.opf",
            """<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <meta name="cover" content="missing_cover"/>
  </metadata>
  <manifest>
    <item id="not_cover" href="Text/chapter.xhtml" media-type="application/xhtml+xml" properties="cover-image"/>
  </manifest>
</package>
""",
        )

    stale_package = read_epub_package(stale_path)

    assert stale_package.cover_resource_id is None

    mixed_case_path = tmp_path / "mixed-case-cover-media-type.epub"
    with ZipFile(mixed_case_path, "w") as zf:
        _write_container(zf, "OEBPS/content.opf")
        zf.writestr(
            "OEBPS/content.opf",
            """<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
  <manifest>
    <item id="cover" href="Images/cover.jpg" media-type="Image/JPEG" properties="cover-image"/>
  </manifest>
</package>
""",
        )

    mixed_case_package = read_epub_package(mixed_case_path)

    assert mixed_case_package.cover_resource_id == "cover"

    precedence_path = tmp_path / "cover-precedence.epub"
    with ZipFile(precedence_path, "w") as zf:
        _write_container(zf, "OEBPS/content.opf")
        zf.writestr(
            "OEBPS/content.opf",
            """<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <meta name="cover" content="epub2_cover"/>
  </metadata>
  <manifest>
    <item id="epub2_cover" href="Images/old.jpg" media-type="image/jpeg"/>
    <item id="epub3_cover" href="Images/new.jpg" media-type="image/jpeg" properties="cover-image"/>
  </manifest>
</package>
""",
        )

    precedence_package = read_epub_package(precedence_path)

    assert precedence_package.cover_resource_id == "epub3_cover"


def test_package_reader_extracts_fixed_layout_metadata(tmp_path):
    epub_path = tmp_path / "fixed-layout.epub"

    with ZipFile(epub_path, "w") as zf:
        _write_container(zf, "OEBPS/content.opf")
        zf.writestr(
            "OEBPS/Text/page.xhtml",
            "<html><body><p>One. Two. Three.</p></body></html>",
        )
        zf.writestr(
            "OEBPS/content.opf",
            """<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>Fixed Layout</dc:title>
    <meta property="rendition:layout">pre-paginated</meta>
  </metadata>
  <manifest>
    <item id="page" href="Text/page.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="page"/></spine>
</package>
""",
        )

    package = read_epub_package(epub_path)

    assert package.layout == "pre-paginated"


def _write_container(zf: ZipFile, rootfile_path: str) -> None:
    zf.writestr("mimetype", "application/epub+zip", compress_type=ZIP_STORED)
    zf.writestr(
        "META-INF/container.xml",
        f"""<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="{rootfile_path}" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>
""",
        compress_type=ZIP_DEFLATED,
    )
