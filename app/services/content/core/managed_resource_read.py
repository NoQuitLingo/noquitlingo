"""Bounded exact member reads after domain admission, never remote archives.

Only import-qualified maps reach this owner. gzip keeps the canonical fragment
hash; ZIP keeps its existing CRC. Neither hashes the whole source on a cold read.
The decoded lease must outlive parsing/projection; account overlays are not cached.
"""

from contextlib import asynccontextmanager
import hashlib
from pathlib import Path
import zlib

from app.models.content.content_publication_schemas import (
    GzipMemberDelivery,
    WholeObjectDelivery,
    ZipMemberDelivery,
)
from app.services.content.core.content_publications import ContentResourceRead
from app.services.core.managed_files import ManagedFiles
from app.services.core.managed_storage import MAX_READ_BYTES, StorageError

_CHUNK = 64 * 1024


def decoded_size(resource: ContentResourceRead) -> int:
    delivery = resource.resource.delivery
    return (
        resource.object_size
        if isinstance(delivery, WholeObjectDelivery)
        else delivery.decoded_length
    )


class _Decoder:
    def __init__(self, delivery, size, sink):
        self.delivery = delivery
        self.size = size
        self.sink = sink
        self.received = 0
        self.decoded = 0
        self.crc = 0
        self.digest = (
            hashlib.sha256() if isinstance(delivery, GzipMemberDelivery) else None
        )
        self.inflater = (
            zlib.decompressobj(31)
            if isinstance(delivery, GzipMemberDelivery)
            else zlib.decompressobj(-15)
            if isinstance(delivery, ZipMemberDelivery) and delivery.method == "deflate"
            else None
        )

    def feed(self, chunk):
        self.received += len(chunk)
        if len(chunk) > _CHUNK:
            raise StorageError("storage.integrity_failed")
        pending = chunk
        try:
            while pending:
                if self.inflater is None:
                    output, pending = pending, b""
                else:
                    if self.inflater.eof:
                        raise StorageError("storage.integrity_failed")
                    output = self.inflater.decompress(pending, _CHUNK)
                    pending = self.inflater.unconsumed_tail
                    if self.inflater.unused_data:
                        raise StorageError("storage.integrity_failed")
                if self.decoded + len(output) > self.size:
                    raise StorageError("storage.integrity_failed")
                if output:
                    self.sink(output)
                self.decoded += len(output)
                if self.digest is not None:
                    self.digest.update(output)
                if isinstance(self.delivery, ZipMemberDelivery):
                    self.crc = zlib.crc32(output, self.crc)
        except zlib.error:
            raise StorageError("storage.integrity_failed") from None

    def finish(self):
        expected_input = (
            self.size
            if isinstance(self.delivery, WholeObjectDelivery)
            else self.delivery.length
        )
        if (
            self.received != expected_input
            or self.decoded != self.size
            or (self.inflater is not None and not self.inflater.eof)
            or (
                self.digest is not None
                and self.digest.hexdigest() != self.delivery.sha256
            )
            or (
                isinstance(self.delivery, ZipMemberDelivery)
                and self.crc != self.delivery.crc32
            )
        ):
            raise StorageError("storage.integrity_failed")
        return self.decoded

    def consume(self, encoded):
        # The input may be a borrowed subrange of one larger compressed fill.
        # Never copy that parent or leave exported subviews in an error traceback
        # after the cache's byte charge retires. Worker ownership drains this
        # scope before its parent lease is released, even on cancellation.
        with memoryview(encoded) as view:
            for start in range(0, len(view), _CHUNK):
                with view[start : start + _CHUNK] as chunk:
                    self.feed(chunk)
        return self.finish()


def _span(admitted: ContentResourceRead, maximum: int) -> tuple[int, int, int]:
    delivery = admitted.resource.delivery
    size = decoded_size(admitted)
    start, length = (
        (0, admitted.object_size)
        if isinstance(delivery, WholeObjectDelivery)
        else (delivery.offset, delivery.length)
    )
    if (
        not 0 <= size <= maximum
        or start < 0
        or length < 0
        or start + length > admitted.object_size
    ):
        raise StorageError("storage.integrity_failed")
    return size, start, length


