from __future__ import annotations

import asyncio
import multiprocessing
import os
import time
import traceback
from collections.abc import Callable
from concurrent.futures import ProcessPoolExecutor
from multiprocessing.connection import Connection, wait
from multiprocessing.reduction import ForkingPickler
from typing import Any, TypeVar

from app.services.core.process_tree import ProcessTree, enter_worker_session
from app.services.core.process_workspace import (
    ProcessWorkspace,
    WorkspaceLimitError,
    configure_worker_workspace,
    inspect_workspace,
)

_ProcessResult = TypeVar("_ProcessResult")
_SPAWN_CONTEXT = multiprocessing.get_context("spawn")
_BOUNDED_POLL_INTERVAL_SECONDS = 0.1


if os.name == "nt":
    # Windows identity is held by process/Job handles, not an unreaped POSIX PID.
    _BoundedProcess = _SPAWN_CONTEXT.Process
else:
    from multiprocessing.context import SpawnProcess
    from multiprocessing.popen_spawn_posix import Popen as _SpawnPopen
    from threading import Lock

    class _OwnedPopen(_SpawnPopen):
        """Reserve the root PID until the tree owner explicitly permits reaping.

        Process.start() and active_children() poll *every* registered child, even
        from other threads/executors. Merely avoiding our own is_alive()/exitcode
        calls, or removing a child from the registry after start(), is racy.
        Install this guard before spawn registers the process. It affects only
        this bounded child's CPython Popen, never global multiprocessing state.
        """

        def __init__(self, process):
            self._reaping_allowed = False
            self._reap_lock = Lock()
            super().__init__(process)

        def poll(self, flag=os.WNOHANG):
            with self._reap_lock:
                if not self._reaping_allowed:
                    return None
                return super().poll(flag)

        def allow_reaping(self):
            with self._reap_lock:
                self._reaping_allowed = True

    class _BoundedProcess(SpawnProcess):
        @staticmethod
        def _Popen(process):
            return _OwnedPopen(process)


class FreshProcessLimitError(RuntimeError):
    """A bounded worker exceeded its RSS, wall-clock or workspace allowance."""

    def __init__(
        self,
        *,
        limit_kind: str,
        limit_value: float,
        observed_value: float,
    ) -> None:
        self.limit_kind = limit_kind
        self.limit_value = limit_value
        self.observed_value = observed_value
        if limit_kind == "rss":
            message = (
                "fresh process exceeded RSS limit: "
                f"observed={int(observed_value)} bytes "
                f"limit={int(limit_value)} bytes"
            )
        elif limit_kind == "time":
            message = (
                "fresh process exceeded time limit: "
                f"observed={observed_value:.2f}s limit={limit_value:.2f}s"
            )
        else:
            message = (
                f"fresh process exceeded {limit_kind} limit: "
                f"observed={int(observed_value)} limit={int(limit_value)}"
            )
        super().__init__(message)


class FreshProcessWorkerError(RuntimeError):
    """A bounded worker exited without returning a result."""


def _bounded_worker_entry(
    connection: Connection,
    start_gate,
    func: Callable[..., _ProcessResult],
    args: tuple[Any, ...],
    workspace: ProcessWorkspace | None,
) -> None:
    try:
        enter_worker_session()
        # Windows venv launchers can have a different PID from the interpreter.
        # Bind the process that will actually execute work, before it can spawn.
        connection.send(("started", os.getpid()))
        start_gate.wait()  # parent owns the complete native tree before user work
        if workspace is not None:
            configure_worker_workspace(workspace)
        result = func(*args)
    except BaseException as exc:
        try:
            payload = ForkingPickler.dumps(("error", exc))
            # Sending can succeed even when reconstruction fails (for example,
            # an exception created with keyword-only constructor arguments).
            # Check the exact wire payload in the bounded child, not the parent.
            ForkingPickler.loads(payload)
            connection.send_bytes(payload)
        except Exception:
            try:
                connection.send(
                    (
                        "error_text",
                        "".join(traceback.format_exception(exc)),
                    )
                )
            except Exception:
                pass
    else:
        try:
            connection.send(("result", result))
        except Exception:
            pass
    finally:
        connection.close()


def _process_tree_rss_bytes(pid: int) -> int:
    import psutil

    try:
        process = psutil.Process(pid)
        processes = [process, *process.children(recursive=True)]
        return sum(
            int(candidate.memory_info().rss)
            for candidate in processes
            if candidate.is_running()
        )
    except (psutil.NoSuchProcess, psutil.AccessDenied):
        return 0


def _terminate_process(process: multiprocessing.Process) -> None:
    if os.name != "nt":
        # Keep the PID reservation while signalling too, including a worker that
        # failed before the tree/start-gate handshake. Only join after it exits;
        # join/is_alive/exitcode all ultimately call the reaping Popen.poll().
        if not wait([process.sentinel], timeout=0):
            process.terminate()
            if not wait([process.sentinel], timeout=1.0):
                process.kill()
                wait([process.sentinel])
        process._popen.allow_reaping()
        process.join()
        return
    if not process.is_alive():
        process.join()
        return
    process.terminate()
    process.join(timeout=1.0)
    if process.is_alive():
        process.kill()
        process.join()


def _cleanup_bounded_process(process, tree) -> None:
    try:
        if tree is not None:
            tree.stop()
    finally:
        if process.pid is not None:
            _terminate_process(process)
        process.close()


