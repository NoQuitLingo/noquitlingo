# ruff: noqa: F811 -- shared real SQLite/PostgreSQL fixture
"""Ordinary alias growth must not force whole-book controls into reader RAM."""

from contextlib import AsyncExitStack
from datetime import datetime, timedelta, timezone

from httpx import ASGITransport, AsyncClient
import pytest

from app.models.learning.learning_orm import VocabLearningLog
from app.services.content.core import content_bundle_overlay_service as overlays
from app.services.content.core.content_payloads import get_source_item_content
from app.services.content.core.reader_sql_snapshot import (
    ReaderSqlAdmissionError,
    read_reader_control_rows,
)
from app.services.content.reading.epub_unit_migration import (
    EPUB_UNIT_ALIAS_DETAIL_KEY,
    EPUB_UNIT_ALIAS_SCHEMA_VERSION,
)
from app.services.core.source_id import build_epub_source_id
from app.services.core.storage_read_cache import StorageReadCache
from tests.helpers.content_publications import publications  # noqa: F401
from tests.integration.test_epub_alias_projection import segment
from tests.integration.test_epub_prepared_read import prepared_book, assert_released  # noqa: F401
from tests.integration.test_epub_state_streaming import state_book  # noqa: F401
from tests.helpers.library_runtime import library_database  # noqa: F401
from tests.integration.test_managed_epub_aliases import managed_book  # noqa: F401
from tests.integration.test_managed_pdf_routes import product_app

pytestmark = pytest.mark.integration


@pytest.mark.asyncio
@pytest.mark.parametrize("matching", [False, True], ids=["unrelated-prefix", "row-cap"])
async def test_many_ordinary_aliases_retain_global_matching_row_policy(
    state_book, monkeypatch, matching
):
    book = state_book
    historical = [
        build_epub_source_id(book.item_reference, index, unit_model_version=2)
        for index in range(4000)
    ]
    target = book.source_ids[0 if matching else 1]
    payload = {
        "schema_version": EPUB_UNIT_ALIAS_SCHEMA_VERSION,
        "unmapped_source_ids": [],
        "aliases": {
            source_id: {"segments": [segment(target)]} for source_id in historical
        },
    }
    # The first hop's propagated anchor must select the target, not the next
    # alias's default. Following defaults would lose the historical lookup.
    payload["aliases"][historical[0]] = {
        "segments": [segment(historical[1], new_start=50)]
    }
    payload["aliases"][historical[1]] = {
        "default_source_id": book.source_ids[1],
        "segments": [
            segment(book.source_ids[1], end=50),
            segment(book.source_ids[0], start=50, end=100),
        ],
    }
    # The authoritative equivalence policy ignores empty alias keys, even when
    # an old malformed payload maps one to this unit and a blank-source log exists.
    payload["aliases"][""] = {"segments": [segment(book.source_ids[0])]}
    moment = datetime(2040, 1, 1, tzinfo=timezone.utc)
    async with book.sessions() as db:
        item = await get_source_item_content(db, book.item_id)
        item.detail_json = {**item.detail_json, EPUB_UNIT_ALIAS_DETAIL_KEY: payload}
        db.add(
            VocabLearningLog(
                user_id="alice",
                source_type="epub",
                source_id=historical[0],
                lookup_key="chained-alias-growth",
                word="retained historical phrase",
                last_looked_up_at=moment,
            )
        )
        # Unrelated newer candidates must not consume the global matching-row
        # limit. Conversely, a matching source can contribute multiple rows.
        db.add_all(
            VocabLearningLog(
                user_id="alice",
                source_type="epub",
                source_id=historical[index + 2],
                lookup_key=f"alias-history-{index}",
                word=(
                    "outside matching window"
                    if matching and index == 1
                    else "newer alias phrase"
                ),
                last_looked_up_at=moment + timedelta(seconds=index + 1),
            )
            for index in range(3001)
        )
        db.add(
            VocabLearningLog(
                user_id="alice",
                source_type="epub",
                source_id="",
                lookup_key="blank-source-history",
                word="unrelated blank source phrase",
                last_looked_up_at=moment + timedelta(seconds=5000),
            )
        )
        if matching:
            db.add(
                VocabLearningLog(
                    user_id="alice",
                    source_type="epub",
                    source_id=historical[3002],
                    lookup_key="second-row-from-latest-source",
                    word="extra latest phrase",
                    last_looked_up_at=moment + timedelta(seconds=4001),
                )
            )
        await db.commit()
    await book.files.read_cache.aclose()
    book.files.read_cache = StorageReadCache(total_bytes=64 * 1024**2, retained_bytes=0)
    # The complete graph still refuses this unchanged budget. The product needs
    # a narrower read plan, not a larger budget or an uncharged shared heap.
    async with AsyncExitStack() as inputs:
        async with book.sessions() as db:
            with pytest.raises(ReaderSqlAdmissionError):
                await read_reader_control_rows(
                    db,
                    overlays.lookup_alias_statement(
                        book.source_ids[0], user_id="alice", item_id=book.item_id
                    ),
                    read_cache=book.files.read_cache,
                    owners=inputs,
                    json_columns=(0,),
                )
    assert book.files.read_cache.used_bytes == 0
    original_candidates = overlays.lookup_alias_candidates_statement
    seen_cursors = set()

    def checked_candidates(*args, **kwargs):
        after = kwargs.get("after")
        # Stable source identity, not a mutable or reformatted timestamp, owns
        # progress through candidate pages (including server-default histories).
        assert after not in seen_cursors, "candidate_cursor_repeated"
        assert len(seen_cursors) < 60
        seen_cursors.add(after)
        return original_candidates(*args, **kwargs)

    monkeypatch.setattr(
        overlays, "lookup_alias_candidates_statement", checked_candidates
    )
    original_work = book.files.work.run

    async def checked_work(*args, **kwargs):
        assert book.sessions.kw["bind"].pool.checkedout() == 0
        return await original_work(*args, **kwargs)

    monkeypatch.setattr(book.files.work, "run", checked_work)
    async with AsyncClient(
        transport=ASGITransport(app=product_app(None, book.files, book.sessions)),
        base_url="http://test",
    ) as client:
        response = await client.get(
            "/api/content/reading/state", params={"source_id": book.source_ids[0]}
        )
        assert response.status_code == 200, response.text
        body = response.json()
        words = body["study_highlights"]
        assert "unrelated blank source phrase" not in words
        if matching:
            assert "extra latest phrase" in words and "newer alias phrase" in words
            assert "outside matching window" not in words
            assert "retained historical phrase" not in words
            # Factual count is unique normalized terms, not selected SQL rows.
            assert body["reader_bootstrap"]["lookup"] == {"count": 2, "capped": True}
        else:
            assert "retained historical phrase" in words
            assert "newer alias phrase" not in words
            assert body["reader_bootstrap"]["lookup"] == {"count": 3, "capped": False}
    assert book.files.read_cache.used_bytes == 0
    assert_released(book)
