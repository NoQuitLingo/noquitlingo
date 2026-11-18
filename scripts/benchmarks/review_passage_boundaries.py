"""Conservative source-occurrence proofs for independent EPUB comparisons.

These helpers operate on independent, whitespace-normalized source coordinates.
They never change captured Reading text, choose the nearest repeated heading, or
turn an expanded physical document into an aligned chapter.
"""

from collections.abc import Iterable


_BOUND_ENDPOINTS = frozenset(
    {
        "ordered-independent-source-content",
        "ordered-adjacent-source-opening-prefix",
        "exact-source-fragment",
        "continued-document",
        "document-end",
        "exact-independent-source-block",
    }
)


def adjacent_preceding_occurrence(
    source: str,
    following_offset: int,
    text: str,
    occurrences: Iterable[tuple[int, int]],
) -> int | None:
    """Find one complete source flow immediately before an anchored suffix.

    ``source`` has collapsed/trimmed whitespace. Occurrences are
    ``(source_node_position, normalized_text_offset)`` pairs for complete flows
    whose normalized text equals ``text``. A TOC occurrence before intervening
    entries is not adjacent to the real chapter's prose. Distinct source nodes
    at the same text coordinate remain ambiguous; zero is a valid position.
    """
    expected = " ".join(text.split())
    if not expected or not 0 <= following_offset <= len(source):
        return None
    end = following_offset
    if end and source[end - 1] == " ":
        end -= 1
    start = end - len(expected)
    if start < 0 or not source.startswith(expected, start, end):
        return None
    matches = {
        position
        for position, offset in occurrences
        if position >= 0
        and (
            offset == start
            or (offset == start - 1 and offset >= 0 and source[offset] == " ")
        )
    }
    return next(iter(matches)) if len(matches) == 1 else None


def source_endpoints_bound(start: str, end: str) -> bool:
    """Partition completeness cannot promote unknown/expanded outer endpoints."""
    return start in _BOUND_ENDPOINTS and end in _BOUND_ENDPOINTS
