from __future__ import annotations

from zipfile import ZipFile

import pytest

from app.services.content_providers.epub.asset_service import (
    get_resource_media_type,
    read_resource_bytes,
    resolve_document_href,
)
from app.services.content_providers.epub.types import EpubManifestResource, EpubPackage


def test_resolve_document_href_resolves_against_document_base_path():
    assert resolve_document_href("Text/chapters", "../Images/panel.jpg") == "Text/Images/panel.jpg"


def test_resolve_document_href_allows_root_document_base_path():
    assert resolve_document_href("", "Images/a.jpg") == "Images/a.jpg"


def test_resolve_document_href_strips_query_and_fragment():
    assert resolve_document_href("Text", "../Images/panel.jpg?size=large#page") == "Images/panel.jpg"


@pytest.mark.parametrize(
    "href",
    [
        "/Images/panel.jpg",
        "../../secret.txt",
        "http://example.com/a.jpg",
        "C:/Images/panel.jpg",
        "..%2Fsecret.txt",
        "%2e%2e/secret.txt",
        "Images\\panel.jpg",
    ],
)
def test_resolve_document_href_rejects_unsafe_paths(href):
    with pytest.raises(ValueError, match="Unsafe EPUB resource href"):
        resolve_document_href("Text", href)


def test_read_resource_bytes_reads_exact_zip_member(tmp_path):
    epub_path = tmp_path / "book.epub"
    with ZipFile(epub_path, "w") as zf:
        zf.writestr("Images/panel.jpg", b"image bytes")
        zf.writestr("Images/other.jpg", b"other bytes")

    assert read_resource_bytes(epub_path, "Images/panel.jpg") == b"image bytes"


def test_read_resource_bytes_raises_file_not_found_for_missing_member(tmp_path):
    epub_path = tmp_path / "book.epub"
    with ZipFile(epub_path, "w") as zf:
        zf.writestr("Images/panel.jpg", b"image bytes")

    with pytest.raises(FileNotFoundError):
        read_resource_bytes(epub_path, "Images/missing.jpg")


@pytest.mark.parametrize(
    "resource_path",
    ["/Images/panel.jpg", "../secret.txt", "http://example.com/a.jpg", "C:/Images/panel.jpg", "Images\\panel.jpg"],
)
def test_read_resource_bytes_rejects_unsafe_resource_paths(tmp_path, resource_path):
    epub_path = tmp_path / "book.epub"
    with ZipFile(epub_path, "w") as zf:
        zf.writestr("Images/panel.jpg", b"image bytes")

    with pytest.raises(ValueError, match="Unsafe EPUB resource path"):
        read_resource_bytes(epub_path, resource_path)


def test_get_resource_media_type_returns_manifest_media_type():
    resource = EpubManifestResource(
        item_id="panel",
        href="Images/panel.jpg",
        normalized_path="OEBPS/Images/panel.jpg",
        media_type="image/jpeg",
    )
    package = EpubPackage(
        epub_path="book.epub",
        opf_path="OEBPS/content.opf",
        opf_dir="OEBPS",
        title=None,
        layout=None,
        manifest={"panel": resource},
        resources_by_path={"OEBPS/Images/panel.jpg": resource},
        spine=[],
    )

    assert get_resource_media_type(package, "OEBPS/Images/panel.jpg") == "image/jpeg"
    assert get_resource_media_type(package, "OEBPS/Images/missing.jpg") is None
    assert get_resource_media_type(None, "OEBPS/Images/panel.jpg") is None
