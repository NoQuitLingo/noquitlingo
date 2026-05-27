from app.services.content.reading.local_book_cache_names import (
    build_local_book_cache_basename,
    build_local_book_cache_filename,
    is_legacy_local_book_cache_filename,
    legacy_local_book_cache_filename,
)
from app.services.content.reading.local_book_library import LocalBookFormat, LocalBookRecord


def _record(title: str, record_id: str = "local-book-251b169974f9fe42"):
    return LocalBookRecord(
        id=record_id,
        root=None,
        folder=None,
        title=title,
        author=None,
        language=None,
        formats=(LocalBookFormat("mobi", None, 10),),
        primary_format="mobi",
        primary_path=None,
        cover_path=None,
        metadata_path=None,
        status="needs_conversion",
    )


def test_build_cache_filename_uses_readable_title_and_short_id():
    record = _record("The Design of Everyday Things: Revised and Expanded Edition")

    assert build_local_book_cache_basename(record) == (
        "the-design-of-everyday-things-revised-and-expanded-edition-251b1699"
    )
    assert build_local_book_cache_filename(record) == (
        "local-cache/"
        "the-design-of-everyday-things-revised-and-expanded-edition-251b1699.epub"
    )


def test_build_cache_filename_preserves_chinese_titles():
    record = _record("安徒生童话 - 安徒生", "local-book-8b9e40eda6344d0d")

    assert build_local_book_cache_basename(record) == "安徒生童话-安徒生-8b9e40ed"
    assert build_local_book_cache_filename(record) == (
        "local-cache/安徒生童话-安徒生-8b9e40ed.epub"
    )


def test_build_cache_filename_removes_windows_forbidden_characters():
    record = _record('A:Book/With\\Unsafe|Name?*<>"', "local-book-1111222233334444")

    assert build_local_book_cache_basename(record) == "a-book-with-unsafe-name-11112222"


def test_build_cache_filename_falls_back_for_short_numeric_slug():
    record = _record("01", "local-book-6ba72511e6c5fa73")

    assert build_local_book_cache_basename(record) == "local-book-6ba72511"


def test_legacy_cache_filename_detection():
    assert legacy_local_book_cache_filename(_record("Book")) == (
        "local-cache/local-book-251b169974f9fe42.epub"
    )
    assert is_legacy_local_book_cache_filename(
        "local-cache/local-book-251b169974f9fe42.epub"
    )
    assert not is_legacy_local_book_cache_filename(
        "local-cache/book-251b1699.epub"
    )
