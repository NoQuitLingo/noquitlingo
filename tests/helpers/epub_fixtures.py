from __future__ import annotations

from dataclasses import dataclass, field
from html import escape
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile


@dataclass(frozen=True)
class EpubDocument:
    item_id: str
    href: str
    title: str
    body: str
    media_type: str = "application/xhtml+xml"
    head: str = ""


@dataclass(frozen=True)
class EpubResource:
    item_id: str
    href: str
    data: bytes
    media_type: str


@dataclass(frozen=True)
class EpubFixtureSpec:
    title: str = "Fixture Book"
    documents: list[EpubDocument] = field(default_factory=list)
    resources: list[EpubResource] = field(default_factory=list)
    spine_ids: list[str] = field(default_factory=list)
    non_linear_spine_ids: set[str] = field(default_factory=set)
    nav_id: str | None = None
    cover_id: str | None = None
    author: str | None = None


def write_epub_fixture(path: Path, spec: EpubFixtureSpec) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(path, "w") as zf:
        zf.writestr("mimetype", "application/epub+zip", compress_type=ZIP_STORED)
        zf.writestr(
            "META-INF/container.xml",
            """<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>
""",
            compress_type=ZIP_DEFLATED,
        )

        manifest_items = []
        for doc in spec.documents:
            href = _posix_href(doc.href)
            zf.writestr(
                f"OEBPS/{href}",
                _xhtml(doc.title, doc.body, head=doc.head),
                compress_type=ZIP_DEFLATED,
            )
            properties = _manifest_properties(doc.item_id, spec)
            manifest_items.append(
                f'<item id="{_xml(doc.item_id)}" href="{_xml(href)}" '
                f'media-type="{_xml(doc.media_type)}"{properties}/>'
            )
        for resource in spec.resources:
            href = _posix_href(resource.href)
            zf.writestr(f"OEBPS/{href}", resource.data, compress_type=ZIP_DEFLATED)
            properties = _manifest_properties(resource.item_id, spec)
            manifest_items.append(
                f'<item id="{_xml(resource.item_id)}" href="{_xml(href)}" '
                f'media-type="{_xml(resource.media_type)}"{properties}/>'
            )

        spine_ids = spec.spine_ids or [doc.item_id for doc in spec.documents]
        spine_items = [
            f'<itemref idref="{_xml(item_id)}"{_linear_attr(item_id, spec)}/>'
            for item_id in spine_ids
        ]
        cover_meta = (
            f'<meta name="cover" content="{_xml(spec.cover_id)}"/>'
            if spec.cover_id
            else ""
        )

        creator = f"<dc:creator>{_xml(spec.author)}</dc:creator>" if spec.author else ""

        zf.writestr(
            "OEBPS/content.opf",
            f"""<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">{_xml(spec.title)}</dc:identifier>
    <dc:title>{_xml(spec.title)}</dc:title>
    {creator}{cover_meta}
  </metadata>
  <manifest>{"".join(manifest_items)}</manifest>
  <spine>{"".join(spine_items)}</spine>
</package>
""",
            compress_type=ZIP_DEFLATED,
        )
    return path


def _xhtml(title: str, body: str, *, head: str = "") -> str:
    return f"""<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
  <head><title>{_xml(title)}</title>{head}</head>
  <body>{body}</body>
</html>
"""


def _manifest_properties(item_id: str, spec: EpubFixtureSpec) -> str:
    return ' properties="nav"' if spec.nav_id == item_id else ""


def _linear_attr(item_id: str, spec: EpubFixtureSpec) -> str:
    return ' linear="no"' if item_id in spec.non_linear_spine_ids else ""


def _posix_href(href: str) -> str:
    return href.replace("\\", "/")


def _xml(value: str) -> str:
    return escape(value, quote=True)
