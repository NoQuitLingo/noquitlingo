from __future__ import annotations

import pytest

import app.services.content_providers.epub.types as epub_types
from app.services.content_providers.epub.types import EpubPackage, normalize_package_path


def test_epub_toc_item_defaults_to_empty_children():
    item = epub_types.EpubTocItem(id="chapter-1", title="Chapter 1", href="Text/chapter.xhtml")

    assert item.id == "chapter-1"
    assert item.title == "Chapter 1"
    assert item.href == "Text/chapter.xhtml"
    assert item.children == ()


def test_epub_package_defaults_to_empty_toc():
    package = EpubPackage(
        epub_path="book.epub",
        opf_path="OEBPS/content.opf",
        opf_dir="OEBPS",
        title="Book",
        layout=None,
        manifest={},
        resources_by_path={},
        spine=[],
    )

    assert package.toc == []


def test_normalize_package_path_allows_parent_traversal_within_root():
    assert normalize_package_path("OEBPS/Text", "../Images/a.jpg") == "OEBPS/Images/a.jpg"


def test_normalize_package_path_collapses_same_directory_segments():
    assert normalize_package_path("OEBPS", "Text/../Images/a.jpg") == "OEBPS/Images/a.jpg"


def test_normalize_package_path_rejects_paths_escaping_root():
    with pytest.raises(ValueError, match="Unsafe EPUB path"):
        normalize_package_path("OEBPS", "../../secret.txt")


def test_normalize_package_path_rejects_absolute_paths():
    with pytest.raises(ValueError, match="Unsafe EPUB path"):
        normalize_package_path("OEBPS", "/Images/a.jpg")


def test_normalize_package_path_rejects_windows_parent_traversal():
    with pytest.raises(ValueError, match="Unsafe EPUB path"):
        normalize_package_path("OEBPS", "..\\secret.txt")


def test_normalize_package_path_rejects_windows_separators():
    with pytest.raises(ValueError, match="Unsafe EPUB path"):
        normalize_package_path("OEBPS", "Text\\chapter.xhtml")
