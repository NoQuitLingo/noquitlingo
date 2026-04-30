from __future__ import annotations

import pytest

from app.services.content_providers.epub.types import normalize_package_path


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
