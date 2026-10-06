"""Local OS-lock/crash tests. No database, provider credentials or remote services."""

from __future__ import annotations

import asyncio
from contextlib import contextmanager
import json
import os
from pathlib import Path
from queue import Queue
import subprocess
import sys
from threading import Event, Thread
import time
from uuid import uuid4

# Pytest's pythonpath adjustment is not inherited by direct script/spawn entry.
# These genuine OS subprocess fixtures must bootstrap their own project imports.
if __name__ in {"__main__", "__mp_main__"}:
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import psutil
import pytest

from app.services.core import storage_scratch as scratch
from app.services.core.managed_storage import (
    FilesystemObjectStore,
    ManagedStorage,
    StorageError,
    fingerprint,
)
from app.services.core.storage_materialization import (
    DiskBudget,
    StorageMaterializations,
)
from app.services.core.storage_work import StorageWork
from app.services.core.storage_workspace import StorageWorkspaces


def _orphan(root, kind="materialization"):
    session = scratch.ScratchSession(root, kind)
    payload = session.root / uuid4().hex
    if kind == "preparation":
        payload.mkdir()
        payload = payload / "candidate"
    payload.write_bytes(b"owned scratch")
    # Unit seams deliberately abandon only the lock, as abrupt process death
    # does. The subprocess tests below also exercise actual kernel lock release.
    session._handle.close()
    session._handle = None
    return session, payload


def _link(path, target, *, directory=False):
    try:
        path.symlink_to(target, target_is_directory=directory)
    except OSError:
        if os.name != "nt" or not directory:
            pytest.skip("Host does not permit symlink creation")
        subprocess.run(
            ["cmd", "/c", "mklink", "/J", str(path), str(target)],
            check=True,
            capture_output=True,
        )
        assert path.is_junction()


def test_existing_ancestors_are_validated_without_recreating_volume_root(tmp_path):
    path = tmp_path / "new" / "scratch"
    assert scratch._directory(path, create=True) == path
    assert path.is_dir()


@pytest.mark.parametrize("kind", ["preparation", "materialization"])
def test_create_only_marker_precedes_work_and_same_process_owner_is_not_reclaimed(
    tmp_path, kind
):
    session = scratch.ScratchSession(tmp_path / "scratch", kind)
    marker = session._marker
    try:
        session._handle.seek(0)
        assert session._handle.read() == scratch._evidence(session.root, kind)
        assert scratch.recover_scratch(session.root.parent, kind) == 0
        assert session.root.is_dir()
        # Marker creation cannot take over an existing, even empty, file.
        with pytest.raises(FileExistsError):
            scratch._open(marker, create=True)
    finally:
        session.close()
    assert not session.root.exists() and not marker.exists()


def test_marker_retirement_does_not_wait_for_a_losing_cleaner_handle(tmp_path):
    session = scratch.ScratchSession(tmp_path / "scratch", "materialization")
    # A cleaner opens before trying the nonblocking lock. Its losing handle can
    # still be open while the live owner retires its marker on another thread.
    with scratch._open(session._marker) as contender:
        with pytest.raises(OSError):
            scratch._lock(contender)
        session.close()
        assert not session.root.exists() and not session._marker.exists()


@pytest.mark.parametrize(
    "damage",
    ["missing", "empty", "version", "kind", "identity", "extra", "hardlink"],
)
def test_unknown_or_malformed_marker_never_authorizes_deletion(tmp_path, damage):
    session, payload = _orphan(tmp_path / "scratch")
    marker = session._marker
    original = marker.read_bytes()
    if damage == "missing":
        marker.unlink()
    elif damage == "empty":
        marker.write_bytes(b"")
    elif damage == "version":
        marker.write_bytes(original.replace(b"scratch-v1", b"scratch-v2"))
    elif damage == "kind":
        marker.write_bytes(original.replace(b"materialization", b"preparation"))
    elif damage == "identity":
        marker.write_bytes(
            original.replace(session.root.name.encode(), b"session-" + b"0" * 32)
        )
    elif damage == "extra":
        marker.write_bytes(original + b"\n")
    else:
        os.link(marker, tmp_path / "another-link")
    assert scratch.recover_scratch(session.root.parent, "materialization") == 0
    assert payload.read_bytes() == b"owned scratch"


