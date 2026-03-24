import pytest

from app.services.learning.wordbook_settings_service import WordbookSettingsService


def test_parse_txt_words_normalizes_and_dedupes():
    service = WordbookSettingsService(max_words_per_book=30000, max_books_per_user=10)
    content = "Apple\napple\nBanana\nrock'n'roll\nA\n"
    words = service.parse_words_from_upload("words.txt", content.encode("utf-8"))
    assert words == ["apple", "banana", "rock'n'roll"]


def test_parse_csv_words_reads_all_cells():
    service = WordbookSettingsService(max_words_per_book=30000, max_books_per_user=10)
    csv_data = "w1,w2\nApple,Banana\nAlpha,beta"
    words = service.parse_words_from_upload("words.csv", csv_data.encode("utf-8"))
    assert set(words) >= {"apple", "banana", "alpha", "beta"}


def test_parse_upload_rejects_unsupported_extension():
    service = WordbookSettingsService(max_words_per_book=30000, max_books_per_user=10)
    with pytest.raises(ValueError, match="Unsupported file type"):
        service.parse_words_from_upload("words.json", b"{}")
