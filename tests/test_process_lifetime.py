"""A bounded root's PID must remain reserved until native tree drain finishes."""

import asyncio
import multiprocessing
from multiprocessing.connection import wait
from multiprocessing.process import BaseProcess
import os
import sys

import psutil
import pytest

from app.services.core import process_isolation, process_tree
from tests.helpers.process_worker_fixtures import (
    current_process_id,
    run_native_descendants,
)
from tests.test_process_isolation import assert_native_descendants_stopped


@pytest.mark.asyncio
async def test_exit_observation_does_not_reap_before_cleanup(monkeypatch):
    observations = []
    cleaning = False
    is_alive = BaseProcess.is_alive
    exitcode = BaseProcess.exitcode
    cleanup = process_isolation._cleanup_bounded_process

    def observe_alive(process):
        if not cleaning:
            observations.append("is_alive")
        return is_alive(process)

    def observe_code(process):
        if not cleaning:
            observations.append("exitcode")
        return exitcode.fget(process)

    def clean(*args):
        nonlocal cleaning
        cleaning = True
        return cleanup(*args)

    monkeypatch.setattr(BaseProcess, "is_alive", observe_alive)
    monkeypatch.setattr(BaseProcess, "exitcode", property(observe_code))
    monkeypatch.setattr(process_isolation, "_cleanup_bounded_process", clean)
    assert (
        await process_isolation.run_in_fresh_process(
            current_process_id, timeout_seconds=5
        )
        != os.getpid()
    )
    assert observations == [], "exit observation may not call waitpid before tree drain"


def _exercise_multiprocessing_cleanup():
    # Ordinary/unbounded starts and active_children poll *all* multiprocessing
    # children, not only their own worker. This must not reap the bounded root.
    other = multiprocessing.get_context("spawn").Process(target=current_process_id)
    other.start()
    try:
        multiprocessing.active_children()
        other.join(5)
        assert other.exitcode == 0
    finally:
        if other.is_alive():
            other.kill()
            other.join()
        other.close()


@pytest.mark.skipif(os.name == "nt", reason="POSIX PID reservation; Windows owns a Job")
@pytest.mark.parametrize("phase", ["before_stop", "during_drain", "after_eperm"])
@pytest.mark.asyncio
async def test_other_process_start_cannot_reap_owned_root(tmp_path, monkeypatch, phase):
    if phase == "after_eperm" and sys.platform != "darwin":
        pytest.skip("Darwin's real killpg EPERM on an unreaped empty group")
    cleanup = process_isolation._cleanup_bounded_process
    root_check = process_tree._root_is_zombie
    group_check = process_tree._group_has_live_members
    observations = []
    interleaved = False
    root_pid = None
    marker = tmp_path / "native-pids.json"

    def interleave(pid):
        nonlocal interleaved
        if interleaved:
            return
        interleaved = True
        _exercise_multiprocessing_cleanup()
        observations.append(process_tree._root_is_zombie(pid))

    def ready(process, tree):
        nonlocal root_pid
        root_pid = process.pid
        assert wait([process.sentinel], 5), "worker did not finish"
        if phase == "before_stop":
            interleave(root_pid)
        cleanup(process, tree)

    def inspect_group(pid):
        if phase == "during_drain":
            interleave(pid)
        return group_check(pid)

    def inspect_root(pid):
        if phase == "after_eperm":
            # Only reached AFTER a real os.killpg raised PermissionError. Keep
            # that error visible on the broken implementation, not a fake EPERM.
            interleave(pid)
        return root_check(pid)

    monkeypatch.setattr(process_isolation, "_cleanup_bounded_process", ready)
    monkeypatch.setattr(process_tree, "_root_is_zombie", inspect_root)
    monkeypatch.setattr(process_tree, "_group_has_live_members", inspect_group)
    if phase == "after_eperm":
        result = await process_isolation.run_in_fresh_process(
            current_process_id, timeout_seconds=5
        )
        assert result == root_pid
    else:
        assert (
            await process_isolation.run_in_fresh_process(
                run_native_descendants, str(marker), "result", timeout_seconds=15
            )
            == "complete"
        )
        assert_native_descendants_stopped(marker)
    assert observations == [True], "multiprocessing reaped the root before drain"
    assert not psutil.pid_exists(root_pid), "root must be reaped after drain"


def _exit_before_handshake(*args):
    os._exit(23)


@pytest.mark.asyncio
async def test_exit_before_handshake_still_reports_missing_result(monkeypatch):
    monkeypatch.setattr(
        process_isolation, "_bounded_worker_entry", _exit_before_handshake
    )
    async with asyncio.timeout(5):
        with pytest.raises(
            process_isolation.FreshProcessWorkerError,
            match="without returning a result",
        ):
            await process_isolation.run_in_fresh_process(
                current_process_id, timeout_seconds=15
            )
