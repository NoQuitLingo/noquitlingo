# ruff: noqa: F811 -- reuse isolated SQL and byte-adapter fixtures
"""Real item claims/publication fences; native preparation has its own matrix."""

import asyncio
from contextlib import asynccontextmanager
from types import SimpleNamespace

import pytest
from sqlalchemy import func, select

from app.db.pragmas import begin_sqlite_write
from app.models.content.content_orm import SourceItem, SourceItemUnit
from app.models.content.content_parse_report_orm import ContentParseReport
from app.models.content.content_publication_orm import ContentPublication
from app.models.content.library_entry_orm import LibraryEntry
from app.models.core.managed_storage_orm import ManagedObjectPublication
from app.services.content.core.content_payloads import get_source_item_content
from app.services.content.core.content_publications import (
    resolve_content_resource,
    withdraw_content_entry,
)
from app.services.content.index import managed_rebuild as module
from app.services.content.index import managed_rebuild_preparation as preparation
from app.services.content.index.managed_build_candidates import stale_managed_builds
from app.services.content.index.managed_rebuild import ManagedRebuilds
from app.services.content.index.managed_rebuild_repository import (
    claim_managed_rebuild,
    managed_rebuild_status,
)
from app.services.core.managed_storage import StorageError
from tests.helpers.content_publications import publications  # noqa: F401
from tests.helpers.content_publications import (
    publications as base_publications,  # noqa: F401
)
from tests.integration.test_audiobook_managed_import import (
    publications as audio_publications,  # noqa: F401
)
from tests.integration.test_managed_rebuild_preparation import (
    publications as prepared_publications,  # noqa: F401
    _seed,
    _trace_byte_work,
    _state,
    _assert_drained,
)
from tests.helpers.library_runtime import library_database  # noqa: F401
from tests.integration.test_pdf_managed_import import (
    candidate_input,
    publish_scope,
    activate,
)

pytestmark = pytest.mark.integration


async def setup_pdf(publications, tmp_path, *, stale=True):
    files, sessions, ids, _ = publications
    source, output, summary = await candidate_input(publications, tmp_path)
    async with publish_scope(publications, source, output, summary) as candidate:
        publication_id = await activate(sessions, ids[1], candidate)
    if stale:
        await set_policy(sessions, ids[1], "0" * 64)
    return publication_id, candidate


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", ["epub", "converted", "pdf", "comic", "audiobook"])
async def test_db_selected_owner_runs_real_receipt_rebuild_after_input_removal(
    prepared_publications, tmp_path, monkeypatch, kind
):
    from app.config import settings
    from tests.integration.test_comic_managed_import import read_resource

    files, sessions, ids, _ = prepared_publications
    source, _, old, _, expected, _ = await _seed(prepared_publications, tmp_path, kind)
    before = await _state(sessions, ids[1])
    await set_policy(sessions, ids[1], "0" * 64)
    _trace_byte_work(files, sessions, monkeypatch)
    owner = ManagedRebuilds(files, sessions, settings)
    try:
        result = await owner.run(item_id=ids[1])
        assert result == {"considered": 1, "rebuilt": 1, "failed": 0, "skipped": 0}
        assert (await owner.run())["considered"] == 0
    finally:
        await owner.aclose()
    after = await _state(sessions, ids[1])
    assert after[0][:3] == before[0][:3]
    assert [unit[:3] for unit in after[1]] == [unit[:3] for unit in before[1]]
    assert after[0][5]["managed_rebuild"]["status"] == "completed"
    if source.kind == "epub":
        assert (
            after[0][5].get("epub_filename") or after[0][5].get("filename")
        ) == source.filename
    async with sessions() as db:
        reads = [
            await resolve_content_resource(
                db,
                user_id="alice",
                item_id=ids[1],
                resource_key=key,
            )
            for key in expected
        ]
        assert all(read.publication_id != old for read in reads)
    for read in reads:
        assert await read_resource(files, read) == expected[read.resource.key]
    _assert_drained(files)


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", ["epub", "converted"])
async def test_epub_retained_original_must_match_indexed_source_before_byte_work(
    prepared_publications, tmp_path, monkeypatch, kind
):
    from app.config import settings

    files, sessions, ids, _ = prepared_publications
    _, _, old, _, _, _ = await _seed(prepared_publications, tmp_path, kind)
    await set_policy(sessions, ids[1], "0" * 64)
    async with sessions() as db:
        item = await db.get(SourceItem, ids[1])
        checksum = item.checksum
        item.checksum = "sha256:" + "f" * 64
        await db.commit()
    reads = _trace_byte_work(files, sessions, monkeypatch)
    owner = ManagedRebuilds(files, sessions, settings)
    try:
        assert (await owner.run())["failed"] == 1
        assert (await owner.run())["skipped"] == 1
        assert not reads
        assert (await state(sessions, ids[1]))[1] == old
        async with sessions() as db:
            (await db.get(SourceItem, ids[1])).checksum = checksum
            await db.commit()
        # Correcting exact source identity is a relevant change, not replay of a
        # failed byte publication or permission to grant another account access.
        assert (await owner.run())["rebuilt"] == 1
    finally:
        await owner.aclose()
    _assert_drained(files)


