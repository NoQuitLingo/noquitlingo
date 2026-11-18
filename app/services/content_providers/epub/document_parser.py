from __future__ import annotations

import hashlib
import io
from array import array
import posixpath
import re
import unicodedata
import warnings as warnings_module
from bisect import bisect_left, bisect_right
from itertools import chain
from collections import Counter, defaultdict
from collections.abc import Callable, Iterable, Sequence
from contextlib import closing
from dataclasses import dataclass
from typing import Any

from bs4 import BeautifulSoup, NavigableString, Tag, XMLParsedAsHTMLWarning
from bs4.element import Comment, Declaration, Doctype, ProcessingInstruction
from bs4.exceptions import ParserRejectedMarkup
from lxml import etree

from app.services.content_providers.epub.scratch import (
    EpubScratch,
    open_scratch_database,
)
from app.services.content_providers.epub.disk_dom import (
    _DiskTag,
    EPUB_DISK_DOM_THRESHOLD_BYTES,
    dispose_dom,
    iter_preorder_tag_parents,
    iter_tags,
    node_identity,
    parse_disk_dom,
    parse_xhtml_dom,
    prepare_xhtml_entities,
)
from app.services.content_providers.epub.asset_service import resolve_document_href
from app.services.content_providers.epub.fixed_layout_images import FixedLayoutImages
from app.services.content_providers.epub.math_images import MathImage, MathImages
from app.services.content_providers.epub.css_semantics import (
    CssSemanticResult,
    StylesheetLoader,
    resolve_css_semantics,
)
from app.services.content_providers.epub.legacy_v8 import split_sentence_spans_v8
from app.services.content_providers.epub.rich_content import (
    RichBlock,
    RichDocument,
    RichEvent,
    RichInlineSpan,
    RichSentenceSpan,
    SourceDisposition,
    SourceTextRange,
    has_authored_spacing,
    sentence_anchor_text,
)


