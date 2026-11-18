from __future__ import annotations

import asyncio
from pathlib import Path
import os
import tempfile
from threading import Event

import psutil
import pytest

from app.services.core import storage_workspace
from app.services.core.managed_storage import (
    FilesystemObjectStore,
    ManagedStorage,
    StorageError,
    fingerprint,
)
from app.services.core.process_isolation import (
    FreshProcessLimitError,
    run_in_fresh_process,
)
from app.services.core.process_workspace import ProcessWorkspace, inspect_workspace
from app.services.core.storage_materialization import (
    DiskBudget,
    StorageMaterializations,
)
from app.services.core.storage_work import StorageWork
from app.services.core.storage_workspace import StorageWorkspaces
from tests.helpers.workspace_worker_fixtures import (
    native_writer,
    scratch_locations,
    write_fast,
)


def test_completed_intake_shrinks_once_and_preserves_shared_free_space_accounting(
    tmp_path,
):
    budget = DiskBudget(
        tmp_path, total_bytes=100, min_free_bytes=10, free_bytes=lambda _: 110
    )
    intake = budget.reserve(80)
    with pytest.raises(StorageError, match="storage.invalid_request"):
        intake.finish(81)
    assert budget.used_bytes == 80
    intake.finish(12)
    assert intake.size == budget.used_bytes == 12
    with pytest.raises(StorageError, match="storage.invalid_request"):
        intake.finish(12)
    other = budget.reserve(88)
    assert budget.used_bytes == 100
    other.release()
    intake.release()
    intake.release()
    assert budget.used_bytes == 0


@pytest.mark.asyncio
async def test_preparation_and_materialization_share_budget_and_evict_only_idle(
    tmp_path,
):
    store = ManagedStorage(FilesystemObjectStore(tmp_path / "objects"))
    source = tmp_path / "source"
    source.write_bytes(b"abcd")
    receipt = store.publish(
        source, store.prepare(fingerprint(source), "application/octet-stream")
    )
    budget = DiskBudget(tmp_path, total_bytes=10, min_free_bytes=0)
    async with StorageWork() as work:
        cache = StorageMaterializations(tmp_path / "cache", budget, store, work)
        workspaces = StorageWorkspaces(
            tmp_path / "work", budget, work, materializations=cache
        )
        try:
            async with cache.acquire(receipt) as active:
                with pytest.raises(StorageError, match="storage.capacity_exhausted"):
                    async with workspaces.acquire(7):
                        pytest.fail("active cache was evicted")
                assert active.read_bytes() == b"abcd"
                async with workspaces.acquire(6) as preparation:
                    assert budget.used_bytes == 10
                    assert preparation.root.is_dir()
                    with pytest.raises(
                        StorageError, match="storage.capacity_exhausted"
                    ):
                        async with workspaces.acquire(1):
                            pytest.fail("another active preparation was evicted")
            async with workspaces.acquire(7) as preparation:
                assert not active.exists()
                assert budget.used_bytes == 7
                (preparation.root / "candidate").write_bytes(b"abc")
            assert not preparation.root.exists()
            assert budget.used_bytes == 0
        finally:
            await workspaces.aclose()
            await cache.aclose()
    store.close()


@pytest.mark.asyncio
async def test_shutdown_waits_for_preparation_and_rejects_new_work(tmp_path):
    budget = DiskBudget(tmp_path, total_bytes=1024, min_free_bytes=0)
    async with StorageWork() as work:
        spaces = StorageWorkspaces(tmp_path / "work", budget, work)
        async with spaces.acquire(512) as workspace:
            close = asyncio.create_task(spaces.aclose())
            await asyncio.sleep(0)
            close.cancel()
            await asyncio.sleep(0)
            close.cancel()
            await asyncio.sleep(0)
            assert not close.done()
            assert workspace.root.exists()
            with pytest.raises(StorageError, match="storage.closed"):
                async with spaces.acquire(1):
                    pass
        with pytest.raises(asyncio.CancelledError):
            await close
        assert not workspace.root.exists()
        assert not spaces.root.exists()
        assert budget.used_bytes == 0


@pytest.mark.asyncio
async def test_cancellation_during_workspace_cleanup_drains_and_remains_canceled(
    tmp_path, monkeypatch
):
    budget = DiskBudget(tmp_path, total_bytes=1024, min_free_bytes=0)
    entered, release = Event(), Event()
    async with StorageWork() as work:
        spaces = StorageWorkspaces(tmp_path / "work", budget, work)
        delete = spaces._delete

        def blocked_delete(workspace):
            entered.set()
            assert release.wait(5)
            delete(workspace)

        monkeypatch.setattr(spaces, "_delete", blocked_delete)

        async def prepare():
            async with spaces.acquire(512):
                pass

        task = asyncio.create_task(prepare())
        try:
            assert await asyncio.to_thread(entered.wait, 5)
            task.cancel()
            await asyncio.sleep(0)
            task.cancel()
            await asyncio.sleep(0)
            assert not task.done()
            assert budget.used_bytes == 512
        finally:
            release.set()
            with pytest.raises(asyncio.CancelledError):
                await task
            await spaces.aclose()
        assert budget.used_bytes == 0