@pytest.mark.asyncio
@pytest.mark.parametrize("failure", ["native", "activation"])
async def test_failed_epub_rebuild_retains_diagnostics_and_active_publication(
    prepared_publications, tmp_path, monkeypatch, failure
):
    from app.config import settings
    from app.services.content.core.content_publications import ContentPublicationError

    files, sessions, ids, _ = prepared_publications
    await _seed(prepared_publications, tmp_path, "epub")
    await set_policy(sessions, ids[1], "0" * 64)
    before = await _state(sessions, ids[1])
    if failure == "native":
        native = preparation.run_in_fresh_process

        async def reject(*args, **kwargs):
            await native(*args, **kwargs)
            raise ValueError("candidate rejected after parsing")

        monkeypatch.setattr(preparation, "run_in_fresh_process", reject)
    else:

        async def reject(*args, **kwargs):
            raise ContentPublicationError("content.unit_map_changed")

        monkeypatch.setattr(module, "activate_rebuild", reject)
    owner = ManagedRebuilds(files, sessions, settings)
    try:
        assert (await owner.run(item_id=ids[1]))["failed"] == 1
    finally:
        await owner.aclose()
    after = await _state(sessions, ids[1])
    assert after[0][:5] == before[0][:5]
    assert after[1] == before[1]
    async with sessions() as db:
        report = (await db.scalars(select(ContentParseReport))).one()
        attempt = (await get_source_item_content(db, ids[1])).detail_json[
            "managed_rebuild"
        ]
        assert attempt["status"] == "failed"
        assert attempt["parse_report_id"] == report.id
        assert report.operation_key == attempt["operation_key"]
        assert report.source_item_id == ids[1]
        assert report.report_json["metrics"]["useful_unit_count"] > 0
        assert "parse_report" not in attempt
    _assert_drained(files)


async def set_policy(sessions, item_id, value):
    async with sessions() as db:
        item = await get_source_item_content(db, item_id)
        item.detail_json = {**item.detail_json, "managed_build_policy": value}
        await db.commit()


async def state(sessions, item_id):
    async with sessions() as db:
        item = await get_source_item_content(db, item_id)
        publication = await db.scalar(
            select(ContentPublication.id).where(
                ContentPublication.source_item_id == item_id,
                ContentPublication.state == "active",
            )
        )
        unit = await db.scalar(
            select(SourceItemUnit).where(SourceItemUnit.source_item_id == item_id)
        )
        return dict(item.detail_json), publication, (unit.id, unit.source_id)


@pytest.mark.asyncio
async def test_unchanged_has_no_preparation_or_provider_work(
    publications, tmp_path, monkeypatch
):
    files, sessions, _, provider = publications
    await setup_pdf(publications, tmp_path, stale=False)

    @asynccontextmanager
    async def forbidden(*args, **kwargs):
        pytest.fail("An unchanged policy is not rebuild work")
        yield

    monkeypatch.setattr(preparation, "prepare_managed_rebuild", forbidden)
    owner = ManagedRebuilds(files, sessions, SimpleNamespace())
    before = list(provider.calls)
    try:
        for _ in range(2):
            assert await owner.run(scope="all") == {
                "considered": 0,
                "rebuilt": 0,
                "failed": 0,
                "skipped": 0,
            }
    finally:
        await owner.aclose()
    assert provider.calls == before


