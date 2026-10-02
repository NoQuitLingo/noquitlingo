# ruff: noqa: F811 -- shared parameterized SQL/publication fixture owners
"""Three-resource state preparation across caller-owned SQL and optional windows."""

import asyncio
from contextlib import AsyncExitStack
from dataclasses import replace
from itertools import chain
from pathlib import Path
import re
import threading

import pytest
from sqlalchemy import text

from app.api.routers.content_interfaces.content_bundle import (
    _get_sentence_texts_from_bundle_payload,
)
from app.services.content.core.bundle_projection import build_core_bundle_payload
from app.services.content.core.managed_resource_read import decoded_size
from app.services.content.reading import epub_prepared_read as prepared
from app.services.content.reading import epub_state_inputs as state
from app.services.content.reading import managed_epub_read
from app.services.content_providers.epub.artifact_codec import EpubArtifactCodecError
from app.services.content_providers.epub_provider import EpubProvider
from app.services.core.managed_storage import StorageError
from app.services.learning.sentence_study_service import sentence_study_service
from tests.helpers.epub_fixtures import (
    EpubDocument,
    EpubFixtureSpec,
    EpubResource,
    write_epub_fixture,
)
from tests.integration import test_epub_managed_import as import_fixtures
from tests.integration.test_content_publications import publications  # noqa: F401
from tests.integration.test_epub_prepared_read import (
    assert_released,
    prepared_book,  # noqa: F401
)
from tests.integration.test_library_entries import library_database  # noqa: F401
from tests.integration.test_managed_epub_aliases import managed_book  # noqa: F401

pytestmark = pytest.mark.integration


@pytest.fixture(autouse=True)
def image_only_source(request, monkeypatch):
    """Change only the import input for the empty/noneligible ownership case."""
    if not getattr(request, "param", False):
        return
    original = import_fixtures.image_book

    def image_book(path, **kwargs):
        source, image = original(path, **kwargs)
        write_epub_fixture(
            source,
            EpubFixtureSpec(
                documents=[
                    EpubDocument(
                        item_id="picture",
                        href="Text/picture.xhtml",
                        title="Picture",
                        body='<img src="../Images/cover.png" alt="An illustration"/>',
                    )
                ],
                resources=[
                    EpubResource(
                        item_id="cover",
                        href="Images/cover.png",
                        data=image,
                        media_type="image/png",
                    )
                ],
                cover_id="cover",
            ),
        )
        return source, image

    monkeypatch.setattr(import_fixtures, "image_book", image_book)


def assert_owned_workspaces(book, expected):
    entries = set(book.files.workspaces.root.iterdir())
    assert {path for path in entries if path.is_dir()} == expected
    guards = entries - expected
    assert len(guards) == len(expected)
    for guard in guards:
        assert re.fullmatch(r"\.exposed-[0-9a-f]{32}", guard.name)
        assert guard.is_file() and not guard.is_symlink()
        assert guard.stat().st_nlink == 1
        assert guard.read_bytes() == b"native-lifetime-unknown-v1\n"


