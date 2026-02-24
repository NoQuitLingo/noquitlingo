import pytest
from fastapi import HTTPException

from app.api.routers.content_interfaces import books as router


@pytest.mark.asyncio
async def test_get_books_and_get_book(monkeypatch):
    async def fake_get_books(db_session):
        return [{"id": 1, "code": "cet4", "name": "CET-4", "description": None}]

    async def fake_get_book_by_code(code, db_session):
        return {"id": 1, "code": code, "name": "CET-4", "description": None}

    monkeypatch.setattr(router.word_list_service, "get_books", fake_get_books)
    monkeypatch.setattr(
        router.word_list_service, "get_book_by_code", fake_get_book_by_code
    )

    books = await router.get_books(db=object())
    assert books[0]["code"] == "cet4"

    book = await router.get_book("cet4", db=object())
    assert book["name"] == "CET-4"


@pytest.mark.asyncio
async def test_get_book_not_found(monkeypatch):
    async def fake_get_book_by_code(code, db_session):
        return None

    monkeypatch.setattr(
        router.word_list_service, "get_book_by_code", fake_get_book_by_code
    )

    with pytest.raises(HTTPException) as exc:
        await router.get_book("missing", db=object())
    assert exc.value.status_code == 404


@pytest.mark.asyncio
async def test_get_next_word_success_and_empty_and_book_missing(monkeypatch):
    async def fake_get_next_word(*_args, **kwargs):
        if kwargs.get("min_sequence") == 1:
            return "pivot"
        return None

    async def fake_get_book_by_code(code, db_session):
        return None if code == "missing" else {"id": 1, "code": code}

    monkeypatch.setattr(router.word_list_service, "get_next_word", fake_get_next_word)
    monkeypatch.setattr(
        router.word_list_service, "get_book_by_code", fake_get_book_by_code
    )

    ok = await router.get_next_word("cet4", user_id="u1", start=1, end=3, db=object())
    assert ok == {"word": "pivot"}

    empty = await router.get_next_word("cet4", user_id="u1", db=object())
    assert empty["word"] is None
    assert "No more words" in empty["message"]

    with pytest.raises(HTTPException) as exc:
        await router.get_next_word("missing", user_id="u1", db=object())
    assert exc.value.status_code == 404