def test_unknown_session_names_intake_and_unmarked_legacy_are_untouched(tmp_path):
    root = tmp_path / "scratch"
    root.mkdir()
    legacy = root / ("session-" + uuid4().hex)
    legacy.mkdir()
    (legacy / "data").write_bytes(b"legacy")
    intake = root / "intake"
    intake.mkdir()
    (intake / "received").write_bytes(b"keep")
    misplaced, data = _orphan(root)
    unknown = root / "operator-data"
    misplaced.root.rename(unknown)
    misplaced._marker.rename(root / ".operator-data.scratch-v1")
    assert scratch.recover_scratch(root, "materialization") == 0
    assert (unknown / data.name).read_bytes() == b"owned scratch"
    assert (legacy / "data").read_bytes() == b"legacy"
    assert (intake / "received").read_bytes() == b"keep"


@pytest.mark.parametrize(
    "attack", ["session", "marker", "descendant", "root", "ancestor"]
)
def test_symlinks_and_reparse_points_refuse_entire_candidate(tmp_path, attack):
    root = tmp_path / "scratch"
    session, payload = _orphan(root, "preparation")
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "keep").write_bytes(b"outside")
    target = session.root
    if attack == "marker":
        marker_bytes = session._marker.read_bytes()
        session._marker.unlink()
        external = outside / "marker"
        external.write_bytes(marker_bytes)
        _link(session._marker, external)
    elif attack == "descendant":
        _link(payload.parent / "link", outside, directory=True)
    elif attack == "session":
        target = root / "moved-session"
        session.root.rename(target)
        _link(session.root, outside, directory=True)
    else:
        target = tmp_path / "moved-root"
        root.rename(target)
        _link(root, target, directory=True)
        if attack == "ancestor":
            root = root / "below"
        with pytest.raises(OSError):
            scratch.recover_scratch(root, "preparation")
        with pytest.raises(StorageError, match="storage.local_io_failed"):
            scratch.ScratchSession(root, "preparation")
        assert (
            target / session.root.name / payload.parent.name / payload.name
        ).exists()
        assert (outside / "keep").read_bytes() == b"outside"
        return
    assert scratch.recover_scratch(root, "preparation") == 0
    assert (outside / "keep").read_bytes() == b"outside"
    assert (
        target / payload.parent.name / payload.name
    ).read_bytes() == b"owned scratch"


@pytest.mark.parametrize("attack", ["unknown", "hardlink", "exposure"])
def test_unknown_entries_and_undrained_exposure_leave_whole_tree(tmp_path, attack):
    session, payload = _orphan(tmp_path / "scratch", "preparation")
    if attack == "unknown":
        (session.root / "unknown").write_bytes(b"keep")
    elif attack == "hardlink":
        os.link(payload, tmp_path / "keep")
    else:
        session.expose()
    assert scratch.recover_scratch(session.root.parent, "preparation") == 0
    assert payload.read_bytes() == b"owned scratch"


def test_cleanup_failure_keeps_evidence_for_exact_retry(tmp_path, monkeypatch):
    session, payload = _orphan(tmp_path / "scratch")
    unlink = Path.unlink

    def fail(path, *args, **kwargs):
        if path == payload:
            raise PermissionError("synthetic")
        return unlink(path, *args, **kwargs)

    with monkeypatch.context() as patch:
        patch.setattr(Path, "unlink", fail)
        assert scratch.recover_scratch(session.root.parent, "materialization") == 0
    assert session._marker.exists() and payload.exists()
    assert scratch.recover_scratch(session.root.parent, "materialization") == 1
    assert not session.root.exists() and not session._marker.exists()