@pytest.mark.asyncio
async def test_saturated_worker_cannot_abandon_workspace_cleanup(tmp_path, monkeypatch):
    budget = DiskBudget(tmp_path, total_bytes=1024, min_free_bytes=0)
    worker_entered, release_worker = Event(), Event()
    prepared, exit_scope, cleanup_waiting = (asyncio.Event() for _ in range(3))
    async with StorageWork(workers=1, queued=0, queue_timeout=0.01) as work:
        spaces = StorageWorkspaces(tmp_path / "work", budget, work)
        original_close = work._close_owned

        async def observed_close(*args):
            cleanup_waiting.set()
            await original_close(*args)

        monkeypatch.setattr(work, "_close_owned", observed_close)
        workspace = None

        async def prepare():
            nonlocal workspace
            async with spaces.acquire(512) as workspace:
                (workspace.root / "candidate").write_bytes(b"candidate")
                prepared.set()
                await exit_scope.wait()

        def occupy():
            worker_entered.set()
            assert release_worker.wait(5)

        task = asyncio.create_task(prepare())
        blocker = None
        try:
            await asyncio.wait_for(prepared.wait(), 5)
            blocker = asyncio.create_task(work.run(occupy))
            assert await asyncio.to_thread(worker_entered.wait, 5)
            exit_scope.set()
            await asyncio.wait_for(cleanup_waiting.wait(), 5)
            task.cancel()
            await asyncio.sleep(0)
            task.cancel()
            await asyncio.sleep(0.03)  # Past the foreground queue deadline.
            assert not task.done()
            assert workspace.root.exists() and budget.used_bytes == 512
            release_worker.set()
            await blocker
            with pytest.raises(asyncio.CancelledError):
                await task
            assert not workspace.root.exists() and budget.used_bytes == 0
            assert work._resources == 0
        finally:
            exit_scope.set()
            release_worker.set()
            await asyncio.gather(
                task, *([blocker] if blocker else []), return_exceptions=True
            )
            await spaces.aclose()


@pytest.mark.asyncio
async def test_failed_cleanup_does_not_release_bytes_and_shutdown_retries(
    tmp_path, monkeypatch
):
    budget = DiskBudget(tmp_path, total_bytes=1024, min_free_bytes=0)
    async with StorageWork() as work:
        spaces = StorageWorkspaces(tmp_path / "work", budget, work)
        original = storage_workspace.shutil.rmtree

        def deny(path):
            raise PermissionError("synthetic")

        with pytest.raises(StorageError, match="storage.local_io_failed"):
            async with spaces.acquire(1024) as workspace:
                (workspace.root / "candidate").write_bytes(b"candidate")
                monkeypatch.setattr(storage_workspace.shutil, "rmtree", deny)
        assert budget.used_bytes == 1024
        assert workspace.root.exists()
        monkeypatch.setattr(storage_workspace.shutil, "rmtree", original)
        await spaces.aclose()
        assert budget.used_bytes == 0
        assert not workspace.root.exists()


@pytest.mark.asyncio
async def test_worker_routes_python_native_and_sqlite_temp_without_changing_parent(
    tmp_path,
):
    parent = (Path.cwd(), tempfile.gettempdir(), dict(os.environ))
    budget = DiskBudget(tmp_path, total_bytes=2**20, min_free_bytes=0)
    async with StorageWork() as work:
        spaces = StorageWorkspaces(tmp_path / "work", budget, work)
        try:
            async with spaces.acquire(2**20) as workspace:
                result = await run_in_fresh_process(
                    scratch_locations, workspace=workspace, timeout_seconds=15
                )
                assert Path(result["cwd"]) == workspace.root
                expected = workspace.root / ".tmp"
                assert Path(result["temporary"]) == expected
                assert Path(result["main"]).parent == expected
                assert Path(result["second"]).parent == expected
                assert set(map(Path, result["environment"].values())) == {expected}
                assert result["size"] >= 32 * 8192
                assert result["values"] == 32
                assert result["closed"]
        finally:
            await spaces.aclose()
    assert parent == (Path.cwd(), tempfile.gettempdir(), dict(os.environ))


