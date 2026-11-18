"""Portable workspace supervision gates; run unchanged on the target Linux host."""

from pathlib import Path
import os
import tempfile

import psutil
import pytest

from app.services.core.process_isolation import (
    FreshProcessLimitError,
    run_in_fresh_process,
)
from app.services.core.process_workspace import ProcessWorkspace
from tests.helpers.workspace_worker_fixtures import (
    native_writer,
    scratch_locations,
    write_fast,
)


@pytest.mark.asyncio
async def test_temp_routing_is_worker_local_and_sqlite_files_are_owned(tmp_path):
    before = (Path.cwd(), tempfile.gettempdir(), dict(os.environ))
    workspace = ProcessWorkspace(tmp_path, max_bytes=2**20)
    result = await run_in_fresh_process(
        scratch_locations, workspace=workspace, timeout_seconds=15
    )
    assert Path(result["cwd"]) == tmp_path
    assert Path(result["temporary"]) == tmp_path / ".tmp"
    assert Path(result["main"]).parent == tmp_path / ".tmp"
    assert Path(result["second"]).parent == tmp_path / ".tmp"
    assert result["size"] >= 32 * 8192
    assert result["closed"]
    assert before == (Path.cwd(), tempfile.gettempdir(), dict(os.environ))


@pytest.mark.asyncio
async def test_fast_result_still_requires_final_quiescent_workspace_check(tmp_path):
    workspace = ProcessWorkspace(tmp_path, max_bytes=8192)
    with pytest.raises(FreshProcessLimitError) as error:
        await run_in_fresh_process(
            write_fast, 65536, workspace=workspace, timeout_seconds=15
        )
    assert error.value.limit_kind == "disk"
    assert error.value.observed_value >= 65536
    # The process boundary never deletes its caller's workspace.
    assert (tmp_path / "candidate.bin").exists()


@pytest.mark.asyncio
async def test_open_native_file_growth_is_detected_before_writer_closes_it(tmp_path):
    workspace = ProcessWorkspace(tmp_path, max_bytes=8192)
    with pytest.raises(FreshProcessLimitError) as error:
        await run_in_fresh_process(
            native_writer, workspace=workspace, timeout_seconds=15
        )
    assert error.value.limit_kind == "disk"
    assert (tmp_path / ".tmp" / "native.bin").stat().st_size > 8192
    pid = int((tmp_path / "child.pid").read_text())
    assert (
        not psutil.pid_exists(pid)
        or psutil.Process(pid).status() == psutil.STATUS_ZOMBIE
    )