def test_marker_retirement_failure_is_retryable_without_a_directory(
    tmp_path, monkeypatch
):
    session = scratch.ScratchSession(tmp_path / "scratch", "materialization")
    unlink = Path.unlink

    def fail(path, *args, **kwargs):
        if path == session._marker:
            raise PermissionError("synthetic")
        return unlink(path, *args, **kwargs)

    with monkeypatch.context() as patch:
        patch.setattr(Path, "unlink", fail)
        with pytest.raises(StorageError, match="storage.local_io_failed"):
            session.close()
    assert not session.root.exists() and session._marker.exists()
    scratch.recover_scratch(session.root.parent, "materialization")
    assert not session._marker.exists()


def test_create_failure_never_leaves_a_lock_or_deletes_preexisting_data(
    tmp_path, monkeypatch
):
    root = tmp_path / "scratch"
    root.mkdir()
    token = uuid4()
    preexisting = root / ("session-" + token.hex)
    preexisting.mkdir()
    (preexisting / "keep").write_bytes(b"operator")
    monkeypatch.setattr(scratch, "uuid4", lambda: token)
    mkdir = Path.mkdir
    checked = False

    def observe(path, *args, **kwargs):
        nonlocal checked
        if path == preexisting:
            # The lock must precede mkdir, but valid evidence must not: a crash
            # here must never authorize this preexisting operator directory.
            assert scratch._marker(path).stat().st_size == 0
            checked = True
        return mkdir(path, *args, **kwargs)

    monkeypatch.setattr(Path, "mkdir", observe)
    with pytest.raises(StorageError, match="storage.local_io_failed"):
        scratch.ScratchSession(root, "preparation")
    assert checked
    assert (preexisting / "keep").read_bytes() == b"operator"
    assert not scratch._marker(preexisting).exists()


def test_marker_flush_failure_cleans_owned_setup(tmp_path, monkeypatch):
    def fail(_):
        raise OSError("synthetic")

    monkeypatch.setattr(scratch.os, "fsync", fail)
    root = tmp_path / "scratch"
    with pytest.raises(StorageError, match="storage.local_io_failed"):
        scratch.ScratchSession(root, "preparation")
    assert not list(root.iterdir())


def test_failed_exposure_flush_cleans_its_guard_and_retains_session_lock(
    tmp_path, monkeypatch
):
    session = scratch.ScratchSession(tmp_path / "scratch", "materialization")

    def fail(_):
        raise OSError("synthetic")

    try:
        with monkeypatch.context() as patch:
            patch.setattr(scratch.os, "fsync", fail)
            with pytest.raises(StorageError, match="storage.local_io_failed"):
                session.expose()
        assert not list(session.root.iterdir())
        assert scratch.recover_scratch(session.root.parent, "materialization") == 0
    finally:
        session.close()


def test_path_replacement_after_inventory_is_not_followed(tmp_path, monkeypatch):
    session, payload = _orphan(tmp_path / "scratch")
    outside = tmp_path / "outside"
    outside.write_bytes(b"keep")
    original = scratch._inventory

    def replaced(*args):
        entries = original(*args)
        payload.unlink()
        _link(payload, outside)
        return entries

    monkeypatch.setattr(scratch, "_inventory", replaced)
    assert scratch.recover_scratch(session.root.parent, "materialization") == 0
    assert outside.read_bytes() == b"keep"
    assert payload.is_symlink() and session._marker.exists()


