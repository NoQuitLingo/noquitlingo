"""Phrase occurrence resolution over a request-owned UTF-8 sentence extent.

This is only span resolution. The Sentence Study owner retains validation, repair
selection policy, English eligibility, key-word/difficulty projection and nested
noise filtering. Consume an iterator entirely inside one admitted blocking work
operation; neither its file handle nor its iterator may cross threads or SQL.
"""

from collections import deque
from collections.abc import Iterable, Iterator, Sequence
from contextlib import closing
import codecs
from dataclasses import dataclass
from pathlib import Path

from app.services.core.managed_storage import StorageError
from app.services.learning.collocation_tokens import (
    SentenceTokenMatch,
    matching_sentence_tokens,
)

_CHUNK = 64 * 1024


@dataclass(frozen=True)
class MatchedPhraseSpan:
    start: int
    end: int
    english: bool


def _phrase_spans(
    tokens: Iterable[SentenceTokenMatch], phrase: Sequence[str]
) -> Iterator[MatchedPhraseSpan]:
    if not phrase or any(not word for word in phrase):
        for _ in tokens:
            pass  # Keep the complete extent's UTF-8/length validation contract.
        return
    # KMP keeps overlapping occurrences without a sentence-sized token array or
    # repeatedly comparing a giant candidate window at every word position.
    prefix, matched = [0] * len(phrase), 0
    for position in range(1, len(phrase)):
        while matched and phrase[position] != phrase[matched]:
            matched = prefix[matched - 1]
        if phrase[position] == phrase[matched]:
            matched += 1
        prefix[position] = matched
    matched, non_english = 0, 0
    eligibility = deque()
    for token in tokens:
        eligibility.append(token.english)
        non_english += not token.english
        if len(eligibility) > len(phrase):
            non_english -= not eligibility.popleft()
        while matched and token.normalized != phrase[matched]:
            matched = prefix[matched - 1]
        if token.normalized == phrase[matched]:
            matched += 1
        if matched == len(phrase):
            yield MatchedPhraseSpan(
                token.index - len(phrase) + 1, token.index, not non_english
            )
            matched = prefix[matched - 1]


def resolve_phrase_spans(
    chunks: Iterable[str],
    phrase: Sequence[str],
    *,
    requested_span: tuple[int, int] | None = None,
) -> Iterator[MatchedPhraseSpan]:
    """Resolve normalized phrase tokens against all original word ordinals.

    With explicit offsets, an exact match wins regardless of raw English flags;
    otherwise choose the nearest start with earlier-start ties. Eligibility is a
    later policy check: do not silently choose a different, renderable occurrence.
    Without explicit offsets, preserve every overlapping match in sentence order.
    """
    with closing(matching_sentence_tokens(chunks, phrase)) as tokens:
        best = exact = None
        for span in _phrase_spans(tokens, phrase):
            if requested_span is None:
                yield span
            elif (span.start, span.end) == requested_span:
                exact = span
            elif best is None or abs(span.start - requested_span[0]) < abs(
                best.start - requested_span[0]
            ):
                best = span
        if requested_span is not None and (chosen := exact or best) is not None:
            yield chosen


def _extent_chunks(path, offset, size):
    if type(offset) is not int or offset < 0 or type(size) is not int or size < 0:
        raise StorageError("storage.invalid_request")
    decoder = codecs.getincrementaldecoder("utf-8")()
    try:
        with path.open("rb", buffering=0) as source:
            source.seek(offset)
            remaining = size
            while remaining:
                chunk = source.read(min(_CHUNK, remaining))
                if not chunk:
                    raise StorageError("storage.integrity_failed")
                remaining -= len(chunk)
                yield decoder.decode(chunk)
            yield decoder.decode(b"", final=True)
    except UnicodeError:
        raise StorageError("storage.integrity_failed") from None


def validate_sentence_extent(path: Path, *, offset: int, size: int) -> None:
    """Validate a cached-hit extent even when every cached phrase is discarded."""
    with closing(_extent_chunks(path, offset, size)) as chunks:
        for _ in chunks:
            pass


def resolve_extent_phrase_spans(
    path: Path,
    *,
    offset: int,
    size: int,
    phrase: Sequence[str],
    requested_span: tuple[int, int] | None = None,
) -> Iterator[MatchedPhraseSpan]:
    """Fully consumed extents must be complete UTF-8, even after an exact match.

    Only decoded chunks and candidate-bounded token state are live. The caller
    owns immutable file lifetime, fixed scanner RAM and phrase/result admission.
    """
    with closing(_extent_chunks(path, offset, size)) as chunks:
        yield from resolve_phrase_spans(chunks, phrase, requested_span=requested_span)