async def _stream_decode(files, admitted, decoder, start, length):
    if not length:
        return await files.work.run(decoder.finish)
    failure = None
    try:
        async with files.stream(
            admitted.resource.object_id, start=start, end=start + length - 1
        ) as stream:
            try:
                remaining = length
                while remaining:
                    chunk = await stream.read(min(_CHUNK, remaining))
                    if not chunk or len(chunk) > min(_CHUNK, remaining):
                        raise StorageError("storage.integrity_failed")
                    remaining -= len(chunk)
                    await files.work.run(decoder.feed, chunk)
                if await stream.read(1):
                    raise StorageError("storage.integrity_failed")
                return await files.work.run(decoder.finish)
            except BaseException as exc:
                failure = exc
                raise
    except BaseException:
        # A provider close error or a second cancel must not replace the cause.
        if failure is not None:
            raise failure
        raise


class _FileSink:
    def __init__(self, destination: Path):
        self.destination = destination
        self.complete = False
        self.output = destination.open("xb")

    def write(self, chunk):
        if self.output.write(chunk) != len(chunk):
            raise StorageError("storage.local_io_failed")

    def close(self):
        if self.complete:
            return  # Validated and closed; the request workspace now retains it.
        try:
            self.output.close()
        finally:
            self.destination.unlink(missing_ok=True)


async def write_resource(
    files: ManagedFiles,
    admitted: ContentResourceRead,
    destination: Path,
    *,
    maximum: int,
) -> int:
    """Spool one admitted resource, returning its validated decoded byte count.

    The caller owns the existing request workspace, disk reservation and maximum,
    and must close its DB session before entering this byte-work boundary. Output
    is exclusive-create only and never enters the shared RAM cache. One contiguous
    mapped stream uses a fixed decoder/transport reservation, not output-sized RAM.
    Partial output is removed after writes drain. A fully validated, closed file
    belongs to the caller's workspace even if cancellation interrupts the final
    return; that workspace lease must always reclaim its files on request exit.
    """
    size, start, length = _span(admitted, maximum)
    with files.read_cache.reserve(6 * _CHUNK):
        failure = None
        try:
            async with files.work.resource(
                _FileSink, destination, close=lambda sink: sink.close()
            ) as sink:
                try:
                    decoder = _Decoder(admitted.resource.delivery, size, sink.write)
                    result = await _stream_decode(
                        files, admitted, decoder, start, length
                    )
                    # Drain flush/close before accepting the output. Cancellation
                    # here still discards it through the reserved teardown owner.
                    await files.work.run(sink.output.close)
                    sink.complete = True
                except BaseException as exc:
                    failure = exc
                    raise
        except BaseException:
            if failure is not None:
                raise failure
            raise
    return result


@asynccontextmanager
async def read_resource_bytes(
    files: ManagedFiles,
    admitted: ContentResourceRead,
    *,
    maximum: int,
    batch_end: int | None = None,
):
    """Decode one exact member; optional neighbor bytes stay compressed and bounded.

    Only a freshly authorized domain plan may supply ``batch_end``. No optional
    neighbor is decoded, projected or authorized by a cache hit. Large compressed
    spans use one contiguous provider stream, not repeated GETs
    or a full-object materialization. Global capacity exhaustion is a retryable
    admission failure, not a corrupt book or a new logical-unit size restriction.
    """
    size, start, length = _span(admitted, maximum)
    # bytearray growth, immutable result and two small decode/transport chunks.
    with files.read_cache.reserve(3 * size + 2 * _CHUNK):
        output = bytearray()
        decoder = _Decoder(admitted.resource.delivery, size, output.extend)
        if length and length <= MAX_READ_BYTES:
            async with files.borrow_range(
                admitted.resource.object_id,
                start=start,
                end=start + length - 1,
                batch_end=batch_end,
            ) as encoded:
                await files.work.run(decoder.consume, encoded)
                del encoded
        else:
            await _stream_decode(files, admitted, decoder, start, length)
        payload = await files.work.run(bytes, output)
        # Discard the builder before yielding; only immutable bytes remain live.
        del decoder, output
        yield payload