def test_scan_and_descendant_work_are_bounded_without_partial_preflight_deletion(
    tmp_path,
):
    root = tmp_path / "scratch"
    sessions = [scratch.ScratchSession(root, "materialization") for _ in range(5)]
    for session in sessions:
        session._handle.close()
        session._handle = None
    assert scratch.recover_scratch(root, "materialization", max_scan=1) <= 1
    assert sum(s.root.exists() for s in sessions) >= 4
    session, payload = _orphan(tmp_path / "other", "preparation")
    (payload.parent / "second").write_bytes(b"second")
    assert (
        scratch.recover_scratch(session.root.parent, "preparation", max_entries=1) == 0
    )
    assert payload.exists() and (payload.parent / "second").exists()
    assert scratch.recover_scratch(session.root.parent, "preparation") == 1


@pytest.mark.asyncio
async def test_factory_partial_setup_failure_closes_markers_and_storage(
    tmp_path, monkeypatch
):
    from app.services.core import configured_managed_files as configured
    from tests.test_configured_managed_files_unit import no_session, settings

    built = []
    original = configured.ManagedStorage

    def storage(*args, **kwargs):
        result = original(*args, **kwargs)
        close = result.close
        result.was_closed = False

        def observed():
            close()
            result.was_closed = True

        result.close = observed
        built.append(result)
        return result

    def fail(*_, **__):
        raise RuntimeError("synthetic")

    monkeypatch.setattr(configured, "ManagedStorage", storage)
    monkeypatch.setattr(configured, "StorageWorkspaces", fail)
    with pytest.raises(RuntimeError, match="synthetic"):
        await configured.create_managed_files(settings(tmp_path), no_session)
    assert built[0].was_closed
    assert not list((tmp_path / "content/.managed-work/materializations").iterdir())


@pytest.mark.asyncio
async def test_canceled_factory_retains_locks_until_build_and_discard_drain(
    tmp_path, monkeypatch
):
    from app.services.core import configured_managed_files as configured
    from tests.test_configured_managed_files_unit import no_session, settings

    entered, release = Event(), Event()
    original = configured.StorageWorkspaces
    built = []

    def blocked(*args, **kwargs):
        spaces = original(*args, **kwargs)
        built.append(spaces)
        entered.set()
        assert release.wait(10)
        return spaces

    monkeypatch.setattr(configured, "StorageWorkspaces", blocked)
    task = asyncio.create_task(
        configured.create_managed_files(settings(tmp_path), no_session)
    )
    try:
        assert await asyncio.to_thread(entered.wait, 10)
        task.cancel()
        await asyncio.sleep(0)
        task.cancel()
        await asyncio.sleep(0)
        assert not task.done()
        spaces = built[0]
        assert scratch.recover_scratch(spaces.root.parent, "preparation") == 0
        cache = spaces._materializations
        assert scratch.recover_scratch(cache.root.parent, "materialization") == 0
        assert spaces.root.exists() and cache.root.exists()
    finally:
        release.set()
        with pytest.raises(asyncio.CancelledError):
            await task
    assert not list(spaces.root.parent.iterdir())
    assert not list(cache.root.parent.iterdir())


@pytest.mark.asyncio
async def test_repeated_cancel_keeps_exposure_and_session_lock_until_workspace_drain(
    tmp_path, monkeypatch
):
    budget = DiskBudget(tmp_path, total_bytes=1024, min_free_bytes=0)
    entered, release = Event(), Event()
    async with StorageWork() as work:
        spaces = StorageWorkspaces(tmp_path / "scratch", budget, work)
        original = spaces._delete

        def blocked(workspace):
            entered.set()
            assert release.wait(10)
            original(workspace)

        monkeypatch.setattr(spaces, "_delete", blocked)

        async def request():
            async with spaces.acquire(10):
                pass

        task = asyncio.create_task(request())
        try:
            assert await asyncio.to_thread(entered.wait, 10)
            task.cancel()
            await asyncio.sleep(0)
            task.cancel()
            await asyncio.sleep(0)
            assert not task.done() and budget.used_bytes == 10
            assert list(spaces.root.glob(".exposed-*"))
            assert scratch.recover_scratch(spaces.root.parent, "preparation") == 0
        finally:
            release.set()
            with pytest.raises(asyncio.CancelledError):
                await task
            await spaces.aclose()
        assert budget.used_bytes == 0 and not spaces.root.exists()


