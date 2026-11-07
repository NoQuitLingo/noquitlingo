from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass, field
from math import isfinite
from types import MappingProxyType
from typing import Any, Mapping

from app.services.content_providers.epub.scratch import DiskText


EPUB_RICH_DOCUMENT_SCHEMA_VERSION = 6


def has_authored_spacing(value: str) -> bool:
    """Distinguish non-ASCII spacing content from collapsible HTML layout."""
    if type(value) is str and value.isascii():
        return False
    return any(not char.isascii() and char.isspace() for char in value)


def sentence_anchor_text(value: str) -> str:
    """Keep historical sentence identity while restoring authored spacing.

    Only non-ASCII-whitespace-bearing text needs the previous collapsible-space
    projection. Do not fold case, punctuation or Unicode composition, or rewrite
    body text. This projection proves whitespace-qualified, not verbatim, identity.
    """
    if has_authored_spacing(value):
        return " ".join(value.split())
    return value.strip()


@dataclass(frozen=True)
class SourceTextRange:
    """Half-open range in one document's normalized retained-text stream."""

    document: str
    start: int
    end: int

    def __post_init__(self) -> None:
        if self.start < 0 or self.end < self.start:
            raise ValueError("invalid source text range")


@dataclass(frozen=True)
class RichInlineSpan:
    """Half-open semantic range inside one rich block."""

    kind: str
    start: int
    end: int
    attributes: Mapping[str, str] = field(default_factory=dict)

    def __post_init__(self) -> None:
        if self.start < 0 or self.end < self.start:
            raise ValueError("invalid inline span")
        object.__setattr__(self, "attributes", MappingProxyType(dict(self.attributes)))


@dataclass(frozen=True)
class RichSentenceSpan:
    """Half-open learning-sentence range inside one rich block."""

    start: int
    end: int

    def __post_init__(self) -> None:
        if self.start < 0 or self.end < self.start:
            raise ValueError("invalid sentence span")


@dataclass(frozen=True)
class RichBlock:
    """Canonical reading block before compatibility projection."""

    kind: str
    text: str
    source_path: str
    source_range: SourceTextRange
    inline_spans: tuple[RichInlineSpan, ...] = ()
    sentence_spans: tuple[RichSentenceSpan, ...] = ()
    heading_level: int | None = None
    source_fragment: str | None = None
    resource: str | None = None
    alt: str | None = None
    caption: str | None = None
    list_kind: str | None = None
    list_level: int | None = None
    list_index: int | None = None
    semantic_role: str | None = None
    white_space: str = "normal"
    first_line_indent_em: float | None = None
    text_align: str | None = None

    def __post_init__(self) -> None:
        if self.source_range.end - self.source_range.start != len(self.text):
            raise ValueError("source range length must equal canonical block text")
        for span in (*self.inline_spans, *self.sentence_spans):
            if span.end > len(self.text):
                raise ValueError("block span exceeds canonical block text")
        if self.white_space not in {"normal", "pre"}:
            raise ValueError("unsupported white-space mode")
        indent = self.first_line_indent_em
        if indent is not None and (
            isinstance(indent, bool)
            or not isinstance(indent, (int, float))
            or not isfinite(indent)
            or not 0 <= indent <= 4
        ):
            raise ValueError("unsupported first-line indentation")
        if self.text_align not in {
            None,
            "start",
            "end",
            "left",
            "right",
            "center",
            "justify",
        }:
            raise ValueError("unsupported text alignment")

    @property
    def sentences(self) -> tuple[str, ...]:
        return tuple(self.text[span.start : span.end] for span in self.sentence_spans)


@dataclass(frozen=True)
class RichEvent:
    order: int
    kind: str
    source_path: str
    semantic: str | None = None
    text_start: int | None = None
    text_end: int | None = None
    resource: str | None = None


@dataclass(frozen=True)
class SourceDisposition:
    source_path: str
    tag: str
    disposition: str
    reason: str | None = None
    text_length: int = 0


@dataclass(frozen=True)
class CssPropertyDisposition:
    """Bounded evidence for one author-CSS property disposition."""

    category: str
    property_name: str
    declaration_count: int
    matched_element_count: int = 0


@dataclass(frozen=True)
class RichDocument:
    """Immutable result of parsing one physical EPUB spine document."""

    document_path: str
    spine_index: int
    linear: bool
    parser_mode: str
    status: str
    title: str | None
    text: str | DiskText
    blocks: Sequence[RichBlock]
    events: Sequence[RichEvent]
    dispositions: Sequence[SourceDisposition]
    semantic_counts: Mapping[str, int]
    resources: tuple[str, ...]
    css_property_dispositions: tuple[CssPropertyDisposition, ...] = ()
    warnings: tuple[str, ...] = ()
    error: str | None = None
    previous_unit_model_version: int | None = None
    previous_sentence_count: int = 0
    previous_sentence_anchor_pairs: Sequence[tuple[int, int]] = ()

    def __post_init__(self) -> None:
        object.__setattr__(
            self,
            "semantic_counts",
            MappingProxyType(dict(sorted(self.semantic_counts.items()))),
        )

    @property
    def retained(self) -> bool:
        return self.status == "parsed"


@dataclass(frozen=True)
class ParsedEpubArtifact:
    """One immutable whole-book parser generation shared by all projections."""

    artifact_format_version: int
    artifact_key: str
    build_fingerprint: str
    source_sha256: str
    source_item_id: str
    parser_schema_version: int
    unit_model_version: int
    index_schema_version: int
    package: Any
    documents: Sequence[RichDocument]
    articles: tuple[Mapping[str, Any], ...]
    parse_report: Mapping[str, Any]

    def __post_init__(self) -> None:
        object.__setattr__(
            self,
            "articles",
            tuple(MappingProxyType(dict(article)) for article in self.articles),
        )
        object.__setattr__(
            self,
            "parse_report",
            MappingProxyType(dict(self.parse_report)),
        )
