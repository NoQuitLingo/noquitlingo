from app.services.core.source_id import parse_epub_source_id, parse_source_id


def test_parse_source_id_valid():
    parsed = parse_source_id("epub:book.epub:3")

    assert parsed is not None
    assert parsed.source_type == "epub"
    assert parsed.item_id == "book.epub"
    assert parsed.unit_index == 3


def test_parse_source_id_ignores_extra_parts_after_index():
    parsed = parse_source_id("epub:book.epub:3:extra")

    assert parsed is not None
    assert parsed.source_type == "epub"
    assert parsed.item_id == "book.epub"
    assert parsed.unit_index == 3


def test_parse_source_id_invalid_cases_return_none():
    invalid_values = [
        "",
        "epub:book.epub",
        ":book.epub:1",
        "epub::1",
        "epub:book.epub:not-a-number",
    ]

    for value in invalid_values:
        assert parse_source_id(value) is None


def test_parse_epub_source_id_only_accepts_epub_and_valid_shape():
    assert parse_epub_source_id("epub:book.epub:10") == ("book.epub", 10)
    assert parse_epub_source_id("podcast:feed-1:2") is None
    assert parse_epub_source_id("epub:book.epub") is None
