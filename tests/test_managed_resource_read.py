"""Exact qualified member integrity, bounded decoding and one-stream delivery."""

from contextlib import asynccontextmanager
from dataclasses import replace
import gzip
import hashlib
from types import SimpleNamespace
import zlib

import pytest

from app.models.content.content_publication_schemas import (
    ContentResourceSpec,
    GzipMemberDelivery,
    WholeObjectDelivery,
    ZipMemberDelivery,
)
from app.services.content.core.content_publications import ContentResourceRead
from app.services.content.core import managed_resource_read as reader
from app.services.content_providers.epub.delivery_manifest import image_aliases
from app.services.core.managed_storage import StorageError
from app.services.core.storage_read_cache import StorageReadCache
from app.services.core.storage_work import StorageWork


def resource(kind, payload):
    if kind == "gzip":
        encoded = gzip.compress(payload, mtime=0)
        delivery = GzipMemberDelivery(
            offset=17,
            length=len(encoded),
            decoded_length=len(payload),
            sha256=hashlib.sha256(payload).hexdigest(),
        )
        role = "chapter"
    elif kind in {"stored", "deflate"}:
        compressor = zlib.compressobj(wbits=-15)
        encoded = (
            payload
            if kind == "stored"
            else compressor.compress(payload) + compressor.flush()
        )
        delivery = ZipMemberDelivery(
            offset=17,
            length=len(encoded),
            decoded_length=len(payload),
            method=kind,
            crc32=zlib.crc32(payload),
        )
        role = "image"
    else:
        encoded, delivery, role = payload, WholeObjectDelivery(), "image"
    return encoded, ContentResourceRead(
        "p",
        1,
        "epub",
        "d" * 64,
        ContentResourceSpec(
            key="image" if role == "image" else "chapters/0",
            role=role,
            object_id="a" * 32,
            media_type="application/json",
            delivery=delivery,
        ),
        len(encoded) + (17 if kind != "object" else 0),
        "f" * 64,
    )


class Files:
    def __init__(self, encoded):
        self.encoded = encoded
        self.work = StorageWork(workers=1, queued=1)
        self.read_cache = StorageReadCache()
        self.ranges, self.streams, self.closed = [], [], 0

    @asynccontextmanager
    async def cached_range(self, object_id, **kwargs):
        self.ranges.append(kwargs)
        yield self.encoded

    @asynccontextmanager
    async def stream(self, object_id, **kwargs):
        self.streams.append(kwargs)
        position = 0

        async def read(size):
            nonlocal position
            chunk = self.encoded[position : position + size]
            position += len(chunk)
            return chunk

        try:
            yield SimpleNamespace(read=read)
        finally:
            self.closed += 1

    async def close(self):
        await self.read_cache.aclose()
        await self.work.aclose()


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", ["gzip", "stored", "deflate", "object"])
@pytest.mark.parametrize("stream", [False, True])
async def test_exact_member_cached_or_single_stream(kind, stream, monkeypatch):
    payload = ("A chapter with Unicode: 你好. " * 10000).encode()
    encoded, admitted = resource(kind, payload)
    files = Files(encoded)
    monkeypatch.setattr(reader, "MAX_READ_BYTES", 1 if stream else len(encoded))
    try:
        async with reader.read_resource_bytes(
            files, admitted, maximum=len(payload)
        ) as value:
            assert value == payload
            assert files.read_cache.used_bytes >= len(payload)
        assert files.read_cache.used_bytes == 0
        assert len(files.ranges) == (0 if stream else 1)
        assert len(files.streams) == (1 if stream else 0)
        assert files.closed == (1 if stream else 0)
        assert (files.streams or files.ranges)[0] == {
            "start": 0 if kind == "object" else 17,
            "end": admitted.object_size - 1,
        }
    finally:
        await files.close()


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", ["gzip", "stored", "deflate", "object"])
@pytest.mark.parametrize("corruption", ["short", "extra", "changed", "output_bound"])
async def test_bad_member_never_yields_partial_success(kind, corruption):
    payload = b"the exact imported chapter or image" * 100
    encoded, admitted = resource(kind, payload)
    if corruption == "short":
        encoded = encoded[:-1]
    elif corruption == "extra":
        encoded += b"x"
    elif corruption == "changed":
        if kind == "object":
            # Immutable whole objects do not gain a new read-time hashing layer.
            return
        changed = bytearray(encoded)
        changed[len(encoded) // 2] ^= 8
        encoded = bytes(changed)
    else:
        if kind == "object":
            admitted = replace(admitted, object_size=admitted.object_size - 1)
        else:
            admitted = replace(
                admitted,
                resource=admitted.resource.model_copy(
                    update={
                        "delivery": admitted.resource.delivery.model_copy(
                            update={"decoded_length": len(payload) - 1}
                        )
                    }
                ),
            )
    files = Files(encoded)
    try:
        with pytest.raises(StorageError, match="storage.integrity_failed"):
            async with reader.read_resource_bytes(
                files, admitted, maximum=len(payload)
            ):
                pytest.fail("corrupt bytes escaped")
        assert files.read_cache.used_bytes == 0
    finally:
        await files.close()


@pytest.mark.asyncio
async def test_capacity_is_admitted_before_any_provider_io():
    encoded, admitted = resource("gzip", b"x" * 1024)
    files = Files(encoded)
    try:
        with files.read_cache.reserve(64 * 1024**2):
            with pytest.raises(StorageError, match="storage.busy"):
                async with reader.read_resource_bytes(files, admitted, maximum=1024):
                    pytest.fail("over-budget decode")
        assert not files.ranges and not files.streams
    finally:
        await files.close()


@pytest.mark.parametrize("kind", ["epub", "pdf"])
@pytest.mark.parametrize("status", [400, 404, 409, 502, 503])
def test_managed_read_error_retries_only_temporary_unavailability(kind, status):
    from app.services.content.reading.managed_epub_read import epub_error
    from app.services.content.reading.managed_pdf_read import managed_pdf_error

    error = (epub_error if kind == "epub" else managed_pdf_error)(status=status)
    assert error.retryable is (status == 503)
    assert error.headers["Cache-Control"] == "private, no-store"


def test_image_aliases_preserve_exact_then_opf_relative_then_unique_basename():
    images = [
        SimpleNamespace(path=path, key=str(i))
        for i, path in enumerate(
            (
                "OEBPS/Images/cover.png",
                "Images/cover.png",
                "OEBPS/Art/cover.png",
                "OEBPS/Art/unique.png",
            )
        )
    ]
    aliases = image_aliases(images, "OEBPS")
    assert aliases["Images/cover.png"] == "1"  # Full path wins over OPF-relative.
    assert aliases["Art/cover.png"] == "2"
    assert "cover.png" not in aliases  # Ambiguous basename never guesses.
    assert aliases["unique.png"] == aliases["Art/unique.png"] == "3"
