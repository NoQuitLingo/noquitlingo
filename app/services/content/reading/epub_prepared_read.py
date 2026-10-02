"""Request-owned, bounded EPUB JSON preparation; no SQL or source discovery.

Spool only three admitted immutable resources, measure canonical token counts,
then reserve separate scratch/output capacity. Large strings cost their actual
bytes, not a per-byte SQLite amplification factor. The output workspace remains
owned by this async context until its caller finishes the HTTP response.
"""

from contextlib import AsyncExitStack, ExitStack, asynccontextmanager
from dataclasses import dataclass, replace
from pathlib import Path

from app.services.content.core.managed_resource_read import decoded_size, write_resource
from app.services.content.reading.managed_epub_read import EpubRead
from app.services.content.reading.epub_bundle_decorations import (
    PreparedBundleDecorations,
)
from app.services.content_providers.epub.article_projection import (
    ArticleFacts,
    inspect_article,
    project_article,
)
from app.services.content_providers.epub.fragment_index import (
    CanonicalFragmentIndex,
    FragmentSizing,
    measure_fragment,
)
from app.services.content_providers.epub.span_json import JsonWriter
from app.services.core.managed_storage import StorageError

# Three 1 MiB SQLite page caches, fixed scanner/path/output buffers, and the
# existing bounded manifest/image control models. No decoded chapter/context is
# retained. End-to-end RSS/concurrency qualification remains a separate gate.
_PROJECT_RAM = 16 * 1024**2
_NAMES = ("directory", "package", "article")


@dataclass(frozen=True)
class PreparationPlan:
    index_bytes: tuple[int, int, int]
    block_bytes: int
    sentence_bytes: int
    toc_bytes: int
    path_bytes: int
    body_bytes: int

    @property
    def scratch_bytes(self):
        return (
            sum(self.index_bytes)
            + self.block_bytes
            + self.sentence_bytes
            + self.toc_bytes
            + self.path_bytes
        )


class EpubOutputAdmissionError(StorageError):
    """No projection started: optional account decorations may be released once."""


@dataclass(frozen=True)
class PreparedEpubContent:
    path: Path
    size: int
    sha256: str
    facts: ArticleFacts


async def read_prepared_content(files, content, owners, *, chunk_size):
    """Stream private completed JSON; caller owns buffers/output through final send."""
    source = await owners.enter_async_context(
        files.work.resource(
            content.path.open, "rb", buffering=0, close=lambda file: file.close()
        )
    )
    remaining = content.size
    while remaining:
        chunk = await files.work.run(source.read, min(chunk_size, remaining))
        if not isinstance(chunk, bytes) or not 0 < len(chunk) <= min(
            chunk_size, remaining
        ):
            raise StorageError("storage.integrity_failed")
        remaining -= len(chunk)
        if not remaining and await files.work.run(source.read, 1):
            raise StorageError("storage.integrity_failed")
        yield chunk


def preparation_plan(
    sizes: tuple[FragmentSizing, FragmentSizing, FragmentSizing],
    *,
    source_id: str,
    include_sentences: bool,
):
    directory, package, article = sizes
    identity_bytes = len(source_id.encode("utf-8"))
    # New anchors/default fields are bounded per input node; giant existing
    # scalar/metadata values are copied once rather than charged per character.
    block_bytes = article.byte_count + article.token_count * (identity_bytes + 512) + 2
    sentence_bytes = (
        (article.byte_count + article.token_count * (identity_bytes + 128) + 2)
        if include_sentences
        else 0
    )
    # A TOC target can use a different descriptor's unit-model version: existing
    # models permit 4300-digit versions plus a 512-character source-item id. Keep
    # that worst-case annotation budget, not the usually short requested id.
    toc_bytes = (
        2 * package.byte_count
        + directory.byte_count
        + (package.token_count + min(10000, directory.token_count)) * 8192
        + 2
    )
    path_bytes = directory.byte_count + package.byte_count + 1
    # Path aliases are at most ten per descriptor (10,000 existing maximum).
    # Ancestor rows are package-owned nodes but live in the directory index.
    directory_index = (
        directory.index_bytes
        + min(10000, directory.token_count) * 2048
        + package.token_count * 128
    )
    # Up to three aliases per image are stored in the directory's page-limited
    # SQLite index, including ineligible paths that shadow eligible basenames.
    # Only referenced aliases enter the output, once each. Charge path text and
    # URL/row framing without hydrating a whole-image dictionary in RAM.
    image_framing = min(10000, directory.token_count) * 2048
    directory_index += 6 * directory.byte_count + image_framing
    indexes = (directory_index, package.index_bytes, article.index_bytes)
    body_bytes = (
        block_bytes
        + sentence_bytes
        + toc_bytes
        + article.byte_count
        + 3 * directory.byte_count
        + image_framing
        + 16 * 1024
    )
    return PreparationPlan(
        indexes, block_bytes, sentence_bytes, toc_bytes, path_bytes, body_bytes
    )


