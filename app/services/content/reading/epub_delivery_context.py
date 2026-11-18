"""App-cache-owned immutable chapter context, below fresh domain admission.

This owner has no account or HTTP authority. Callers close SQL first and must
re-admit the same canonical item/publication after this context's preparation (or
cache hit) before responding. Only the directory and package are read here.
"""

from contextlib import AsyncExitStack, asynccontextmanager
import hashlib
import re

from app.services.content.core.canonical_json_stream import canonical_json_bytes
from app.services.content.core.managed_resource_read import (
    decoded_size,
    read_resource_bytes,
)
from app.services.content.core.reader_sql_snapshot import discard_reader_failure_frames
from app.services.content.reading.epub_delivery_projection import (
    EpubCoreContextBytes,
    EpubCoreProjectionError,
    MAX_CONTEXT_BYTES,
    MAX_INPUT_BYTES,
    prepare_core_context,
)
from app.services.content.reading.managed_epub_read import EpubRead
from app.services.core.managed_files import ManagedFiles


def core_context_key(read: EpubRead, *, deployment_id: str) -> str:
    """No filename, account, requested alias, chapter or signed source in key."""
    if (
        not isinstance(deployment_id, str)
        or re.fullmatch(r"[A-Za-z0-9_-]{16,128}", deployment_id) is None
    ):
        raise EpubCoreProjectionError()
    resources = (read.chapter, read.directory, read.package)
    if (
        len({(row.item_id, row.publication_id, row.revision) for row in resources}) != 1
        or any(row.kind != "epub" for row in resources)
        or read.chapter.resource.delivery.kind != "gzip_member"
        or read.package.resource.delivery.kind != "gzip_member"
        or read.directory.resource.delivery.kind != "object"
    ):
        raise EpubCoreProjectionError()
    # This existing small-reader bound qualifies the complete input, not just a
    # deceptively small chapter with a huge navigation/package dependency.
    if sum(decoded_size(resource) for resource in resources) > MAX_INPUT_BYTES:
        raise EpubCoreProjectionError(profile=True)
    if read.chapter.resource.delivery.length > MAX_INPUT_BYTES:
        raise EpubCoreProjectionError(profile=True)
    identity = {
        "format": "epub-core-context-v1",
        "deployment": deployment_id,
        "publication_id": read.directory.publication_id,
        "item_id": read.directory.item_id,
        "revision": read.directory.revision,
        "resources": [
            {
                "object_size": resource.object_size,
                "object_sha256": resource.object_sha256,
                "resource": resource.resource.model_dump(mode="json"),
            }
            for resource in (read.directory, read.package)
        ],
    }
    return hashlib.sha256(canonical_json_bytes(identity)).hexdigest()


def _body_digest(body):
    return hashlib.sha256(body).hexdigest()


@asynccontextmanager
async def read_core_context(files: ManagedFiles, read: EpubRead, *, deployment_id: str):
    """Lease completed context bytes through final response consumption.

    StorageReadCache.build owns the single shared output/fill. Its loader owns
    separately admitted raw bytes and bounded Python projection work, drained
    before its charge retires. A hit never caches the caller's permission. There
    is no private secondary cache or retained decoded model tree.
    """
    key = core_context_key(read, deployment_id=deployment_id)
    size = decoded_size(read.directory) + decoded_size(read.package)

    async def load():
        # Raw JSON, strict model copies, TOC/path aliases, Unicode and completed
        # serialization share this reservation. This is a working allowance,
        # not an OS-enforced RSS promise. Output retention is separately charged.
        with files.read_cache.reserve(32 * size + 8 * MAX_CONTEXT_BYTES + 256 * 1024):
            async with AsyncExitStack() as raw:
                directory = package = prepared = None
                try:
                    directory = await raw.enter_async_context(
                        read_resource_bytes(
                            files, read.directory, maximum=MAX_INPUT_BYTES
                        )
                    )
                    package = await raw.enter_async_context(
                        read_resource_bytes(
                            files, read.package, maximum=MAX_INPUT_BYTES
                        )
                    )
                    prepared = await files.work.run(
                        prepare_core_context,
                        directory,
                        package,
                        artifact_key=read.chapter.revision,
                        item_id=read.chapter.item_id,
                    )
                    return prepared.body
                except BaseException as exc:
                    # StorageWork has drained before raising. Hidden worker/model
                    # frames cannot outlive the reservation even with GC paused.
                    discard_reader_failure_frames(exc)
                    raise
                finally:
                    directory = package = prepared = None

    async with files.read_cache.build(
        ("epub-core-context-v1", key), MAX_CONTEXT_BYTES, load
    ) as body:
        try:
            digest = await files.work.run(_body_digest, body)
            yield EpubCoreContextBytes(body, digest)
        except BaseException as exc:
            discard_reader_failure_frames(exc)
            raise
        finally:
            body = None
