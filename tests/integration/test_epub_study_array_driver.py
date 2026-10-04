# ruff: noqa: F811 -- shared parameterized SQL/storage fixture owners
"""Actual asyncpg prefetch memory, not an inference from iterator partitions."""

import sys

from httpx import ASGITransport, AsyncClient
import pytest
from sqlalchemy.dialects.postgresql.asyncpg import AsyncAdapt_asyncpg_ss_cursor

from app.services.content.reading import epub_study_array_pages as arrays
from tests.integration.test_content_publications import publications  # noqa: F401
from tests.integration.test_epub_prepared_read import prepared_book, assert_released  # noqa: F401
from tests.integration.test_epub_state_streaming import state_book  # noqa: F401
from tests.integration.test_epub_study_array_paths import add_record, force_array_pages
from tests.integration.test_epub_study_pages import reset_cache
from tests.integration.test_library_entries import library_database  # noqa: F401
from tests.integration.test_managed_epub_aliases import managed_book  # noqa: F401
from tests.integration.test_managed_pdf_routes import product_app

pytestmark = pytest.mark.integration


@pytest.mark.asyncio
async def test_verification_loan_covers_real_asyncpg_minimum_fetch(
    state_book, monkeypatch
):
    book = state_book
    if book.sessions.kw["bind"].dialect.name != "postgresql":
        pytest.skip("asyncpg server-side fetch-buffer regression")
    # Exact 64-KiB JSON strings are admitted individual values. With 64 entries,
    # fetchmany(1) still starts with the driver's real 50-row buffer (~3 MiB).
    phrases = ["x" * (arrays._VALUE_BYTES - 7) + f"{index:05}" for index in range(64)]
    await add_record(book, [], phrases)
    await reset_cache(book, size=64 * 1024**2)
    force_array_pages(monkeypatch)
    monkeypatch.setattr(arrays, "_PAGE_ROWS", 1)
    original_verify = arrays._verify_array_row
    original_buffer = AsyncAdapt_asyncpg_ss_cursor._buffer_rows
    inside, observations = False, []

    async def verify(*args, **kwargs):
        nonlocal inside
        inside = True
        try:
            return await original_verify(*args, **kwargs)
        finally:
            inside = False

    def buffer(cursor):
        original_buffer(cursor)
        if inside and cursor._rowbuffer:
            payload_bytes = sys.getsizeof(cursor._rowbuffer) + sum(
                sys.getsizeof(row) + sum(sys.getsizeof(value) for value in row)
                for row in cursor._rowbuffer
            )
            observations.append(
                (
                    len(cursor._rowbuffer),
                    payload_bytes,
                    book.files.read_cache.used_bytes,
                )
            )

    monkeypatch.setattr(arrays, "_verify_array_row", verify)
    monkeypatch.setattr(AsyncAdapt_asyncpg_ss_cursor, "_buffer_rows", buffer)
    async with AsyncClient(
        transport=ASGITransport(app=product_app(None, book.files, book.sessions)),
        base_url="http://test",
    ) as client:
        response = await client.get(
            "/api/content/reading/state", params={"source_id": book.source_ids[0]}
        )
    assert response.status_code == 200, response.text
    highlights = response.json()["study_highlights"]
    assert set(phrases) <= set(highlights)
    assert any(
        count == 50 and payload >= 3 * 1024**2 for count, payload, _ in observations
    )
    assert all(payload <= loan for _, payload, loan in observations)
    assert book.files.read_cache.used_bytes == 0
    assert_released(book)