def _measure(root):
    return tuple(measure_fragment(root / name) for name in _NAMES)


def _project(
    read,
    raw,
    scratch,
    output,
    plan,
    *,
    requested_source_id,
    core,
    include_sentences,
    decorations=None,
):
    with ExitStack() as owners:
        if isinstance(decorations, PreparedBundleDecorations):
            decorations = decorations.open(owners)
        indexes = [
            owners.enter_context(
                CanonicalFragmentIndex(
                    raw / name,
                    scratch / (name + ".sqlite"),
                    max_index_bytes=maximum,
                )
            )
            for name, maximum in zip(_NAMES, plan.index_bytes, strict=True)
        ]

        def writer(path, maximum):
            return JsonWriter(
                owners.enter_context(path.open("x+b", buffering=0)), maximum=maximum
            )

        body = writer(output, plan.body_bytes)
        facts = project_article(
            *indexes,
            filename=read.indexed.filename,
            chapter_index=read.indexed.chapter_index,
            artifact_key=read.chapter.revision,
            source_id=read.source_id,
            requested_source_id=requested_source_id,
            core=core,
            output=body,
            blocks=writer(scratch / "blocks", plan.block_bytes),
            sentences=writer(scratch / "sentences", plan.sentence_bytes)
            if include_sentences
            else None,
            toc=writer(scratch / "toc", plan.toc_bytes),
            path_scratch=owners.enter_context(
                (scratch / "path").open("x+b", buffering=0)
            ),
            maximum_path_bytes=plan.path_bytes,
            classification_sentence_count=read.indexed.classification_sentence_count,
            managed_item_id=read.chapter.item_id,
            decorations=decorations,
        )
        return PreparedEpubContent(output, body.size, body.digest.hexdigest(), facts)


@asynccontextmanager
async def prepare_epub_content(
    files,
    read: EpubRead,
    *,
    requested_source_id: str,
    core: bool,
    include_sentences: bool,
):
    """Prepare before headers; caller owns output through final send/conditional.

    No SQL session may cross this boundary. Re-admit the same unit/publication
    after preparation, before 200/304 or overlays. A canceled worker is drained
    by StorageWork before scratch/raw/output reservations can be reclaimed.
    Errors do not retry providers or open a mutable legacy representation.
    """
    async with AsyncExitStack() as final:
        async with _verified_inputs(files, read) as (raw, sizes):
            prepared = await final.enter_async_context(
                _prepare_output(
                    files,
                    read,
                    raw,
                    sizes,
                    requested_source_id=requested_source_id,
                    core=core,
                    include_sentences=include_sentences,
                )
            )
        # Closed and removed: raw inputs, all indexes/intermediate JSON/scratch,
        # projection RAM. Only the completed output's admitted workspace remains.
        yield prepared


@asynccontextmanager
async def _prepare_output(
    files,
    read,
    raw,
    sizes,
    *,
    requested_source_id,
    core,
    include_sentences,
    decorations=None,
    decoration_bytes=0,
):
    if type(decoration_bytes) is not int or decoration_bytes < 0:
        raise StorageError("storage.invalid_request")
    plan = preparation_plan(
        sizes, source_id=read.source_id, include_sentences=include_sentences
    )
    # Decorated output is private and separately admitted; immutable scratch
    # projections are unchanged. Extra framing fits within the base allowance.
    plan = replace(plan, body_bytes=plan.body_bytes + decoration_bytes)
    async with AsyncExitStack() as final:
        async with AsyncExitStack() as working:
            try:
                scratch = await working.enter_async_context(
                    files.workspaces.acquire(plan.scratch_bytes)
                )
                output = await final.enter_async_context(
                    files.workspaces.acquire(plan.body_bytes)
                )
                working.enter_context(files.read_cache.reserve(_PROJECT_RAM))
            except BaseException as exc:
                # A worker Future can retain its exception traceback, including
                # this frame, after unwinding. Do not leave optional user data in
                # that frame after the caller retires its reservation to retry.
                decorations = None
                if isinstance(exc, StorageError) and exc.code in {
                    "storage.busy",
                    "storage.capacity_exhausted",
                }:
                    raise EpubOutputAdmissionError(exc.code, retryable=True) from None
                raise
            prepared = await files.work.run(
                _project,
                read,
                raw,
                scratch.root,
                output.root / "body",
                plan,
                requested_source_id=requested_source_id,
                core=core,
                include_sentences=include_sentences,
                decorations=decorations,
            )
        yield prepared


