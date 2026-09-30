# ruff: noqa: F811 -- shared parameterized fixture owners
"""Context byte/cache ownership only; no chapter delivery HTTP is wired here."""

import asyncio
from contextlib import AsyncExitStack
from dataclasses import replace
import hashlib
import json
import threading

import pytest

from app.services.content.core.content_publications import withdraw_content_entry
from app.services.content.core.managed_resource_read import read_resource_bytes
from app.services.content.reading.epub_delivery_context import (
    core_context_key,
    read_core_context,
)
from app.services.content.reading.epub_delivery_projection import (
    EpubCoreProjectionError,
    MAX_INPUT_BYTES,
    project_context_core,
)
from app.services.content.reading.managed_epub_read import (
    recheck_managed_epub_read,
    resolve_managed_epub_read,
)
from app.services.core.observability import ApplicationError
from tests.integration.test_content_publications import publications  # noqa: F401
from tests.integration.test_epub_read_ahead_routes import (  # noqa: F401
    physical_range,
    reader_book,
)
from tests.integration.test_library_entries import library_database  # noqa: F401

pytestmark = pytest.mark.integration
DEPLOYMENT = "fixture-deployment-one"


@pytest.mark.asyncio
async def test_context_reads_two_resources_then_reuses_across_chapters_with_live_fences(
    reader_book, monkeypatch
):
    from app.services.content.reading import epub_delivery_context as owner

    book = reader_book
    projections = []
    prepare = owner.prepare_core_context

    def checked(*args, **kwargs):
        assert book.sessions.kw["bind"].pool.checkedout() == 0
        projections.append(threading.get_ident())
        return prepare(*args, **kwargs)

    monkeypatch.setattr(owner, "prepare_core_context", checked)
    bodies = []
    for index in (0, 1):
        async with book.sessions() as db:
            read = await resolve_managed_epub_read(
                db, user_id="alice", source_id=book.source_ids[index]
            )
        async with read_core_context(
            book.files, read, deployment_id=DEPLOYMENT
        ) as context:
            assert context.sha256 == hashlib.sha256(context.body).hexdigest()
            bodies.append(context.body)
            async with book.sessions() as db:
                await recheck_managed_epub_read(db, user_id="alice", read=read)
    assert bodies[0] is bodies[1]
    assert len(projections) == 1 and projections[0] != threading.get_ident()
    assert book.opens == [
        physical_range(book.reads[0].directory),
        physical_range(book.reads[0].package),
    ]
    # Selected chapter remains a separate exact read, not a context dependency.
    async with AsyncExitStack() as inputs:
        read = book.reads[1]
        chapter = await inputs.enter_async_context(
            read_resource_bytes(book.files, read.chapter, maximum=MAX_INPUT_BYTES)
        )
        body = await book.files.work.run(
            project_context_core,
            bodies[1],
            chapter,
            artifact_key=book.artifact_key,
            item_id=book.item_id,
            filename=read.indexed.filename,
            chapter_index=1,
            source_id=read.source_id,
            requested_source_id=read.source_id,
            classification_sentence_count=read.indexed.classification_sentence_count,
            include_sentences=True,
        )
        assert json.loads(body) == book.expected[1]
    assert book.opens[-1] == physical_range(read.chapter)
    before = list(book.opens)
    async with book.sessions() as db:
        await withdraw_content_entry(db, user_id="alice", item_id=book.item_id)
        await db.commit()
    # Cached bytes cannot admit an account, and the exact post-work fence rejects
    # withdrawal. Test uses the actual existing owner, not a cached permission.
    async with book.sessions() as db:
        with pytest.raises(ApplicationError):
            await recheck_managed_epub_read(db, user_id="alice", read=read)
    assert book.opens == before
    assert len(projections) == 1


@pytest.mark.asyncio
async def test_context_key_binds_shared_maps_not_chapter_filename_or_account(
    reader_book,
):
    book = reader_book
    read = book.reads[0]
    key = core_context_key(read, deployment_id=DEPLOYMENT)
    assert key == core_context_key(book.reads[1], deployment_id=DEPLOYMENT)
    assert key != core_context_key(read, deployment_id="fixture-deployment-two")
    assert key == core_context_key(
        replace(read, indexed=replace(read.indexed, filename="renamed.epub")),
        deployment_id=DEPLOYMENT,
    )
    assert key != core_context_key(
        replace(read, directory=replace(read.directory, object_sha256="f" * 64)),
        deployment_id=DEPLOYMENT,
    )
    with pytest.raises(EpubCoreProjectionError) as raised:
        core_context_key(
            replace(read, package=replace(read.package, publication_id="foreign")),
            deployment_id=DEPLOYMENT,
        )
    assert not raised.value.profile
    with pytest.raises(EpubCoreProjectionError) as raised:
        core_context_key(
            replace(
                read, directory=replace(read.directory, object_size=MAX_INPUT_BYTES)
            ),
            deployment_id=DEPLOYMENT,
        )
    assert raised.value.profile
    assert book.opens == []


@pytest.mark.asyncio
async def test_context_last_waiter_cancellation_drains_projection_before_release(
    reader_book, monkeypatch
):
    from app.services.content.reading import epub_delivery_context as owner

    book = reader_book
    started = asyncio.Event()
    release = threading.Event()
    loop = asyncio.get_running_loop()
    prepare = owner.prepare_core_context

    def held(*args, **kwargs):
        loop.call_soon_threadsafe(started.set)
        assert release.wait(10)
        return prepare(*args, **kwargs)

    monkeypatch.setattr(owner, "prepare_core_context", held)

    async def consume():
        async with read_core_context(
            book.files, book.reads[0], deployment_id=DEPLOYMENT
        ):
            pytest.fail("retired consumer must not receive a context")

    task = asyncio.create_task(consume())
    try:
        await asyncio.wait_for(started.wait(), 10)
        charged = book.files.read_cache.used_bytes
        # Raw immutable bytes and projection work remain charged; the completed
        # storage loads no longer need provider-object leases during pure work.
        assert charged > 2 * 1024 * 1024
        assert book.files.read_cache._fills == 1
        assert book.files.read_cache._users >= 3
        task.cancel()
        for _ in range(3):
            await asyncio.sleep(0)
            task.cancel()
        assert not task.done()
        assert book.files.read_cache.used_bytes == charged
        assert book.files.read_cache._fills == 1
    finally:
        task.cancel()
        release.set()
        with pytest.raises(asyncio.CancelledError):
            await task
    assert not book.files._readers
    assert book.files.read_cache.used_bytes == book.files.read_cache._retained
    assert not any(
        key[0] == "epub-core-context-v1" for key in book.files.read_cache._entries
    )


@pytest.mark.asyncio
async def test_context_failure_never_retains_partial_projection(
    reader_book, monkeypatch
):
    from app.services.content.reading import epub_delivery_context as owner

    book = reader_book

    def fail(*args, **kwargs):
        raise EpubCoreProjectionError()

    monkeypatch.setattr(owner, "prepare_core_context", fail)
    with pytest.raises(EpubCoreProjectionError) as raised:
        async with read_core_context(
            book.files, book.reads[0], deployment_id=DEPLOYMENT
        ):
            pytest.fail("incomplete context cannot escape")
    assert not raised.value.profile
    assert not book.files._readers
    assert book.files.read_cache.used_bytes == book.files.read_cache._retained
    assert not any(
        key[0] == "epub-core-context-v1" for key in book.files.read_cache._entries
    )
