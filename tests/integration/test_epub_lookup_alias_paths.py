# ruff: noqa: F811 -- shared real SQLite/PostgreSQL fixture
"""Narrow lookup reads keep the existing resolver and owned-work guarantees."""

import asyncio
from contextlib import AsyncExitStack
import threading

import pytest
from sqlalchemy import select

from app.services.content.core.content_bundle_overlay_service import (
    project_lookup_source_ids,
)
from app.services.content.core.content_payloads import get_source_item_content
from app.services.content.core.reader_sql_snapshot import ReaderSqlAdmissionError
from app.services.content.reading import epub_lookup_aliases
from app.services.content.reading.epub_alias_projection import (
    HasLookupAlias,
    LookupAliasControls,
)
from app.services.content.reading.epub_unit_migration import (
    EPUB_UNIT_ALIAS_DETAIL_KEY,
    _EPUB_UNIT_ALIAS_MAX_HOPS,
)
from app.services.core.storage_read_cache import StorageReadCache
from tests.helpers.content_publications import publications  # noqa: F401
from tests.integration.test_epub_alias_projection import (
    alias_sql,  # noqa: F401
    aliases,
    segment,
    store,
)  # noqa: F401
from tests.integration.test_epub_prepared_read import prepared_book, assert_released  # noqa: F401
from tests.integration.test_epub_state_streaming import state_book  # noqa: F401
from tests.helpers.library_runtime import library_database  # noqa: F401
from tests.integration.test_managed_epub_aliases import managed_book  # noqa: F401

pytestmark = pytest.mark.integration


async def replace_aliases(book, payload):
    async with book.sessions() as db:
        item = await get_source_item_content(db, book.item_id)
        item.detail_json = {**item.detail_json, EPUB_UNIT_ALIAS_DETAIL_KEY: payload}
        await db.commit()


@pytest.mark.asyncio
async def test_selected_controls_preserve_types_and_unmapped_order(alias_sql):
    _, sessions, table = alias_sql
    payload = aliases()
    malformed = [False, True, None, 3, {"odd": True}, ["nested"]]
    payload["unmapped_source_ids"] = [
        "excluded",
        *malformed,
        "withdrawn",
        "excluded-again",
    ]
    quoted = "quoted ' \" alias"
    payload["aliases"][quoted] = False
    await store(sessions, table, payload)
    async with sessions() as db:
        source = table.c.payload[EPUB_UNIT_ALIAS_DETAIL_KEY]
        projected = await db.scalar(
            select(LookupAliasControls(source, "old", "middle", "withdrawn", quoted))
        )
        assert await db.scalar(select(HasLookupAlias(source, quoted))) is True
        assert await db.scalar(select(HasLookupAlias(source, "missing"))) is False
    assert set(projected["aliases"]) == {"old", "middle", "withdrawn", quoted}
    assert projected["aliases"][quoted] is False
    assert projected["unmapped_source_ids"] == [*malformed, "withdrawn"]
    assert project_lookup_source_ids(((projected,),), "target") == {"target", "old"}


@pytest.mark.asyncio
@pytest.mark.parametrize("payload", [None, False, "text", [1, True], {"aliases": []}])
async def test_candidate_filter_does_not_invent_keys_for_nonobjects(alias_sql, payload):
    _, sessions, table = alias_sql
    await store(sessions, table, payload)
    async with sessions() as db:
        source = table.c.payload[EPUB_UNIT_ALIAS_DETAIL_KEY]
        assert await db.scalar(select(HasLookupAlias(source, "0"))) is False
        if not isinstance(payload, dict):
            assert await db.scalar(select(LookupAliasControls(source, "0"))) == payload