_IGNORED_TAGS = {"head", "script", "style", "template", "noscript"}
_NON_BODY_TEXT_NODES = (Comment, Declaration, Doctype, ProcessingInstruction)
_BLOCK_TAGS = {
    "address",
    "aside",
    "blockquote",
    "dd",
    "details",
    "div",
    "dl",
    "dt",
    "figcaption",
    "figure",
    "footer",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "header",
    "hr",
    "li",
    "main",
    "math",
    "nav",
    "ol",
    "p",
    "pre",
    "section",
    "table",
    "tbody",
    "td",
    "tfoot",
    "th",
    "thead",
    "tr",
    "ul",
}
_LEAF_BLOCK_TAGS = {
    "address",
    "dd",
    "dt",
    "figcaption",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "li",
    "math",
    "p",
    "pre",
    "td",
    "th",
}
_SEMANTIC_TAGS = {
    "a": "link",
    "b": "strong",
    "blockquote": "blockquote",
    "br": "hard_break",
    "code": "code",
    "em": "emphasis",
    "figcaption": "figcaption",
    "figure": "figure",
    "hr": "horizontal_rule",
    "i": "emphasis",
    "img": "image",
    "image": "image",
    "li": "list_item",
    "math": "math",
    "ol": "ordered_list",
    "pre": "preformatted",
    "ruby": "ruby",
    "rt": "ruby_annotation",
    "s": "strikethrough",
    "strong": "strong",
    "sub": "subscript",
    "sup": "superscript",
    "table": "table",
    "td": "table_cell",
    "th": "table_header",
    "tr": "table_row",
    "u": "underline",
    "ul": "unordered_list",
}
_CSS_INLINE_SEMANTICS = frozenset(
    {
        "emphasis",
        "strong",
        "underline",
        "strikethrough",
        "superscript",
        "subscript",
    }
)
_INLINE_SEMANTICS = {
    "a": "link",
    "b": "strong",
    "br": "hard_break",
    "code": "code",
    "em": "emphasis",
    "i": "emphasis",
    "math": "math",
    "ruby": "ruby",
    "rt": "ruby_annotation",
    "s": "strikethrough",
    "strong": "strong",
    "sub": "subscript",
    "sup": "superscript",
    "u": "underline",
}
_CLOSING_PUNCTUATION = "\"'’”)]}»」』】）》〕〗〙〛"
_LEADING_NUMBERED_PREFIX_RE = re.compile(r"\s*\d+\.")
_NEXT_WORD_RE = re.compile(rf"[{re.escape(_CLOSING_PUNCTUATION)}“‘\s(\[{{]*([\w’'-]+)")
_SENTENCE_BOUNDARY_RE = re.compile(
    # Match a complete dot run even without a following boundary. Requiring
    # trailing whitespace here would backtrack into ". . ." at end-of-text
    # and manufacture a final "." sentence (or repeatedly rescan a long run).
    rf"(?P<ellipsis_terminal>\.(?:\s*\.)+"
    rf"[{re.escape(_CLOSING_PUNCTUATION)}]*)\s*"
    rf"|(?P<ascii_terminal>[.!?]+[{re.escape(_CLOSING_PUNCTUATION)}]*)\s+"
    rf"|(?P<cjk_terminal>[。！？]+[{re.escape(_CLOSING_PUNCTUATION)}]*)\s*"
)
_TITLE_ABBREVIATIONS = {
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
_CORPORATE_ABBREVIATIONS = {"co", "corp", "inc", "ltd"}
_ALWAYS_PROTECTED_ABBREVIATIONS = {"e.g", "i.e", "vs", "no"}
_PREVIOUS_UNIT_MODEL_VERSION = 8
_TRANSPARENT_SPAN_ATTRIBUTES = frozenset({"data-wr-id", "data-wr-co"})
_SENTENCE_STARTERS = {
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


_ST_NAME_PREFIXES = frozenset(
    {
        "cape",
        "earl",
        "fort",
        "lady",
        "lord",
        "miss",
        "mr",
        "mrs",
        "mount",
        "mt",
        "port",
        "saint",
        "sir",
        "store",
    }
)
_ST_CLAUSE_VERBS = frozenset(
    {
        "am",
        "are",
        "arrived",
        "be",
        "began",
        "called",
        "came",
        "can",
        "could",
        "did",
        "do",
        "does",
        "ended",
        "felt",
        "finished",
        "found",
        "gave",
        "got",
        "had",
        "has",
        "have",
        "is",
        "kept",
        "left",
        "looked",
        "made",
        "may",
        "might",
        "must",
        "put",
        "read",
        "returned",
        "said",
        "saw",
        "shall",
        "should",
        "started",
        "stopped",
        "thought",
        "told",
        "took",
        "walked",
        "was",
        "went",
        "were",
        "will",
        "would",
        "wrote",
    }
)


@dataclass(frozen=True)
class ImageProjectionComparison:
    """Image provenance lost or invented by canonical block projection."""

    unprojected_events: tuple[tuple[str, str], ...]
    unexpected_blocks: tuple[tuple[str, str], ...]

    @property
    def conserved(self) -> bool:
        return not self.unprojected_events and not self.unexpected_blocks


@dataclass(frozen=True)
class _CompactionInvariants:
    visible_text_sha256: str
    visible_text_length: int
    fragments: bytes
    semantics: bytes
    resources: bytes


class EpubDocumentCompactionError(RuntimeError):
    """Raised when neutral-wrapper removal changes retained source evidence."""


def compare_image_projection(document: RichDocument) -> ImageProjectionComparison:
    """Compare retained image events with projected blocks by source provenance."""

    event_identities = Counter(
        (event.source_path, event.resource)
        for event in document.events
        if event.semantic == "image" and event.resource
    )
    block_identities = Counter(
        (block.source_path, block.resource)
        for block in document.blocks
        if block.kind == "image" and block.resource
    )

    def expand(counter: Counter[tuple[str, str]]) -> tuple[tuple[str, str], ...]:
        return tuple(
            identity
            for identity, count in sorted(counter.items())
            for _ in range(count)
        )

    return ImageProjectionComparison(
        unprojected_events=expand(event_identities - block_identities),
        unexpected_blocks=expand(block_identities - event_identities),
    )


def normalize_text(value: Any) -> str:
    text = unicodedata.normalize("NFC", str(value or ""))
    text = text.replace("\u00ad", "").replace("\u00a0", " ")
    return re.sub(r"\s+", " ", text).strip()


def _local_tag_name(tag: Tag | str | None) -> str:
    """Return the lowercase local name for HTML/XML namespaced tags."""

    raw_name = tag.name if isinstance(tag, Tag) else tag
    return str(raw_name or "").rsplit("}", 1)[-1].rsplit(":", 1)[-1].lower()


def split_sentence_spans(text: str) -> tuple[RichSentenceSpan, ...]:
    """Return sentence offsets in the exact text the caller will slice.

    NFC can compose a base and accent across inline-node boundaries. Applying it
    again here would shorten that stored text and make every later offset wrong.
    Text-returning callers normalize before asking for spans; rich blocks already
    own their text and must retain its coordinates.
    """

    if not text.strip():
        return ()
    spans: list[RichSentenceSpan] = []
    start = 0
    numbered_prefix = _LEADING_NUMBERED_PREFIX_RE.match(text)
    numbered_prefix_end = numbered_prefix.end() if numbered_prefix else -1
    for match in _SENTENCE_BOUNDARY_RE.finditer(text):
        is_cjk_boundary = match.group("cjk_terminal") is not None
        is_ellipsis = match.group("ellipsis_terminal") is not None
        terminal_group = (
            "cjk_terminal"
            if is_cjk_boundary
            else "ellipsis_terminal"
            if is_ellipsis
            else "ascii_terminal"
        )
        terminal_end = match.end(terminal_group)
        next_start = match.end()
        # A leading list label belongs to the following instruction. Check its
        # exact block offset, not a truncated suffix or every numeric ending:
        # "I chose 1. You chose 2." must retain its ordinary boundary.
        if terminal_end == numbered_prefix_end:
            continue
        if is_ellipsis and next_start == terminal_end and next_start < len(text):
            # "wait...and" is not a whitespace-delimited ASCII boundary.
            continue
        if not is_cjk_boundary and _is_protected_boundary(
            _current_boundary_before_context(
                text, sentence_start=start, terminal_end=terminal_end
            ),
            text,
            start=next_start,
        ):
            continue
        # Non-ASCII spaces are authored layout, including at sentence/paragraph
        # edges. Keep the complete separator run in the preceding sentence so
        # native and Web sentence renderers receive the real codepoints.
        span_end = (
            next_start
            if has_authored_spacing(text[terminal_end:next_start])
            else terminal_end
        )
        spans.append(RichSentenceSpan(start=start, end=span_end))
        start = next_start
    spans.append(RichSentenceSpan(start=start, end=len(text)))
    return tuple(span for span in spans if span.end > span.start)


def _current_boundary_before_context(
    text: str, *, sentence_start: int, terminal_end: int
) -> str:
    """Sufficient current-policy context; street decisions keep the full prefix."""
    end = terminal_end
    while end > sentence_start and text[end - 1] in _CLOSING_PUNCTUATION:
        end -= 1
    if end > sentence_start and text[end - 1] in "!?":
        return text[end - 1 : end]
    cursor = end
    dots = 0
    while cursor > sentence_start:
        char = text[cursor - 1]
        if char == ".":
            dots += 1
            if dots == 3:
                # Every >=3-dot branch depends only on the following word.
                return "..."
        elif not char.isspace():
            break
        cursor -= 1
    token_start = end
    while token_start > sentence_start:
        char = text[token_start - 1]
        if char != "." and not ("A" <= char <= "Z" or "a" <= char <= "z"):
            break
        token_start -= 1
    if end - token_start == 3 and text[token_start:end].lower() == "st.":
        return text[sentence_start:terminal_end]
    # The current duplicate-period rules inspect terminal[-160:]. Retain that
    # exact suffix, the complete abbreviation plus its real predecessor, and
    # the entire <=2-dot suffix so truncation cannot reclassify its dot count.
    context_start = max(sentence_start, min(end - 160, token_start - 1, cursor))
    return text[context_start:terminal_end]


def _is_street_suffix_boundary(before: str, after: str, *, start: int) -> bool:
    location = re.search(
        r"\b(?i:at|along|down|from|near|on|to|up)\s+"
        r"(?P<name>(?:[A-Z0-9][\w’'-]*\s+){1,3})St\.$",
        before,
    )
    if location is None or not re.search(r"\w", before[: location.start()]):
        # A bare origin phrase does not prove that a clause ended at Street;
        # St. can introduce a person or place name after that phrase.
        return False
    # Calendar dates introduce Saint names, not completed street addresses.
    # Keep both month/year and day/month forms, with or without a year.
    month = r"(?i:January|February|March|April|May|June|July|August|September|October|November|December)"
    if re.search(
        rf"\b(?:{month}\s+(?:\d{{1,2}}\s+)?\d{{4}}|"
        rf"\d{{1,2}}(?:st|nd|rd|th)?\s+{month}(?:\s+\d{{4}})?|"
        rf"{month}\s+\d{{1,2}}(?:st|nd|rd|th)?(?:,\s*\d{{4}})?)\s*$",
        location["name"],
    ):
        return False
    # Geographic/person prefixes introduce a Saint name, not a completed street.
    if any(word.casefold() in _ST_NAME_PREFIXES for word in location["name"].split()):
        return False
    words = re.findall(r"[\w]+(?:[’'-][\w]+)*", after[start : start + 160])
    if not words or words[0][0].isdigit():
        return False
    lower = [word.casefold() for word in words]
    # Do not mistake "Pierre’s left hand" for a new predicate. A possessive
    # can nevertheless start a real following clause: "Main St. John's car
    # arrived". Require a separate lowercase noun and an immediate clause verb;
    # calendar/Saint-name prefixes above remain protected.
    if lower[0].endswith(("'s", "’s")):
        return bool(
            len(words) >= 3
            and words[1][0].islower()
            and lower[1] not in _ST_CLAUSE_VERBS
            and lower[2] in _ST_CLAUSE_VERBS
        )
    if lower[0] in _SENTENCE_STARTERS:
        return True
    # A diary can omit its subject ("Went home", "Finished reading").
    if lower[0] in _ST_CLAUSE_VERBS and len(words) > 1:
        return True
    if lower[0] in {
        "after",
        "although",
        "and",
        "before",
        "besides",
        "but",
        "however",
        "then",
        "when",
        "while",
        "yet",
    }:
        return any(word in _ST_CLAUSE_VERBS for word in lower[1:9])
    # Preserve punctuation: "John, had ..." continues an existing name/clause,
    # unlike a fresh subject and predicate in "John arrived".
    rest = after[start : start + 160].lstrip(_CLOSING_PUNCTUATION + "“‘([{ ")
    subject = re.match(
        r"[A-Z][\w’'-]*(?:\s+and\s+(?:I|[A-Z][\w’'-]*))?\s+"
        r"(?:[a-z]+ly\s+)?(?P<verb>\w+)\b",
        rest,
    )
    return bool(
        subject
        and subject["verb"][0].islower()
        and subject["verb"].casefold() in _ST_CLAUSE_VERBS
    )


def _is_protected_boundary(before: str, after: str, *, start: int = 0) -> bool:
    if start >= len(after):
        return False
    next_word_match = _NEXT_WORD_RE.match(after, pos=start)
    next_word = next_word_match.group(1) if next_word_match else ""
    terminal = before.rstrip(_CLOSING_PUNCTUATION)
    if terminal.endswith(("!", "?")):
        return False
    # Inspect only the terminal run. An unanchored repeated-dot regex would
    # rescan a long decorative run quadratically when prose follows it.
    cursor = len(terminal)
    terminal_dots = 0
    while cursor:
        char = terminal[cursor - 1]
        if char == ".":
            terminal_dots += 1
        elif not char.isspace():
            break
        cursor -= 1
    if terminal_dots >= 2:
        if terminal_dots == 2 and next_word and next_word[0].isupper():
            # A duplicated abbreviation period can still introduce a gloss.
            # Require an explicit delimiter; do not protect every double-dot
            # abbreviation or mistake a genuine ellipsis for this case.
            if re.search(r"[(,—]\s*(?i:i\.e)\.\.$", terminal[-160:]):
                return True
            # Require a complete appositive case name AND its continuing
            # judgment clause. A nearby mention of a case, or a Roman act /
            # chapter reference, is not independent evidence of named parties.
            if (
                next_word.casefold()
                not in _SENTENCE_STARTERS
                | {
                    "however",
                    "instead",
                    "nevertheless",
                    "nonetheless",
                    "otherwise",
                    "therefore",
                }
                and re.search(
                    r"\b(?i:celebrated|landmark|leading|reported|legal)\s+case\s*,\s+"
                    r"(?!(?i:chapter|section|appendix|book|volume|part|article|act|scene)\b)"
                    r"[A-Z][\w’'-]*\s+v\.\.$",
                    terminal[-160:],
                )
                and next_word_match
                and re.match(
                    r",\s+[A-Z][\w’'-]*(?:\s+[a-z]+ly)?\s+"
                    r"(?:held|ruled|upheld|decided)\b",
                    after[next_word_match.end() : next_word_match.end() + 160],
                )
            ):
                return True
        if (
            terminal_dots == 2
            and next_word
            and next_word[0].isupper()
            and next_word.endswith(("'s", "’s"))
            and next_word.casefold() not in _SENTENCE_STARTERS
        ):
            # Scanned books can duplicate the final initial's period. Keep a
            # titled multi-initial chain before a possessive surname together;
            # an ordinary uppercase connective ("However,") is not this case.
            initials = re.search(
                r"(?:^|\s)(?P<title>[A-Za-z]+)\.\s+"
                r"(?:[A-Z]\.\s+)+[A-Z]\.\.$",
                terminal[-160:],
            )
            if initials and initials["title"].casefold() in _TITLE_ABBREVIATIONS:
                return True
        return bool(next_word and next_word[0].islower())
    if next_word and next_word[0].islower():
        return True

    abbreviation_match = re.search(
        r"(?:^|[\s(\[{\"'“‘])([A-Za-z](?:[A-Za-z.]*)?)\.$",
        terminal,
    )
    abbreviation = abbreviation_match.group(1).lower() if abbreviation_match else ""
    if not abbreviation:
        return False
    if abbreviation in _ALWAYS_PROTECTED_ABBREVIATIONS:
        if abbreviation == "no":
            return next_word.isdigit() or bool(next_word and next_word[0].islower())
        # These abbreviations introduce material within the same sentence even
        # when the example begins with a proper noun, acronym, or quotation.
        return True
    if abbreviation == "st":
        # A capitalized location before St. does not by itself prove Street:
        # Saint place/person names also follow location prepositions.
        # Require both a street-like ending and an independent following clause.
        if _is_street_suffix_boundary(terminal, after, start=start):
            return False
        return next_word.lower() not in _SENTENCE_STARTERS
    if abbreviation in _TITLE_ABBREVIATIONS:
        return next_word.lower() not in _SENTENCE_STARTERS
    if abbreviation in _CORPORATE_ABBREVIATIONS:
        return bool(next_word and next_word[0].islower())
    if len(abbreviation) == 1:
        return bool(next_word and next_word[0].isupper())
    if re.fullmatch(r"(?:[a-z]\.)+[a-z]?", abbreviation):
        return True
    return False


def _legacy_v7_inline_hidden_semantics(root: Tag) -> CssSemanticResult:
    """Reproduce v7's literal inline-style hiding for migration evidence."""

    hidden_tag_ids: set[int] = set()
    for tag in chain((root,), iter_tags(root)):
        style = str(tag.get("style") or "").replace(" ", "").lower()
        if "display:none" not in style and "visibility:hidden" not in style:
            continue
        hidden_tag_ids.add(node_identity(tag))
        hidden_tag_ids.update(
            node_identity(descendant) for descendant in iter_tags(tag)
        )
    return CssSemanticResult(
        semantic_kinds_by_tag={},
        display_none_tag_ids=frozenset(hidden_tag_ids),
        visibility_hidden_tag_ids=frozenset(),
        protected_tag_ids=frozenset(),
        property_dispositions=(),
    )


def _extract_v7_sentence_stream(
    root: Tag,
    *,
    document_path: str,
    legacy_css: CssSemanticResult | None = None,
    scratch: EpubScratch | None = None,
) -> Sequence[str]:
    """Project the pre-green-CSS sentence stream used by unit model v7."""

    resolved_legacy_css = legacy_css or _legacy_v7_inline_hidden_semantics(root)
    raw_blocks = _extract_rich_blocks(
        root,
        document_path=document_path,
        tag_paths=_build_tag_paths(root),
        css_semantics=resolved_legacy_css,
        scratch=scratch,
        _legacy_v8=True,
    )
    blocks = _assign_source_ranges(
        raw_blocks, document_path=document_path, scratch=scratch
    )
    sentences = (sentence for block in blocks for sentence in block.sentences)
    return scratch.sequence(sentences) if scratch else tuple(sentences)


def _ordered_unique_sentence_pairs(
    previous: Sequence[str],
    current: Sequence[str],
    *,
    scratch: EpubScratch | None = None,
) -> Sequence[tuple[int, int]]:
    """Anchor unique ordered text before resolving duplicates inside each gap."""

    if not previous:
        return ()
    if scratch is not None:
        return _disk_ordered_unique_sentence_pairs(previous, current, scratch)
    positions: defaultdict[str, list[int]] = defaultdict(list)
    for index, sentence in enumerate(current):
        positions[sentence].append(index)
    previous_counts = Counter(previous)
    candidates = [
        (old_index, positions[sentence][0])
        for old_index, sentence in enumerate(previous)
        if previous_counts[sentence] == 1 and len(positions.get(sentence, ())) == 1
    ]
    suffix_min = [len(current)] * (len(candidates) + 1)
    for index in range(len(candidates) - 1, -1, -1):
        suffix_min[index] = min(candidates[index][1], suffix_min[index + 1])
    anchors = []
    prefix_max = -1
    for index, pair in enumerate(candidates):
        # Reject every crossing unique candidate, rather than choosing an
        # arbitrary increasing subsequence and treating that choice as exact.
        if prefix_max < pair[1] < suffix_min[index + 1]:
            anchors.append(pair)
        prefix_max = max(prefix_max, pair[1])

    pairs = []
    left_old = left_new = -1
    for right_old, right_new in chain(anchors, ((len(previous), len(current)),)):
        forward: dict[int, int] = {}
        cursor = left_new
        for old_index in range(left_old + 1, right_old):
            choices = positions.get(previous[old_index], ())
            choice_index = bisect_right(choices, cursor)
            if choice_index >= len(choices) or choices[choice_index] >= right_new:
                continue
            cursor = choices[choice_index]
            forward[old_index] = cursor
        backward: dict[int, int] = {}
        cursor = right_new
        for old_index in range(right_old - 1, left_old, -1):
            choices = positions.get(previous[old_index], ())
            choice_index = bisect_left(choices, cursor) - 1
            if choice_index < 0 or choices[choice_index] <= left_new:
                continue
            cursor = choices[choice_index]
            backward[old_index] = cursor
        pairs.extend(
            (old_index, new_index)
            for old_index, new_index in forward.items()
            if backward.get(old_index) == new_index
        )
        if right_old < len(previous):
            pairs.append((right_old, right_new))
        left_old, left_new = right_old, right_new
    return tuple(pairs)


def _disk_ordered_unique_sentence_pairs(previous, current, scratch):
    """The same anchored gap alignment, with disk-backed text and lookups."""
    pairs = scratch.sequence()
    with closing(open_scratch_database()) as db:
        db.executescript("""
            PRAGMA journal_mode=OFF;
            PRAGMA synchronous=OFF;
            PRAGMA cache_size=-4096;
            PRAGMA temp_store=FILE;
            CREATE TABLE sentences (ordinal INTEGER PRIMARY KEY, text TEXT NOT NULL);
            CREATE INDEX sentence_positions ON sentences(text, ordinal);
            CREATE TABLE previous_sentences (ordinal INTEGER PRIMARY KEY, text TEXT NOT NULL);
            CREATE INDEX previous_positions ON previous_sentences(text, ordinal);
            CREATE TABLE unique_candidates (old_index INTEGER PRIMARY KEY, new_index INTEGER NOT NULL);
            CREATE TABLE forward (old_index INTEGER PRIMARY KEY, new_index INTEGER);
        """)
        db.executemany("INSERT INTO sentences VALUES (?, ?)", enumerate(current))
        db.executemany(
            "INSERT INTO previous_sentences VALUES (?, ?)", enumerate(previous)
        )
        db.execute("""
            INSERT INTO unique_candidates
            SELECT old.ordinal, current.ordinal
            FROM (
                SELECT text, MIN(ordinal) AS ordinal FROM previous_sentences
                GROUP BY text HAVING COUNT(*) = 1
            ) AS old
            JOIN (
                SELECT text, MIN(ordinal) AS ordinal FROM sentences
                GROUP BY text HAVING COUNT(*) = 1
            ) AS current ON current.text = old.text
        """)
        anchors = db.execute("""
            SELECT old_index, new_index FROM (
                SELECT old_index, new_index,
                    MAX(new_index) OVER (
                        ORDER BY old_index ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
                    ) AS prefix_max,
                    MIN(new_index) OVER (
                        ORDER BY old_index ROWS BETWEEN 1 FOLLOWING AND UNBOUNDED FOLLOWING
                    ) AS suffix_min
                FROM unique_candidates
            )
            WHERE (prefix_max IS NULL OR new_index > prefix_max)
              AND (suffix_min IS NULL OR new_index < suffix_min)
            ORDER BY old_index
        """)
        left_old = left_new = -1
        for right_old, right_new in chain(anchors, ((len(previous), len(current)),)):
            cursor = left_new
            for old_index, sentence in db.execute(
                "SELECT ordinal, text FROM previous_sentences WHERE ordinal>? AND ordinal<? ORDER BY ordinal",
                (left_old, right_old),
            ):
                row = db.execute(
                    "SELECT ordinal FROM sentences WHERE text=? AND ordinal>? AND ordinal<? ORDER BY ordinal LIMIT 1",
                    (sentence, cursor, right_new),
                ).fetchone()
                if row is not None:
                    cursor = row[0]
                    db.execute("INSERT INTO forward VALUES (?, ?)", (old_index, cursor))
            cursor = right_new
            for old_index, sentence in db.execute(
                "SELECT ordinal, text FROM previous_sentences WHERE ordinal>? AND ordinal<? ORDER BY ordinal DESC",
                (left_old, right_old),
            ):
                row = db.execute(
                    "SELECT ordinal FROM sentences WHERE text=? AND ordinal<? AND ordinal>? ORDER BY ordinal DESC LIMIT 1",
                    (sentence, cursor, left_new),
                ).fetchone()
                if row is None:
                    continue
                cursor = row[0]
                match = db.execute(
                    "SELECT new_index FROM forward WHERE old_index=?", (old_index,)
                ).fetchone()
                if match is not None and match[0] == cursor:
                    pairs.append((old_index, cursor), sort_key=old_index)
            if right_old < len(previous):
                pairs.append((right_old, right_new), sort_key=right_old)
            left_old, left_new = right_old, right_new
    pairs.sorted = True
    return pairs


def _is_compactable_neutral_span(
    tag: Tag, *, protected_tag_ids: frozenset[int]
) -> bool:
    """Read-only predicate shared by the no-op probe and actual mutator."""
    return (
        _local_tag_name(tag) == "span"
        and node_identity(tag) not in protected_tag_ids
        and {str(key).lower() for key in tag.attrs} <= _TRANSPARENT_SPAN_ATTRIBUTES
        and not any(isinstance(child, Tag) for child in tag.children)
        and tag.parent is not None
    )


def _compact_neutral_spans(
    root: Tag, *, protected_tag_ids: frozenset[int] = frozenset()
) -> int:
    """Unwrap text-only transparent spans with one bottom-up tree scan."""

    compacted = 0
    for tag in iter_tags(root, reverse=True):
        # Children have already been compacted. A transparent subtree is now
        # text-only; no whole-chapter tag map or candidate list is necessary.
        if _is_compactable_neutral_span(tag, protected_tag_ids=protected_tag_ids):
            tag.unwrap()
            compacted += 1
    if compacted:
        root.smooth()
    return compacted


def _compaction_invariants(
    root: Tag,
    *,
    document_path: str,
    css_semantics: CssSemanticResult | None = None,
) -> _CompactionInvariants:
    resolved_css = css_semantics or CssSemanticResult.empty()
    visible_text = _raw_visible_text(
        root,
        include_image_alt=False,
        css_semantics=resolved_css,
    )
    # Only equality is required here. Hash ordered records rather than keeping
    # two complete copies of a huge chapter's source evidence beside its DOM.
    fragments = hashlib.sha256()
    semantics = hashlib.sha256()
    resources = hashlib.sha256()

    def observe(digest, value):
        digest.update(repr(value).encode("utf-8"))
        digest.update(b"\x00")

    for tag in iter_tags(root):
        name = _local_tag_name(tag)
        fragment = _tag_fragment(tag)
        if fragment:
            observe(fragments, (name, fragment))
        parent = tag.parent if isinstance(tag.parent, Tag) else None
        css_kinds = resolved_css.semantics_for(tag) - resolved_css.semantics_for(parent)
        semantic_kinds = [
            semantic
            for semantic in (_SEMANTIC_TAGS.get(name), *sorted(css_kinds))
            if semantic is not None
        ]
        for semantic in dict.fromkeys(semantic_kinds):
            observe(
                semantics, (name, semantic, tuple(sorted(_attributes(tag).items())))
            )
        resource_attributes = tuple(
            (key, str(tag.get(key)))
            for key in ("src", "href", "xlink:href")
            if tag.get(key)
        )
        if resource_attributes:
            observe(
                resources,
                (
                    name,
                    resource_attributes,
                    _resource_value(tag, document_path=document_path),
                ),
            )
        background = resolved_css.background_images_by_tag.get(node_identity(tag))
        if background is not None:
            observe(resources, (name, "background-image", background))
    return _CompactionInvariants(
        visible_text_sha256=hashlib.sha256(visible_text.encode("utf-8")).hexdigest(),
        visible_text_length=len(visible_text),
        fragments=fragments.digest(),
        semantics=semantics.digest(),
        resources=resources.digest(),
    )


def _assert_compaction_invariants(
    before: _CompactionInvariants,
    after: _CompactionInvariants,
) -> None:
    if (
        before.visible_text_length != after.visible_text_length
        or before.visible_text_sha256 != after.visible_text_sha256
    ):
        raise EpubDocumentCompactionError(
            "neutral span compaction invariant failed: visible text changed"
        )
    if before.fragments != after.fragments:
        raise EpubDocumentCompactionError(
            "neutral span compaction invariant failed: fragments changed"
        )
    if before.semantics != after.semantics:
        raise EpubDocumentCompactionError(
            "neutral span compaction invariant failed: semantics changed"
        )
    if before.resources != after.resources:
        raise EpubDocumentCompactionError(
            "neutral span compaction invariant failed: resources changed"
        )


def _extract_v8_sentence_stream(
    content: bytes,
    *,
    document_path: str,
    stylesheet_loader: StylesheetLoader | None,
    scratch: EpubScratch | None,
) -> Sequence[str]:
    """Reproduce saved v8 text before allocating the current DOM.

    The legacy switches retain HTML encoding guesses, manifest-only styles,
    ignored imports/HTML5 style strings, dropped orphan runs and normalized
    sentence offsets. Sharing a current tree would silently falsify old anchors.
    Only the sentence stream survives this temporary tree/scratch lifetime.
    """
    large_document = len(content) >= EPUB_DISK_DOM_THRESHOLD_BYTES
    legacy_scratch = EpubScratch() if large_document else None
    soup = None
    try:
        soup, _mode, _warnings = _parse_markup(
            content, disk_backed=large_document, _legacy_v8=True
        )
        root = soup.find("body") or soup
        css = resolve_css_semantics(
            soup,
            document_path=document_path,
            stylesheet_loader=stylesheet_loader,
            _legacy_v8=True,
        )
        _compact_neutral_spans(root, protected_tag_ids=css.protected_tag_ids)
        raw_blocks = _extract_rich_blocks(
            root,
            document_path=document_path,
            tag_paths={},
            css_semantics=css,
            scratch=legacy_scratch,
            _legacy_v8=True,
            _sentence_stream_only=True,
        )
        if not any(block.get("text") for block in raw_blocks):
            text = normalize_text(
                _raw_visible_text(root, include_image_alt=False, css_semantics=css)
            )
            if text:
                raw_blocks.append(
                    {"text": text, "sentence_spans": split_sentence_spans_v8(text)}
                )
        sentences = (
            block["text"][span.start : span.end]
            for block in raw_blocks
            for span in block.get("sentence_spans", ())
        )
        return scratch.sequence(sentences) if scratch else tuple(sentences)
    finally:
        if soup is not None:
            dispose_dom(soup)
        if legacy_scratch is not None:
            legacy_scratch.connection.close()


def parse_epub_document(
    content: bytes,
    *,
    document_path: str,
    spine_index: int,
    linear: bool = True,
    stylesheet_loader: StylesheetLoader | None = None,
    previous_stylesheet_loader: StylesheetLoader | None = None,
    stylesheet_document_path: str | None = None,
    fixed_layout_images: FixedLayoutImages | None = None,
    math_images: MathImages | None = None,
    scratch: EpubScratch | None = None,
) -> RichDocument:
    """Parse one physical EPUB document through the canonical parser interface."""

    large_document = len(content) >= EPUB_DISK_DOM_THRESHOLD_BYTES
    if large_document and scratch is None:
        scratch = EpubScratch()
    # Only parser-private intermediate collections use this short-lived store.
    # Final blocks/text/events/dispositions/anchor pairs remain in the caller's
    # store; no lazy article/slice can own a collection from this temporary one.
    temporary_scratch = EpubScratch() if scratch is not None else None
    try:
        previous_sentences = _extract_v8_sentence_stream(
            content,
            document_path=document_path,
            stylesheet_loader=previous_stylesheet_loader or stylesheet_loader,
            scratch=temporary_scratch,
        )
        soup, parser_mode, warnings = _parse_markup(content, disk_backed=large_document)
        title_tag = soup.find("title")
        document_title = normalize_text(title_tag.get_text(" ") if title_tag else "")
        root = soup.find("body") or soup
        math_image_safety = (
            math_images is not None
            and soup.find("math", attrs={"altimg": True}) is not None
        )
        css_semantics = resolve_css_semantics(
            soup,
            document_path=stylesheet_document_path or document_path,
            stylesheet_loader=stylesheet_loader,
            fixed_layout_images=fixed_layout_images,
            math_image_safety=math_image_safety,
        )

        math_image_warnings: Counter[str] = Counter()
        math_markup_safe = (
            parser_mode == "xhtml" and soup.find("base", href=True) is None
        )
        # CSS carries its own optional image-proof barriers, including a
        # document-root barrier for unresolved screen-possible stylesheets.
        # Semantic diagnostics alone cannot establish image applicability:
        # e.g. an unavailable unconditional-print import remains diagnostic.

        def resolve_math_image(tag: Tag, complete: bool) -> MathImage | None:
            assert math_images is not None
            image, reason = _qualified_math_image(
                tag,
                complete=complete,
                markup_safe=math_markup_safe,
                css_semantics=css_semantics,
                images=math_images,
                archive_document_path=stylesheet_document_path or document_path,
            )
            if reason is not None:
                math_image_warnings[reason] += 1
            return image

        duplicate_fragments = _duplicate_fragments(root)
        # No eligible leaf means the original bottom-up mutator cannot make
        # its first change. Skip the mutator itself and its two invariant scans,
        # not an invariant for a performed mutation. A possible change keeps the
        # original complete before/mutate/after/assert sequence unchanged.
        if any(
            _is_compactable_neutral_span(
                tag, protected_tag_ids=css_semantics.protected_tag_ids
            )
            for tag in iter_tags(root)
        ):
            before_compaction = _compaction_invariants(
                root,
                document_path=document_path,
                css_semantics=css_semantics,
            )
            _compact_neutral_spans(
                root, protected_tag_ids=css_semantics.protected_tag_ids
            )
            after_compaction = _compaction_invariants(
                root,
                document_path=document_path,
                css_semantics=css_semantics,
            )
            _assert_compaction_invariants(before_compaction, after_compaction)
            del before_compaction, after_compaction

        tag_paths = _build_tag_paths(root)
        semantic_counts, resources, events, dispositions = _document_events(
            root,
            document_path=document_path,
            tag_paths=tag_paths,
            css_semantics=css_semantics,
            scratch=scratch,
        )
        raw_blocks = _extract_rich_blocks(
            root,
            document_path=document_path,
            tag_paths=tag_paths,
            css_semantics=css_semantics,
            scratch=temporary_scratch,
            math_image_resolver=resolve_math_image if math_images is not None else None,
        )
        if not any(block.get("text") for block in raw_blocks):
            # Only a fallback needs the whole-body string/map. Do not allocate a
            # second document-sized boundary map for an already projected document.
            source_visible_text = _normalize_current_body_text(
                _raw_visible_text(
                    root,
                    include_image_alt=False,
                    css_semantics=css_semantics,
                )
            )
            if source_visible_text:
                raw_blocks.append(
                    {
                        "kind": "body",
                        "text": source_visible_text,
                        "source_path": "body",
                        "inline_spans": (),
                        "sentence_spans": split_sentence_spans(source_visible_text),
                        "source_fragment": None,
                    }
                )
        blocks = _assign_source_ranges(
            raw_blocks, document_path=document_path, scratch=scratch
        )
        text_parts = (block.text for block in blocks if block.text)
        document_text = (
            scratch.joined_text(text_parts) if scratch else " ".join(text_parts)
        )
        sentences = (sentence for block in blocks for sentence in block.sentences)
        current_sentences = (
            temporary_scratch.sequence(sentences)
            if temporary_scratch is not None
            else tuple(sentences)
        )
        comparable = (sentence_anchor_text(sentence) for sentence in current_sentences)
        current_anchor_text = (
            temporary_scratch.sequence(comparable)
            if temporary_scratch is not None
            else tuple(comparable)
        )
        previous_count = len(previous_sentences)
        if previous_count == len(current_anchor_text) and all(
            old == new for old, new in zip(previous_sentences, current_anchor_text)
        ):
            # Ordered text equality under v8's whitespace policy, not just count or
            # visibility equality, proves positional identity even with duplicates.
            # Actual current body/sentence strings keep the authored spacing.
            pairs = ((index, index) for index in range(previous_count))
            previous_anchor_pairs = scratch.sequence(pairs) if scratch else tuple(pairs)
        else:
            previous_anchor_pairs = _ordered_unique_sentence_pairs(
                previous_sentences, current_anchor_text, scratch=scratch
            )
        if previous_count and len(previous_anchor_pairs) < previous_count:
            warnings.append("v8_sentence_map_partial")
        warnings.extend(
            f"math_alternative_{reason}:{count}"
            for reason, count in sorted(math_image_warnings.items())
        )
        warnings.extend(f"duplicate_fragment:{value}" for value in duplicate_fragments)
        heading_title = next(
            (
                normalize_text(block.text)
                for block in blocks
                if block.heading_level is not None and normalize_text(block.text)
            ),
            None,
        )
        title = heading_title or document_title or None
        dispose_dom(soup)
        return RichDocument(
            document_path=document_path,
            spine_index=spine_index,
            linear=linear,
            parser_mode=parser_mode,
            status="parsed",
            title=title,
            text=document_text,
            blocks=blocks,
            events=events if scratch else tuple(events),
            dispositions=dispositions if scratch else tuple(dispositions),
            semantic_counts=dict(sorted(semantic_counts.items())),
            resources=tuple(sorted(resources)),
            css_property_dispositions=css_semantics.property_dispositions,
            warnings=tuple(warnings),
            previous_unit_model_version=_PREVIOUS_UNIT_MODEL_VERSION,
            previous_sentence_count=previous_count,
            previous_sentence_anchor_pairs=previous_anchor_pairs,
        )

    finally:
        if temporary_scratch is not None:
            temporary_scratch.close()


def failed_document(
    *,
    document_path: str,
    spine_index: int,
    linear: bool,
    error: Exception,
) -> RichDocument:
    return RichDocument(
        document_path=document_path,
        spine_index=spine_index,
        linear=linear,
        parser_mode="failed",
        status="failed",
        title=None,
        text="",
        blocks=(),
        events=(),
        dispositions=(
            SourceDisposition(
                source_path="body",
                tag="document",
                disposition="failed",
                reason="parse_error",
            ),
        ),
        semantic_counts={},
        resources=(),
        warnings=("document_parse_failed",),
        error=f"{type(error).__name__}: {str(error)[:1000]}",
    )


class _XmlValidationTarget:
    def start(self, tag, attrs):
        pass

    def end(self, tag):
        pass

    def data(self, value):
        pass

    def close(self):
        pass


def _validated_xml_encoding(content: bytes) -> str:
    """Honor XML byte/encoding rules after strict validation, without decoding a copy."""
    for signature, encoding in (
        (b"\xff\xfe\x00\x00", "utf-32-le"),
        (b"\x00\x00\xfe\xff", "utf-32-be"),
        (b"\x00\x00\x00<", "utf-32-be"),
        (b"<\x00\x00\x00", "utf-32-le"),
        (b"\xff\xfe", "utf-16-le"),
        (b"\xfe\xff", "utf-16-be"),
        (b"\x00<\x00?", "utf-16-be"),
        (b"<\x00?\x00", "utf-16-le"),
        (b"\xef\xbb\xbf", "utf-8"),
    ):
        if content.startswith(signature):
            return encoding
    declaration = re.match(
        rb"<\?xml\s[^?]*?\bencoding\s*=\s*['\"]([^'\"]+)['\"]", content
    )
    return declaration.group(1).decode("ascii") if declaration else "utf-8"


def _parse_markup(
    content: bytes, *, disk_backed: bool = False, _legacy_v8: bool = False
) -> tuple[Tag, str, list[str]]:
    warnings: list[str] = []
    try:
        xml_content = (
            content
            if _legacy_v8
            else prepare_xhtml_entities(
                content, encoding=_validated_xml_encoding(content)
            )
        )
        parser = etree.XMLParser(
            recover=False,
            resolve_entities=False,
            no_network=True,
            load_dtd=False,
            huge_tree=False,
            target=_XmlValidationTarget() if disk_backed else None,
        )
        etree.fromstring(xml_content, parser=parser)
        if not _legacy_v8 and parser.error_log:
            raise ValueError("Strict XML validation reported unresolved diagnostics")
        if _legacy_v8:
            # Historical anchors must replay their original HTML construction
            # and encoding guesses, independently of the repaired current tree.
            with warnings_module.catch_warnings():
                warnings_module.simplefilter("ignore", XMLParsedAsHTMLWarning)
                soup = (
                    parse_disk_dom(content)
                    if disk_backed
                    else BeautifulSoup(content, "lxml")
                )
        else:
            soup = parse_xhtml_dom(
                xml_content,
                from_encoding=_validated_xml_encoding(content),
                disk_backed=disk_backed,
            )
            html_root = soup.find("html")
            if (
                html_root is not None
                and len(html_root.find_all("body", recursive=False)) > 1
            ):
                dispose_dom(soup)
                raise ValueError(
                    "Multiple XHTML bodies require original-byte HTML5 recovery"
                )
        if soup.find("body") is None:
            dispose_dom(soup)
            raise ValueError("strict XHTML document has no body")
        return soup, "xhtml", warnings
    except (etree.XMLSyntaxError, ParserRejectedMarkup, ValueError) as exc:
        warnings.append(f"strict_xhtml_failed:{type(exc).__name__}")
        # Calibre's viewer preparation uses an HTML5 parser for malformed
        # XHTML. Match that recovery model (including the adoption-agency
        # algorithm for misnested links) instead of libxml2's HTML4 recovery.
        with warnings_module.catch_warnings():
            warnings_module.simplefilter("ignore", XMLParsedAsHTMLWarning)
            recovered = BeautifulSoup(content, "html5lib")
        return recovered, "html5_recovery", warnings


def _attributes(tag: Tag) -> dict[str, str]:
    result: dict[str, str] = {}
    for key, value in tag.attrs.items():
        normalized_key = str(key).rsplit(":", 1)[-1].lower()
        result[normalized_key] = (
            " ".join(str(part) for part in value)
            if isinstance(value, list)
            else str(value)
        )
    return result


def _namespaced_attribute(tag: Tag, namespace: str, name: str) -> Any:
    # XML builders may reconstruct a different alias for the same namespace.
    # Match identity, not the author's (or builder's) chosen prefix. Plain HTML
    # attributes have no namespace metadata and retain the historical lookup.
    return next(
        (
            value
            for key, value in tag.attrs.items()
            if getattr(key, "namespace", None) == namespace
            and getattr(key, "name", None) == name
        ),
        None,
    )


def _exclusion_reason(tag: Tag) -> str | None:
    name = _local_tag_name(tag)
    if name in {"script", "noscript"}:
        return "script"
    if name == "style" or (
        name == "link" and "stylesheet" in str(tag.get("rel") or "").lower()
    ):
        return "style"
    if name == "nav":
        nav_type = " ".join(
            str(value or "")
            for value in (
                tag.get("epub:type"),
                _namespaced_attribute(tag, "http://www.idpf.org/2007/ops", "type"),
                tag.get("type"),
                tag.get("role"),
            )
        ).lower()
        classes = " ".join(tag.get("class") or []).lower()
        if "toc" in nav_type or "navigation" in nav_type or "calibre_nav" in classes:
            return "generated_navigation"
    attrs = _attributes(tag)
    if "hidden" in attrs or attrs.get("aria-hidden", "").lower() == "true":
        return "hidden_content"
    return None


def _build_tag_paths(root: Tag) -> dict[int, str]:
    paths: dict[int, str] = {node_identity(root): "body"}
    rows = iter_preorder_tag_parents(root)
    if rows is not None:
        # Source-owned preorder lets one bounded SQL scan replace a child
        # query per tag. Counters are retained only for active ancestors.
        frames: list[tuple[int, Counter[str]]] = [(node_identity(root), Counter())]
        with closing(rows):
            for child, parent_id in rows:
                while frames and frames[-1][0] != parent_id:
                    frames.pop()
                counts = frames[-1][1]
                name = _local_tag_name(child) or "unknown"
                counts[name] += 1
                fragment = str(child.get("id") or child.get("xml:id") or "").strip()
                suffix = f"#{fragment}" if fragment else f":{counts[name]}"
                child_id = node_identity(child)
                paths[child_id] = f"{paths[parent_id]}/{name}{suffix}"
                frames.append((child_id, Counter()))
        return paths

    def walk(parent: Tag) -> None:
        counts: Counter[str] = Counter()
        for child in parent.children:
            if not isinstance(child, Tag):
                continue
            name = _local_tag_name(child) or "unknown"
            counts[name] += 1
            fragment = str(child.get("id") or child.get("xml:id") or "").strip()
            suffix = f"#{fragment}" if fragment else f":{counts[name]}"
            paths[node_identity(child)] = (
                f"{paths[node_identity(parent)]}/{name}{suffix}"
            )
            walk(child)

    walk(root)
    return paths


def _is_body_text_node(node: Any) -> bool:
    return isinstance(node, NavigableString) and not isinstance(
        node, _NON_BODY_TEXT_NODES
    )


def _raw_visible_text(
    tag: Tag,
    *,
    include_image_alt: bool = True,
    css_semantics: CssSemanticResult | None = None,
) -> str:
    parts = io.StringIO()
    resolved_css = css_semantics or CssSemanticResult.empty()

    def walk(node: Any) -> None:
        if isinstance(node, NavigableString):
            if _is_body_text_node(node) and not resolved_css.is_visibility_hidden(
                node.parent if isinstance(node.parent, Tag) else None
            ):
                parts.write(str(node))
            return
        if (
            not isinstance(node, Tag)
            or _exclusion_reason(node)
            or resolved_css.is_display_none(node)
        ):
            return
        name = _local_tag_name(node)
        if name == "br":
            if not resolved_css.is_visibility_hidden(node):
                parts.write("\n")
            return
        if name in {"img", "image"}:
            if include_image_alt and not resolved_css.is_visibility_hidden(node):
                alt = str(node.get("alt") or "")
                if alt:
                    parts.write(alt)
            return
        for child in node.children:
            walk(child)

    walk(tag)
    return parts.getvalue()


def _resource_value(tag: Tag, *, document_path: str) -> str | None:
    for value in (
        tag.get("src"),
        tag.get("href"),
        tag.get("xlink:href"),
        _namespaced_attribute(tag, "http://www.w3.org/1999/xlink", "href"),
    ):
        if not value:
            continue
        try:
            return resolve_document_href(posixpath.dirname(document_path), str(value))
        except ValueError:
            return None
    return None


def _qualified_math_image(
    tag: Tag,
    *,
    complete: bool,
    markup_safe: bool,
    css_semantics: CssSemanticResult,
    images: MathImages,
    archive_document_path: str,
) -> tuple[MathImage | None, str | None]:
    href = tag.get("altimg")
    if href is None:
        return None, None
    namespace = "http://www.w3.org/1998/Math/MathML"
    exact_name = str(tag.name or "").rsplit(":", 1)[-1].rsplit("}", 1)[-1]
    if tag.namespace != namespace or exact_name != "math" or not complete:
        return None, "incomplete_owner"
    if not markup_safe:
        return None, "unproven_visibility"
    for ancestor in chain((tag,), tag.parents):
        if not isinstance(ancestor, Tag):
            continue
        if (
            ancestor.has_attr("xml:base")
            or _namespaced_attribute(
                ancestor, "http://www.w3.org/XML/1998/namespace", "base"
            )
            is not None
        ):
            return None, "base_override"
        if node_identity(ancestor) in css_semantics.image_barrier_tag_ids:
            return None, "unproven_paint"
        if (
            ancestor is not tag
            and ancestor.namespace == namespace
            and _local_tag_name(ancestor) == "math"
        ):
            return None, "nested_math"
    for child in chain((tag,), iter_tags(tag)):
        if (
            child.namespace != namespace
            or _exclusion_reason(child)
            or css_semantics.is_display_none(child)
            or css_semantics.is_visibility_hidden(child)
            or node_identity(child) in css_semantics.image_barrier_tag_ids
        ):
            return None, "partial_visibility"
        if child is not tag and _local_tag_name(child) == "math":
            return None, "nested_math"
    if not isinstance(href, str):
        return None, "unsafe_reference"
    return images.bind(href, document_path=archive_document_path)


def _document_events(
    root: Tag,
    *,
    document_path: str,
    tag_paths: dict[int, str],
    css_semantics: CssSemanticResult | None = None,
    scratch: EpubScratch | None = None,
) -> tuple[Counter[str], set[str], Sequence[RichEvent], Sequence[SourceDisposition]]:
    resolved_css = css_semantics or CssSemanticResult.empty()
    semantic_counts: Counter[str] = Counter()
    resources: set[str] = set()
    events = scratch.sequence() if scratch else []
    dispositions = scratch.sequence() if scratch else []
    text_offset = 0

    def emit(kind: str, path: str, **payload: Any) -> None:
        events.append(
            RichEvent(order=len(events), kind=kind, source_path=path, **payload)
        )

    def walk(node: Any, parent_path: str) -> None:
        nonlocal text_offset
        if isinstance(node, NavigableString):
            if not _is_body_text_node(node):
                return
            text = normalize_text(node)
            if not text:
                return
            parent = node.parent if isinstance(node.parent, Tag) else None
            if resolved_css.is_visibility_hidden(parent):
                dispositions.append(
                    SourceDisposition(
                        source_path=f"{parent_path}/#text",
                        tag="#text",
                        disposition="excluded",
                        reason="css_visibility_hidden",
                        text_length=len(text),
                    )
                )
                return
            start = text_offset
            text_offset += len(text)
            dispositions.append(
                SourceDisposition(
                    source_path=f"{parent_path}/#text",
                    tag="#text",
                    disposition="retained",
                    text_length=len(text),
                )
            )
            emit("TEXT", parent_path, text_start=start, text_end=text_offset)
            return
        if not isinstance(node, Tag):
            return
        name = _local_tag_name(node)
        path = tag_paths.get(node_identity(node), f"{parent_path}/{name}")
        reason = _exclusion_reason(node)
        if resolved_css.is_display_none(node):
            reason = "css_display_none"
        if reason:
            dispositions.append(
                SourceDisposition(
                    source_path=path,
                    tag=name,
                    disposition="excluded",
                    reason=reason,
                    text_length=len(normalize_text(_raw_visible_text(node))),
                )
            )
            return
        background = resolved_css.background_images_by_tag.get(node_identity(node))
        if background is not None:
            semantic_counts["image"] += 1
            resources.add(background)
            dispositions.append(
                SourceDisposition(
                    source_path=path,
                    tag=name,
                    disposition="retained",
                    reason="fixed_layout_background",
                )
            )
            emit("RESOURCE", path, semantic="image", resource=background)
        parent = node.parent if isinstance(node.parent, Tag) else None
        css_kinds = resolved_css.semantics_for(node) - resolved_css.semantics_for(
            parent
        )
        semantic_kinds = [
            semantic
            for semantic in (_SEMANTIC_TAGS.get(name), *sorted(css_kinds))
            if semantic is not None
        ]
        semantic_kinds = list(dict.fromkeys(semantic_kinds))
        if "image" in semantic_kinds:
            if resolved_css.is_visibility_hidden(node):
                dispositions.append(
                    SourceDisposition(
                        source_path=path,
                        tag=name,
                        disposition="excluded",
                        reason="css_visibility_hidden",
                    )
                )
                return
            semantic_counts["image"] += 1
            resource = _resource_value(node, document_path=document_path)
            raw_resource = next(
                (
                    str(node.get(key))
                    for key in ("src", "href", "xlink:href")
                    if node.get(key)
                ),
                None,
            )
            if raw_resource and resource is None:
                dispositions.append(
                    SourceDisposition(
                        source_path=path,
                        tag=name,
                        disposition="excluded",
                        reason="unsafe_resource",
                    )
                )
            else:
                dispositions.append(
                    SourceDisposition(
                        source_path=path,
                        tag=name,
                        disposition="retained",
                    )
                )
            if resource:
                resources.add(resource)
            emit("RESOURCE", path, semantic="image", resource=resource)
            return

        if "horizontal_rule" in semantic_kinds and resolved_css.is_visibility_hidden(
            node
        ):
            dispositions.append(
                SourceDisposition(
                    source_path=path,
                    tag=name,
                    disposition="excluded",
                    reason="css_visibility_hidden",
                )
            )
            return

        dispositions.append(
            SourceDisposition(source_path=path, tag=name, disposition="retained")
        )
        for semantic in semantic_kinds:
            semantic_counts[semantic] += 1
        if "hard_break" in semantic_kinds:
            emit("HARD_BREAK", path, semantic="hard_break")
            return
        if "horizontal_rule" in semantic_kinds:
            emit("HORIZONTAL_RULE", path, semantic="horizontal_rule")
            return
        for semantic in semantic_kinds:
            emit("OPEN_SEMANTIC", path, semantic=semantic)
        if name.startswith("h") and len(name) == 2 and name[1].isdigit():
            emit("OPEN_HEADING", path, semantic=f"heading_{name[1]}")
        for child in node.children:
            walk(child, path)
        if name.startswith("h") and len(name) == 2 and name[1].isdigit():
            emit("CLOSE_HEADING", path, semantic=f"heading_{name[1]}")
        for semantic in reversed(semantic_kinds):
            emit("CLOSE_SEMANTIC", path, semantic=semantic)

    walk(root, "body")
    return semantic_counts, resources, events, dispositions


def _duplicate_fragments(root: Tag) -> tuple[str, ...]:
    counts: Counter[str] = Counter()
    for tag in iter_tags(root):
        fragment = _tag_fragment(tag)
        if fragment:
            counts[fragment] += 1
    return tuple(sorted(value for value, count in counts.items() if count > 1))


def _normalize_raw_with_map(
    raw: str, *, _legacy_v8: bool = False
) -> tuple[str, Sequence[int]]:
    return _text_with_map(raw, preserve=False, _legacy_v8=_legacy_v8)


def _preserve_raw_with_map(
    raw: str, *, _legacy_v8: bool = False
) -> tuple[str, Sequence[int]]:
    return _text_with_map(raw, preserve=True, _legacy_v8=_legacy_v8)


def _normalize_body_unicode(raw: str) -> str:
    # NFC canonically rewrites EN/EM QUAD to EN/EM SPACE. Preserve those authored
    # spacing codepoints while keeping the established composition of prose.
    if "\u2000" not in raw and "\u2001" not in raw:
        return unicodedata.normalize("NFC", raw)
    output = io.StringIO()
    start = 0
    for match in re.finditer("[\u2000\u2001]", raw):
        output.write(unicodedata.normalize("NFC", raw[start : match.start()]))
        output.write(match.group())
        start = match.end()
    output.write(unicodedata.normalize("NFC", raw[start:]))
    return output.getvalue()


def _normalize_current_body_text(raw: str) -> str:
    return _text_without_map(_normalize_body_unicode(raw), preserve=False)


_TEXT_ONLY_SPACE_RE = re.compile(r"[\t-\r\x1c-\x1f ]+")
_TEXT_ONLY_LEGACY_SPACE_RE = re.compile(r"\s+")


def _text_without_map(raw: str, *, preserve: bool, _legacy_v8: bool = False) -> str:
    # Preserve the scalar transform's order: a soft hyphen between CR and LF
    # must not turn two original line breaks into one CRLF pair.
    if preserve:
        text = raw.replace("\r\n", "\n").replace("\r", "\n").replace("\u00ad", "")
        return text.replace("\u00a0", " ") if _legacy_v8 else text
    text = raw.replace("\u00ad", "")
    pattern = _TEXT_ONLY_LEGACY_SPACE_RE if _legacy_v8 else _TEXT_ONLY_SPACE_RE
    return pattern.sub(" ", text).strip(" ")


def _text_with_map(
    raw: str, *, preserve: bool, _legacy_v8: bool = False
) -> tuple[str, Sequence[int]]:
    # Keep the existing compact uint32 map. Temporary bulk buffers are capped
    # at 64K entries, even for a single giant paragraph or whitespace run.
    boundaries = array("I", [0]) * (len(raw) + 1)
    output = io.StringIO()
    length = 0
    last = ""
    chunk_size = 65536

    def fill(begin, end, value):
        for start in range(begin, end, chunk_size):
            stop = min(end, start + chunk_size)
            boundaries[start:stop] = array("I", [value]) * (stop - start)

    def plain(begin, end):
        nonlocal length, last
        for start in range(begin, end, chunk_size):
            stop = min(end, start + chunk_size)
            output.write(raw[start:stop])
            count = stop - start
            boundaries[start + 1 : stop + 1] = array(
                "I", range(length + 1, length + count + 1)
            )
            length += count
        if begin < end:
            last = raw[end - 1]

    if preserve:
        pattern = r"[\r\u00ad\u00a0]+" if _legacy_v8 else r"[\r\u00ad]+"
    else:
        pattern = r"[\s\u00ad]+" if _legacy_v8 else r"[\t\n\v\f\r\x1c-\x1f \u00ad]+"
    previous = 0
    for match in re.finditer(pattern, raw):
        begin, end = match.span()
        # A single interior ASCII space already has identity text/offsets.
        # Leave it in the pending plain run rather than allocating per word.
        if (
            not preserve
            and end - begin == 1
            and raw[begin] == " "
            and begin > 0
            and end < len(raw)
        ):
            continue
        plain(previous, begin)
        if preserve:
            # CRLF decisions consult the original adjacent codepoint. A soft
            # hyphen between CR and LF must not join them into one newline.
            for index in range(begin, end):
                char = raw[index]
                if char == "\u00ad" or (
                    char == "\r" and index + 1 < len(raw) and raw[index + 1] == "\n"
                ):
                    boundaries[index + 1] = length
                    continue
                char = "\n" if char == "\r" else " " if char == "\u00a0" else char
                output.write(char)
                length += 1
                last = char
                boundaries[index + 1] = length
        else:
            first_space = re.compile(r"[^\u00ad]").search(raw, begin, end)
            if first_space is not None and length and last != " ":
                first = first_space.start()
                fill(begin + 1, first + 1, length)
                output.write(" ")
                length += 1
                last = " "
                fill(first + 1, end + 1, length)
            else:
                fill(begin + 1, end + 1, length)
        previous = end
    plain(previous, len(raw))
    text = output.getvalue()
    if not preserve:
        text = text.rstrip() if _legacy_v8 else text.rstrip(" ")
        if len(text) < length:
            fill(bisect_right(boundaries, len(text)), len(boundaries), len(text))
    return text, boundaries


def _inline_content(
    tag: Tag,
    *,
    document_path: str,
    skip_nested_blocks: bool = False,
    preserve_whitespace: bool = False,
    css_semantics: CssSemanticResult | None = None,
    content_nodes: Iterable[Any] | None = None,
    _legacy_v8: bool = False,
    _text_only: bool = False,
) -> tuple[str, tuple[RichInlineSpan, ...]]:
    resolved_css = css_semantics or CssSemanticResult.empty()
    # The concrete CSS result is immutable during this read-only walk.
    # Empty consumers do not need a disk text node's SQL-backed parent.
    text_parent_needed = bool(
        resolved_css.visibility_hidden_tag_ids or resolved_css.semantic_kinds_by_tag
    )
    raw_parts: list[str] = []
    raw_length = 0
    raw_spans: list[tuple[str, int, int, dict[str, str]]] = []

    def tag_details(node: Tag) -> tuple[list[str], dict[str, str]]:
        if _text_only:
            return [], {}
        semantics = [
            kind for kind in (_INLINE_SEMANTICS.get(_local_tag_name(node)),) if kind
        ]
        if "link" in semantics:
            epub_type = str(node.get("epub:type") or node.get("type") or "").strip()
            role = str(node.get("role") or "").strip()
            if "noteref" in epub_type.lower() or role.lower() == "doc-noteref":
                semantics[semantics.index("link")] = "footnote_reference"
        attributes = {
            name: str(node.get(name))
            for name in ("href", "title", "role", "epub:type", "lang")
            if node.get(name) not in (None, "")
        }
        return semantics, attributes

    def append(value: str, *, semantic_kinds: Iterable[str] = ()) -> None:
        nonlocal raw_length
        normalized = (
            unicodedata.normalize("NFC", value)
            if _legacy_v8
            else _normalize_body_unicode(value)
        )
        start = raw_length
        raw_parts.append(normalized)
        raw_length += len(normalized)
        for semantic in () if _text_only else semantic_kinds:
            raw_spans.append((semantic, start, raw_length, {}))

    # Explicit recursion avoids a function/cell cycle retaining block context.
    def walk(
        recurse: Callable[..., None],
        node: Any,
        *,
        is_root: bool = False,
        active_native_semantics: frozenset[str] = frozenset(),
    ) -> None:
        nonlocal raw_length
        if isinstance(node, NavigableString):
            if not _is_body_text_node(node):
                return
            parent = (
                (node.parent if isinstance(node.parent, Tag) else None)
                if text_parent_needed
                else None
            )
            if resolved_css.is_visibility_hidden(parent):
                return
            append(
                str(node),
                semantic_kinds=(
                    resolved_css.semantics_for(parent) - active_native_semantics
                ),
            )
            return
        if (
            not isinstance(node, Tag)
            or _exclusion_reason(node)
            or resolved_css.is_display_none(node)
        ):
            return
        name = _local_tag_name(node)
        if (
            skip_nested_blocks
            and not is_root
            and (
                name in _BLOCK_TAGS
                if _legacy_v8
                else _is_block_boundary(node, resolved_css)
            )
        ):
            return
        semantics, attributes = tag_details(node)
        start = raw_length
        covered_semantics = set(semantics)
        if "footnote_reference" in covered_semantics:
            covered_semantics.add("superscript")
        child_native_semantics = active_native_semantics | frozenset(covered_semantics)
        if name == "br":
            if not resolved_css.is_visibility_hidden(node):
                append("\n")
        elif name not in {"img", "image"}:
            for child in node.children:
                recurse(recurse, child, active_native_semantics=child_native_semantics)
        end = raw_length
        for semantic in semantics:
            raw_spans.append((semantic, start, end, attributes))

    def walk_with_ancestors(node: Any, *, is_root: bool = False) -> None:
        if _text_only:
            walk(walk, node, is_root=is_root)
            return
        inherited: list[tuple[str, dict[str, str]]] = []
        parent = node.parent
        while isinstance(parent, Tag):
            kinds, attributes = tag_details(parent)
            inherited.extend((kind, attributes) for kind in kinds)
            parent = parent.parent
        active = {kind for kind, _ in inherited}
        if "footnote_reference" in active:
            active.add("superscript")
        start = raw_length
        walk(walk, node, is_root=is_root, active_native_semantics=frozenset(active))
        for kind, attributes in inherited:
            raw_spans.append((kind, start, raw_length, attributes))

    if content_nodes is None:
        walk_with_ancestors(tag, is_root=True)
    else:
        for node in content_nodes:
            walk_with_ancestors(node)
    raw = "".join(raw_parts)
    raw_parts.clear()
    if _text_only or not raw_spans:
        return _text_without_map(
            raw, preserve=preserve_whitespace, _legacy_v8=_legacy_v8
        ), ()
    text, boundaries = (
        _preserve_raw_with_map(raw, _legacy_v8=_legacy_v8)
        if preserve_whitespace
        else _normalize_raw_with_map(raw, _legacy_v8=_legacy_v8)
    )
    spans: list[RichInlineSpan] = []
    for kind, raw_start, raw_end, attributes in raw_spans:
        start = boundaries[min(raw_start, len(raw))]
        end = boundaries[min(raw_end, len(raw))]
        if kind != "hard_break" and end <= start:
            continue
        spans.append(
            RichInlineSpan(kind=kind, start=start, end=end, attributes=attributes)
        )
    merged_spans: list[RichInlineSpan] = []
    mergeable: dict[tuple[str, tuple[tuple[str, str], ...]], int] = {}
    for span in sorted(spans, key=lambda item: (item.start, item.end, item.kind)):
        if span.kind not in _CSS_INLINE_SEMANTICS:
            merged_spans.append(span)
            continue
        key = (span.kind, tuple(sorted(span.attributes.items())))
        previous_index = mergeable.get(key)
        previous = merged_spans[previous_index] if previous_index is not None else None
        if previous is not None and span.start <= previous.end:
            merged_spans[previous_index] = RichInlineSpan(
                kind=previous.kind,
                start=previous.start,
                end=max(previous.end, span.end),
                attributes=previous.attributes,
            )
        else:
            mergeable[key] = len(merged_spans)
            merged_spans.append(span)
    merged_spans.sort(key=lambda span: (span.start, -span.end, span.kind))
    return text, tuple(merged_spans)


def _tag_fragment(tag: Tag) -> str | None:
    for attr in ("id", "xml:id", "name"):
        value = tag.get(attr)
        if isinstance(value, str) and value.strip():
            return value.strip()
    return None


def _extract_fragment(tag: Tag, *, _legacy_v8: bool = False) -> str | None:
    current: Tag | None = tag
    while current is not None:
        fragment = _tag_fragment(current)
        if fragment:
            return fragment
        current = current.parent if isinstance(current.parent, Tag) else None

    descendant = tag.find(
        lambda candidate: (
            isinstance(candidate, Tag) and _tag_fragment(candidate) is not None
        )
    )
    if isinstance(descendant, Tag):
        return _tag_fragment(descendant)

    # Calibre-generated books frequently place an empty named anchor directly
    # before the visible heading it identifies. The anchor is not itself a
    # reading block, so carry its fragment to the next block instead of losing
    # the TOC boundary.
    sibling = tag.previous_sibling
    while sibling is not None:
        if isinstance(sibling, NavigableString):
            if _is_body_text_node(sibling) and (
                str(sibling).strip()
                or (not _legacy_v8 and has_authored_spacing(str(sibling)))
            ):
                break
            sibling = sibling.previous_sibling
            continue
        if not isinstance(sibling, Tag):
            sibling = sibling.previous_sibling
            continue
        fragment = _tag_fragment(sibling)
        visible = _raw_visible_text(sibling)
        if fragment and not (
            normalize_text(visible)
            or (not _legacy_v8 and has_authored_spacing(visible))
        ):
            return fragment
        break
    return None


def _list_metadata(tag: Tag) -> tuple[str | None, int | None, int | None]:
    item = tag if _local_tag_name(tag) == "li" else tag.find_parent("li")
    if item is None:
        return None, None, None
    container = item.find_parent(["ol", "ul"])
    if container is None:
        return None, None, None
    level = max(0, len(item.find_parents(["ol", "ul"])) - 1)
    if _local_tag_name(container) == "ul":
        return "unordered", level, None
    try:
        index = int(container.get("start", 1))
    except (TypeError, ValueError):
        index = 1
    for sibling in container.find_all("li", recursive=False):
        if sibling.get("value") is not None:
            try:
                index = int(sibling.get("value"))
            except (TypeError, ValueError):
                pass
        if sibling is item:
            break
        index += 1
    return "ordered", level, index


def _block_semantic_role(tag: Tag, name: str) -> str | None:
    if name in {
        "address",
        "aside",
        "blockquote",
        "dd",
        "dt",
        "figcaption",
        "math",
        "pre",
        "td",
        "th",
    }:
        return _SEMANTIC_TAGS.get(name, name)
    for parent in tag.parents:
        if not isinstance(parent, Tag):
            continue
        parent_name = _local_tag_name(parent)
        if parent_name in {"blockquote", "figure", "table", "aside"}:
            return _SEMANTIC_TAGS.get(parent_name, parent_name)
    return None


def _has_excluded_ancestor(tag: Tag, *, root: Tag) -> bool:
    for parent in tag.parents:
        if not isinstance(parent, Tag):
            continue
        if _exclusion_reason(parent):
            return True
        if parent is root:
            break
    return False


def _is_css_display_excluded(
    tag: Tag,
    *,
    root: Tag,
    css_semantics: CssSemanticResult,
) -> bool:
    if css_semantics.is_display_none(tag):
        return True
    for parent in tag.parents:
        if not isinstance(parent, Tag):
            continue
        if css_semantics.is_display_none(parent):
            return True
        if parent is root:
            break
    return False


def _first_projected_text_order(
    tag: Tag,
    *,
    dom_order: dict[int, int],
    skip_nested_blocks: bool,
    _legacy_v8: bool = False,
) -> int:
    disk_tree = isinstance(tag, _DiskTag)
    _ancestor_views = ()
    for descendant in tag.descendants:
        if not _is_body_text_node(descendant) or not (
            normalize_text(descendant)
            or (not _legacy_v8 and has_authored_spacing(str(descendant)))
        ):
            continue
        current = descendant.parent
        excluded = False
        next_ancestor_views = [] if disk_tree else None
        while isinstance(current, Tag) and current is not tag:
            if next_ancestor_views is not None:
                next_ancestor_views.append(current)
            name = _local_tag_name(current)
            if (
                _exclusion_reason(current)
                or name in {"img", "image"}
                or (skip_nested_blocks and name in _BLOCK_TAGS)
            ):
                excluded = True
                break
            current = current.parent
        if next_ancestor_views is not None:
            # Keep the previous path alive while constructing its successor.
            # This read-only helper does not retain a whole tree or cross calls.
            _ancestor_views = tuple(next_ancestor_views)
        if not excluded and current is tag:
            return dom_order.get(
                node_identity(descendant), dom_order.get(node_identity(tag), 0)
            )
    return dom_order.get(node_identity(tag), 0)


def _orphan_inline_runs(
    root: Tag,
    *,
    claimed: set[int],
    partial_owners: set[int],
    css_semantics: CssSemanticResult,
    break_owners: set[int],
) -> Iterable[tuple[Tag, list[Any]]]:
    """Yield visible inline runs not already owned by a projected block.

    HTML recovery can leave paragraph text directly between other blocks. Keep
    each run at its actual DOM position instead of dropping it or joining text
    from opposite sides of a child block/image.
    """
    pending: list[Any] = []
    run_owner: Tag | None = None
    meaningful = False

    def flush():
        nonlocal pending, run_owner, meaningful
        nodes, owner, visible = pending, run_owner, meaningful
        pending, run_owner, meaningful = [], None, False
        if nodes and owner is not None and visible:
            yield owner, nodes

    def walk(node: Any, *, owned: bool, owner: Tag):
        nonlocal run_owner, meaningful
        if isinstance(node, NavigableString):
            if (
                owned
                or not _is_body_text_node(node)
                or css_semantics.is_visibility_hidden(node.parent)
            ):
                return
            if run_owner is not None and node_identity(run_owner) != node_identity(
                owner
            ):
                yield from flush()
            run_owner = owner
            pending.append(node)
            meaningful = (
                meaningful or bool(str(node).strip()) or has_authored_spacing(str(node))
            )
            return
        if (
            not isinstance(node, Tag)
            or _exclusion_reason(node)
            or css_semantics.is_display_none(node)
        ):
            return
        name = _local_tag_name(node)
        identity = node_identity(node)
        if identity in claimed or name in {"img", "image", "hr"}:
            yield from flush()
            return
        boundary = _is_block_boundary(node, css_semantics) or node is root
        if boundary:
            yield from flush()
            owner = node
            owned = identity in partial_owners
        if name == "br" and not owned:
            if not css_semantics.is_visibility_hidden(node):
                if run_owner is not None and node_identity(run_owner) != node_identity(
                    owner
                ):
                    yield from flush()
                run_owner = owner
                pending.append(node)
                meaningful = meaningful or node_identity(owner) in break_owners
            return
        for child in node.children:
            yield from walk(child, owned=owned, owner=owner)
        if boundary:
            yield from flush()

    yield from walk(root, owned=False, owner=root)
    yield from flush()


def _is_block_boundary(tag: Tag, css_semantics: CssSemanticResult) -> bool:
    name = _local_tag_name(tag)
    return name in _BLOCK_TAGS and (
        name != "div"
        or node_identity(tag) not in css_semantics.non_block_flow_div_tag_ids
    )


def _extract_rich_blocks(
    root: Tag,
    *,
    document_path: str,
    tag_paths: dict[int, str],
    css_semantics: CssSemanticResult | None = None,
    scratch: EpubScratch | None = None,
    _legacy_v8: bool = False,
    _sentence_stream_only: bool = False,
    math_image_resolver: Callable[[Tag, bool], MathImage | None] | None = None,
) -> Sequence[dict[str, Any]]:
    if _sentence_stream_only and not _legacy_v8:
        raise ValueError("sentence-only projection requires frozen v8 semantics")
    split_sentences = split_sentence_spans_v8 if _legacy_v8 else split_sentence_spans
    resolved_css = css_semantics or CssSemanticResult.empty()
    result = scratch.sequence() if scratch else []
    dom_order = {
        node_identity(node): index for index, node in enumerate(root.descendants)
    }
    contains_leaf: set[int] = set()
    contains_native_leaf: set[int] = set()
    disk_tree = isinstance(root, _DiskTag)
    _ancestor_views = ()
    for leaf in iter_tags(root):
        name = _local_tag_name(leaf)
        if _exclusion_reason(leaf) or not (
            name in _LEAF_BLOCK_TAGS
            or (
                not _legacy_v8
                and name == "div"
                and _is_block_boundary(leaf, resolved_css)
            )
        ):
            continue
        # Div-only books have paragraph containers without any p/headings.
        # Protect their boundaries from an enclosing fallback owner. Existing
        # orphan runs retain direct wrapper text around the descendant blocks.
        # This pass is read-only. Retain only its current ancestor path so a
        # weak disk-DOM wrapper need not be SQL/JSON-rebuilt for every check.
        # No whole-tree strong cache, and no extra walk for in-memory trees.
        if disk_tree:
            _ancestor_views = tuple(leaf.parents)
        if _has_excluded_ancestor(leaf, root=root) or _is_css_display_excluded(
            leaf,
            root=root,
            css_semantics=resolved_css,
        ):
            continue
        for parent in leaf.parents:
            if not isinstance(parent, Tag) or parent is root:
                break
            contains_leaf.add(node_identity(parent))
            if name in _LEAF_BLOCK_TAGS:
                contains_native_leaf.add(node_identity(parent))

    _ancestor_views = ()
    claimed: set[int] = set()
    partial_owners: set[int] = set()
    split_div_containers: set[int] = set()

    def retains_split_breaks(owner: Tag, spans: tuple[RichInlineSpan, ...]) -> bool:
        return (
            not _legacy_v8
            and _local_tag_name(owner) == "div"
            and any(span.kind == "hard_break" for span in spans)
            and any(
                node_identity(parent) in split_div_containers
                for parent in chain((owner,), owner.parents)
                if isinstance(parent, Tag)
            )
        )

    for tag in iter_tags(root):
        name = _local_tag_name(tag)
        if name in _IGNORED_TAGS or _exclusion_reason(tag):
            continue
        if disk_tree:
            _ancestor_views = tuple(tag.parents)
        if _has_excluded_ancestor(tag, root=root) or _is_css_display_excluded(
            tag,
            root=root,
            css_semantics=resolved_css,
        ):
            continue
        background = (
            resolved_css.background_images_by_tag.get(node_identity(tag))
            if not _legacy_v8
            else None
        )
        if background is not None:
            result.append(
                {
                    "kind": "image",
                    "text": "",
                    "source_path": tag_paths.get(node_identity(tag), "body/unknown"),
                    "inline_spans": (),
                    "sentence_spans": (),
                    "source_fragment": _extract_fragment(tag),
                    "resource": background,
                    "alt": "",
                    "caption": None,
                    "semantic_role": "fixed_layout_background",
                    "_dom_order": dom_order.get(node_identity(tag), 0),
                }
            )
            # Do not claim/skip the container: its live overlay prose still
            # follows the exact ordinary block/sentence ownership path.
        # Presentation blocks retain their own source identity even when a
        # fallback text block owns an ancestor subtree. Otherwise a wrapper's
        # visible text (including mixed text/image layouts) can suppress the
        # descendant resource from the canonical projection.
        if name in {"img", "image"}:
            if resolved_css.is_visibility_hidden(tag):
                continue
            resource = _resource_value(tag, document_path=document_path)
            if resource:
                result.append(
                    {
                        "kind": "image",
                        "text": "",
                        "source_path": tag_paths.get(
                            node_identity(tag), "body/unknown"
                        ),
                        "inline_spans": (),
                        "sentence_spans": (),
                        "source_fragment": _extract_fragment(
                            tag, _legacy_v8=_legacy_v8
                        ),
                        "resource": resource,
                        "alt": str(tag.get("alt") or ""),
                        "caption": _find_caption(tag, _legacy_v8=_legacy_v8),
                        "_dom_order": dom_order.get(node_identity(tag), 0),
                    }
                )
            continue
        if name == "hr":
            if resolved_css.is_visibility_hidden(tag):
                continue
            result.append(
                {
                    "kind": "horizontal_rule",
                    "text": "",
                    "source_path": tag_paths.get(node_identity(tag), "body/unknown"),
                    "inline_spans": (),
                    "sentence_spans": (),
                    "source_fragment": _extract_fragment(tag, _legacy_v8=_legacy_v8),
                    "_dom_order": dom_order.get(node_identity(tag), 0),
                }
            )
            claimed.add(node_identity(tag))
            continue
        if any(
            node_identity(parent) in claimed
            for parent in tag.parents
            if isinstance(parent, Tag)
        ):
            continue
        is_leaf = name in _LEAF_BLOCK_TAGS
        has_nested_leaf = node_identity(tag) in contains_leaf
        if (
            not _legacy_v8
            and name == "div"
            and has_nested_leaf
            and node_identity(tag) not in contains_native_leaf
            and _is_block_boundary(tag, resolved_css)
        ):
            # These wrappers formerly owned their entire div-only subtree.
            # Keep their explicit br runs when separating descendant paragraphs,
            # without changing the unrelated empty-p/old orphan-block policy.
            split_div_containers.add(node_identity(tag))
        if (
            not _legacy_v8
            and has_nested_leaf
            and name in {"address", "dd", "dt", "figcaption", "li", "p", "td", "th"}
        ):
            # Direct text on opposite sides of a nested block is not one run.
            # Leave the container unclaimed so the ordered orphan walker emits
            # each inline run in place, with its inherited semantics intact.
            continue
        is_fallback = (
            name in _BLOCK_TAGS if _legacy_v8 else _is_block_boundary(tag, resolved_css)
        ) and not has_nested_leaf
        if not is_leaf and not is_fallback:
            continue
        preserve_whitespace = name == "pre"
        text, inline_spans = _inline_content(
            tag,
            document_path=document_path,
            skip_nested_blocks=is_leaf and has_nested_leaf,
            preserve_whitespace=preserve_whitespace,
            css_semantics=resolved_css,
            _legacy_v8=_legacy_v8,
            _text_only=_sentence_stream_only,
        )
        if not text and not retains_split_breaks(tag, inline_spans):
            continue
        if not has_nested_leaf:
            claimed.add(node_identity(tag))
        else:
            partial_owners.add(node_identity(tag))
        heading_level = (
            int(name[1])
            if name.startswith("h") and len(name) == 2 and name[1].isdigit()
            else None
        )
        if _sentence_stream_only:
            # Only text truthiness, exact sentence slices and their original
            # sort order survive the private v8 tree. Keep heading/pre text
            # even with no spans, so it still suppresses body fallback.
            result.append(
                {
                    "text": text,
                    "sentence_spans": (
                        ()
                        if heading_level is not None or preserve_whitespace
                        else split_sentences(text)
                    ),
                    "_dom_order": _first_projected_text_order(
                        tag,
                        dom_order=dom_order,
                        skip_nested_blocks=is_leaf and has_nested_leaf,
                        _legacy_v8=_legacy_v8,
                    ),
                }
            )
            continue
        list_kind, list_level, list_index = _list_metadata(tag)
        sentence_spans = (
            ()
            if heading_level is not None or preserve_whitespace
            else split_sentences(text)
        )
        math_image = (
            math_image_resolver(tag, not has_nested_leaf)
            if name == "math" and math_image_resolver is not None and not _legacy_v8
            else None
        )
        if math_image is not None:
            roots = [
                span
                for span in inline_spans
                if span.kind == "math" and span.start == 0 and span.end == len(text)
            ]
            if len(roots) != 1:
                math_image = None
            else:
                # Existing generic root attributes carry derived geometry;
                # authored altimg-width/height are never trusted as pixels.
                inline_spans = tuple(
                    RichInlineSpan(
                        kind=span.kind,
                        start=span.start,
                        end=span.end,
                        attributes={
                            **span.attributes,
                            "source_image_width": str(math_image.width),
                            "source_image_height": str(math_image.height),
                        },
                    )
                    if span is roots[0]
                    else span
                    for span in inline_spans
                )
        result.append(
            {
                "kind": name,
                "text": text,
                "source_path": tag_paths.get(node_identity(tag), "body/unknown"),
                "inline_spans": inline_spans,
                **(
                    {
                        "resource": math_image.resource,
                        "alt": str(tag.get("alttext") or ""),
                    }
                    if math_image is not None
                    else {}
                ),
                "sentence_spans": sentence_spans,
                "heading_level": heading_level,
                "source_fragment": _extract_fragment(tag, _legacy_v8=_legacy_v8),
                "list_kind": list_kind,
                "list_level": list_level,
                "list_index": list_index,
                "semantic_role": _block_semantic_role(tag, name),
                **resolved_css.block_layout(tag),
                "white_space": "pre" if preserve_whitespace else "normal",
                "_dom_order": _first_projected_text_order(
                    tag,
                    dom_order=dom_order,
                    skip_nested_blocks=is_leaf and has_nested_leaf,
                    _legacy_v8=_legacy_v8,
                ),
            }
        )
    _ancestor_views = ()
    if _legacy_v8:
        result.sort(key=lambda payload: int(payload.get("_dom_order") or 0))
        return result
    run_numbers: Counter[int] = Counter()
    for owner, nodes in _orphan_inline_runs(
        root,
        claimed=claimed,
        partial_owners=partial_owners,
        css_semantics=resolved_css,
        break_owners=split_div_containers,
    ):
        name = _local_tag_name(owner)
        text, inline_spans = _inline_content(
            owner,
            document_path=document_path,
            preserve_whitespace=name == "pre",
            css_semantics=resolved_css,
            content_nodes=nodes,
        )
        if not text and not retains_split_breaks(owner, inline_spans):
            continue
        identity = node_identity(owner)
        run_numbers[identity] += 1
        fragment = next(
            (
                value
                for parent in chain((owner,), owner.parents)
                if isinstance(parent, Tag) and (value := _tag_fragment(parent))
            ),
            None,
        )
        if fragment is None and name == "p" and run_numbers[identity] == 1:
            # A partial paragraph used to carry its preceding empty TOC anchor.
            # Preserve that association on its first replacement inline run,
            # without attaching it again to later runs around nested blocks.
            fragment = _extract_fragment(owner)
        list_kind, list_level, list_index = _list_metadata(owner)
        result.append(
            {
                "kind": name,
                "text": text,
                "source_path": f"{tag_paths.get(identity, 'body')}/text:{run_numbers[identity]}",
                "inline_spans": inline_spans,
                "sentence_spans": () if name == "pre" else split_sentence_spans(text),
                "source_fragment": fragment,
                "list_kind": list_kind,
                "list_level": list_level,
                "list_index": list_index,
                "semantic_role": _block_semantic_role(owner, name),
                **resolved_css.block_layout(
                    owner, continuation=run_numbers[identity] > 1
                ),
                "white_space": "pre" if name == "pre" else "normal",
                "_dom_order": dom_order.get(node_identity(nodes[0]), 0),
            }
        )
    result.sort(key=lambda payload: int(payload.get("_dom_order") or 0))
    return result


def _assign_source_ranges(
    raw_blocks: Sequence[dict[str, Any]],
    *,
    document_path: str,
    scratch: EpubScratch | None = None,
) -> Sequence[RichBlock]:
    blocks = scratch.sequence() if scratch else []
    cursor = 0
    for payload in raw_blocks:
        text = str(payload.get("text") or "")
        start = cursor
        end = start + len(text)
        source_range = SourceTextRange(document=document_path, start=start, end=end)
        payload = {key: value for key, value in payload.items() if key != "_dom_order"}
        blocks.append(RichBlock(source_range=source_range, **payload))
        cursor = end + (1 if text else 0)
    return blocks if scratch else tuple(blocks)


def _find_caption(image: Tag, *, _legacy_v8: bool = False) -> str | None:
    normalize = normalize_text if _legacy_v8 else _normalize_current_body_text
    figure = image.find_parent("figure")
    if figure is not None:
        caption = figure.find("figcaption")
        if caption is not None:
            text = normalize(_raw_visible_text(caption))
            if text:
                return text
    sibling = image.find_next_sibling()
    if isinstance(sibling, Tag) and _local_tag_name(sibling) in {"p", "span", "div"}:
        text = normalize(_raw_visible_text(sibling))
        if 0 < len(text) < 200:
            return text
    return None