def assert_raw_only(book, inputs, baseline):
    assert book.files.read_cache.used_bytes == baseline
    assert_owned_workspaces(book, {inputs.raw})
    assert {path.name for path in inputs.raw.iterdir()} == {
        "directory",
        "package",
        "article",
    }
    assert book.budget.used_bytes == max(
        1,
        sum(
            decoded_size(resource)
            for resource in (book.read.directory, book.read.package, book.read.chapter)
        ),
    )
    assert book.files.work._resources == 1
    assert book.files.work._admitted == 0
    assert not book.files._readers


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "anchor,resume,expected_anchor,expected_source",
    [
        (None, None, 0, "start"),
        (1, {"kind": "sentence", "index": 2}, 1, "client_hint"),
        (None, {"kind": "sentence", "index": 2}, 2, "server_resume"),
    ],
)
async def test_facts_sql_and_window_share_three_reads_and_only_own_finished_files(
    prepared_book, monkeypatch, anchor, resume, expected_anchor, expected_source
):
    book = prepared_book
    async with AsyncExitStack() as stack:
        bundle = await managed_epub_read.epub_bundle(book.files, book.read, stack)
        payload = build_core_bundle_payload(bundle, include_sentences=True)
        expected_texts = _get_sentence_texts_from_bundle_payload(payload)
    expected_facts = await prepared.prepare_epub_facts(book.files, book.read)
    baseline = book.files.read_cache.used_bytes
    opened = []
    original = book.files.storage.open_read

    def open_read(receipt, *, start=None, end=None):
        assert book.sessions.kw["bind"].pool.checkedout() == 0
        opened.append((receipt.sha256, start, end))
        return original(receipt, start=start, end=end)

    def forbidden(*args, **kwargs):
        raise AssertionError(
            "no whole-model hydration, provider, content or TOC output"
        )

    monkeypatch.setattr(book.files.storage, "open_read", open_read)
    monkeypatch.setattr(book.files, "materialize", forbidden)
    monkeypatch.setattr(managed_epub_read, "_project", forbidden)
    for name in ("_load_epub", "_load_access_epub", "project_admitted_article"):
        monkeypatch.setattr(EpubProvider, name, forbidden)
    monkeypatch.setattr(prepared, "project_article", forbidden)
    monkeypatch.setattr(prepared, "JsonWriter", forbidden)
    monkeypatch.setattr(
        "app.services.content_providers.epub.article_projection.project_toc", forbidden
    )

    async with state.prepare_epub_state_inputs(book.files, book.read) as inputs:
        assert inputs.facts == expected_facts
        assert inputs.facts.collocation_eligible
        assert_raw_only(book, inputs, baseline)
        raw_charge = book.budget.used_bytes
        # A real SQL phase is caller-owned and sees neither indexes nor read RAM.
        async with book.sessions() as db:
            await managed_epub_read.recheck_managed_epub_read(
                db, user_id="alice", read=book.read
            )
            assert await db.scalar(text("SELECT 1")) == 1
            assert_raw_only(book, inputs, baseline)
        assert book.sessions.kw["bind"].pool.checkedout() == 0

        async with state.prepare_epub_sentence_window(
            book.files,
            inputs,
            anchor_hint=anchor,
            resume_anchor=resume,
            cache_key_for_chunks=sentence_study_service.get_collocation_cache_key_chunks,
        ) as output:
            window = output.window
            assert window is not None
            assert (window.anchor_index, window.anchor_source) == (
                expected_anchor,
                expected_source,
            )
            assert window.sentence_count == len(expected_texts)
            selected = expected_texts[window.start_index : window.end_index + 1]
            encoded = output.path.read_bytes()
            assert encoded.decode("utf-8") == "".join(selected)
            assert output.size == len(encoded) == sum(s.size for s in window.sentences)
            assert len(window.sentences) == len(selected) <= 24
            for sentence in window.sentences:
                actual = encoded[
                    sentence.offset : sentence.offset + sentence.size
                ].decode("utf-8")
                assert actual == expected_texts[sentence.sentence_index]
                assert (
                    sentence.cache_key
                    == sentence_study_service.get_collocation_cache_key(actual)
                )
            assert book.files.read_cache.used_bytes == baseline
            assert_owned_workspaces(book, {inputs.raw, output.path.parent})
            assert list(output.path.parent.iterdir()) == [output.path]
            assert book.budget.used_bytes == raw_charge + max(
                1, inputs.sizes[2].byte_count
            )
            assert book.files.work._resources == 2
            assert book.files.work._admitted == 0
            assert not book.files._readers
            # Finished descriptors/paths, not worker-owned open handles, cross SQL.
            async with book.sessions() as db:
                assert await db.scalar(text("SELECT 1")) == 1
                assert book.files.read_cache.used_bytes == baseline
        assert not output.path.exists()
        assert_raw_only(book, inputs, baseline)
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
    assert not inputs.raw.exists()
    assert book.files.read_cache.used_bytes == baseline
    assert_released(book)


@pytest.mark.asyncio
@pytest.mark.parametrize("image_only_source", [True], indirect=True)
async def test_empty_noneligible_article_keeps_eligibility_with_the_caller(
    prepared_book,
):
    book = prepared_book

    def forbidden(_chunks):
        pytest.fail("no collocation key is needed for an empty window")

    async with state.prepare_epub_state_inputs(book.files, book.read) as inputs:
        assert not inputs.facts.collocation_eligible
        assert inputs.facts.page_progress
        assert inputs.facts.sentence_count == 0
        assert_raw_only(book, inputs, 0)
        # Production callers can skip this phase from facts alone. Even if asked,
        # this owner handles an empty selection without pretending it is prose.
        async with state.prepare_epub_sentence_window(
            book.files, inputs, cache_key_for_chunks=forbidden
        ) as output:
            assert output.window is None
            assert output.size == 0
            assert output.path.read_bytes() == b""
            assert book.files.read_cache.used_bytes == 0
            assert_owned_workspaces(book, {inputs.raw, output.path.parent})
            assert list(output.path.parent.iterdir()) == [output.path]
        assert not output.path.exists()
        assert_raw_only(book, inputs, 0)
    assert_released(book)


