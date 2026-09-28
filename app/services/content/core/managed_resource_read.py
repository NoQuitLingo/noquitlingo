"""Bounded exact member reads after domain admission, never remote archives.

Only import-qualified maps reach this owner. gzip keeps the canonical fragment
hash; ZIP keeps its existing CRC. Neither hashes the whole source on a cold read.
The decoded lease must outlive parsing/projection; account overlays are not cached.
"""

from contextlib import asynccontextmanager
import hashlib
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
    def __init__(self, delivery, size):
        self.delivery = delivery
        self.size = size
        self.received = 0
        self.output = bytearray()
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
                if len(self.output) + len(output) > self.size:
                    raise StorageError("storage.integrity_failed")
                self.output.extend(output)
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
            or len(self.output) != self.size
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
        return bytes(self.output)

    def consume(self, encoded):
        for start in range(0, len(encoded), _CHUNK):
            self.feed(encoded[start : start + _CHUNK])
        return self.finish()


@asynccontextmanager
async def read_resource_bytes(
    files: ManagedFiles, admitted: ContentResourceRead, *, maximum: int
):
    """One exact range or stream; retain compressed bytes only within shared limits.

    Large compressed spans use one contiguous provider stream, not repeated GETs
    or a full-object materialization. Global capacity exhaustion is a retryable
    admission failure, not a corrupt book or a new logical-unit size restriction.
    """
    delivery = admitted.resource.delivery
    size = decoded_size(admitted)
    start, length = (
        (0, admitted.object_size)
        if isinstance(delivery, WholeObjectDelivery)
        else (delivery.offset, delivery.length)
    )
    if not 0 <= size <= maximum or start + length > admitted.object_size:
        raise StorageError("storage.integrity_failed")
    # bytearray growth, immutable result and two small decode/transport chunks.
    with files.read_cache.reserve(3 * size + 2 * _CHUNK):
        decoder = _Decoder(delivery, size)
        if not length:
            payload = decoder.finish()
        elif length <= MAX_READ_BYTES:
            async with files.cached_range(
                admitted.resource.object_id, start=start, end=start + length - 1
            ) as encoded:
                payload = await files.work.run(decoder.consume, encoded)
        else:
            async with files.stream(
                admitted.resource.object_id, start=start, end=start + length - 1
            ) as stream:
                remaining = length
                while remaining:
                    chunk = await stream.read(min(_CHUNK, remaining))
                    if not chunk or len(chunk) > min(_CHUNK, remaining):
                        raise StorageError("storage.integrity_failed")
                    remaining -= len(chunk)
                    await files.work.run(decoder.feed, chunk)
                if await stream.read(1):
                    raise StorageError("storage.integrity_failed")
                payload = await files.work.run(decoder.finish)
        # Discard the builder before yielding; only immutable bytes remain live.
        del decoder
        yield payload