@pytest.mark.asyncio
async def test_demand_paths_keep_anchors_cycles_unmapped_and_hop_policy(state_book):
    book = state_book
    payload = aliases()
    target = book.source_ids[0]
    payload["aliases"]["middle"]["segments"][0]["source_id"] = target
    payload["aliases"]["ordered"]["segments"][0]["source_id"] = target
    payload["aliases"]["withdrawn"]["segments"][0]["source_id"] = target
    payload["aliases"]["blocked-start"] = {"segments": [segment("blocked-middle")]}
    payload["aliases"]["blocked-middle"] = {"segments": [segment(target)]}
    payload["unmapped_source_ids"].append("blocked-middle")
    hop_limit = _EPUB_UNIT_ALIAS_MAX_HOPS
    for count in (hop_limit, hop_limit + 1):
        for index in range(count):
            name = f"chain-{count}-{index}"
            destination = f"chain-{count}-{index + 1}" if index + 1 < count else target
            payload["aliases"][name] = {"segments": [segment(destination)]}
    for blank in ("", " "):
        payload["aliases"][blank] = {"segments": [segment(target)]}
    candidates = (
        "",
        " ",
        "old",
        "middle",
        "ordered",
        "withdrawn",
        "cycle-a",
        "empty",
        "scalar",
        "blocked-start",
        f"chain-{hop_limit}-0",
        f"chain-{hop_limit + 1}-0",
    )
    await replace_aliases(book, payload)
    expected = {"old", "ordered", f"chain-{hop_limit}-0"}
    assert (
        project_lookup_source_ids(((payload,),), target).intersection(candidates)
        == expected
    )
    async with AsyncExitStack() as owners:
        direct, matching = await epub_lookup_aliases._resolve_batch(
            book.files,
            book.read,
            candidates,
            user_id="alice",
            session_factory=book.sessions,
            owners=owners,
        )
        assert direct == {target}
        assert matching == expected
        assert book.files.read_cache.used_bytes > 0
    assert book.files.read_cache.used_bytes == 0
    assert_released(book)


@pytest.mark.asyncio
async def test_preflight_refusal_splits_path_batch_without_losing_candidates(
    state_book, monkeypatch
):
    book = state_book
    target = book.source_ids[0]
    candidates = tuple(f"old-{index}" for index in range(10))
    payload = {
        "schema_version": 1,
        "unmapped_source_ids": [],
        "aliases": {
            name: {
                "segments": [
                    segment(target, start=index * 10, end=(index + 1) * 10)
                    for index in range(20)
                ]
            }
            for name in candidates
        },
    }
    await replace_aliases(book, payload)
    await book.files.read_cache.aclose()
    book.files.read_cache = StorageReadCache(total_bytes=2 * 1024**2, retained_bytes=0)
    original = epub_lookup_aliases.read_reader_control_rows
    refusals = []

    async def counted(*args, **kwargs):
        try:
            return await original(*args, **kwargs)
        except ReaderSqlAdmissionError:
            refusals.append(True)
            raise

    monkeypatch.setattr(epub_lookup_aliases, "read_reader_control_rows", counted)
    async with AsyncExitStack() as owners:
        matching = await epub_lookup_aliases._matching_page(
            book.files,
            book.read,
            candidates,
            direct_ids={target},
            user_id="alice",
            session_factory=book.sessions,
            owners=owners,
        )
        assert matching == set(candidates)
        assert refusals
    assert book.files.read_cache.used_bytes == 0
    assert_released(book)


@pytest.mark.asyncio
async def test_malformed_consumed_control_releases_before_error_handoff(state_book):
    book = state_book
    payload = {"schema_version": "not-an-integer", "aliases": {}}
    await replace_aliases(book, payload)
    async with AsyncExitStack() as owners:
        with pytest.raises(ValueError):
            await epub_lookup_aliases._resolve_batch(
                book.files,
                book.read,
                ("old",),
                user_id="alice",
                session_factory=book.sessions,
                owners=owners,
            )
        assert book.files.read_cache.used_bytes == 0
    assert_released(book)


@pytest.mark.asyncio
async def test_path_decoder_cancellation_keeps_charge_until_worker_drains(
    state_book, monkeypatch
):
    book = state_book
    await replace_aliases(
        book,
        {
            "schema_version": 1,
            "aliases": {"old": {"segments": [segment(book.source_ids[0])]}},
        },
    )
    started, release = threading.Event(), threading.Event()
    original = epub_lookup_aliases._extend_paths

    def blocked(*args):
        assert book.sessions.kw["bind"].pool.checkedout() == 0
        started.set()
        assert release.wait(15)
        return original(*args)

    monkeypatch.setattr(epub_lookup_aliases, "_extend_paths", blocked)

    async def read_ids():
        async with AsyncExitStack() as owners:
            await epub_lookup_aliases._resolve_batch(
                book.files,
                book.read,
                ("old",),
                user_id="alice",
                session_factory=book.sessions,
                owners=owners,
            )

    task = asyncio.create_task(read_ids())
    try:
        assert await asyncio.to_thread(started.wait, 15)
        task.cancel()
        await asyncio.sleep(0)
        task.cancel()
        assert not task.done() and book.files.read_cache.used_bytes > 0
        release.set()
        with pytest.raises(asyncio.CancelledError):
            await task
    finally:
        release.set()
        if not task.done():
            task.cancel()
        await asyncio.gather(task, return_exceptions=True)
    assert book.files.read_cache.used_bytes == 0
    assert_released(book)
