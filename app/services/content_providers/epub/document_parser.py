from __future__ import annotations

import hashlib
import posixpath
import re
import unicodedata
import warnings as warnings_module
from bisect import bisect_left, bisect_right
from collections import Counter, defaultdict
from dataclasses import dataclass
from typing import Any

from bs4 import BeautifulSoup, NavigableString, Tag, XMLParsedAsHTMLWarning
from bs4.element import Comment, Declaration, Doctype, ProcessingInstruction
from lxml import etree

from app.services.content_providers.epub.asset_service import resolve_document_href
from app.services.content_providers.epub.rich_content import (
    RichBlock,
    RichDocument,
    RichEvent,
    RichInlineSpan,
    RichSentenceSpan,
    SourceDisposition,
    SourceTextRange,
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
_SENTENCE_BOUNDARY_RE = re.compile(
    rf"(?P<ascii_terminal>[.!?]+[{re.escape(_CLOSING_PUNCTUATION)}]*)\s+"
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
_LEGACY_V5_UNIT_MODEL_VERSION = 5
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
    fragments: tuple[tuple[str, str], ...]
    semantics: tuple[tuple[str, str, tuple[tuple[str, str], ...]], ...]
    resources: tuple[tuple[str, tuple[tuple[str, str], ...], str | None], ...]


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
    """Split normalized block text without dropping or duplicating characters."""

    normalized = normalize_text(text)
    if not normalized:
        return ()
    spans: list[RichSentenceSpan] = []
    start = 0
    for match in _SENTENCE_BOUNDARY_RE.finditer(normalized):
        is_cjk_boundary = match.group("cjk_terminal") is not None
        terminal_group = "cjk_terminal" if is_cjk_boundary else "ascii_terminal"
        terminal_end = match.end(terminal_group)
        next_start = match.end()
        before = normalized[start:terminal_end]
        after = normalized[next_start:]
        if not is_cjk_boundary and _is_protected_boundary(before, after):
            continue
        spans.append(RichSentenceSpan(start=start, end=terminal_end))
        start = next_start
    spans.append(RichSentenceSpan(start=start, end=len(normalized)))
    return tuple(span for span in spans if span.end > span.start)


def _is_protected_boundary(before: str, after: str) -> bool:
    if not after:
        return False
    next_word_match = re.match(
        rf"[{re.escape(_CLOSING_PUNCTUATION)}“‘\s(\[{{]*([\w’'-]+)",
        after,
    )
    next_word = next_word_match.group(1) if next_word_match else ""
    terminal = before.rstrip(_CLOSING_PUNCTUATION)
    if terminal.endswith(("!", "?")):
        return False
    if terminal.endswith("..."):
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
        # A street suffix ends the sentence even when the following sentence
        # starts with a name ("on Main St. John arrived"). Keep saint/place
        # names such as "St. John" and "St. Louis" together.
        if re.search(
            r"\b(?i:at|along|down|from|near|on|to|up)\s+"
            r"(?:[A-Z0-9][A-Za-z0-9-]*\s+){1,3}St\.$",
            terminal,
        ):
            # A following year/number is commonly part of a caption or address
            # ("on 6th St. 1971"), not the start of a prose sentence.
            return bool(next_word and next_word[0].isdigit())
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


def _split_v5_sentences(text: str) -> list[str]:
    normalized = re.sub(r"\s+", " ", text).strip()
    normalized = re.sub(r"^([A-Z])\s+([A-Z]+)", r"\1\2", normalized)
    sentences: list[str] = []
    start = 0
    title_abbreviations = {
        "mr.",
        "mrs.",
        "ms.",
        "dr.",
        "prof.",
        "rev.",
        "gen.",
        "capt.",
        "lt.",
        "col.",
        "sgt.",
        "mx.",
    }
    st_sentence_starters = {
        "a",
        "an",
        "he",
        "i",
        "it",
        "she",
        "that",
        "the",
        "there",
        "they",
        "this",
        "we",
    }
    title_sentence_starters = st_sentence_starters | {
        "afterward",
        "afterwards",
        "later",
        "meanwhile",
        "next",
        "suddenly",
        "tomorrow",
        "yesterday",
    }
    for match in re.finditer(r"(?<=[.!?])\s+", normalized):
        boundary_end = match.end()
        abbreviation_match = re.search(r"\b([A-Za-z]+)\.$", normalized[: match.start()])
        abbreviation = (
            f"{abbreviation_match.group(1).lower()}." if abbreviation_match else ""
        )
        next_word_match = re.match(r"[A-Z][A-Za-z'-]*", normalized[boundary_end:])
        next_word = next_word_match.group(0).lower() if next_word_match else ""
        paired_title_match = re.match(
            r"and\s+(?:mr|mrs|ms|dr)\.\s+[A-Z]",
            normalized[boundary_end:],
            re.IGNORECASE,
        )
        if (
            abbreviation == "no."
            and boundary_end < len(normalized)
            and normalized[boundary_end].isdigit()
        ):
            continue
        if (
            abbreviation in title_abbreviations
            and boundary_end < len(normalized)
            and (
                paired_title_match
                or (next_word_match and next_word not in title_sentence_starters)
            )
        ):
            continue
        if (
            abbreviation == "st."
            and normalized[start : match.start()].strip().lower() == "st."
            and next_word
            and next_word not in st_sentence_starters
        ):
            continue
        sentences.append(normalized[start : match.start()])
        start = boundary_end
    sentences.append(normalized[start:])
    return [sentence.strip() for sentence in sentences if len(sentence.strip()) >= 5]


def _is_v5_metadata_text(text: str) -> bool:
    for pattern in (
        r"^[A-Z][a-z]{2,8}\s+\d{1,2},?\s+\d{4}",
        r"^\d{1,2}[/-]\d{1,2}[/-]\d{2,4}",
        r"^\d{1,2}:\d{2}\s*(AM|PM)",
    ):
        if re.match(pattern, text, re.IGNORECASE):
            return True
    return len(text) < 30 and bool(re.search(r"\d{4}.*\d{1,2}:\d{2}", text))


def _is_v5_text_block(element: Tag) -> bool:
    name = _local_tag_name(element)
    if name == "p":
        return True
    if name not in {"div", "li"}:
        return False
    return not element.find(
        [
            "h1",
            "h2",
            "h3",
            "h4",
            "p",
            "div",
            "img",
            "image",
            "figure",
            "ul",
            "ol",
            "li",
        ],
        recursive=False,
    )


def _extract_v5_sentence_stream(root: Tag, *, document_path: str) -> tuple[str, ...]:
    from app.services.content_providers.epub.logical_units import (
        is_chapter_heading_candidate,
    )

    sentences: list[str] = []
    emitted_block_count = 0
    seen: set[str] = set()
    block_names = {
        "h1",
        "h2",
        "h3",
        "h4",
        "p",
        "div",
        "img",
        "image",
        "figure",
        "li",
    }
    for element in root.descendants:
        if not isinstance(element, Tag):
            continue
        name = _local_tag_name(element)
        if name not in block_names:
            continue
        emitted = False
        if name in {"h1", "h2", "h3", "h4"}:
            text = element.get_text(strip=True)
            if text and len(text) >= 3 and text not in seen:
                seen.add(text)
                emitted = True
        elif _is_v5_text_block(element):
            text = " ".join(element.get_text(separator=" ").split())
            has_list_item = element is not None and (
                name == "li" or element.find_parent("li") is not None
            )
            if text and is_chapter_heading_candidate(text) and text not in seen:
                seen.add(text)
                emitted = True
            elif text and len(text) >= 10 and text not in seen:
                if _is_v5_metadata_text(text):
                    continue
                seen.add(text)
                block_sentences = _split_v5_sentences(text)
                if block_sentences:
                    if (
                        not has_list_item
                        and emitted_block_count < 3
                        and len(text) < 100
                        and not text.endswith(".")
                    ):
                        emitted = True
                    else:
                        sentences.extend(block_sentences)
                        emitted = True
        elif name in {"img", "image"}:
            resource = _resource_value(element, document_path=document_path)
            if resource and resource not in seen:
                seen.add(resource)
                emitted = True
        elif name == "figure":
            image = element.find(["img", "image"])
            resource = (
                _resource_value(image, document_path=document_path)
                if isinstance(image, Tag)
                else None
            )
            if resource and resource not in seen:
                seen.add(resource)
                emitted = True
        if emitted:
            emitted_block_count += 1
    return tuple(sentences)


def _ordered_unique_sentence_pairs(
    previous: tuple[str, ...], current: tuple[str, ...]
) -> tuple[tuple[int, int], ...]:
    if not previous:
        return ()
    positions: defaultdict[str, list[int]] = defaultdict(list)
    for index, sentence in enumerate(current):
        positions[sentence].append(index)

    forward: list[int] = []
    cursor = -1
    for sentence in previous:
        choices = positions.get(sentence, [])
        choice_index = bisect_right(choices, cursor)
        if choice_index >= len(choices):
            return ()
        cursor = choices[choice_index]
        forward.append(cursor)

    backward = [0] * len(previous)
    cursor = len(current)
    for old_index in range(len(previous) - 1, -1, -1):
        choices = positions.get(previous[old_index], [])
        choice_index = bisect_left(choices, cursor) - 1
        if choice_index < 0:
            return ()
        cursor = choices[choice_index]
        backward[old_index] = cursor

    if forward != backward:
        return ()
    return tuple(enumerate(forward))


def _compact_neutral_spans(root: Tag) -> int:
    """Unwrap text-only transparent spans with one bottom-up tree scan."""

    tags = list(root.find_all(True))
    transparent_subtrees: dict[int, bool] = {}
    candidates: list[Tag] = []
    for tag in reversed(tags):
        attributes = {str(key).lower() for key in tag.attrs}
        is_transparent = (
            _local_tag_name(tag) == "span"
            and attributes <= _TRANSPARENT_SPAN_ATTRIBUTES
            and all(
                transparent_subtrees.get(id(child), False)
                for child in tag.children
                if isinstance(child, Tag)
            )
        )
        transparent_subtrees[id(tag)] = is_transparent
        if is_transparent:
            candidates.append(tag)

    compacted = 0
    for candidate in candidates:
        if candidate.parent is None:
            continue
        candidate.unwrap()
        compacted += 1
    if compacted:
        root.smooth()
    return compacted


def _compaction_invariants(
    root: Tag,
    *,
    document_path: str,
) -> _CompactionInvariants:
    visible_text = _raw_visible_text(root, include_image_alt=False)
    fragments: list[tuple[str, str]] = []
    semantics: list[tuple[str, str, tuple[tuple[str, str], ...]]] = []
    resources: list[tuple[str, tuple[tuple[str, str], ...], str | None]] = []
    for tag in root.find_all(True):
        name = _local_tag_name(tag)
        fragment = _tag_fragment(tag)
        if fragment:
            fragments.append((name, fragment))
        semantic = _SEMANTIC_TAGS.get(name)
        if semantic:
            semantics.append((name, semantic, tuple(sorted(_attributes(tag).items()))))
        resource_attributes = tuple(
            (key, str(tag.get(key)))
            for key in ("src", "href", "xlink:href")
            if tag.get(key)
        )
        if resource_attributes:
            resources.append(
                (
                    name,
                    resource_attributes,
                    _resource_value(tag, document_path=document_path),
                )
            )
    return _CompactionInvariants(
        visible_text_sha256=hashlib.sha256(visible_text.encode("utf-8")).hexdigest(),
        visible_text_length=len(visible_text),
        fragments=tuple(fragments),
        semantics=tuple(semantics),
        resources=tuple(resources),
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


def parse_epub_document(
    content: bytes,
    *,
    document_path: str,
    spine_index: int,
    linear: bool = True,
) -> RichDocument:
    """Parse one physical EPUB document through the canonical parser interface."""

    soup, parser_mode, warnings = _parse_markup(content)
    title_tag = soup.find("title")
    document_title = normalize_text(title_tag.get_text(" ") if title_tag else "")
    root = soup.find("body") or soup

    # Legacy migration evidence and fragment diagnostics are path-sensitive.
    # Freeze them before transparent producer wrappers are removed.
    previous_sentences = _extract_v5_sentence_stream(
        root,
        document_path=document_path,
    )
    duplicate_fragments = _duplicate_fragments(root)
    before_compaction = _compaction_invariants(
        root,
        document_path=document_path,
    )
    _compact_neutral_spans(root)
    after_compaction = _compaction_invariants(
        root,
        document_path=document_path,
    )
    _assert_compaction_invariants(before_compaction, after_compaction)

    tag_paths = _build_tag_paths(root)
    semantic_counts, resources, events, dispositions = _document_events(
        root,
        document_path=document_path,
        tag_paths=tag_paths,
    )
    raw_blocks = _extract_rich_blocks(
        root,
        document_path=document_path,
        tag_paths=tag_paths,
    )
    source_visible_text = normalize_text(
        _raw_visible_text(root, include_image_alt=False)
    )
    if source_visible_text and not any(block.get("text") for block in raw_blocks):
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
    blocks = _assign_source_ranges(raw_blocks, document_path=document_path)
    document_text = " ".join(block.text for block in blocks if block.text)
    current_sentences = tuple(
        sentence for block in blocks for sentence in block.sentences
    )
    previous_anchor_pairs = _ordered_unique_sentence_pairs(
        previous_sentences,
        current_sentences,
    )
    if previous_sentences and not previous_anchor_pairs:
        warnings.append("v5_sentence_map_not_exact")
    warnings.extend(f"duplicate_fragment:{value}" for value in duplicate_fragments)
    heading_title = next(
        (
            block.text
            for block in blocks
            if block.heading_level is not None and block.text
        ),
        None,
    )
    title = heading_title or document_title or None
    return RichDocument(
        document_path=document_path,
        spine_index=spine_index,
        linear=linear,
        parser_mode=parser_mode,
        status="parsed",
        title=title,
        text=document_text,
        blocks=blocks,
        events=tuple(events),
        dispositions=tuple(dispositions),
        semantic_counts=dict(sorted(semantic_counts.items())),
        resources=tuple(sorted(resources)),
        warnings=tuple(warnings),
        previous_unit_model_version=_LEGACY_V5_UNIT_MODEL_VERSION,
        previous_sentence_count=len(previous_sentences),
        previous_sentence_anchor_pairs=previous_anchor_pairs,
    )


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


def _parse_markup(content: bytes) -> tuple[BeautifulSoup, str, list[str]]:
    warnings: list[str] = []
    try:
        parser = etree.XMLParser(
            recover=False,
            resolve_entities=False,
            no_network=True,
            load_dtd=False,
            huge_tree=False,
        )
        etree.fromstring(content, parser=parser)
        # BeautifulSoup's XML builder drops indentation-only text nodes inside
        # <pre>. After strict XML validation, use libxml2's HTML tree adapter:
        # it preserves those nodes and source order like Calibre's strict
        # prepared-DOM path. HTML5 tree construction remains the recovery path
        # only; applying its adoption-agency rules to valid XHTML can move
        # footnote-bearing paragraphs across their owning chapter.
        with warnings_module.catch_warnings():
            warnings_module.simplefilter("ignore", XMLParsedAsHTMLWarning)
            soup = BeautifulSoup(content, "lxml")
        if soup.find("body") is None:
            raise ValueError("strict XHTML document has no body")
        return soup, "xhtml", warnings
    except (etree.XMLSyntaxError, ValueError) as exc:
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
            str(tag.get(key) or "") for key in ("epub:type", "type", "role")
        ).lower()
        classes = " ".join(tag.get("class") or []).lower()
        if "toc" in nav_type or "navigation" in nav_type or "calibre_nav" in classes:
            return "generated_navigation"
    attrs = _attributes(tag)
    style = attrs.get("style", "").replace(" ", "").lower()
    if (
        "hidden" in attrs
        or attrs.get("aria-hidden", "").lower() == "true"
        or "display:none" in style
        or "visibility:hidden" in style
    ):
        return "hidden_content"
    return None


def _build_tag_paths(root: Tag) -> dict[int, str]:
    paths: dict[int, str] = {id(root): "body"}

    def walk(parent: Tag) -> None:
        counts: Counter[str] = Counter()
        for child in parent.children:
            if not isinstance(child, Tag):
                continue
            name = _local_tag_name(child) or "unknown"
            counts[name] += 1
            fragment = str(child.get("id") or child.get("xml:id") or "").strip()
            suffix = f"#{fragment}" if fragment else f":{counts[name]}"
            paths[id(child)] = f"{paths[id(parent)]}/{name}{suffix}"
            walk(child)

    walk(root)
    return paths


def _is_body_text_node(node: Any) -> bool:
    return isinstance(node, NavigableString) and not isinstance(
        node, _NON_BODY_TEXT_NODES
    )


def _raw_visible_text(tag: Tag, *, include_image_alt: bool = True) -> str:
    parts: list[str] = []

    def walk(node: Any) -> None:
        if isinstance(node, NavigableString):
            if _is_body_text_node(node):
                parts.append(str(node))
            return
        if not isinstance(node, Tag) or _exclusion_reason(node):
            return
        name = _local_tag_name(node)
        if name == "br":
            parts.append("\n")
            return
        if name in {"img", "image"}:
            if include_image_alt:
                alt = str(node.get("alt") or "")
                if alt:
                    parts.append(alt)
            return
        for child in node.children:
            walk(child)

    walk(tag)
    return "".join(parts)


def _resource_value(tag: Tag, *, document_path: str) -> str | None:
    for key in ("src", "href", "xlink:href"):
        value = tag.get(key)
        if not value:
            continue
        try:
            return resolve_document_href(posixpath.dirname(document_path), str(value))
        except ValueError:
            return None
    return None


def _document_events(
    root: Tag,
    *,
    document_path: str,
    tag_paths: dict[int, str],
) -> tuple[Counter[str], set[str], list[RichEvent], list[SourceDisposition]]:
    semantic_counts: Counter[str] = Counter()
    resources: set[str] = set()
    events: list[RichEvent] = []
    dispositions: list[SourceDisposition] = []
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
        path = tag_paths.get(id(node), f"{parent_path}/{name}")
        reason = _exclusion_reason(node)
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
        semantic = _SEMANTIC_TAGS.get(name)
        if semantic == "image":
            semantic_counts[semantic] += 1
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
            emit("RESOURCE", path, semantic=semantic, resource=resource)
            return

        dispositions.append(
            SourceDisposition(source_path=path, tag=name, disposition="retained")
        )
        if semantic:
            semantic_counts[semantic] += 1
            if semantic == "hard_break":
                emit("HARD_BREAK", path, semantic=semantic)
                return
            if semantic == "horizontal_rule":
                emit("HORIZONTAL_RULE", path, semantic=semantic)
                return
            emit("OPEN_SEMANTIC", path, semantic=semantic)
        if name.startswith("h") and len(name) == 2 and name[1].isdigit():
            emit("OPEN_HEADING", path, semantic=f"heading_{name[1]}")
        for child in node.children:
            walk(child, path)
        if name.startswith("h") and len(name) == 2 and name[1].isdigit():
            emit("CLOSE_HEADING", path, semantic=f"heading_{name[1]}")
        if semantic and semantic not in {"image", "hard_break", "horizontal_rule"}:
            emit("CLOSE_SEMANTIC", path, semantic=semantic)

    walk(root, "body")
    return semantic_counts, resources, events, dispositions


def _duplicate_fragments(root: Tag) -> tuple[str, ...]:
    counts: Counter[str] = Counter()
    for tag in root.find_all(True):
        fragment = _tag_fragment(tag)
        if fragment:
            counts[fragment] += 1
    return tuple(sorted(value for value, count in counts.items() if count > 1))


def _normalize_raw_with_map(raw: str) -> tuple[str, list[int]]:
    output: list[str] = []
    boundaries = [0] * (len(raw) + 1)
    for index, char in enumerate(raw):
        boundaries[index] = len(output)
        if char == "\u00ad":
            boundaries[index + 1] = len(output)
            continue
        char = " " if char == "\u00a0" else char
        if char.isspace():
            if output and output[-1] != " ":
                output.append(" ")
            boundaries[index + 1] = len(output)
            continue
        output.append(char)
        boundaries[index + 1] = len(output)
    text = "".join(output).rstrip()
    limit = len(text)
    return text, [min(value, limit) for value in boundaries]


def _preserve_raw_with_map(raw: str) -> tuple[str, list[int]]:
    output: list[str] = []
    boundaries = [0] * (len(raw) + 1)
    for index, char in enumerate(raw):
        boundaries[index] = len(output)
        if char == "\u00ad":
            boundaries[index + 1] = len(output)
            continue
        if char == "\r":
            if index + 1 < len(raw) and raw[index + 1] == "\n":
                boundaries[index + 1] = len(output)
                continue
            char = "\n"
        elif char == "\u00a0":
            char = " "
        output.append(char)
        boundaries[index + 1] = len(output)
    return "".join(output), boundaries


def _inline_content(
    tag: Tag,
    *,
    document_path: str,
    skip_nested_blocks: bool = False,
    preserve_whitespace: bool = False,
) -> tuple[str, tuple[RichInlineSpan, ...]]:
    raw_parts: list[str] = []
    raw_length = 0
    raw_spans: list[tuple[str, int, int, dict[str, str]]] = []

    def append(value: str) -> None:
        nonlocal raw_length
        normalized = unicodedata.normalize("NFC", value)
        raw_parts.append(normalized)
        raw_length += len(normalized)

    def walk(node: Any, *, is_root: bool = False) -> None:
        nonlocal raw_length
        if isinstance(node, NavigableString):
            if _is_body_text_node(node):
                append(str(node))
            return
        if not isinstance(node, Tag) or _exclusion_reason(node):
            return
        name = _local_tag_name(node)
        if skip_nested_blocks and not is_root and name in _BLOCK_TAGS:
            return
        semantic = _INLINE_SEMANTICS.get(name)
        start = raw_length
        attributes: dict[str, str] = {}
        if semantic == "link":
            epub_type = str(node.get("epub:type") or node.get("type") or "").strip()
            role = str(node.get("role") or "").strip()
            if "noteref" in epub_type.lower() or role.lower() == "doc-noteref":
                semantic = "footnote_reference"
        for attribute in ("href", "title", "role", "epub:type", "lang"):
            value = node.get(attribute)
            if value not in (None, ""):
                attributes[attribute] = str(value)
        if name == "br":
            append("\n")
        elif name not in {"img", "image"}:
            for child in node.children:
                walk(child)
        end = raw_length
        if semantic:
            raw_spans.append((semantic, start, end, attributes))

    walk(tag, is_root=True)
    raw = "".join(raw_parts)
    text, boundaries = (
        _preserve_raw_with_map(raw)
        if preserve_whitespace
        else _normalize_raw_with_map(raw)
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
    spans.sort(key=lambda span: (span.start, -span.end, span.kind))
    return text, tuple(spans)


def _tag_fragment(tag: Tag) -> str | None:
    for attr in ("id", "xml:id", "name"):
        value = tag.get(attr)
        if isinstance(value, str) and value.strip():
            return value.strip()
    return None


def _extract_fragment(tag: Tag) -> str | None:
    current: Tag | None = tag
    while current is not None:
        fragment = _tag_fragment(current)
        if fragment:
            return fragment
        current = current.parent if isinstance(current.parent, Tag) else None

    descendant = tag.find(
        lambda candidate: isinstance(candidate, Tag)
        and _tag_fragment(candidate) is not None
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
            if _is_body_text_node(sibling) and str(sibling).strip():
                break
            sibling = sibling.previous_sibling
            continue
        if not isinstance(sibling, Tag):
            sibling = sibling.previous_sibling
            continue
        fragment = _tag_fragment(sibling)
        if fragment and not normalize_text(_raw_visible_text(sibling)):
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


def _first_projected_text_order(
    tag: Tag,
    *,
    dom_order: dict[int, int],
    skip_nested_blocks: bool,
) -> int:
    for descendant in tag.descendants:
        if not _is_body_text_node(descendant) or not normalize_text(descendant):
            continue
        current = descendant.parent
        excluded = False
        while isinstance(current, Tag) and current is not tag:
            name = _local_tag_name(current)
            if (
                _exclusion_reason(current)
                or name in {"img", "image"}
                or (skip_nested_blocks and name in _BLOCK_TAGS)
            ):
                excluded = True
                break
            current = current.parent
        if not excluded and current is tag:
            return dom_order.get(id(descendant), dom_order.get(id(tag), 0))
    return dom_order.get(id(tag), 0)


def _extract_rich_blocks(
    root: Tag,
    *,
    document_path: str,
    tag_paths: dict[int, str],
) -> list[dict[str, Any]]:
    result: list[dict[str, Any]] = []
    dom_order = {id(node): index for index, node in enumerate(root.descendants)}
    tags = list(root.find_all(True))
    contains_leaf: set[int] = set()
    for leaf in tags:
        if _local_tag_name(leaf) not in _LEAF_BLOCK_TAGS:
            continue
        for parent in leaf.parents:
            if not isinstance(parent, Tag) or parent is root:
                break
            contains_leaf.add(id(parent))

    claimed: set[int] = set()
    for tag in tags:
        name = _local_tag_name(tag)
        if (
            name in _IGNORED_TAGS
            or _exclusion_reason(tag)
            or _has_excluded_ancestor(tag, root=root)
        ):
            continue
        # Presentation blocks retain their own source identity even when a
        # fallback text block owns an ancestor subtree. Otherwise a wrapper's
        # visible text (including mixed text/image layouts) can suppress the
        # descendant resource from the canonical projection.
        if name in {"img", "image"}:
            resource = _resource_value(tag, document_path=document_path)
            if resource:
                result.append(
                    {
                        "kind": "image",
                        "text": "",
                        "source_path": tag_paths.get(id(tag), "body/unknown"),
                        "inline_spans": (),
                        "sentence_spans": (),
                        "source_fragment": _extract_fragment(tag),
                        "resource": resource,
                        "alt": str(tag.get("alt") or ""),
                        "caption": _find_caption(tag),
                        "_dom_order": dom_order.get(id(tag), 0),
                    }
                )
            continue
        if name == "hr":
            result.append(
                {
                    "kind": "horizontal_rule",
                    "text": "",
                    "source_path": tag_paths.get(id(tag), "body/unknown"),
                    "inline_spans": (),
                    "sentence_spans": (),
                    "source_fragment": _extract_fragment(tag),
                    "_dom_order": dom_order.get(id(tag), 0),
                }
            )
            claimed.add(id(tag))
            continue
        if any(
            id(parent) in claimed for parent in tag.parents if isinstance(parent, Tag)
        ):
            continue
        is_leaf = name in _LEAF_BLOCK_TAGS
        has_nested_leaf = id(tag) in contains_leaf
        is_fallback = name in _BLOCK_TAGS and not has_nested_leaf
        if not is_leaf and not is_fallback:
            continue
        preserve_whitespace = name == "pre"
        text, inline_spans = _inline_content(
            tag,
            document_path=document_path,
            skip_nested_blocks=is_leaf and has_nested_leaf,
            preserve_whitespace=preserve_whitespace,
        )
        if not text:
            continue
        if not has_nested_leaf:
            claimed.add(id(tag))
        heading_level = (
            int(name[1])
            if name.startswith("h") and len(name) == 2 and name[1].isdigit()
            else None
        )
        list_kind, list_level, list_index = _list_metadata(tag)
        sentence_spans = (
            ()
            if heading_level is not None or preserve_whitespace
            else split_sentence_spans(text)
        )
        result.append(
            {
                "kind": name,
                "text": text,
                "source_path": tag_paths.get(id(tag), "body/unknown"),
                "inline_spans": inline_spans,
                "sentence_spans": sentence_spans,
                "heading_level": heading_level,
                "source_fragment": _extract_fragment(tag),
                "list_kind": list_kind,
                "list_level": list_level,
                "list_index": list_index,
                "semantic_role": _block_semantic_role(tag, name),
                "white_space": "pre" if preserve_whitespace else "normal",
                "_dom_order": _first_projected_text_order(
                    tag,
                    dom_order=dom_order,
                    skip_nested_blocks=is_leaf and has_nested_leaf,
                ),
            }
        )
    result.sort(key=lambda payload: int(payload.get("_dom_order") or 0))
    for payload in result:
        payload.pop("_dom_order", None)
    return result


def _assign_source_ranges(
    raw_blocks: list[dict[str, Any]], *, document_path: str
) -> tuple[RichBlock, ...]:
    blocks: list[RichBlock] = []
    cursor = 0
    for payload in raw_blocks:
        text = str(payload.get("text") or "")
        start = cursor
        end = start + len(text)
        source_range = SourceTextRange(document=document_path, start=start, end=end)
        blocks.append(RichBlock(source_range=source_range, **payload))
        cursor = end + (1 if text else 0)
    return tuple(blocks)


def _find_caption(image: Tag) -> str | None:
    figure = image.find_parent("figure")
    if figure is not None:
        caption = figure.find("figcaption")
        if caption is not None:
            text = normalize_text(_raw_visible_text(caption))
            if text:
                return text
    sibling = image.find_next_sibling()
    if isinstance(sibling, Tag) and _local_tag_name(sibling) in {"p", "span", "div"}:
        text = normalize_text(_raw_visible_text(sibling))
        if 0 < len(text) < 200:
            return text
    return None
