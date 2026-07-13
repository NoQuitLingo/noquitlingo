from __future__ import annotations

from pathlib import PurePosixPath
from xml.etree import ElementTree
from zipfile import ZipFile

from app.services.content_providers.epub.package_reader import read_epub_package

from tests.helpers.epub_fixtures import (
    EpubDocument,
    EpubFixtureSpec,
    EpubResource,
    write_epub_fixture,
)


def test_epub_fixture_escapes_opf_and_normalizes_paths(tmp_path):
    epub_path = write_epub_fixture(
        tmp_path / "fixture.epub",
        EpubFixtureSpec(
            title="Fixture & <Book>",
            documents=[
                EpubDocument(
                    item_id="chapter&1",
                    href="Text\\chapter&1.xhtml",
                    title="Chapter & <One>",
                    body="<p>Body stays raw XHTML.</p>",
                ),
            ],
            resources=[
                EpubResource(
                    item_id="nav&1",
                    href="nav\\toc.xhtml",
                    data=b"""<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
  <head><title>Table of Contents</title></head>
  <body>
    <nav epub:type="toc" id="toc">
      <ol>
        <li><a href="../Text/chapter&amp;1.xhtml">Chapter 1</a></li>
      </ol>
    </nav>
  </body>
</html>
""",
                    media_type='application/xhtml+xml; profile="nav&toc"',
                ),
                EpubResource(
                    item_id="cover&1",
                    href="Images\\cover&1.jpg",
                    data=b"jpg",
                    media_type="image/jpeg",
                ),
            ],
            spine_ids=["chapter&1"],
            nav_id="nav&1",
            cover_id="cover&1",
        ),
    )

    with ZipFile(epub_path) as zf:
        names = set(zf.namelist())
        opf = zf.read(PurePosixPath("OEBPS/content.opf").as_posix()).decode("utf-8")

    assert "OEBPS/Text/chapter&1.xhtml" in names
    assert "OEBPS/nav/toc.xhtml" in names
    assert "OEBPS/Images/cover&1.jpg" in names
    assert "\\" not in "".join(names)

    assert "Fixture &amp; &lt;Book&gt;" in opf
    assert 'href="Text/chapter&amp;1.xhtml"' in opf
    assert 'id="chapter&amp;1"' in opf
    assert 'idref="chapter&amp;1"' in opf
    assert 'content="cover&amp;1"' in opf
    assert 'properties="nav"' in opf
    assert "profile=&quot;nav&amp;toc&quot;" in opf

    root = ElementTree.fromstring(opf)
    ns = {
        "opf": "http://www.idpf.org/2007/opf",
        "dc": "http://purl.org/dc/elements/1.1/",
    }
    identifier = root.find("opf:metadata/dc:identifier[@id='bookid']", ns)
    assert identifier is not None
    assert identifier.text == "Fixture & <Book>"

    package = read_epub_package(epub_path)
    assert package.title == "Fixture & <Book>"
    assert [item.item_id for item in package.spine] == ["chapter&1"]
    assert package.cover_resource_id == "cover&1"
