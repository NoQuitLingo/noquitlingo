import io
from types import SimpleNamespace

import pytest
from fastapi import Response
from starlette.datastructures import UploadFile

from app.api.routers.learning import wordbooks as router
from app.models.learning.wordbook_schemas import WordbookSetActiveRequest
from app.services.learning.wordbook_settings_service import WordbookCounts


class _Db:
    async def rollback(self):
        return None


@pytest.fixture(autouse=True)
def _run_commands_inline(monkeypatch):
    async def _run(db, command):
        return await command(db)

    monkeypatch.setattr(router, "run_wordbook_command", _run)


def _book(**overrides):
    values = {
        "id": 1,
        "learning_language": "en",
        "lifetime_id": "11111111-1111-4111-8111-111111111111",
        "name": "Core",
        "is_active": True,
        "created_at": "2026-01-01T00:00:00Z",
        "updated_at": "2026-01-01T00:00:00Z",
    }
    values.update(overrides)
    return SimpleNamespace(**values)


@pytest.mark.asyncio
async def test_wordbooks_router_lists_typed_counts(monkeypatch):
    async def _list(_db, _user_id, _learning_language):
        return [(_book(), WordbookCounts(12, 3))]

    monkeypatch.setattr(
        router.wordbook_settings_service, "list_wordbooks_with_counts", _list
    )
    listed = await router.list_wordbooks(learning_language="en", db=_Db(), user_id="u1")
    assert listed.items[0].word_count == 12
    assert listed.items[0].phrase_count == 3
    assert listed.items[0].entry_count == 15


@pytest.mark.asyncio
async def test_active_entries_sets_etag_and_handles_304(monkeypatch):
    async def _active(_db, _user_id, _learning_language):
        return ["apple"], ["take care of"]

    monkeypatch.setattr(router.wordbook_settings_service, "get_active_entries", _active)
    response = Response()
    active = await router.get_active_wordbook_entries(
        response=response,
        if_none_match=None,
        learning_language="en",
        db=_Db(),
        user_id="u1",
    )
    assert active.total == 2
    etag = response.headers["etag"]
    not_modified = await router.get_active_wordbook_entries(
        response=Response(),
        if_none_match=etag,
        learning_language="en",
        db=_Db(),
        user_id="u1",
    )
    assert not_modified.status_code == 304


@pytest.mark.asyncio
async def test_import_rejects_unsupported_file_with_422():
    upload = UploadFile(filename="words.json", file=io.BytesIO(b"{}"))
    with pytest.raises(router.ApplicationError) as error:
        await router.import_wordbook_file(
            request=None, file=upload, learning_language="en", db=_Db(), user_id="u1"
        )
    assert error.value.status_code == 422
    assert error.value.code == "wordbook.file.invalid"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("wire_filename", "native_encoding", "expected_name"),
    [
        ("Harbor%20Words.txt", True, "Harbor Words"),
        ("Harbor%2520Words.txt", True, "Harbor%20Words"),
        ("%E6%B8%AF%2050%25.txt", True, "港 50%"),
        ("Harbor%20Words.txt", False, "Harbor%20Words"),
    ],
)
async def test_wordbook_import_names_decode_only_native_filename_encoding(
    client, wire_filename, native_encoding, expected_name
):
    response = await client.post(
        "/api/settings/wordbooks/import",
        headers=(
            {"X-NoQuitLingo-Wordbook-Filename-Encoding": "percent-utf8"}
            if native_encoding
            else {}
        ),
        data={"learning_language": "en"},
        files={"file": (wire_filename, b"harbor\nquiet\nriver\n", "text/plain")},
    )

    assert response.status_code == 200
    assert response.json()["item"]["name"] == expected_name


@pytest.mark.asyncio
async def test_single_wordbook_activation(monkeypatch):
    async def _set(
        _db, _user_id, _book_id, lifetime_id, is_active, *, learning_language
    ):
        assert lifetime_id == "11111111-1111-4111-8111-111111111111"
        return _book(is_active=is_active), WordbookCounts(2, 1)

    monkeypatch.setattr(router.wordbook_settings_service, "set_wordbook_active", _set)
    result = await router.set_wordbook_active(
        1,
        WordbookSetActiveRequest(
            learning_language="en",
            is_active=False,
            book_lifetime_id=_book().lifetime_id,
        ),
        db=_Db(),
        user_id="u1",
    )
    assert result.item.is_active is False
    assert result.item.entry_count == 3