@pytest.mark.asyncio
async def test_materialization_download_and_shutdown_keep_lock_through_repeated_cancel(
    tmp_path, monkeypatch
):
    store = ManagedStorage(FilesystemObjectStore(tmp_path / "objects"))
    source = tmp_path / "source"
    source.write_bytes(b"data")
    receipt = store.publish(
        source, store.prepare(fingerprint(source), "application/octet-stream")
    )
    budget = DiskBudget(tmp_path, total_bytes=1024, min_free_bytes=0)
    entered, release = Event(), Event()
    original = store.download

    def blocked(*args):
        entered.set()
        assert release.wait(10)
        original(*args)

    monkeypatch.setattr(store, "download", blocked)
    async with StorageWork() as work:
        cache = StorageMaterializations(tmp_path / "scratch", budget, store, work)

        async def request():
            async with cache.acquire(receipt):
                pytest.fail("canceled caller received bytes")

        consumer = asyncio.create_task(request())
        close = None
        try:
            assert await asyncio.to_thread(entered.wait, 10)
            close = asyncio.create_task(cache.aclose())
            await asyncio.sleep(0)
            for _ in range(2):
                consumer.cancel()
                close.cancel()
                await asyncio.sleep(0)
            assert not consumer.done() and not close.done()
            assert budget.used_bytes == 4
            assert scratch.recover_scratch(cache.root.parent, "materialization") == 0
            assert cache.root.exists() and cache._scratch._marker.exists()
        finally:
            release.set()
            results = await asyncio.gather(
                consumer, *([close] if close else []), return_exceptions=True
            )
            assert all(isinstance(result, asyncio.CancelledError) for result in results)
            await cache.aclose()
            store.close()
        assert budget.used_bytes == 0
        assert not cache.root.exists() and not cache._scratch._marker.exists()


def test_standalone_scratch_child_imports_from_a_fresh_working_directory(tmp_path):
    environment = os.environ.copy()
    environment.pop("PYTHONPATH", None)
    result = subprocess.run(
        [
            sys.executable,
            str(Path(__file__).resolve()),
            "restart-preparation",
            str(tmp_path),
        ],
        cwd=tmp_path,
        env=environment,
        capture_output=True,
        text=True,
        timeout=25,
    )
    assert result.returncode == 0, result.stderr
    assert json.loads(result.stdout) == {"closed": True}


@contextmanager
def _child(tmp_path, mode):
    base = tmp_path / mode
    base.mkdir(exist_ok=True)
    with (base / (uuid4().hex + ".stderr")).open("wb") as errors:
        child = subprocess.Popen(
            [sys.executable, str(Path(__file__).resolve()), mode, str(base)],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=errors,
            text=True,
        )
        output = Queue()
        Thread(target=lambda: output.put(child.stdout.readline()), daemon=True).start()
        owned = []
        try:
            line = output.get(timeout=25)
            assert line, "Scratch child exited before readiness; inspect owned stderr"
            message = json.loads(line)
            # Windows venv launcher PID need not be the executing interpreter.
            owned = [psutil.Process(message["pid"])]
            owned += [
                psutil.Process(message[key])
                for key in ("worker", "native")
                if key in message
            ]
            yield child, message, owned
        finally:
            for process in reversed(owned):
                try:
                    process.kill()
                except psutil.NoSuchProcess:
                    pass
            if not owned and child.poll() is None:
                child.kill()
            child.wait(timeout=10)
            child.stdin.close()
            child.stdout.close()


