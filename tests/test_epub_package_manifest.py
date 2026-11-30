from __future__ import annotations

from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile, ZipInfo

import pytest

from app.services.content_providers.epub import package_reader as package_reader_module
from app.services.content_providers.epub.package_reader import (
    EpubArchivePreflightError,
    read_epub_package,
)
from tests.helpers.epub_fixtures import (
    EpubDocument,
    EpubFixtureSpec,
    write_epub_fixture,
)


@pytest.mark.parametrize(
    ("version", "creators"),
    [
        (
            "2.0",
            '<dc:creator opf:role="edt">Editor</dc:creator>'
            '<dc:creator opf:role="aut">Book Author</dc:creator>',
        ),
        (
            "3.0",
            '<dc:creator id="translator">Translator</dc:creator>'
            '<dc:creator id="writer">Book Author</dc:creator>'
            '<meta refines="#translator" property="role">trl</meta>'
            '<meta refines="#writer" property="role">aut</meta>',
        ),
    ],
)
def test_package_reader_uses_container_rootfile_and_author_roles(
    tmp_path, version, creators
):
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
        zf.writestr(
            "OPS/Text/chapter.xhtml", "<html><body><p>Chapter text.</p></body></html>"
        )
        zf.writestr(
            "OPS/book.opf",
            f"""<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" xmlns:opf="http://www.idpf.org/2007/opf" version="{version}" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">custom-rootfile</dc:identifier>
    <dc:title>Custom Rootfile</dc:title>
    {creators}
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
    assert package.author == "Book Author"
    assert [item.normalized_path for item in package.spine] == [
        "OPS/Text/chapter.xhtml"
    ]


def test_package_reader_extracts_manifest_and_spine_order(tmp_path):
    epub_path = write_epub_fixture(
        tmp_path / "manifest-spine.epub",
        EpubFixtureSpec(
            documents=[
                EpubDocument("intro", "Text/intro.xhtml", "Intro", "<h1>Intro</h1>"),
                EpubDocument(
                    "chapter", "Text/chapter.xhtml", "Chapter", "<h1>Chapter</h1>"
                ),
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
                EpubDocument(
                    "chap_a",
                    "Text/a.xhtml",
                    "A",
                    "<h1>A</h1><p>First chapter text.</p>",
                ),
                EpubDocument(
                    "chap_b",
                    "Text/b.xhtml",
                    "B",
                    "<h1>B</h1><p>Second chapter text.</p>",
                ),
            ],
            spine_ids=["chap_b", "chap_a"],
        ),
    )

    package = read_epub_package(epub_path)

    assert [item.item_id for item in package.spine] == ["chap_b", "chap_a"]
    assert [item.href for item in package.spine] == ["Text/b.xhtml", "Text/a.xhtml"]
    assert [item.normalized_path for item in package.spine] == [
        "OEBPS/Text/b.xhtml",
        "OEBPS/Text/a.xhtml",
    ]


def test_package_reader_decodes_manifest_href_before_normalizing_and_rejects_encoded_traversal(
    tmp_path,
):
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


def test_package_reader_parses_epub3_nav_toc(tmp_path):
    epub_path = tmp_path / "epub3-nav.epub"

    with ZipFile(epub_path, "w") as zf:
        _write_container(zf, "OEBPS/content.opf")
        zf.writestr("OEBPS/Text/chapter1.xhtml", "<html><body>One</body></html>")
        zf.writestr("OEBPS/Text/chapter2.xhtml", "<html><body>Two</body></html>")
        zf.writestr(
            "OEBPS/Text/nav.xhtml",
            """<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
  <body>
    <nav epub:type="toc">
      <ol>
        <li id="toc-chapter-1">
          <a href="chapter1.xhtml#start">Chapter 1</a>
          <ol>
            <li id="toc-chapter-1-section"><a href="chapter1.xhtml#section">Section</a></li>
          </ol>
        </li>
        <li id="toc-chapter-2"><a href="chapter2.xhtml">Chapter 2</a></li>
      </ol>
    </nav>
  </body>
</html>
""",
        )
        zf.writestr(
            "OEBPS/content.opf",
            """<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Nav</dc:title></metadata>
  <manifest>
    <item id="nav" href="Text/nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="chapter1" href="Text/chapter1.xhtml" media-type="application/xhtml+xml"/>
    <item id="chapter2" href="Text/chapter2.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="chapter1"/><itemref idref="chapter2"/></spine>
</package>
""",
        )

    package = read_epub_package(epub_path)

    assert [(item.id, item.title, item.href) for item in package.toc] == [
        ("toc-chapter-1", "Chapter 1", "OEBPS/Text/chapter1.xhtml#start"),
        ("toc-chapter-2", "Chapter 2", "OEBPS/Text/chapter2.xhtml"),
    ]
    assert [(item.id, item.title, item.href) for item in package.toc[0].children] == [
        ("toc-chapter-1-section", "Section", "OEBPS/Text/chapter1.xhtml#section")
    ]


def test_package_reader_parses_epub2_ncx_toc(tmp_path):
    epub_path = tmp_path / "epub2-ncx.epub"

    with ZipFile(epub_path, "w") as zf:
        _write_container(zf, "OEBPS/content.opf")
        zf.writestr("OEBPS/Text/chapter1.xhtml", "<html><body>One</body></html>")
        zf.writestr("OEBPS/Text/chapter2.xhtml", "<html><body>Two</body></html>")
        zf.writestr(
            "OEBPS/toc.ncx",
            """<?xml version="1.0" encoding="utf-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <navMap>
    <navPoint id="np1" playOrder="1">
      <navLabel><text>Chapter 1</text></navLabel>
      <content src="Text/chapter1.xhtml#start"/>
      <navPoint id="np1-1" playOrder="2">
        <navLabel><text>Section</text></navLabel>
        <content src="Text/chapter1.xhtml#section"/>
      </navPoint>
    </navPoint>
    <navPoint id="np2" playOrder="3">
      <navLabel><text>Chapter 2</text></navLabel>
      <content src="Text/chapter2.xhtml"/>
    </navPoint>
  </navMap>
</ncx>
""",
        )
        zf.writestr(
            "OEBPS/content.opf",
            """<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>NCX</dc:title></metadata>
  <manifest>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="chapter1" href="Text/chapter1.xhtml" media-type="application/xhtml+xml"/>
    <item id="chapter2" href="Text/chapter2.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine toc="ncx"><itemref idref="chapter1"/><itemref idref="chapter2"/></spine>
</package>
""",
        )

    package = read_epub_package(epub_path)

    assert [(item.id, item.title, item.href) for item in package.toc] == [
        ("np1", "Chapter 1", "OEBPS/Text/chapter1.xhtml#start"),
        ("np2", "Chapter 2", "OEBPS/Text/chapter2.xhtml"),
    ]
    assert [(item.id, item.title, item.href) for item in package.toc[0].children] == [
        ("np1-1", "Section", "OEBPS/Text/chapter1.xhtml#section")
    ]


def test_package_reader_falls_back_to_ncx_when_epub3_nav_resource_is_missing(tmp_path):
    epub_path = tmp_path / "missing-nav-with-ncx.epub"

    with ZipFile(epub_path, "w") as zf:
        _write_container(zf, "OEBPS/content.opf")
        zf.writestr("OEBPS/Text/chapter.xhtml", "<html><body>One</body></html>")
        zf.writestr(
            "OEBPS/toc.ncx",
            """<?xml version="1.0" encoding="utf-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <navMap>
    <navPoint id="np1" playOrder="1">
      <navLabel><text>Chapter</text></navLabel>
      <content src="Text/chapter.xhtml"/>
    </navPoint>
  </navMap>
</ncx>
""",
        )
        zf.writestr(
            "OEBPS/content.opf",
            """<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Missing Nav</dc:title></metadata>
  <manifest>
    <item id="nav" href="nav." media-type="application/xhtml+xml" properties="nav"/>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="chapter" href="Text/chapter.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine toc="ncx"><itemref idref="chapter"/></spine>
</package>
""",
        )

    package = read_epub_package(epub_path)

    assert [(item.id, item.title, item.href) for item in package.toc] == [
        ("np1", "Chapter", "OEBPS/Text/chapter.xhtml")
    ]


def _archive_entry(
    name: str,
    *,
    file_size: int = 0,
    compress_size: int | None = None,
    flag_bits: int = 0,
) -> ZipInfo:
    entry = ZipInfo(name)
    entry.file_size = file_size
    entry.compress_size = file_size if compress_size is None else compress_size
    entry.flag_bits = flag_bits
    return entry


@pytest.mark.parametrize(
    "unsafe_name",
    ["../outside.txt", "/absolute.txt", "C:/drive.txt"],
)
def test_package_reader_preflight_rejects_unsafe_archive_paths(
    tmp_path, unsafe_name: str
):
    epub_path = tmp_path / "unsafe-path.epub"
    with ZipFile(epub_path, "w") as zf:
        _write_container(zf, "OEBPS/content.opf")
        zf.writestr(unsafe_name, "unsafe")

    with pytest.raises(EpubArchivePreflightError, match="unsafe entry path"):
        read_epub_package(epub_path)


def test_package_reader_preflight_rejects_backslash_entry_paths():
    assert package_reader_module._is_unsafe_archive_path("dir\\escape.txt")


def test_package_reader_preflight_rejects_encrypted_entries():
    encrypted = _archive_entry("OEBPS/Text/chapter.xhtml", flag_bits=1)

    with pytest.raises(EpubArchivePreflightError, match="encrypted entry"):
        package_reader_module._validate_archive_entries([encrypted])


@pytest.mark.parametrize(
    ("constant_name", "entries", "message"),
    [
        (
            "MAX_EPUB_ENTRY_COUNT",
            [_archive_entry("one"), _archive_entry("two")],
            "entry count",
        ),
        (
            "MAX_EPUB_EXPANDED_BYTES",
            [_archive_entry("data.bin", file_size=11, compress_size=11)],
            "expanded size",
        ),
        (
            "MAX_EPUB_COMPRESSION_RATIO",
            [_archive_entry("data.bin", file_size=11, compress_size=1)],
            "compression ratio",
        ),
        (
            "MAX_EPUB_ENTRY_BYTES",
            [_archive_entry("data.bin", file_size=11, compress_size=11)],
            "entry size",
        ),
        (
            "MAX_EPUB_XHTML_BYTES",
            [_archive_entry("Text/chapter.xhtml", file_size=11, compress_size=11)],
            "XHTML size",
        ),
    ],
)
def test_package_reader_preflight_enforces_fixed_archive_limits(
    monkeypatch,
    constant_name: str,
    entries: list[ZipInfo],
    message: str,
):
    limit = 1 if "COUNT" in constant_name else 10
    monkeypatch.setattr(package_reader_module, constant_name, limit)

    with pytest.raises(EpubArchivePreflightError, match=message):
        package_reader_module._validate_archive_entries(entries)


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
