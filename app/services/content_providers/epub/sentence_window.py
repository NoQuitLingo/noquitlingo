"""Select the existing collocation bootstrap window from validated block spans.

Call only after inspect_article (or complete projection) validates this article.
Blank sentence strings are filtered and nonblank strings are stripped, matching
Reading's bootstrap ordinals rather than the unfiltered wire sentence indexes.
Only at most 24 descriptors are retained. Even one huge selected sentence stays
in caller-owned output; cache identity is computed through bounded text chunks.
"""

from contextlib import closing
from dataclasses import dataclass

from app.services.core.managed_storage import StorageError
from app.services.learning.collocation_bootstrap_service import (
    COLLOCATION_BOOTSTRAP_AFTER,
    COLLOCATION_BOOTSTRAP_BEFORE,
    resolve_collocation_bootstrap_anchor,
)


@dataclass(frozen=True)
class WindowSentence:
    sentence_index: int
    offset: int
    size: int
    cache_key: str


@dataclass(frozen=True)
class SentenceWindow:
    anchor_index: int
    anchor_source: str
    start_index: int
    end_index: int
    sentence_count: int
    sentences: tuple[WindowSentence, ...]


@dataclass(frozen=True)
class _Trim:
    start: int  # decoded Unicode character offsets, not JSON or UTF-8 offsets
    end: int
    size: int  # exact trimmed UTF-8 bytes


def _sentences(index):
    blocks = index.field(index.root, "blocks")
    if blocks is None or blocks.kind != "array":
        return
    with closing(index.children(blocks)) as children:
        for block in children:
            kind = index.field(block, "type")
            if (
                kind.size != len(b'"paragraph"')
                or b"".join(index.raw_chunks(kind)) != b'"paragraph"'
            ):
                continue
            sentences = index.field(block, "sentences")
            if sentences is not None:
                with closing(index.children(sentences)) as values:
                    yield from values


def _has_text(index, span):
    with closing(index.string_chunks(span)) as chunks:
        return any(any(not char.isspace() for char in chunk) for chunk in chunks)


def _trim(index, span):
    position = byte_position = 0
    start = start_byte = None
    end = end_byte = 0
    with closing(index.string_chunks(span)) as chunks:
        for chunk in chunks:
            if start is None:
                trimmed = chunk.lstrip()
                if trimmed:
                    leading = len(chunk) - len(trimmed)
                    start = position + leading
                    start_byte = byte_position + len(chunk[:leading].encode("utf-8"))
            trailing = chunk.rstrip()
            if trailing:
                end = position + len(trailing)
                end_byte = byte_position + len(trailing.encode("utf-8"))
            position += len(chunk)
            byte_position += len(chunk.encode("utf-8"))
    return _Trim(start, end, end_byte - start_byte) if start is not None else None


def _trimmed_chunks(index, span, trim):
    position = 0
    with closing(index.string_chunks(span)) as chunks:
        for chunk in chunks:
            end = position + len(chunk)
            if end > trim.start and position < trim.end:
                yield chunk[
                    max(0, trim.start - position) : min(len(chunk), trim.end - position)
                ]
            position = end
            if position >= trim.end:
                return


def write_sentence_window(
    index,
    destination,
    *,
    maximum: int,
    cache_key_for_chunks,
    anchor_hint=None,
    resume_anchor=None,
) -> SentenceWindow | None:
    """Write concatenated UTF-8 text, returning exact spans into that private file.

    The caller owns the readable output handle, admission, worker and teardown.
    Nothing is published on error; partial output stays private. No tokenizer,
    account SQL, cache lookup/generation, or whole content body belongs here.
    """
    if maximum < 0 or destination.tell() != 0:
        raise StorageError("storage.invalid_request")
    with closing(_sentences(index)) as spans:
        count = sum(_has_text(index, span) for span in spans)
    resolved = resolve_collocation_bootstrap_anchor(
        sentence_count=count, anchor_hint=anchor_hint, resume_anchor=resume_anchor
    )
    if resolved is None:
        return None
    anchor, source = resolved
    start = max(0, anchor - COLLOCATION_BOOTSTRAP_BEFORE)
    end = min(count - 1, anchor + COLLOCATION_BOOTSTRAP_AFTER)
    ordinal, written = -1, 0
    selected = []
    with closing(_sentences(index)) as spans:
        for span in spans:
            if not _has_text(index, span):
                continue
            ordinal += 1
            if ordinal < start:
                continue
            if ordinal > end:
                break
            trim = _trim(index, span)
            if trim.size > maximum - written:
                raise StorageError("storage.capacity_exhausted", retryable=True)
            offset = written

            def output_chunks():
                nonlocal written
                with closing(_trimmed_chunks(index, span, trim)) as chunks:
                    for chunk in chunks:
                        encoded = chunk.encode("utf-8")
                        if len(encoded) > maximum - written:
                            raise StorageError(
                                "storage.capacity_exhausted", retryable=True
                            )
                        if destination.write(encoded) != len(encoded):
                            raise StorageError(
                                "storage.local_io_failed", retryable=True
                            )
                        written += len(encoded)
                        yield chunk

            with closing(output_chunks()) as chunks:
                key = cache_key_for_chunks(chunks)
            if written - offset != trim.size:
                raise StorageError("storage.integrity_failed")
            selected.append(WindowSentence(ordinal, offset, trim.size, key))
    return SentenceWindow(anchor, source, start, end, count, tuple(selected))