@pytest.mark.parametrize(
    "mode,kind,reclaimed",
    [
        ("materialization-idle", "materialization", True),
        ("materialization-fill", "materialization", True),
        ("workspace-drained", "preparation", True),
        ("materialization-exposed", "materialization", False),
        ("workspace-exposed", "preparation", False),
    ],
)
def test_real_process_active_crash_and_fresh_start(tmp_path, mode, kind, reclaimed):
    with _child(tmp_path, mode) as (child, ready, owned):
        path = Path(ready["session"])
        assert scratch.recover_scratch(path.parent, kind) == 0
        assert path.exists()
        owned[0].kill()
        child.wait(timeout=10)
        # A new OS process constructs the real owner and performs startup cleanup.
        result = subprocess.run(
            [
                sys.executable,
                str(Path(__file__).resolve()),
                "restart-" + kind,
                str(path.parent.parent),
            ],
            capture_output=True,
            text=True,
            timeout=25,
            check=True,
        )
        assert json.loads(result.stdout)["closed"]
        assert path.exists() is not reclaimed
        assert scratch._marker(path).exists() is not reclaimed


def test_standalone_scratch_restart_bootstraps_imports_without_project_cwd(tmp_path):
    environment = os.environ.copy()
    environment.pop("PYTHONPATH", None)
    result = subprocess.run(
        [
            sys.executable,
            str(Path(__file__).resolve()),
            "restart-materialization",
            str(tmp_path),
        ],
        cwd=tmp_path,
        env=environment,
        capture_output=True,
        text=True,
        timeout=25,
        check=True,
    )
    assert json.loads(result.stdout)["closed"]


@pytest.mark.parametrize("crashed", [False, True])
def test_concurrent_process_cleaners_respect_live_and_crashed_sessions(
    tmp_path, crashed
):
    with _child(tmp_path, "materialization-idle") as (owner, ready, owned):
        path = Path(ready["session"])
        if crashed:
            owned[0].kill()
            owner.wait(timeout=10)
        command = [
            sys.executable,
            str(Path(__file__).resolve()),
            "restart-materialization",
            str(path.parent.parent),
        ]
        children = [
            subprocess.Popen(
                command, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True
            )
            for _ in range(3)
        ]
        try:
            for child in children:
                output, error = child.communicate(timeout=25)
                assert child.returncode == 0, error
                assert json.loads(output)["closed"]
            assert path.exists() is not crashed
            assert scratch._marker(path).exists() is not crashed
        finally:
            for child in children:
                if child.poll() is None:
                    child.kill()
                child.wait(timeout=10)


def test_actual_native_tree_after_api_death_is_not_inferred_from_unlocked_marker(
    tmp_path,
):
    with _child(tmp_path, "workspace-native") as (child, ready, owned):
        path = Path(ready["session"])
        owned[0].kill()
        child.wait(timeout=10)
        assert scratch.recover_scratch(path.parent, "preparation") == 0
        assert path.exists() and Path(ready["heartbeat"]).exists()
        if os.name == "nt":
            # Existing Job kill-on-close, NOT the scratch lock, stops this tree.
            _, alive = psutil.wait_procs(owned[1:], timeout=10)
            assert not alive
        else:
            # POSIX process-group ownership is supervised, not parent-death kill.
            assert all(
                p.is_running() and p.status() != psutil.STATUS_ZOMBIE for p in owned[1:]
            )
            before = Path(ready["heartbeat"]).stat().st_mtime_ns
            deadline = time.monotonic() + 5
            while Path(ready["heartbeat"]).stat().st_mtime_ns == before:
                assert time.monotonic() < deadline
                time.sleep(0.01)
        # Even Windows asynchronous termination is not used as recovery evidence.
        assert scratch.recover_scratch(path.parent, "preparation") == 0


def _announce(session, **extra):
    print(
        json.dumps({"pid": os.getpid(), "session": str(session), **extra}), flush=True
    )


