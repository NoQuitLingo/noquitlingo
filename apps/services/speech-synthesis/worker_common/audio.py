"""Audio encoding and sync-generator bridging for model workers."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Callable, Iterable
from concurrent.futures import TimeoutError as FutureTimeoutError
from io import BytesIO
import threading
from typing import Any, TypeVar
import wave

from anyio import CancelScope

T = TypeVar("T")


async def run_blocking_until_complete(function: Callable[[], T]) -> T:
    """Run non-interruptible model work without outliving its request slot."""

    task = asyncio.create_task(asyncio.to_thread(function))
    try:
        return await asyncio.shield(task)
    except asyncio.CancelledError:
        # Cancelling ``to_thread`` only detaches the awaiter. Wait for the
        # actual model call before propagating cancellation so the host cannot
        # release its GPU-capacity reservation too early.
        with CancelScope(shield=True):
            try:
                await task
            except Exception:
                # The request is already cancelled; model failure is secondary.
                pass
        raise


def samples_to_pcm_s16le(samples: Any, *, normalized: bool) -> bytes:
    """Convert a NumPy array or Torch tensor to little-endian mono PCM."""

    import numpy as np

    if hasattr(samples, "detach"):
        samples = samples.detach().float().cpu().numpy()
    array = np.asarray(samples)
    array = np.squeeze(array)
    if normalized:
        array = np.clip(array, -1.0, 1.0) * 32767.0
    else:
        array = np.clip(array, -32768.0, 32767.0)
    return array.astype("<i2", copy=False).tobytes()


def pcm_s16le_to_wav(pcm: bytes, *, sample_rate_hz: int, channels: int = 1) -> bytes:
    output = BytesIO()
    with wave.open(output, "wb") as wav_file:
        wav_file.setnchannels(channels)
        wav_file.setsampwidth(2)
        wav_file.setframerate(sample_rate_hz)
        wav_file.writeframes(pcm)
    return output.getvalue()


async def bytes_in_chunks(data: bytes, *, chunk_size: int = 64 * 1024):
    for offset in range(0, len(data), chunk_size):
        yield data[offset : offset + chunk_size]


async def sync_iterable_to_async(
    factory: Callable[[], Iterable[T]],
    transform: Callable[[T], bytes],
    *,
    queue_size: int = 2,
) -> AsyncIterator[bytes]:
    """Run a blocking model iterator in one thread with bounded backpressure."""

    loop = asyncio.get_running_loop()
    queue: asyncio.Queue[tuple[str, object]] = asyncio.Queue(maxsize=queue_size)
    stopped = threading.Event()

    def publish(kind: str, value: object) -> bool:
        if stopped.is_set():
            return False
        future = asyncio.run_coroutine_threadsafe(queue.put((kind, value)), loop)
        while True:
            try:
                future.result(timeout=0.05)
            except FutureTimeoutError:
                if stopped.is_set():
                    future.cancel()
                    return False
            except BaseException:
                return False
            else:
                return True

    def produce() -> None:
        iterator: Iterable[T] | None = None
        failure: BaseException | None = None
        try:
            iterator = iter(factory())
            for item in iterator:
                if stopped.is_set() or not publish("item", transform(item)):
                    break
        except BaseException as exc:
            failure = exc
        finally:
            if iterator is not None:
                close = getattr(iterator, "close", None)
                if close is not None:
                    try:
                        close()
                    except BaseException as exc:
                        if failure is None:
                            failure = exc
            if failure is not None:
                publish("error", failure)
            publish("done", None)

    producer = asyncio.create_task(asyncio.to_thread(produce))
    try:
        while True:
            kind, value = await queue.get()
            if kind == "done":
                break
            if kind == "error":
                assert isinstance(value, BaseException)
                raise value
            assert isinstance(value, bytes)
            if value:
                yield value
    finally:
        stopped.set()
        # Cancelling asyncio.to_thread only detaches the awaiter; Python cannot
        # stop the model thread. Keep the request/capacity reservation alive
        # until the iterator has observed ``stopped`` and actually returned.
        with CancelScope(shield=True):
            await producer