@asynccontextmanager
async def prepare_epub_bundle_from_inputs(
    files, read, inputs, *, include_sentences, decorations, decoration_bytes
):
    """Use the caller's verified raw files; retain only the new private output.

    Enter inside prepare_epub_state_inputs, then close raw inputs before headers.
    Decoded decorations retain their account reservation; prepared decorations
    instead retain their private file workspace through this projection. Only an
    admission error, before projection starts, permits dropping optional state
    and trying output admission once more; no provider or integrity retry.
    """
    if (
        inputs.facts.source_id != read.source_id
        or inputs.facts.core_revision != read.chapter.revision
    ):
        raise StorageError("storage.invalid_reference")
    preparation = _prepare_output(
        files,
        read,
        inputs.raw,
        inputs.sizes,
        requested_source_id=read.source_id,
        core=False,
        include_sentences=include_sentences,
        decorations=decorations,
        decoration_bytes=decoration_bytes,
    )
    # Transfer before awaiting entry. A failed worker Future can retain the inner
    # frame and its f_back chain to this outer generator, even without this frame
    # appearing directly in the exception traceback. Inner cleanup alone cannot
    # release this duplicate reference before optional RAM is retired for retry.
    decorations = None
    async with preparation as content:
        yield content


@asynccontextmanager
async def _verified_inputs(files, read):
    if files.workspaces is None:
        raise StorageError("storage.workspace_unconfigured")
    resources = (read.directory, read.package, read.chapter)
    if tuple(resource.resource.delivery.kind for resource in resources) != (
        "object",
        "gzip_member",
        "gzip_member",
    ):
        raise StorageError("storage.integrity_failed")
    lengths = tuple(decoded_size(resource) for resource in resources)
    async with AsyncExitStack() as inputs:
        raw = await inputs.enter_async_context(
            files.workspaces.acquire(max(1, sum(lengths)))
        )
        for name, resource, size in zip(_NAMES, resources, lengths, strict=True):
            if (
                await write_resource(files, resource, raw.root / name, maximum=size)
                != size
            ):
                raise StorageError("storage.integrity_failed")
        # Keep projection RAM only during blocking CPU work, never through a
        # consumer's SQL phase between facts inspection and an optional window.
        with files.read_cache.reserve(_PROJECT_RAM):
            sizes = await files.work.run(_measure, raw.root)
        yield raw.root, sizes


def _inspect(read, raw, scratch, sizes):
    with ExitStack() as owners:
        indexes = [
            owners.enter_context(
                CanonicalFragmentIndex(
                    raw / name,
                    scratch / (name + ".sqlite"),
                    max_index_bytes=size.index_bytes,
                )
            )
            for name, size in zip(_NAMES, sizes, strict=True)
        ]
        return inspect_article(
            *indexes,
            chapter_index=read.indexed.chapter_index,
            artifact_key=read.chapter.revision,
            source_id=read.source_id,
            classification_sentence_count=read.indexed.classification_sentence_count,
        )


async def prepare_epub_facts(files, read: EpubRead) -> ArticleFacts:
    """Validate state inputs without generating/discarding a complete content body.

    All files/indexes/RAM are reclaimed before returning detached facts. The
    caller must re-admit the exact read before using them with live user state.
    This does not make account overlays or SQL neighbor titles byte-bounded.
    """
    async with _verified_inputs(files, read) as (raw, sizes):
        async with files.workspaces.acquire(
            sum(size.index_bytes for size in sizes)
        ) as scratch:
            with files.read_cache.reserve(_PROJECT_RAM):
                return await files.work.run(_inspect, read, raw, scratch.root, sizes)
