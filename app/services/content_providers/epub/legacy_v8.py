"""Frozen unit-model-v8 sentence policy, used only as migration evidence.

Do not repair the normalization or abbreviation behavior here: persisted v8
anchors refer to slices made with these exact rules. New reading text uses the
current document parser, never this compatibility policy.
"""

from __future__ import annotations

import re
import unicodedata

from app.services.content_providers.epub.rich_content import RichSentenceSpan

_CLOSING_PUNCTUATION = "\"'’”)]}»」』】）》〕〗〙〛"
_NEXT_WORD_RE = re.compile(rf"[{re.escape(_CLOSING_PUNCTUATION)}“‘\s(\[{{]*([\w’'-]+)")
_SENTENCE_BOUNDARY_RE = re.compile(
    rf"(?P<ascii_terminal>[.!?]+[{re.escape(_CLOSING_PUNCTUATION)}]*)\s+"
    rf"|(?P<cjk_terminal>[。！？]+[{re.escape(_CLOSING_PUNCTUATION)}]*)\s*"
)
_TITLE_ABBREVIATIONS = frozenset(
    {
        "capt",
        "col",
        "dr",
        "gen",
        "jr",
        "lt",
        "mr",
        "mrs",
        "ms",
        "mx",
        "prof",
        "rev",
        "sgt",
        "sr",
        "st",
    }
)
_CORPORATE_ABBREVIATIONS = frozenset({"co", "corp", "inc", "ltd"})
_ALWAYS_PROTECTED_ABBREVIATIONS = frozenset({"e.g", "i.e", "vs", "no"})
_SENTENCE_STARTERS = frozenset(
    {
        "a",
        "afterward",
        "afterwards",
        "an",
        "he",
        "i",
        "it",
        "later",
        "meanwhile",
        "next",
        "she",
        "suddenly",
        "that",
        "the",
        "there",
        "they",
        "this",
        "tomorrow",
        "we",
        "yesterday",
    }
)


def split_sentence_spans_v8(text: str) -> tuple[RichSentenceSpan, ...]:
    normalized = unicodedata.normalize("NFC", text)
    normalized = normalized.replace("\u00ad", "").replace("\u00a0", " ")
    normalized = re.sub(r"\s+", " ", normalized).strip()
    if not normalized:
        return ()
    spans: list[RichSentenceSpan] = []
    start = 0
    for match in _SENTENCE_BOUNDARY_RE.finditer(normalized):
        is_cjk_boundary = match.group("cjk_terminal") is not None
        terminal_group = "cjk_terminal" if is_cjk_boundary else "ascii_terminal"
        terminal_end = match.end(terminal_group)
        next_start = match.end()
        if not is_cjk_boundary and _is_protected_boundary(
            _boundary_before_context(
                normalized, sentence_start=start, terminal_end=terminal_end
            ),
            normalized,
            start=next_start,
        ):
            continue
        spans.append(RichSentenceSpan(start=start, end=terminal_end))
        start = next_start
    spans.append(RichSentenceSpan(start=start, end=len(normalized)))
    return tuple(span for span in spans if span.end > span.start)


def _boundary_before_context(
    text: str, *, sentence_start: int, terminal_end: int
) -> str:
    """Keep the exact frozen decision context, not a fixed-size text window.

    Only called for normalized ASCII-terminal matches from the splitter.
    The final letters/dots run and one real predecessor preserve abbreviation
    eligibility, including the virtual start of the current sentence slice.
    St. alone needs its full preposition/street context; never truncate that.
    """
    end = terminal_end
    while end > sentence_start and text[end - 1] in _CLOSING_PUNCTUATION:
        end -= 1
    token_start = end
    while token_start > sentence_start:
        char = text[token_start - 1]
        if char != "." and not ("A" <= char <= "Z" or "a" <= char <= "z"):
            break
        token_start -= 1
    if end - token_start == 3 and text[token_start:end].lower() == "st.":
        return text[sentence_start:terminal_end]
    return text[max(sentence_start, token_start - 1) : terminal_end]


def _is_protected_boundary(before: str, after: str, *, start: int) -> bool:
    if start >= len(after):
        return False
    next_word_match = _NEXT_WORD_RE.match(after, pos=start)
    next_word = next_word_match.group(1) if next_word_match else ""
    terminal = before.rstrip(_CLOSING_PUNCTUATION)
    if terminal.endswith(("!", "?")):
        return False
    if terminal.endswith("..."):
        return bool(next_word and next_word[0].islower())
    if next_word and next_word[0].islower():
        return True
    abbreviation_match = re.search(
        r"(?:^|[\s(\[{\"'“‘])([A-Za-z](?:[A-Za-z.]*)?)\.$", terminal
    )
    abbreviation = abbreviation_match.group(1).lower() if abbreviation_match else ""
    if not abbreviation:
        return False
    if abbreviation in _ALWAYS_PROTECTED_ABBREVIATIONS:
        if abbreviation == "no":
            return next_word.isdigit() or bool(next_word and next_word[0].islower())
        return True
    if abbreviation == "st":
        if re.search(
            r"\b(?i:at|along|down|from|near|on|to|up)\s+"
            r"(?:[A-Z0-9][A-Za-z0-9-]*\s+){1,3}St\.$",
            terminal,
        ):
            return bool(next_word and next_word[0].isdigit())
        return next_word.lower() not in _SENTENCE_STARTERS
    if abbreviation in _TITLE_ABBREVIATIONS:
        return next_word.lower() not in _SENTENCE_STARTERS
    if abbreviation in _CORPORATE_ABBREVIATIONS:
        return bool(next_word and next_word[0].islower())
    if len(abbreviation) == 1:
        return bool(next_word and next_word[0].isupper())
    return bool(re.fullmatch(r"(?:[a-z]\.)+[a-z]?", abbreviation))