@pytest.mark.asyncio
async def test_fast_return_cannot_bypass_final_disk_inspection(tmp_path):
    budget = DiskBudget(tmp_path, total_bytes=8192, min_free_bytes=0)
    async with StorageWork() as work:
        spaces = StorageWorkspaces(tmp_path / "work", budget, work)
        try:
            async with spaces.acquire(8192) as workspace:
                with pytest.raises(FreshProcessLimitError) as error:
                    await run_in_fresh_process(
                        write_fast, 65536, workspace=workspace, timeout_seconds=10
                    )
                assert error.value.limit_kind == "disk"
                assert error.value.observed_value > error.value.limit_value
                assert budget.used_bytes == 8192
            assert not workspace.root.exists()
            assert budget.used_bytes == 0
        finally:
            await spaces.aclose()


@pytest.mark.asyncio
async def test_native_temp_output_is_observed_and_tree_stops_before_workspace_release(
    tmp_path,
):
    budget = DiskBudget(tmp_path, total_bytes=8192, min_free_bytes=0)
    async with StorageWork() as work:
        spaces = StorageWorkspaces(tmp_path / "work", budget, work)
        try:
            async with spaces.acquire(8192) as workspace:
                with pytest.raises(FreshProcessLimitError) as error:
                    await run_in_fresh_process(
                        native_writer, workspace=workspace, timeout_seconds=15
                    )
                assert error.value.limit_kind == "disk", (
                    workspace.root / "native-location.json"
                ).read_text()
                pid = int((workspace.root / "child.pid").read_text())
                assert (
                    not psutil.pid_exists(pid)
                    or psutil.Process(pid).status() == psutil.STATUS_ZOMBIE
                )
                assert budget.used_bytes == 8192
            assert not workspace.root.exists()
            assert budget.used_bytes == 0
        finally:
            await spaces.aclose()


@pytest.mark.asyncio
async def test_real_epub_preparation_uses_leased_volume_and_keeps_canonical_identity(
    tmp_path,
):
    import gzip

    from app.services.content.reading.epub_import_builder import (
        build_epub_import_candidate,
    )
    from app.services.content.reading.epub_import_publication import (
        load_epub_import_candidate,
    )
    from tests.helpers.epub_fixtures import (
        EpubDocument,
        EpubFixtureSpec,
        write_epub_fixture,
    )
    from tests.helpers.workspace_worker_fixtures import prepare_epub

    source = tmp_path / "source.epub"
    write_epub_fixture(
        source,
        EpubFixtureSpec(
            documents=[
                EpubDocument(
                    item_id="chapter",
                    href="chapter.xhtml",
                    title="Chapter",
                    body="<p>This is a useful sentence. This is another useful sentence. "
                    "This is the third sentence in this chapter.</p>" * 200,
                )
            ]
        ),
    )
    reference = tmp_path / "reference"
    expected = await asyncio.to_thread(
        build_epub_import_candidate, source, reference, filename="book.epub"
    )
    budget = DiskBudget(tmp_path, total_bytes=64 * 1024**2, min_free_bytes=0)
    async with StorageWork() as work:
        spaces = StorageWorkspaces(tmp_path / "work", budget, work)
        try:
            async with spaces.acquire(64 * 1024**2) as workspace:
                output = workspace.root / "candidate"
                result = await run_in_fresh_process(
                    prepare_epub,
                    str(source),
                    str(output),
                    workspace=workspace,
                    timeout_seconds=30,
                    max_rss_bytes=768 * 1024**2,
                )
                candidate = await work.run(load_epub_import_candidate, output)
                assert result.artifact_key == expected.artifact_key
                assert result.unit_count == expected.unit_count
                assert candidate.index.entries
                assert gzip.decompress(
                    (output / "canonical.json.gz").read_bytes()
                ) == gzip.decompress((reference / "canonical.json.gz").read_bytes())
            assert not output.exists()
        finally:
            await spaces.aclose()
    assert source.exists()


def test_workspace_entry_and_free_space_limits(tmp_path, monkeypatch):
    for number in range(3):
        (tmp_path / str(number)).touch()
    from app.services.core import process_workspace

    with pytest.raises(process_workspace.WorkspaceLimitError, match="entries"):
        inspect_workspace(ProcessWorkspace(tmp_path, 100, max_entries=2))
    monkeypatch.setattr(
        process_workspace.shutil,
        "disk_usage",
        lambda root: type("Usage", (), {"free": 3})(),
    )
    with pytest.raises(process_workspace.WorkspaceLimitError, match="free_disk"):
        inspect_workspace(ProcessWorkspace(tmp_path, 100, min_free_bytes=4))