@pytest.mark.asyncio
async def test_invalid_article_binding_is_rejected_before_window_or_sql_use(
    prepared_book, monkeypatch
):
    book = prepared_book

    def forbidden(*args, **kwargs):
        pytest.fail("uninspected content cannot reach the sentence kernel")

    monkeypatch.setattr(state, "write_sentence_window", forbidden)
    invalid = replace(book.read, source_id=book.source_ids[1])
    with pytest.raises(EpubArtifactCodecError):
        async with state.prepare_epub_state_inputs(book.files, invalid):
            pytest.fail("facts must validate the canonical article binding")
    assert book.files.read_cache.used_bytes == 0
    assert_released(book)


@pytest.mark.asyncio
@pytest.mark.parametrize("stage", ["raw", "_measure", "_inspect"])
async def test_input_faults_release_partial_spool_indexes_and_ram(
    prepared_book, monkeypatch, stage
):
    book = prepared_book
    if stage == "raw":
        original = prepared.write_resource

        async def fail(*args, **kwargs):
            await original(*args, **kwargs)
            raise StorageError("storage.local_io_failed")

        monkeypatch.setattr(prepared, "write_resource", fail)
    else:
        original = getattr(prepared, stage)

        def fail(*args, **kwargs):
            assert book.files.read_cache.used_bytes == prepared._PROJECT_RAM
            original(*args, **kwargs)
            raise StorageError("storage.local_io_failed")

        monkeypatch.setattr(prepared, stage, fail)
    with pytest.raises(StorageError, match="storage.local_io_failed"):
        async with state.prepare_epub_state_inputs(book.files, book.read):
            pytest.fail("failed inputs cannot be yielded")
    assert book.files.read_cache.used_bytes == 0
    assert_released(book)


@pytest.mark.asyncio
@pytest.mark.parametrize("failure", ["scratch", "output", "ram", "writer"])
async def test_window_faults_leave_only_original_raw_owner_until_inputs_exit(
    prepared_book, monkeypatch, failure
):
    book = prepared_book
    async with state.prepare_epub_state_inputs(book.files, book.read) as inputs:
        raw_charge = book.budget.used_bytes
        article = inputs.sizes[2]
        cache_key = sentence_study_service.get_collocation_cache_key_chunks
        expected_code = "storage.capacity_exhausted"
        if failure in {"scratch", "output"}:
            monkeypatch.setattr(
                book.budget,
                "total_bytes",
                raw_charge
                + article.index_bytes
                + (max(1, article.byte_count) if failure == "output" else 0)
                - 1,
            )
        elif failure == "ram":
            monkeypatch.setattr(
                book.files.read_cache, "_total", prepared._PROJECT_RAM - 1
            )
            expected_code = "storage.busy"
        else:
            expected_code = "storage.local_io_failed"

            def cache_key(chunks):
                assert next(chunks)  # Fail after writing a private output prefix.
                assert book.files.read_cache.used_bytes == prepared._PROJECT_RAM
                directories = {
                    path
                    for path in book.files.workspaces.root.iterdir()
                    if path.is_dir()
                }
                assert len(directories) == 3
                assert_owned_workspaces(book, directories)
                raise StorageError(expected_code)

        with pytest.raises(StorageError) as caught:
            async with state.prepare_epub_sentence_window(
                book.files, inputs, cache_key_for_chunks=cache_key
            ):
                pytest.fail("partial or unadmitted output cannot be yielded")
        assert caught.value.code == expected_code
        assert_raw_only(book, inputs, 0)
    assert not inputs.raw.exists()
    assert_released(book)