def _native_worker(metadata, heartbeat):
    code = (
        "from pathlib import Path; import time; p=Path(" + repr(heartbeat) + "); "
        "\nwhile True:\n p.write_text(str(time.monotonic())); time.sleep(.02)"
    )
    native = subprocess.Popen([psutil.Process().exe(), "-c", code])
    Path(metadata).write_text(json.dumps({"worker": os.getpid(), "native": native.pid}))
    time.sleep(60)


async def _process_main(mode, base):
    budget = DiskBudget(base, total_bytes=1024 * 1024, min_free_bytes=0)
    work = StorageWork()
    root = base / "scratch"
    if mode == "restart-preparation":
        spaces = StorageWorkspaces(root, budget, work)
        await spaces.aclose()
        await work.aclose()
        print(json.dumps({"closed": True}))
        return
    if mode.startswith("workspace"):
        spaces = StorageWorkspaces(root, budget, work)
        if mode == "workspace-drained":
            from app.services.core import storage_workspace

            original = storage_workspace.shutil.rmtree

            def fail(_):
                raise PermissionError("synthetic")

            try:
                async with spaces.acquire(1024) as workspace:
                    (workspace.root / "candidate").write_bytes(b"drained")
                    storage_workspace.shutil.rmtree = fail
            except StorageError:
                pass
            finally:
                storage_workspace.shutil.rmtree = original
            assert budget.used_bytes == 1024 and not list(
                spaces.root.glob(".exposed-*")
            )
            _announce(spaces.root)
            await asyncio.to_thread(sys.stdin.readline)
        else:
            async with spaces.acquire(1024 * 1024) as workspace:
                (workspace.root / "candidate").write_bytes(b"live")
                if mode == "workspace-native":
                    from app.services.core.process_isolation import run_in_fresh_process

                    metadata = base / "native.json"
                    heartbeat = workspace.root / "heartbeat"
                    worker = asyncio.create_task(
                        run_in_fresh_process(
                            _native_worker,
                            str(metadata),
                            str(heartbeat),
                            workspace=workspace,
                            timeout_seconds=60,
                        )
                    )
                    deadline = time.monotonic() + 20
                    while not metadata.exists() or not heartbeat.exists():
                        assert time.monotonic() < deadline
                        if worker.done():
                            worker.result()
                        await asyncio.sleep(0.01)
                    _announce(
                        spaces.root,
                        **json.loads(metadata.read_text()),
                        heartbeat=str(heartbeat),
                    )
                    await worker
                else:
                    _announce(spaces.root)
                    await asyncio.to_thread(sys.stdin.readline)
        await spaces.aclose()
    else:
        store = ManagedStorage(FilesystemObjectStore(base / "objects"))
        # Restart cleaners must not rewrite a shared acquisition file while
        # another cleaner is fingerprinting it. They only recover idle scratch.
        receipt = None
        if mode != "restart-materialization":
            source = base / "source"
            source.write_bytes(b"materialized")
            receipt = store.publish(
                source, store.prepare(fingerprint(source), "application/octet-stream")
            )
        cache = StorageMaterializations(root, budget, store, work)
        if mode == "materialization-fill":

            def download(_, path):
                (path.parent / ".download-abcdefgh").write_bytes(b"partial")
                _announce(cache.root)
                Event().wait(90)
                raise RuntimeError("expected abrupt process death")

            store.download = download
        if mode != "restart-materialization":
            async with cache.acquire(receipt) as path:
                assert path.read_bytes() == b"materialized"
                if mode == "materialization-exposed":
                    _announce(cache.root)
                    await asyncio.to_thread(sys.stdin.readline)
            if mode == "materialization-idle":
                _announce(cache.root)
                await asyncio.to_thread(sys.stdin.readline)
        await cache.aclose()
        store.close()
        if mode == "restart-materialization":
            print(json.dumps({"closed": True}))
    await work.aclose()


if __name__ == "__main__":
    asyncio.run(_process_main(sys.argv[1], Path(sys.argv[2])))