@pytest.mark.asyncio
async def test_shared_rebuild_is_once_and_preserves_units_without_granting_membership(
    publications, tmp_path, monkeypatch
):
    files, sessions, ids, _ = publications
    old, candidate = await setup_pdf(publications, tmp_path)
    before = await state(sessions, ids[1])
    calls = []

    @asynccontextmanager
    async def prepared(*args, source, operation_key, **kwargs):
        assert sessions.kw["bind"].pool.checkedout() == 0
        assert source.item_id == ids[1] and source.kind == "pdf"
        assert [read.resource.role for read in source.resources] == ["source"]
        calls.append(operation_key)
        yield candidate

    monkeypatch.setattr(preparation, "prepare_managed_rebuild", prepared)
    owner = ManagedRebuilds(files, sessions, SimpleNamespace())
    try:
        assert (await owner.run(scope="reading"))["rebuilt"] == 1
        assert (await owner.run(scope="all"))["considered"] == 0
    finally:
        await owner.aclose()
    detail, current, unit = await state(sessions, ids[1])
    assert current != old and unit == before[2]
    assert detail["managed_rebuild"]["status"] == "completed"
    assert len(calls) == 1 and calls[0].startswith("rebuild:")
    async with sessions() as db:
        assert list(await db.scalars(select(LibraryEntry.user_id))) == ["alice"]
        admitted = await resolve_content_resource(
            db, user_id="alice", item_id=ids[1], resource_key="document"
        )
        assert admitted.revision == candidate.spec.revision
        assert (await db.get(ContentPublication, old)).state == "retired"


@pytest.mark.asyncio
async def test_failed_recipe_does_not_loop_refresh_restart_or_cache_loss(
    publications, tmp_path, monkeypatch, caplog
):
    files, sessions, ids, _ = publications
    old, _ = await setup_pdf(publications, tmp_path)
    calls = []

    @asynccontextmanager
    async def failed(*args, **kwargs):
        calls.append(kwargs["operation_key"])
        raise ValueError("synthetic secret/path never public or logged")
        yield

    monkeypatch.setattr(preparation, "prepare_managed_rebuild", failed)
    owner = ManagedRebuilds(files, sessions, SimpleNamespace())
    try:
        assert (await owner.run())["failed"] == 1
        assert (await owner.run())["skipped"] == 1
    finally:
        await owner.aclose()
    next_owner = ManagedRebuilds(files, sessions, SimpleNamespace())
    try:
        await next_owner.recover()
        assert (await next_owner.run())["skipped"] == 1
        with pytest.raises(ValueError):
            await next_owner.run(retry_failed=True)
        assert (await next_owner.run(item_id=ids[1], retry_failed=True))["failed"] == 1
        assert calls[0] != calls[1]
        # A relevant input identity change permits one new attempt, not journal replay.
        async with sessions() as db:
            item = await get_source_item_content(db, ids[1])
            item.detail_json = {**item.detail_json, "filename": "new-stable.pdf"}
            await db.commit()
        assert (await next_owner.run())["failed"] == 1
        monkeypatch.setattr(
            preparation.pdf,
            "PDF_IMPORT_BUILD_VERSION",
            preparation.pdf.PDF_IMPORT_BUILD_VERSION + 1,
        )
        assert (await next_owner.run())["failed"] == 1
        assert (await next_owner.run())["skipped"] == 1
    finally:
        await next_owner.aclose()
    assert len(calls) == 4
    detail, current, _ = await state(sessions, ids[1])
    assert current == old and detail["managed_build_policy"] == "0" * 64
    assert detail["managed_rebuild"]["status"] == "failed"
    assert "synthetic secret" not in caplog.text


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "change", ["withdraw", "policy", "recipe", "source", "rollback"]
)
async def test_final_fence_or_rollback_preserves_previous_publication(
    publications, tmp_path, monkeypatch, change
):
    files, sessions, ids, _ = publications
    old, candidate = await setup_pdf(publications, tmp_path)
    before = await state(sessions, ids[1])
    entered, release = asyncio.Event(), asyncio.Event()

    @asynccontextmanager
    async def blocked(*args, **kwargs):
        entered.set()
        await release.wait()
        yield candidate

    monkeypatch.setattr(preparation, "prepare_managed_rebuild", blocked)
    if change == "rollback":
        real = module.activate_rebuild

        async def rollback(*args, **kwargs):
            await real(*args, **kwargs)
            raise RuntimeError("injected post-activation precommit failure")

        monkeypatch.setattr(module, "activate_rebuild", rollback)
    owner = ManagedRebuilds(files, sessions, SimpleNamespace())
    task = asyncio.create_task(owner.run())
    try:
        await asyncio.wait_for(entered.wait(), 10)
        assert sessions.kw["bind"].pool.checkedout() == 0
        async with sessions() as db:
            read = await resolve_content_resource(
                db, user_id="alice", item_id=ids[1], resource_key="document"
            )
            assert read.publication_id == old
        async with sessions() as db:
            if change == "withdraw":
                await withdraw_content_entry(db, item_id=ids[1], user_id="alice")
            elif change == "policy":
                item = await get_source_item_content(db, ids[1])
                item.detail_json = {
                    **item.detail_json,
                    "managed_build_policy": "1" * 64,
                }
            elif change == "recipe":
                monkeypatch.setattr(
                    preparation.pdf,
                    "PDF_IMPORT_BUILD_VERSION",
                    preparation.pdf.PDF_IMPORT_BUILD_VERSION + 1,
                )
            elif change == "source":
                (await db.get(SourceItem, ids[1])).checksum = "sha256:" + "f" * 64
            await db.commit()
        release.set()
        assert (await task)["failed"] == 1
    finally:
        release.set()
        await owner.aclose()
        await asyncio.gather(task, return_exceptions=True)
    detail, current, unit = await state(sessions, ids[1])
    assert current == old and unit == before[2]
    assert detail["managed_rebuild"]["status"] == "failed"
    async with sessions() as db:
        assert (
            await db.scalar(select(func.count()).select_from(ContentPublication)) == 1
        )


