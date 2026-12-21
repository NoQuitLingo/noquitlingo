import pytest

from app.services.learning.wordbook_parser import (
    WordbookParseError,
    canonicalize_wordbook_entry,
    parse_wordbook_upload,
)
from app.services.learning.wordbook_settings_service import active_entries_etag


def test_parse_txt_preserves_phrases_and_reports_duplicates_and_skips():
    parsed = parse_wordbook_upload(
        "Travel.txt",
        "Apple\napple\ntake  care of\ndon’t\n1\nA\n".encode(),
        learning_language="en",
    )
    assert [(entry.kind, entry.comparison_value) for entry in parsed.entries] == [
        ("word", "apple"),
        ("phrase", "take care of"),
        ("word", "don't"),
    ]
    assert parsed.duplicate_count == 1
    assert parsed.skipped_count == 2


def test_parse_csv_uses_recognized_column_or_first_column():
    with_header = parse_wordbook_upload(
        "terms.csv",
        "Definition,TERM\nfruit,Apple\nverb,take care of".encode(),
        learning_language="en",
    )
    assert [entry.comparison_value for entry in with_header.entries] == [
        "apple",
        "take care of",
    ]
    first_column = parse_wordbook_upload(
        "terms.csv", "Apple,fruit\nPear,fruit".encode(), learning_language="en"
    )
    assert [entry.comparison_value for entry in first_column.entries] == [
        "apple",
        "pear",
    ]


def test_parse_utf16_and_canonicalization_contract():
    parsed = parse_wordbook_upload(
        "terms.txt", "CAFÉ\nrock’n’roll".encode("utf-16"), learning_language="en"
    )
    assert [entry.comparison_value for entry in parsed.entries] == [
        "café",
        "rock'n'roll",
    ]
    assert canonicalize_wordbook_entry("  Take\tCARE  of  ") == "take care of"


def test_parse_rejects_unsupported_and_empty_files():
    with pytest.raises(WordbookParseError, match="Unsupported"):
        parse_wordbook_upload("words.json", b"{}", learning_language="en")
    with pytest.raises(WordbookParseError, match="no usable"):
        parse_wordbook_upload("words.txt", b"1\nA\n", learning_language="en")


def test_active_entry_etag_is_order_sensitive_to_canonical_snapshot():
    first = active_entries_etag(["apple"], ["take care of"], "en")
    assert first != active_entries_etag(["apple"], ["take care of"], "es")
    assert first.startswith('W/"wordbooks-')
    assert first == active_entries_etag(["apple"], ["take care of"], "en")
    assert first != active_entries_etag(["pear"], ["take care of"], "en")
