"""Request-owned EPUB facts and optional sentence spans from one verified spool.

Only immutable raw files survive inspection for the caller's SQL re-admission.
Optional collocation text gets a separate output owner, never another resource
fetch or a decoded chapter model. These descriptors are not authorization grants.
"""

from collections.abc import AsyncIterator, Callable, Iterable
from contextlib import AsyncExitStack, asynccontextmanager
from dataclasses import dataclass
from pathlib import Path

from app.services.content.reading import epub_prepared_read as prepared
from app.services.content.reading.managed_epub_read import EpubRead
from app.services.content_providers.epub.article_projection import ArticleFacts
from app.services.content_providers.epub.fragment_index import (
    CanonicalFragmentIndex,
    FragmentSizing,
)
from app.services.content_providers.epub.sentence_window import (
    SentenceWindow,
    write_sentence_window,
)
from app.services.core.managed_files import ManagedFiles


@dataclass(frozen=True)
class PreparedEpubStateInputs:
    facts: ArticleFacts
    raw: Path
    sizes: tuple[FragmentSizing, ...]


@dataclass(frozen=True)
class PreparedEpubSentenceWindow:
    path: Path
    window: SentenceWindow | None
    size: int


@asynccontextmanager
async def prepare_epub_state_inputs(
    files: ManagedFiles, read: EpubRead
) -> AsyncIterator[PreparedEpubStateInputs]:
    """Inspect once; retain only raw workspace ownership until context exit.

    The caller owns short SQL re-admission phases after inspection and must not
    retain this descriptor past the context. No SQL session may cross entry or
    teardown file work. StorageWork drains canceled inspection before cleanup.
    """
    async with prepared._verified_inputs(files, read) as (raw, sizes):
        async with files.workspaces.acquire(
            sum(size.index_bytes for size in sizes)
        ) as scratch:
            with files.read_cache.reserve(prepared._PROJECT_RAM):
                facts = await files.work.run(
                    prepared._inspect, read, raw, scratch.root, sizes
                )
        yield PreparedEpubStateInputs(facts, raw, sizes)


def _write_window(
    raw, scratch, output, article, *, cache_key_for_chunks, anchor_hint, resume_anchor
):
    # The complete index/output lifetime belongs to this one blocking operation;
    # no SQLite connection, cursor or file handle crosses threads or the return.
    with (
        CanonicalFragmentIndex(
            raw / "article",
            scratch / "article.sqlite",
            max_index_bytes=article.index_bytes,
        ) as index,
        output.open("x+b", buffering=0) as destination,
    ):
        window = write_sentence_window(
            index,
            destination,
            maximum=max(1, article.byte_count),
            cache_key_for_chunks=cache_key_for_chunks,
            anchor_hint=anchor_hint,
            resume_anchor=resume_anchor,
        )
        return PreparedEpubSentenceWindow(output, window, destination.tell())


@asynccontextmanager
async def prepare_epub_sentence_window(
    files: ManagedFiles,
    inputs: PreparedEpubStateInputs,
    *,
    anchor_hint: int | None = None,
    resume_anchor: object = None,
    cache_key_for_chunks: Callable[[Iterable[str]], str],
) -> AsyncIterator[PreparedEpubSentenceWindow]:
    """Prepare optional text inside the live inputs context, outside SQL phases.

    The caller decides collocation eligibility. Trimmed UTF-8 cannot exceed the
    validated canonical article bytes. Scratch/index/RAM exit before yielding;
    only the separately admitted final output remains owned until context exit.
    """
    article = inputs.sizes[2]
    async with AsyncExitStack() as final:
        async with files.workspaces.acquire(article.index_bytes) as scratch:
            output = await final.enter_async_context(
                files.workspaces.acquire(max(1, article.byte_count))
            )
            with files.read_cache.reserve(prepared._PROJECT_RAM):
                window = await files.work.run(
                    _write_window,
                    inputs.raw,
                    scratch.root,
                    output.root / "sentences",
                    article,
                    cache_key_for_chunks=cache_key_for_chunks,
                    anchor_hint=anchor_hint,
                    resume_anchor=resume_anchor,
                )
        yield window
