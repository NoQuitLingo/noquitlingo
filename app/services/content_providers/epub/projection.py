from __future__ import annotations

from app.content_contracts.content_schemas import (
    BlockType,
    ContentBlock,
    ContentInlineSpan,
    ContentSentenceSpan,
    ListKind,
)
from app.services.content_providers.epub.rich_content import RichBlock


_PARAGRAPH_KINDS = {
    "address",
    "aside",
    "blockquote",
    "body",
    "dd",
    "details",
    "div",
    "dt",
    "figcaption",
    "figure",
    "footer",
    "header",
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


def _math_image_fields(block: RichBlock) -> dict:
    if block.kind != "math" or not block.resource:
        return {}
    roots = [
        span
        for span in block.inline_spans
        if span.kind == "math" and span.start == 0 and span.end == len(block.text)
    ]
    if len(roots) != 1:
        return {}
    values = [
        roots[0].attributes.get(key, "")
        for key in ("source_image_width", "source_image_height")
    ]
    if any(
        not value.isascii() or not value.isdigit() or len(value) > 5 for value in values
    ):
        return {}
    width, height = map(int, values)
    if not (
        0 < width <= 65535
        and 0 < height <= 65535
        and width * height <= 16 * 1024 * 1024
    ):
        return {}
    return {
        "image_path": block.resource,
        "image_width": width,
        "image_height": height,
        "alt": block.alt,
    }


def project_rich_block(block: RichBlock) -> ContentBlock:
    """Project one canonical block without reparsing or dropping semantics."""

    inline_spans = [
        ContentInlineSpan(
            kind=span.kind,
            start=span.start,
            end=span.end,
            attributes=dict(span.attributes),
        )
        for span in block.inline_spans
    ]
    sentence_spans = [
        ContentSentenceSpan(start=span.start, end=span.end)
        for span in block.sentence_spans
    ]
    if block.kind == "image":
        return ContentBlock(
            type=BlockType.IMAGE,
            image_path=block.resource,
            alt=block.alt,
            caption=block.caption,
            source_fragment=block.source_fragment,
            semantic_role=block.semantic_role or "image",
            white_space=block.white_space,
        )
    if block.kind == "horizontal_rule":
        return ContentBlock(
            type=BlockType.HORIZONTAL_RULE,
            source_fragment=block.source_fragment,
            semantic_role="horizontal_rule",
            white_space=block.white_space,
        )
    if block.heading_level is not None:
        return ContentBlock(
            type=BlockType.HEADING,
            text=block.text,
            level=block.heading_level,
            source_fragment=block.source_fragment,
            inline_spans=inline_spans,
            semantic_role=block.semantic_role or block.kind,
            white_space=block.white_space,
            first_line_indent_em=block.first_line_indent_em,
            text_align=block.text_align,
        )

    list_kind = ListKind(block.list_kind) if block.list_kind else None
    return ContentBlock(
        type=BlockType.PARAGRAPH,
        text=block.text,
        sentences=list(block.sentences),
        sentence_spans=sentence_spans,
        inline_spans=inline_spans,
        source_fragment=block.source_fragment,
        list_kind=list_kind,
        list_level=block.list_level,
        list_index=block.list_index,
        semantic_role=(
            block.semantic_role
            or (block.kind if block.kind not in {"p", "li"} else None)
        ),
        white_space=block.white_space,
        first_line_indent_em=block.first_line_indent_em,
        text_align=block.text_align,
        **_math_image_fields(block),
    )


def project_rich_blocks(blocks: tuple[RichBlock, ...]) -> list[ContentBlock]:
    return [project_rich_block(block) for block in blocks]


def clone_content_blocks(blocks: list[ContentBlock]) -> list[ContentBlock]:
    return [block.model_copy(deep=True) for block in blocks]
