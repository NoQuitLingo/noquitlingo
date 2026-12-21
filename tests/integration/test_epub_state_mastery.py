# ruff: noqa: F811 -- shared parameterized SQL/storage fixture owners
"""Reader mastery exclusion selects only exact keys it can actually consume."""

from httpx import ASGITransport, AsyncClient
import pytest
from sqlalchemy import delete, update

from app.models.orm import (
    SentenceLearningRecord,
    UserMasteredLexicalItem,
    VocabLearningLog,
)
from app.services.content.reading import epub_core_response, epub_state_read
from app.services.core.storage_read_cache import StorageReadCache
from app.services.learning.lexical_mastery_service import (
    mastered_lexical_keys_statement,
)
from tests.helpers.content_publications import publications  # noqa: F401
from tests.integration.test_epub_prepared_read import prepared_book, assert_released  # noqa: F401
from tests.integration.test_epub_state_streaming import state_book  # noqa: F401
from tests.helpers.library_runtime import library_database  # noqa: F401
from tests.integration.test_managed_epub_aliases import managed_book  # noqa: F401
from tests.integration.test_managed_pdf_routes import product_app

pytestmark = pytest.mark.integration


async def request_state(book, monkeypatch):
    await book.files.read_cache.aclose()
    book.files.read_cache = StorageReadCache(total_bytes=20 * 1024**2, retained_bytes=0)
    monkeypatch.setattr(epub_core_response, "_SMALL_PROJECTION_BYTES", 0)
    app = product_app(None, book.files, book.sessions)
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.get(
            "/api/content/reading/state", params={"source_id": book.source_ids[0]}
        )
    assert response.status_code == 200, response.text
    assert_released(book)
    assert book.files.read_cache.used_bytes == 0
    return response.json()


@pytest.mark.asyncio
async def test_unrelated_large_mastery_inventory_never_becomes_reader_data(
    state_book, monkeypatch
):
    book = state_book
    async with book.sessions() as db:
        db.add_all(
            UserMasteredLexicalItem(
                user_id="alice",
                item_type="word",
                canonical_text=f"unrelated-{index}-" + "q" * 1024,
            )
            for index in range(500)
        )
        db.add_all(
            [
                # Exact typed/persisted keys, not implicit normalization in SQL.
                UserMasteredLexicalItem(
                    user_id="alice", item_type="phrase", canonical_text="alpha"
                ),
                UserMasteredLexicalItem(
                    user_id="alice", item_type="word", canonical_text="Ａlpha"
                ),
                UserMasteredLexicalItem(
                    user_id="alice", item_type="word", canonical_text="cool phrase"
                ),
                UserMasteredLexicalItem(
                    user_id="bob", item_type="phrase", canonical_text="cool phrase"
                ),
                UserMasteredLexicalItem(
                    user_id="alice", item_type="phrase", canonical_text="they're ready"
                ),
            ]
        )
        await db.commit()
    calls = []
    original = epub_state_read.mastered_lexical_keys_statement

    def checked(user_id, learning_language, *, keys=None):
        assert keys is not None and 0 < len(keys) <= 128
        calls.extend(keys)
        return original(user_id, learning_language, keys=keys)

    monkeypatch.setattr(epub_state_read, "mastered_lexical_keys_statement", checked)
    result = await request_state(book, monkeypatch)
    assert set(result["study_highlights"]) == {"alpha", "cool phrase"}
    assert set(calls) == {
        ("word", "alpha"),
        ("word", "known"),
        ("phrase", "cool phrase"),
        ("phrase", "they're ready"),
    }
    assert result["reader_bootstrap"]["lookup"]["count"] == 2


@pytest.mark.asyncio
async def test_candidate_bind_batches_preserve_normalization_and_all_matches(
    state_book, monkeypatch
):
    book = state_book
    words = [f" Ｔｅｒｍ{index} " for index in range(300)]
    async with book.sessions() as db:
        row = SentenceLearningRecord(
            user_id="alice",
            source_type="epub",
            source_id=book.source_ids[0],
            sentence_index=0,
            initial_response="clear",
            word_clicks=words,
        )
        db.add(row)
        db.add_all(
            UserMasteredLexicalItem(
                user_id="alice", item_type="word", canonical_text=f"term{index}"
            )
            for index in range(0, 300, 2)
        )
        await db.commit()
    batches = []
    original = epub_state_read.mastered_lexical_keys_statement

    def checked(user_id, learning_language, *, keys=None):
        batches.append(keys)
        assert keys is not None and 0 < len(keys) <= 128
        return original(user_id, learning_language, keys=keys)

    monkeypatch.setattr(epub_state_read, "mastered_lexical_keys_statement", checked)
    result = await request_state(book, monkeypatch)
    assert set(result["study_highlights"]) == {
        "alpha",
        "cool phrase",
        "they're ready",
        *(f"term{index}" for index in range(1, 300, 2)),
    }
    assert [len(batch) for batch in batches] == [128, 128, 48]
    assert len({key for batch in batches for key in batch}) == 304


@pytest.mark.asyncio
async def test_empty_highlights_do_not_query_mastery_and_empty_filter_never_means_all(
    state_book, monkeypatch
):
    book = state_book
    async with book.sessions() as db:
        assert (
            await db.execute(mastered_lexical_keys_statement("alice", keys=()))
        ).all() == []
        await db.execute(
            update(SentenceLearningRecord)
            .where(SentenceLearningRecord.user_id == "alice")
            .values(word_clicks=[], phrase_clicks=[])
        )
        await db.execute(
            delete(VocabLearningLog).where(VocabLearningLog.user_id == "alice")
        )
        await db.commit()

    def forbidden(*args, **kwargs):
        raise AssertionError("no visible candidates means no mastery query")

    monkeypatch.setattr(epub_state_read, "mastered_lexical_keys_statement", forbidden)
    result = await request_state(book, monkeypatch)
    assert result["study_highlights"] == []
    assert result["reader_bootstrap"]["lookup"]["count"] == 0
    assert result["unclear_sentences"]
