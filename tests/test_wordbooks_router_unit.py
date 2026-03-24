import io

import pytest
from fastapi import HTTPException
from starlette.datastructures import UploadFile

from app.api.routers.learning import wordbooks as router
from app.models.learning.wordbook_schemas import (
    WordbookCreateRequest,
    WordbookSetActiveRequest,
)


@pytest.mark.asyncio
async def test_wordbooks_router_list_and_active_words(monkeypatch):
    class _Book:
        id = 1
        name = "Core"
        is_active = True
        created_at = "2026-01-01T00:00:00Z"
        updated_at = "2026-01-01T00:00:00Z"

    async def _list(_db, _user_id):
        return [(_Book(), 12)]

    async def _active(_db, _user_id):
        return ["apple", "banana"]

    monkeypatch.setattr(
        router.wordbook_settings_service, "list_wordbooks_with_counts", _list
    )
    monkeypatch.setattr(router.wordbook_settings_service, "get_active_words", _active)

    listed = await router.list_wordbooks(db=object(), user_id="u1")
    assert listed.items[0].name == "Core"
    assert listed.items[0].word_count == 12

    active = await router.get_active_wordbook_words(db=object(), user_id="u1")
    assert active.total == 2
    assert active.words == ["apple", "banana"]


@pytest.mark.asyncio
async def test_wordbooks_router_create_and_set_active(monkeypatch):
    class _Book:
        id = 3
        name = "My Book"
        is_active = True
        created_at = "2026-01-01T00:00:00Z"
        updated_at = "2026-01-01T00:00:00Z"

    async def _create(_db, _user_id, _name):
        return _Book()

    async def _list(_db, _user_id):
        return [(_Book(), 0)]

    async def _set_active(_db, _user_id, _book_ids):
        return [3]

    monkeypatch.setattr(router.wordbook_settings_service, "create_wordbook", _create)
    monkeypatch.setattr(
        router.wordbook_settings_service, "list_wordbooks_with_counts", _list
    )
    monkeypatch.setattr(
        router.wordbook_settings_service, "set_active_wordbooks", _set_active
    )

    created = await router.create_wordbook(
        WordbookCreateRequest(name="My Book"),
        db=object(),
        user_id="u1",
    )
    assert created.item.id == 3

    active = await router.set_active_wordbooks(
        WordbookSetActiveRequest(book_ids=[3]),
        db=object(),
        user_id="u1",
    )
    assert active.active_book_ids == [3]


@pytest.mark.asyncio
async def test_wordbooks_router_import_and_delete_errors(monkeypatch):
    async def _import(*_args, **_kwargs):
        raise ValueError("Unsupported file type")

    async def _delete(*_args, **_kwargs):
        raise LookupError("Wordbook not found")

    monkeypatch.setattr(
        router.wordbook_settings_service, "import_words_into_book", _import
    )
    monkeypatch.setattr(router.wordbook_settings_service, "delete_wordbook", _delete)

    upload = UploadFile(filename="words.json", file=io.BytesIO(b"{}"))
    with pytest.raises(HTTPException) as import_exc:
        await router.import_wordbook_file(
            1,
            file=upload,
            db=object(),
            user_id="u1",
        )
    assert import_exc.value.status_code == 400

    with pytest.raises(HTTPException) as delete_exc:
        await router.delete_wordbook(1, db=object(), user_id="u1")
    assert delete_exc.value.status_code == 404