@pytest.mark.asyncio
@pytest.mark.parametrize("phase", ["inputs", "window"])
async def test_consumer_faults_reclaim_every_owner(prepared_book, phase):
    book = prepared_book
    with pytest.raises(RuntimeError, match="consumer failed"):
        async with state.prepare_epub_state_inputs(book.files, book.read) as inputs:
            if phase == "inputs":
                raise RuntimeError("consumer failed")
            async with state.prepare_epub_sentence_window(
                book.files,
                inputs,
                cache_key_for_chunks=sentence_study_service.get_collocation_cache_key_chunks,
            ):
                raise RuntimeError("consumer failed")
    assert book.files.read_cache.used_bytes == 0
    assert_released(book)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "stage,worker_fails",
    [("_measure", False), ("_inspect", False), ("writer", False), ("writer", True)],
)
async def test_repeated_cancellation_drains_work_with_all_live_admission_intact(
    prepared_book, monkeypatch, stage, worker_fails
):
    book = prepared_book
    started, release = threading.Event(), threading.Event()
    loop_thread = threading.get_ident()
    handles = []

    def wait_for_release():
        assert threading.get_ident() != loop_thread
        assert book.sessions.kw["bind"].pool.checkedout() == 0
        assert book.files.read_cache.used_bytes == prepared._PROJECT_RAM
        started.set()
        assert release.wait(15)
        if worker_fails:
            raise StorageError("storage.local_io_failed")

    if stage == "writer":
        original = state.write_sentence_window

        def blocked(index, destination, **kwargs):
            handles.extend([index, destination])
            assert index.source.name == "article"
            assert index.path.parent != Path(destination.name).parent

            def cache_key(chunks):
                first = next(chunks)  # Writer has live index and partial output.
                wait_for_release()
                return sentence_study_service.get_collocation_cache_key_chunks(
                    chain((first,), chunks)
                )

            kwargs["cache_key_for_chunks"] = cache_key
            return original(index, destination, **kwargs)

        monkeypatch.setattr(state, "write_sentence_window", blocked)
    else:
        original = getattr(prepared, stage)

        def blocked(*args, **kwargs):
            wait_for_release()
            return original(*args, **kwargs)

        monkeypatch.setattr(prepared, stage, blocked)

    async def consume():
        async with state.prepare_epub_state_inputs(book.files, book.read) as inputs:
            assert stage == "writer", "a canceled inspection cannot yield inputs"
            async with state.prepare_epub_sentence_window(
                book.files,
                inputs,
                cache_key_for_chunks=sentence_study_service.get_collocation_cache_key_chunks,
            ):
                pytest.fail("a canceled writer cannot yield output")

    task = asyncio.create_task(consume())
    try:
        assert await asyncio.to_thread(started.wait, 15)
        owned = set(book.files.workspaces.root.iterdir())
        reserved = book.budget.used_bytes
        directories = {path for path in owned if path.is_dir()}
        assert len(directories) == {"_measure": 1, "_inspect": 2, "writer": 3}[stage]
        assert_owned_workspaces(book, directories)
        if handles:
            index, destination = handles
            assert Path(destination.name).stat().st_size > 0 and not destination.closed
            assert index.path.exists()
        task.cancel()
        await asyncio.sleep(0)
        task.cancel()
        await asyncio.sleep(0)
        assert not task.done()
        assert book.budget.used_bytes == reserved > 0
        assert set(book.files.workspaces.root.iterdir()) == owned
        assert book.files.read_cache.used_bytes == prepared._PROJECT_RAM
        assert book.sessions.kw["bind"].pool.checkedout() == 0
        async with book.sessions() as db:
            assert await db.scalar(text("SELECT 1")) == 1
    finally:
        release.set()
        with pytest.raises(asyncio.CancelledError):
            await task
    if handles:
        index, destination = handles
        assert index.connection is None and not index._handles
        assert destination.closed
    assert book.files.read_cache.used_bytes == 0
    assert_released(book)


@pytest.mark.asyncio
@pytest.mark.parametrize("phase", ["inputs", "window"])
async def test_repeated_consumer_cancellation_drains_blocked_workspace_cleanup(
    prepared_book, monkeypatch, phase
):
    book = prepared_book
    ready = asyncio.Event()
    deleting, release = threading.Event(), threading.Event()
    original = book.files.workspaces._delete

    def blocked_delete(workspace):
        if ready.is_set() and not deleting.is_set():
            deleting.set()
            assert release.wait(15)
        original(workspace)

    monkeypatch.setattr(book.files.workspaces, "_delete", blocked_delete)

    async def consume():
        async with state.prepare_epub_state_inputs(book.files, book.read) as inputs:
            if phase == "inputs":
                ready.set()
                await asyncio.Event().wait()
            async with state.prepare_epub_sentence_window(
                book.files,
                inputs,
                cache_key_for_chunks=sentence_study_service.get_collocation_cache_key_chunks,
            ):
                ready.set()
                await asyncio.Event().wait()

    task = asyncio.create_task(consume())
    try:
        await asyncio.wait_for(ready.wait(), 15)
        owned = set(book.files.workspaces.root.iterdir())
        reserved = book.budget.used_bytes
        directories = {path for path in owned if path.is_dir()}
        assert len(directories) == (1 if phase == "inputs" else 2)
        assert_owned_workspaces(book, directories)
        assert book.files.read_cache.used_bytes == 0
        task.cancel()
        assert await asyncio.to_thread(deleting.wait, 15)
        task.cancel()
        await asyncio.sleep(0)
        task.cancel()
        await asyncio.sleep(0)
        assert not task.done()
        assert set(book.files.workspaces.root.iterdir()) == owned
        assert book.budget.used_bytes == reserved > 0
        assert book.files.read_cache.used_bytes == 0
    finally:
        release.set()
        with pytest.raises(asyncio.CancelledError):
            await task
    assert_released(book)