async def _check_workspace(workspace: ProcessWorkspace) -> None:
    check = asyncio.create_task(asyncio.to_thread(inspect_workspace, workspace))
    try:
        await asyncio.shield(check)
    except asyncio.CancelledError:
        while not check.done():
            try:
                await asyncio.shield(check)
            except asyncio.CancelledError:
                continue
            except Exception:
                break
        if not check.cancelled():
            check.exception()
        raise
    except WorkspaceLimitError as exc:
        raise FreshProcessLimitError(
            limit_kind=exc.kind, limit_value=exc.limit, observed_value=exc.observed
        ) from None
    except (OSError, ValueError) as exc:
        raise FreshProcessWorkerError(
            f"Invalid worker workspace: {type(exc).__name__}: {exc}"
        ) from exc


async def _run_in_bounded_process(
    func: Callable[..., _ProcessResult],
    args: tuple[Any, ...],
    *,
    timeout_seconds: float | None,
    max_rss_bytes: int | None,
    workspace: ProcessWorkspace | None,
) -> _ProcessResult:
    if max_rss_bytes is not None:
        try:
            import psutil  # noqa: F401
        except ImportError as exc:  # pragma: no cover - dependency is pinned
            raise RuntimeError(
                "psutil is required for bounded process RSS limits"
            ) from exc

    parent_connection, child_connection = _SPAWN_CONTEXT.Pipe(duplex=False)
    start_gate = _SPAWN_CONTEXT.Event()
    process = _BoundedProcess(
        target=_bounded_worker_entry,
        args=(child_connection, start_gate, func, args, workspace),
        daemon=True,
    )
    tree = None
    started = time.monotonic()
    try:
        process.start()
        child_connection.close()
        while True:
            try:
                available = parent_connection.poll()
            except (EOFError, BrokenPipeError):
                raise FreshProcessWorkerError(
                    "fresh process exited without returning a result"
                ) from None
            if available:
                try:
                    message_kind, payload = parent_connection.recv()
                except (EOFError, BrokenPipeError):
                    raise FreshProcessWorkerError(
                        "fresh process exited without returning a result"
                    ) from None
                if message_kind == "started":
                    if tree is not None:
                        raise FreshProcessWorkerError("worker started twice")
                    tree = ProcessTree(payload)
                    start_gate.set()
                    continue
                if message_kind == "result":
                    return payload
                if message_kind == "error":
                    raise payload
                raise FreshProcessWorkerError(str(payload))

            # Sentinel readiness observes exit without waitpid/reaping. The
            # owned Popen also protects against other multiprocessing starts.
            if wait([process.sentinel], timeout=0):
                try:
                    if parent_connection.poll(0.05):
                        continue
                except (EOFError, BrokenPipeError):
                    pass
                raise FreshProcessWorkerError(
                    "fresh process exited without returning a result"
                )

            elapsed_seconds = time.monotonic() - started
            if timeout_seconds is not None and elapsed_seconds >= timeout_seconds:
                raise FreshProcessLimitError(
                    limit_kind="time",
                    limit_value=timeout_seconds,
                    observed_value=elapsed_seconds,
                )

            if max_rss_bytes is not None:
                observed_rss = _process_tree_rss_bytes(process.pid)
                if observed_rss > max_rss_bytes:
                    raise FreshProcessLimitError(
                        limit_kind="rss",
                        limit_value=max_rss_bytes,
                        observed_value=observed_rss,
                    )

            if workspace is not None:
                await _check_workspace(workspace)

            await asyncio.sleep(_BOUNDED_POLL_INTERVAL_SECONDS)
    finally:
        parent_connection.close()
        child_connection.close()
        cleanup = asyncio.create_task(
            asyncio.to_thread(_cleanup_bounded_process, process, tree)
        )
        canceled = False
        while not cleanup.done():
            try:
                await asyncio.shield(cleanup)
            except asyncio.CancelledError:
                canceled = True
        cleanup.result()
        if canceled:
            raise asyncio.CancelledError


async def run_in_fresh_process(
    func: Callable[..., _ProcessResult],
    *args: Any,
    timeout_seconds: float | None = None,
    max_rss_bytes: int | None = None,
    workspace: ProcessWorkspace | None = None,
) -> _ProcessResult:
    """Run CPU-heavy work in a spawned process and recycle it after one call.

    Callers that need hard resource limits opt into a dedicated one-shot
    process. The legacy executor path remains unchanged for existing callers.
    """

    if timeout_seconds is None and max_rss_bytes is None and workspace is None:
        executor = ProcessPoolExecutor(max_workers=1, mp_context=_SPAWN_CONTEXT)
        try:
            loop = asyncio.get_running_loop()
            return await loop.run_in_executor(executor, func, *args)
        finally:
            await asyncio.to_thread(executor.shutdown, wait=True, cancel_futures=True)

    if timeout_seconds is not None and timeout_seconds <= 0:
        raise ValueError("timeout_seconds must be positive")
    if max_rss_bytes is not None and max_rss_bytes <= 0:
        raise ValueError("max_rss_bytes must be positive")

    if workspace is not None:
        await _check_workspace(workspace)
    result = await _run_in_bounded_process(
        func,
        args,
        timeout_seconds=timeout_seconds,
        max_rss_bytes=max_rss_bytes,
        workspace=workspace,
    )
    # A fast worker may return before the first periodic observation. Check again
    # after the complete native tree has stopped, before accepting its candidate.
    if workspace is not None:
        await _check_workspace(workspace)
    return result
