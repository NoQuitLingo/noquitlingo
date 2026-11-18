"""Exact three-sentence context from an already admitted managed EPUB chapter.

Use raw verified spans, not collocation's trimmed/dense sentence domain or a
whole decoded chapter. The caller retains decoded RAM through response teardown
and re-admits the exact publication after all file work.
"""

from collections.abc import Iterator
from contextlib import AsyncExitStack, closing
import json
from pathlib import Path

from app.services.content.reading import epub_prepared_read as prepared
from app.services.content.reading.epub_state_inputs import prepare_epub_state_inputs
from app.services.content.reading.managed_epub_read import EpubRead
from app.services.content_providers.epub.artifact_codec import EpubArtifactCodecError
from app.services.content_providers.epub.fragment_index import (
    CanonicalFragmentIndex,
    JsonSpan,
)
from app.services.core.managed_files import ManagedFiles


def _equals(index: CanonicalFragmentIndex, span: JsonSpan, text: str) -> bool:
    offset = 0
    with closing(index.string_chunks(span)) as chunks:
        for chunk in chunks:
            if text[offset : offset + len(chunk)] != chunk:
                return False
            offset += len(chunk)
    return offset == len(text)


def _sentences(index: CanonicalFragmentIndex) -> Iterator[JsonSpan]:
    blocks = index.field(index.root, "blocks")
    if blocks is None:
        return
    with closing(index.children(blocks)) as entries:
        for block in entries:
            kind = index.field(block, "type")
            if kind is None or not _equals(index, kind, "paragraph"):
                continue
            sentences = index.field(block, "sentences")
            if sentences is not None:
                with closing(index.children(sentences)) as spans:
                    yield from spans


def _select(raw, scratch, sizing, target_index, target_text):
    with CanonicalFragmentIndex(
        raw, scratch / "article.sqlite", max_index_bytes=sizing.index_bytes
    ) as index:
        previous = None
        matches = 0
        fallback = None
        fallback_index = None
        pending = False
        with closing(_sentences(index)) as sentences:
            for ordinal, span in enumerate(sentences):
                if span.kind != "string":
                    raise EpubArtifactCodecError("invalid review sentence span")
                if pending:
                    fallback = (fallback[0], span)
                    pending = False
                same = _equals(index, span, target_text)
                if ordinal == target_index and same:
                    following = next(sentences, None)
                    return (previous, following), ordinal
                if same:
                    matches += 1
                    fallback = (previous, None)
                    fallback_index = ordinal
                    pending = True
                previous = span
        return (fallback, fallback_index) if matches == 1 else ((None, None), None)


def _decode(raw: Path, spans):
    result = []
    with raw.open("rb") as source:
        for span in spans:
            if span is None:
                result.append(None)
                continue
            source.seek(span.start)
            encoded = source.read(span.size)
            if len(encoded) != span.size:
                raise EpubArtifactCodecError("short review sentence span")
            text = json.loads(encoded)
            if not isinstance(text, str):
                raise EpubArtifactCodecError("invalid review sentence value")
            result.append(text)
    return tuple(result)


async def prepare_managed_review_context(
    files: ManagedFiles,
    read: EpubRead,
    *,
    target_index: int,
    target_text: str,
    response_owner: AsyncExitStack,
    include_locator: bool = False,
) -> tuple:
    """Detach exact neighbors; caller must recheck access/revision before use.

    Full validation precedes selection, including blank paragraph sentences.
    Only two neighboring strings are decoded. The stored target remains the
    authority, using the existing exact-index/unique-text fallback semantics.
    Decoded-string/serialization headroom stays charged until the HTTP response
    ends; workspace handles and work are drained before this function returns.
    """
    async with prepare_epub_state_inputs(files, read) as inputs:
        article = inputs.sizes[2]
        async with files.workspaces.acquire(article.index_bytes) as scratch:
            with files.read_cache.reserve(prepared._PROJECT_RAM):
                spans, resolved_index = await files.work.run(
                    _select,
                    inputs.raw / "article",
                    scratch.root,
                    article,
                    target_index,
                    target_text,
                )
        # A late non-BMP character can widen both json.loads' input and result
        # to four bytes per character while the raw bytes remain live (9x).
        # Include decode/serialization headroom, retained through response exit.
        charge = 64 * 1024 + 16 * sum(span.size for span in spans if span is not None)
        response_owner.enter_context(files.read_cache.reserve(charge))
        decoded = await files.work.run(_decode, inputs.raw / "article", spans)
        return (*decoded, resolved_index) if include_locator else decoded
