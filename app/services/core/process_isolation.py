from __future__ import annotations

import asyncio
import multiprocessing
import time
from collections.abc import Callable
from concurrent.futures import ProcessPoolExecutor
from multiprocessing.connection import Connection
from typing import Any, TypeVar

_ProcessResult = TypeVar("_ProcessResult")
_SPAWN_CONTEXT = multiprocessing.get_context("spawn")
_BOUNDED_POLL_INTERVAL_SECONDS = 0.1


class FreshProcessLimitError(RuntimeError):
    """A bounded worker exceeded its configured RSS or wall-clock limit."""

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
        else:
            message = (
                "fresh process exceeded time limit: "
                f"observed={observed_value:.2f}s limit={limit_value:.2f}s"
            )
        super().__init__(message)


class FreshProcessWorkerError(RuntimeError):
    """A bounded worker exited without returning a result."""


def _bounded_worker_entry(
    connection: Connection,
    func: Callable[..., _ProcessResult],
    args: tuple[Any, ...],
) -> None:
    try:
        result = func(*args)
    except BaseException as exc:
        try:
            connection.send(("error", exc))
        except Exception:
            try:
                connection.send(
                    (
                        "error_text",
                        f"{type(exc).__name__}: {exc}",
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
    if not process.is_alive():
        process.join()
        return
    process.terminate()
    process.join(timeout=1.0)
    if process.is_alive():
        process.kill()
        process.join(timeout=1.0)


async def _run_in_bounded_process(
    func: Callable[..., _ProcessResult],
    args: tuple[Any, ...],
    *,
    timeout_seconds: float | None,
    max_rss_bytes: int | None,
) -> _ProcessResult:
    if max_rss_bytes is not None:
        try:
            import psutil  # noqa: F401
        except ImportError as exc:  # pragma: no cover - dependency is pinned
            raise RuntimeError(
                "psutil is required for bounded process RSS limits"
            ) from exc

    parent_connection, child_connection = _SPAWN_CONTEXT.Pipe(duplex=False)
    process = _SPAWN_CONTEXT.Process(
        target=_bounded_worker_entry,
        args=(child_connection, func, args),
        daemon=True,
    )
    process.start()
    child_connection.close()
    started = time.monotonic()
    try:
        while True:
            if parent_connection.poll():
                message_kind, payload = parent_connection.recv()
                if message_kind == "result":
                    return payload
                if message_kind == "error":
                    raise payload
                raise FreshProcessWorkerError(str(payload))

            if not process.is_alive():
                if parent_connection.poll(0.05):
                    continue
                raise FreshProcessWorkerError(
                    "fresh process exited without returning a result: "
                    f"exit_code={process.exitcode}"
                )

            elapsed_seconds = time.monotonic() - started
            if timeout_seconds is not None and elapsed_seconds >= timeout_seconds:
                await asyncio.to_thread(_terminate_process, process)
                raise FreshProcessLimitError(
                    limit_kind="time",
                    limit_value=timeout_seconds,
                    observed_value=elapsed_seconds,
                )

            if max_rss_bytes is not None:
                observed_rss = _process_tree_rss_bytes(process.pid)
                if observed_rss > max_rss_bytes:
                    await asyncio.to_thread(_terminate_process, process)
                    raise FreshProcessLimitError(
                        limit_kind="rss",
                        limit_value=max_rss_bytes,
                        observed_value=observed_rss,
                    )

            await asyncio.sleep(_BOUNDED_POLL_INTERVAL_SECONDS)
    finally:
        parent_connection.close()
        if process.is_alive():
            await asyncio.to_thread(_terminate_process, process)
        else:
            await asyncio.to_thread(process.join)
        process.close()


async def run_in_fresh_process(
    func: Callable[..., _ProcessResult],
    *args: Any,
    timeout_seconds: float | None = None,
    max_rss_bytes: int | None = None,
) -> _ProcessResult:
    """Run CPU-heavy work in a spawned process and recycle it after one call.

    Callers that need hard resource limits opt into a dedicated one-shot
    process. The legacy executor path remains unchanged for existing callers.
    """

    if timeout_seconds is None and max_rss_bytes is None:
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

    return await _run_in_bounded_process(
        func,
        args,
        timeout_seconds=timeout_seconds,
        max_rss_bytes=max_rss_bytes,
    )