@pytest.mark.asyncio
async def test_independent_owners_do_not_prepare_one_shared_item_twice(
    publications, tmp_path, monkeypatch
):
    files, sessions, ids, _ = publications
    _, candidate = await setup_pdf(publications, tmp_path)
    async with sessions() as db:
        db.add(LibraryEntry(user_id="bob", source_item_id=ids[1], status="active"))
        await db.commit()
    entered, release = asyncio.Event(), asyncio.Event()
    calls = []

    @asynccontextmanager
    async def blocked(*args, **kwargs):
        calls.append(kwargs["operation_key"])
        entered.set()
        await release.wait()
        yield candidate

    monkeypatch.setattr(preparation, "prepare_managed_rebuild", blocked)
    a, b = (ManagedRebuilds(files, sessions, SimpleNamespace()) for _ in range(2))
    first = asyncio.create_task(a.run())
    try:
        await asyncio.wait_for(entered.wait(), 10)
        assert (await b.run())["skipped"] == 1
        release.set()
        assert (await first)["rebuilt"] == 1
    finally:
        release.set()
        await a.aclose()
        await b.aclose()
        await asyncio.gather(first, return_exceptions=True)
    assert len(calls) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("phase", ["claim", "preparation"])
async def test_repeated_cancel_drains_ownership_before_failed_record(
    publications, tmp_path, monkeypatch, phase
):
    files, sessions, ids, _ = publications
    old, candidate = await setup_pdf(publications, tmp_path)
    entered, release, draining = (asyncio.Event() for _ in range(3))
    if phase == "claim":
        real = module.claim_managed_rebuild

        async def blocked_claim(*args, **kwargs):
            result = await real(*args, **kwargs)
            entered.set()
            await release.wait()
            return result

        monkeypatch.setattr(module, "claim_managed_rebuild", blocked_claim)

    @asynccontextmanager
    async def blocked(*args, **kwargs):
        try:
            if phase == "preparation":
                entered.set()
                await asyncio.Future()
            yield candidate
        finally:
            draining.set()
            await release.wait()

    monkeypatch.setattr(preparation, "prepare_managed_rebuild", blocked)
    owner = ManagedRebuilds(files, sessions, SimpleNamespace())
    task = asyncio.create_task(owner.run())
    try:
        await asyncio.wait_for(entered.wait(), 10)
        task.cancel()
        if phase == "preparation":
            await asyncio.wait_for(draining.wait(), 10)
            assert sessions.kw["bind"].pool.checkedout() == 0
        task.cancel()
        await asyncio.sleep(0)
        assert not task.done()
        release.set()
        with pytest.raises(asyncio.CancelledError):
            await task
    finally:
        release.set()
        await owner.aclose()
        await asyncio.gather(task, return_exceptions=True)
    detail, current, _ = await state(sessions, ids[1])
    assert current == old and detail["managed_rebuild"]["status"] == "failed"
    assert sessions.kw["bind"].pool.checkedout() == 0 and not owner._tasks


