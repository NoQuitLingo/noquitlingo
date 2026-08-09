import pytest
from sqlalchemy import delete

from app.models.orm import UserMasteredLexicalItem, WordBook, WordBookEntry
from app.services.learning.word_list_service import WordListService


@pytest.mark.asyncio
async def test_get_books_and_get_book_by_code(db_session):
    service = WordListService()

    await db_session.execute(delete(UserMasteredLexicalItem))
    await db_session.execute(delete(WordBookEntry))
    await db_session.execute(delete(WordBook))

    book = WordBook(code="extra_book", name="Extra")
    db_session.add(book)
    await db_session.commit()

    books = await service.get_books(db_session=db_session)
    assert any(b.code == "extra_book" for b in books)

    found = await service.get_book_by_code("extra_book", db_session=db_session)
    missing = await service.get_book_by_code("missing", db_session=db_session)
    assert found is not None and found.name == "Extra"
    assert missing is None


@pytest.mark.asyncio
async def test_get_next_word_honors_sequence_and_exclude(db_session):
    service = WordListService()

    await db_session.execute(delete(UserMasteredLexicalItem))
    await db_session.execute(delete(WordBookEntry))
    await db_session.execute(delete(WordBook))

    book = WordBook(code="range_book", name="Range")
    db_session.add(book)
    await db_session.flush()

    db_session.add_all(
        [
            WordBookEntry(book_id=book.id, word="alpha", sequence=1),
            WordBookEntry(book_id=book.id, word="beta", sequence=2),
            WordBookEntry(book_id=book.id, word="gamma", sequence=3),
        ]
    )
    await db_session.commit()

    result = await service.get_next_word(
        "range_book",
        db_session=db_session,
        min_sequence=2,
        max_sequence=2,
        exclude_word="gamma",
    )
    assert result == "beta"


@pytest.mark.asyncio
async def test_identify_words_in_text_handles_empty_tokens_and_missing_book(db_session):
    service = WordListService()

    # empty text / invalid input
    assert (await service.identify_words_in_text("", "x", db_session=db_session)) == []

    # text without alpha tokens -> early return []
    assert (
        await service.identify_words_in_text("1234 !!!", "x", db_session=db_session)
    ) == []

    # missing book -> []
    assert (
        await service.identify_words_in_text("apple", "missing", db_session=db_session)
    ) == []


@pytest.mark.asyncio
async def test_identify_words_applies_sequence_window(db_session):
    service = WordListService()

    await db_session.execute(delete(UserMasteredLexicalItem))
    await db_session.execute(delete(WordBookEntry))
    await db_session.execute(delete(WordBook))

    book = WordBook(code="window_book", name="Window")
    db_session.add(book)
    await db_session.flush()

    db_session.add_all(
        [
            WordBookEntry(book_id=book.id, word="apple", sequence=1),
            WordBookEntry(book_id=book.id, word="banana", sequence=2),
            WordBookEntry(book_id=book.id, word="cherry", sequence=3),
        ]
    )
    await db_session.commit()

    words = await service.identify_words_in_text(
        "apple banana cherry",
        "window_book",
        db_session=db_session,
        min_sequence=2,
        max_sequence=2,
    )

    assert words == ["banana"]
