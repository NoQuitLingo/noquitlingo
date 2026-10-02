# ruff: noqa: F811 -- shared parameterized SQL/publication fixture owners
"""Exact-file preparation ownership before the separate HTTP response cutover."""

import asyncio
from contextlib import AsyncExitStack
from dataclasses import replace
import hashlib
import json
import re
import threading

import pytest
import pytest_asyncio

from app.services.content.core.bundle_projection import build_core_bundle_payload
from app.services.content.core.reading_cache_projection import project_reading_core
from app.services.content.reading import epub_prepared_read as prepared
from app.services.content.reading.managed_epub_read import (
    epub_bundle,
    resolve_managed_epub_read,
)
from app.services.content_providers.epub_provider import EpubProvider
from app.services.core.managed_storage import StorageError
from app.services.core.storage_materialization import DiskBudget
from app.services.core.storage_workspace import StorageWorkspaces
from tests.integration.test_content_publications import publications  # noqa: F401
from tests.integration.test_library_entries import library_database  # noqa: F401
from tests.integration.test_managed_epub_aliases import managed_book  # noqa: F401

pytestmark = pytest.mark.integration


@pytest_asyncio.fixture(loop_scope="function")
async def prepared_book(managed_book, tmp_path):
    book = managed_book
    book.budget = DiskBudget(tmp_path, total_bytes=128 * 1024**2, min_free_bytes=0)
    book.files.workspaces = StorageWorkspaces(
        tmp_path / "reader-work", book.budget, book.files.work
    )
    async with book.sessions() as db:
        book.read = await resolve_managed_epub_read(
            db, user_id="alice", source_id=book.source_ids[0]
        )
    return book


def assert_released(book):
    assert book.budget.used_bytes == 0
    assert not list(book.files.workspaces.root.iterdir())
    assert book.files.work._resources == 0
    assert not book.files._readers


@pytest.mark.asyncio
@pytest.mark.parametrize("core", [True, False])
@pytest.mark.parametrize("include_sentences", [True, False])
async def test_prepared_json_matches_small_reader_and_keeps_only_output_until_exit(
    prepared_book, monkeypatch, core, include_sentences
):
    book = prepared_book
    async with AsyncExitStack() as stack:
        bundle = await epub_bundle(book.files, book.read, stack)
        expected = build_core_bundle_payload(bundle, include_sentences)
    if core:
        expected = project_reading_core(expected, book.source_ids[0]).model_dump(
            mode="json", exclude_none=True
        )
    baseline = book.files.read_cache.used_bytes
    opened = []
    original = book.files.storage.open_read

    def open_read(receipt, *, start=None, end=None):
        assert book.sessions.kw["bind"].pool.checkedout() == 0
        opened.append((receipt.sha256, start, end))
        return original(receipt, start=start, end=end)

    def forbidden(*args, **kwargs):
        raise AssertionError("no whole source/canonical/cache hydration or parser")

    monkeypatch.setattr(book.files.storage, "open_read", open_read)
    monkeypatch.setattr(book.files, "materialize", forbidden)
    monkeypatch.setattr(EpubProvider, "_load_epub", forbidden)
    monkeypatch.setattr(EpubProvider, "_load_access_epub", forbidden)
    monkeypatch.setattr(EpubProvider, "project_admitted_article", forbidden)
    async with prepared.prepare_epub_content(
        book.files,
        book.read,
        requested_source_id=book.source_ids[0],
        core=core,
        include_sentences=include_sentences,
    ) as content:
        encoded = content.path.read_bytes()
        assert json.loads(encoded) == expected
        assert len(encoded) == content.size
        assert hashlib.sha256(encoded).hexdigest() == content.sha256
        assert content.facts.sentence_count == expected["sentence_count"]
        assert book.files.read_cache.used_bytes == baseline
        assert list(book.files.workspaces.root.rglob("body")) == [content.path]
        entries = list(book.files.workspaces.root.iterdir())
        assert content.path.parent in entries and len(entries) == 2
        guard = next(path for path in entries if path != content.path.parent)
        assert re.fullmatch(r"\.exposed-[0-9a-f]{32}", guard.name)
        assert guard.is_file() and not guard.is_symlink()
        assert guard.read_bytes() == b"native-lifetime-unknown-v1\n"
        assert list(content.path.parent.iterdir()) == [content.path]
        assert book.budget.used_bytes >= content.size > 0
        assert len(opened) == 3
        assert opened == [
            (book.read.directory.object_sha256, 0, book.read.directory.object_size - 1),
            *[
                (
                    resource.object_sha256,
                    resource.resource.delivery.offset,
                    resource.resource.delivery.offset
                    + resource.resource.delivery.length
                    - 1,
                )
                for resource in (book.read.package, book.read.chapter)
            ],
        ]
    assert not content.path.exists()
    assert book.files.read_cache.used_bytes == baseline
    assert_released(book)