@pytest.mark.asyncio
async def test_startup_abandons_only_exact_rebuild_intents_without_retry(
    publications, tmp_path
):
    files, sessions, ids, provider = publications
    old, _ = await setup_pdf(publications, tmp_path)
    op = "rebuild:" + "a" * 32
    async with sessions() as db:
        if db.get_bind().dialect.name == "sqlite":
            await begin_sqlite_write(db)
        page = await stale_managed_builds(db, scope="all")
        assert await claim_managed_rebuild(
            db, candidate=page.candidates[0], operation_key=op
        )
        await db.commit()
    path = tmp_path / "interrupted.bin"
    path.write_bytes(b"owned incomplete build output")
    known = "pdf-import:" + op + ":" + "b" * 64
    unknown = "pdf-import:rebuild:operator-owned:unrecognized"
    for operation in (known, unknown):
        await files.publish(
            path, operation_key=operation, content_type="application/octet-stream"
        )
    calls = list(provider.calls)
    owner = ManagedRebuilds(files, sessions, SimpleNamespace())
    try:
        assert await owner.recover() == 1
        assert (await owner.run())["skipped"] == 1
    finally:
        await owner.aclose()
    assert provider.calls == calls
    detail, current, _ = await state(sessions, ids[1])
    assert current == old and detail["managed_rebuild"]["status"] == "failed"
    async with sessions() as db:
        states = dict(
            (
                await db.execute(
                    select(
                        ManagedObjectPublication.operation_key,
                        ManagedObjectPublication.state,
                    ).where(
                        ManagedObjectPublication.operation_key.in_((known, unknown))
                    )
                )
            ).all()
        )
    assert states == {known: "released", unknown: "ready"}


@pytest.mark.asyncio
async def test_account_status_never_reports_another_library_or_raw_error(
    publications, tmp_path, monkeypatch
):
    files, sessions, _, _ = publications
    await setup_pdf(publications, tmp_path)

    @asynccontextmanager
    async def failed(*args, **kwargs):
        raise RuntimeError("secret provider context")
        yield

    monkeypatch.setattr(preparation, "prepare_managed_rebuild", failed)
    owner = ManagedRebuilds(files, sessions, SimpleNamespace())
    try:
        await owner.run()
    finally:
        await owner.aclose()
    async with sessions() as db:
        a = await managed_rebuild_status(db, user_id="alice", scope="reading")
        b = await managed_rebuild_status(db, user_id="bob", scope="reading")
        anonymous = await managed_rebuild_status(db, user_id="", scope="reading")
    assert a["stats"] == {"running": 0, "failed": 1} and a["status"] == "failed"
    assert a["last_error"] is None
    assert b["stats"] == anonymous["stats"] == {"running": 0, "failed": 0}
    assert b["status"] == anonymous["status"] == "idle"


@pytest.mark.asyncio
async def test_shutdown_stops_waiters_and_drains_active_work(
    publications, tmp_path, monkeypatch
):
    files, sessions, _, _ = publications
    await setup_pdf(publications, tmp_path)
    entered, release, draining = (asyncio.Event() for _ in range(3))

    @asynccontextmanager
    async def blocked(*args, **kwargs):
        try:
            entered.set()
            await asyncio.Future()
            yield
        finally:
            draining.set()
            await release.wait()

    monkeypatch.setattr(preparation, "prepare_managed_rebuild", blocked)
    owner = ManagedRebuilds(files, sessions, SimpleNamespace())
    tasks = [asyncio.create_task(owner.run(scope="reading"))]
    close = None
    try:
        await asyncio.wait_for(entered.wait(), 10)
        tasks.extend(asyncio.create_task(owner.run(scope="all")) for _ in range(2))
        await asyncio.sleep(0)
        with pytest.raises(StorageError, match="storage.busy"):
            await owner.run()
        close = asyncio.create_task(owner.aclose())
        await asyncio.wait_for(draining.wait(), 10)
        close.cancel()
        await asyncio.sleep(0)
        close.cancel()
        assert not close.done()
        with pytest.raises(StorageError, match="storage.closed"):
            await owner.run()
    finally:
        release.set()
        if close is not None:
            with pytest.raises(asyncio.CancelledError):
                await close
        await owner.aclose()
        await asyncio.gather(*tasks, return_exceptions=True)
    assert not owner._tasks and sessions.kw["bind"].pool.checkedout() == 0
