# ruff: noqa: F811 -- shared parameterized SQL/storage fixture owners
"""Ordinary distinct click arrays must not require whole-row reader hydration."""

from contextlib import AsyncExitStack
import json

from httpx import ASGITransport, AsyncClient
import pytest

from app.models.orm import SentenceLearningRecord
from app.services.content.core import content_bundle_overlay_service as overlays
from app.services.content.core.reader_sql_snapshot import (
    ReaderSqlAdmissionError,
    read_reader_transport_rows,
)
from app.services.core.storage_materialization import DiskBudget
from app.services.core.storage_workspace import StorageWorkspaces
from tests.integration.test_content_publications import publications  # noqa: F401
from tests.integration.test_epub_prepared_read import prepared_book, assert_released  # noqa: F401
from tests.integration.test_epub_state_streaming import state_book  # noqa: F401
from tests.integration.test_epub_study_pages import reset_cache
from tests.integration.test_library_entries import library_database  # noqa: F401
from tests.integration.test_managed_epub_aliases import managed_book  # noqa: F401
from tests.integration.test_managed_pdf_routes import product_app

pytestmark = pytest.mark.integration


@pytest.mark.asyncio
@pytest.mark.parametrize("route", ["reading/state", "bundle"])
async def test_distinct_click_array_exceeds_raw_and_replay_admission(
    state_book, monkeypatch, tmp_path, route
):
    book = state_book
    # The common tiny fixture has only 128 MiB of scratch. This history needs
    # simultaneous raw/reduced spools; disk admission is independent of the
    # unchanged 64 MiB reader RAM boundary under test (production defaults 4 GiB).
    assert book.budget.used_bytes == 0
    book.budget = DiskBudget(tmp_path, total_bytes=1024**3, min_free_bytes=0)
    book.files.workspaces = StorageWorkspaces(
        tmp_path / "array-reader-work", book.budget, book.files.work
    )
    phrases = [
        f"keep track of the ordinary reading history for chapter number {index:05} "
        "without discarding earlier saved phrases"
        for index in range(40_000)
    ]
    raw_bytes = len(json.dumps(phrases).encode())
    assert raw_bytes * 16 > 64 * 1024**2
    assert raw_bytes * 32 > 64 * 1024**2
    async with book.sessions() as db:
        record = SentenceLearningRecord(
            user_id="alice",
            source_type="epub",
            source_id="another-material",
            sentence_index=0,
            initial_response="clear",
            word_clicks=[],
            phrase_clicks=phrases,
        )
        db.add(record)
        await db.commit()
        identity = record.id
        expected = await overlays.build_study_overlay_for_source(
            db, "alice", book.source_ids[0]
        )
    await reset_cache(book, size=64 * 1024**2)
    statement = overlays.study_overlay_statements(
        "alice", book.source_ids[0], {book.source_ids[0]}
    )[0].where(SentenceLearningRecord.id == identity)
    async with AsyncExitStack() as owners, book.sessions() as db:
        with pytest.raises(ReaderSqlAdmissionError):
            await read_reader_transport_rows(
                db,
                statement,
                read_cache=book.files.read_cache,
                owners=owners,
                json_columns=(0, 1),
                raw_only=True,
            )
    run = book.files.work.run

    async def no_sql_during_work(*args, **kwargs):
        assert book.sessions.kw["bind"].pool.checkedout() == 0
        return await run(*args, **kwargs)

    monkeypatch.setattr(book.files.work, "run", no_sql_during_work)
    async with AsyncClient(
        transport=ASGITransport(app=product_app(None, book.files, book.sessions)),
        base_url="http://test",
    ) as client:
        response = await client.get(
            "/api/content/" + route, params={"source_id": book.source_ids[0]}
        )
    assert response.status_code == 200, response.text
    actual = response.json()
    assert actual["study_highlights"] == expected["study_highlights"]
    assert actual["unclear_sentences"] == expected["unclear_sentences"]
    assert actual["reader_bootstrap"]["lookup"]["count"] == expected["lookup_count"]
    assert book.files.read_cache.used_bytes == 0
    assert_released(book)