@pytest.mark.asyncio
async def test_state_facts_validate_without_creating_content_output_or_toc_tables(
    prepared_book, monkeypatch
):
    book = prepared_book
    async with prepared.prepare_epub_content(
        book.files,
        book.read,
        requested_source_id=book.source_ids[0],
        core=False,
        include_sentences=True,
    ) as content:
        expected = content.facts
    assert_released(book)

    def forbidden(*args, **kwargs):
        raise AssertionError("state facts must not generate content or TOC output")

    monkeypatch.setattr(prepared, "project_article", forbidden)
    monkeypatch.setattr(prepared, "JsonWriter", forbidden)
    monkeypatch.setattr(
        "app.services.content_providers.epub.article_projection.project_toc", forbidden
    )
    actual = await prepared.prepare_epub_facts(book.files, book.read)
    assert actual == expected
    assert_released(book)
    assert book.files.read_cache.used_bytes == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("stage", ["body-capacity", "projection"])
async def test_preparation_failure_reclaims_all_partial_files_and_reservations(
    prepared_book, monkeypatch, stage
):
    book = prepared_book
    if stage == "body-capacity":
        original = prepared.preparation_plan
        monkeypatch.setattr(
            prepared,
            "preparation_plan",
            lambda *a, **kw: replace(original(*a, **kw), body_bytes=1),
        )
    else:

        def fail(*args, **kwargs):
            kwargs["output"].write(b"{")
            raise StorageError("storage.local_io_failed")

        monkeypatch.setattr(prepared, "project_article", fail)
    with pytest.raises(StorageError) as error:
        async with prepared.prepare_epub_content(
            book.files,
            book.read,
            requested_source_id=book.source_ids[0],
            core=True,
            include_sentences=True,
        ):
            pytest.fail("failed output cannot be published")
    assert error.value.code == (
        "storage.capacity_exhausted"
        if stage == "body-capacity"
        else "storage.local_io_failed"
    )
    assert book.files.read_cache.used_bytes == 0
    assert_released(book)


@pytest.mark.asyncio
@pytest.mark.parametrize("stage", ["_measure", "_project", "_inspect"])
async def test_repeated_cancellation_drains_blocking_work_before_reclaiming_workspace(
    prepared_book, monkeypatch, stage
):
    book = prepared_book
    started, release = threading.Event(), threading.Event()
    original = getattr(prepared, stage)

    def blocked(*args, **kwargs):
        started.set()
        assert release.wait(10)
        return original(*args, **kwargs)

    monkeypatch.setattr(prepared, stage, blocked)

    async def consume():
        if stage == "_inspect":
            await prepared.prepare_epub_facts(book.files, book.read)
            pytest.fail("a canceled request cannot publish detached facts")
        async with prepared.prepare_epub_content(
            book.files,
            book.read,
            requested_source_id=book.source_ids[0],
            core=True,
            include_sentences=True,
        ):
            pytest.fail("a canceled request cannot publish completed output")

    task = asyncio.create_task(consume())
    try:
        assert await asyncio.to_thread(started.wait, 10)
        task.cancel()
        await asyncio.sleep(0)
        task.cancel()
        await asyncio.sleep(0)
        assert not task.done()
        assert book.budget.used_bytes > 0
        assert list(book.files.workspaces.root.iterdir())
    finally:
        release.set()
        with pytest.raises(asyncio.CancelledError):
            await task
    assert book.files.read_cache.used_bytes == 0
    assert_released(book)
