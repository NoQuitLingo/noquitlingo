"""Stream the existing EPUB block wire contract without loading a whole block.

This is the block portion of managed representation preparation, not an HTTP
route. Canonical token validation belongs to CanonicalFragmentIndex. Pydantic
still owns defaults, scalar coercion, enums and range rules; unconstrained text
and collection fields are validated elementwise and emitted from spans. Personal
overlays and full-context/TOC projection are deliberately outside this owner.
"""

from dataclasses import dataclass
from itertools import chain
import json
from typing import Iterator

from pydantic import ValidationError

from app.models.content.content_schemas import (
    ContentBlock,
    ContentInlineSpan,
    ContentSentenceSpan,
)
from app.services.content.core.bundle_projection import BUNDLE_BLOCK_FIELDS
from app.services.content_providers.epub.artifact_codec import EpubArtifactCodecError
from app.services.content_providers.epub.fragment_index import (
    CanonicalFragmentIndex,
    JsonSpan,
)
from app.services.content_providers.epub.span_json import Array, JsonWriter, Object, Ref

_STRING_FIELDS = (
    "block_id",
    "anchor_id",
    "source_fragment",
    "text",
    "semantic_role",
    "image_path",
    "alt",
    "caption",
)
_INT_FIELDS = (
    "page_index",
    "image_width",
    "image_height",
    "list_level",
    "list_index",
    "level",
)
_ARRAY_FIELDS = ("sentences", "sentence_spans", "inline_spans")
_SMALL = 16 * 1024
# Rust/Pydantic's Unicode White_Space set, not Python's additional C0 separators.
_SPACE = frozenset(
    "\t\n\v\f\r \u0085\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000"
)


def _invalid():
    return EpubArtifactCodecError("invalid canonical article block")


def _small(index: CanonicalFragmentIndex, span: JsonSpan):
    if span.kind in {"array", "object"} or span.size > _SMALL:
        raise _invalid()
    try:
        return json.loads(b"".join(index.raw_chunks(span)))
    except ValueError:
        raise _invalid() from None


def _trimmed_chars(index, span, *, whitespace=None) -> Iterator[str]:
    """Stream numeric text; whitespace may only surround the entire token."""
    started = ended = False
    for chunk in index.string_chunks(span):
        for char in chunk:
            if char in _SPACE:
                if whitespace is not None:
                    whitespace[0] = True
                ended = started
                continue
            if ended:
                raise _invalid()
            started = True
            yield char
    if not started:
        raise _invalid()


def _integer(index, span):
    if span.kind != "string" or span.size <= _SMALL:
        return _small(index, span)
    # Match Pydantic's clean_int_str order: trim, signs, leading zero/_ run,
    # zero-only decimal tail, then underscores. Its zero stripping has observable
    # permissive cases (e.g. 0__1 and 0-1); don't invent a stricter JSON-number
    # grammar for strings. Keep only the bounded significant token and delegate
    # the final conversion/range check to the model.
    chars = iter(_trimmed_chars(index, span))
    first = next(chars, "")
    if first == "+":
        first = next(chars, "")
        if first == "-":
            raise _invalid()
    negative = first == "-"
    if negative:
        first = next(chars, "")
        if first in {"-", "+"}:
            raise _invalid()
    if first == "0":
        previous = first
        for char in chars:
            if char in "0_":
                previous = char
            elif char in "123456789-":
                first = char
                break
            elif char == ".":
                first = previous + char
                break
            else:
                raise _invalid()
        else:
            first = previous
    elif first not in "123456789-" or not first:
        raise _invalid()

    significant = []
    previous = ""
    fraction = fraction_digit = False
    for char in chain(first, chars):
        if fraction:
            if char != "0":
                raise _invalid()
            fraction_digit = True
        elif char == ".":
            if previous == "_":
                raise _invalid()
            fraction = True
        elif char == "_":
            if not previous or previous == "_":
                raise _invalid()
            previous = char
        elif char in "0123456789-":
            significant.append(char)
            previous = char
            if len(significant) + negative > 4300:
                raise _invalid()
        else:
            raise _invalid()
    if not significant or previous == "_" or (fraction and not fraction_digit):
        raise _invalid()
    token = ("-" if negative else "") + "".join(significant)
    digits = token.removeprefix("-")
    if not digits.isdecimal() or (len(digits) > 1 and digits.startswith("0")):
        raise _invalid()
    # Do not run clean_int_str a second time (0-01 cleans to invalid -01).
    return int(token)


def _ignored_float(index, span):
    if span.kind != "string" or span.size <= _SMALL:
        return _small(index, span)
    # Audio times are validated by ContentBlock but intentionally omitted by the
    # Reading block projection. Validate long decimal syntax without retaining
    # a mantissa/exponent whose numeric result is never used. NaN/Inf spellings
    # are short and still pass through the actual model after surrounding trim.
    special = ""
    state = "start"
    digits = exponent_digits = False
    exponent = dot = underscore = previous_underscore = seen = False
    whitespace = [False]
    for char in _trimmed_chars(index, span, whitespace=whitespace):
        # Pydantic strips isolated underscores anywhere within the untrimmed
        # string, including beside a sign, decimal point, exponent or Inf/NaN.
        if char == "_":
            if not seen or previous_underscore:
                raise _invalid()
            underscore = previous_underscore = True
            continue
        seen, previous_underscore = True, False
        if state == "special":
            special += char
            if len(special) > 9:
                raise _invalid()
        elif char in "iInN" and state in {"start", "sign"}:
            special += char
            state = "special"
        elif char in "+-" and state in {"start", "exponent"}:
            if state == "start":
                special = char
            state = "sign" if state == "start" else "exponent_sign"
        elif "0" <= char <= "9":
            if exponent:
                exponent_digits = True
            else:
                digits = True
            state = "digits"
        elif char == "." and not dot and not exponent:
            dot = True
            state = "dot"
        elif char in "eE" and digits and not exponent:
            exponent = True
            state = "exponent"
        else:
            raise _invalid()
    if previous_underscore or (underscore and whitespace[0]):
        raise _invalid()
    if state == "special":
        return special
    if not digits or (exponent and not exponent_digits):
        raise _invalid()
    return 0.0


def _string(index, span, *, optional=False):
    if span.kind == "string":
        return ""
    if optional and span.kind == "null":
        return None
    raise _invalid()


def _array(index, parent, name):
    span = index.field(parent, name)
    if span is not None and span.kind != "array":
        raise _invalid()
    return span


def _strings(index, span):
    if span is not None:
        for child in index.children(span):
            _string(index, child)
            yield Ref(index, child)


def _sentence_spans(index, span):
    if span is not None:
        for child in index.children(span):
            if child.kind != "object":
                raise _invalid()
            values = {
                name: _integer(index, value)
                for name in ("start", "end")
                if (value := index.field(child, name)) is not None
            }
            yield ContentSentenceSpan.model_validate(values).model_dump(mode="json")


def _attributes(index, span):
    for key, value in index.entries(span):
        _string(index, value)
        yield Ref(index, key), Ref(index, value)


def _inline_spans(index, span):
    if span is not None:
        for child in index.children(span):
            if child.kind != "object":
                raise _invalid()
            values = {
                name: _integer(index, value)
                for name in ("start", "end")
                if (value := index.field(child, name)) is not None
            }
            kind = index.field(child, "kind")
            if kind is not None:
                values["kind"] = _string(index, kind)
            attributes = index.field(child, "attributes")
            if attributes is not None and attributes.kind != "object":
                raise _invalid()
            model = ContentInlineSpan.model_validate(values)
            yield Object(
                (
                    ("kind", Ref(index, kind)),
                    ("start", model.start),
                    ("end", model.end),
                    (
                        "attributes",
                        Object(_attributes(index, attributes))
                        if attributes is not None
                        else {},
                    ),
                )
            )


@dataclass(frozen=True)
class BlockFacts:
    sentence_count: int
    image_count: int
    maximum_page_index: int | None
    block_count: int

    def progress_total(self, *, progress_unit, content_profile) -> int:
        if progress_unit != "page":
            return self.sentence_count
        pages = (
            self.maximum_page_index + 1 if self.maximum_page_index is not None else 0
        )
        if pages <= 0:
            pages = self.image_count
        if pages <= 0 and content_profile == "fixed_layout":
            pages = 1
        return max(pages, 0)


class _ValidationSink:
    """Consume semantic validators, but never copy already-canonical Ref bytes."""

    def write(self, encoded):
        return len(encoded)

    def value(self, value):
        if isinstance(value, Array):
            for item in value.values:
                self.value(item)
        elif isinstance(value, Object):
            for _key, item in value.entries:
                self.value(item)
        # Ref syntax/string shape was already validated by the index/caller;
        # plain controls come from ContentBlock's Pydantic validation.


def inspect_article_blocks(index, *, bundle_id: str, progress_unit: str) -> BlockFacts:
    """Validate all block fields/arrays and count progress without serializing text."""
    return project_article_blocks(
        index,
        bundle_id=bundle_id,
        progress_unit=progress_unit,
        blocks=_ValidationSink(),
        sentences=None,
        core=False,
    )


def project_article_blocks(
    index: CanonicalFragmentIndex,
    *,
    bundle_id: str,
    progress_unit: str,
    blocks: JsonWriter,
    sentences: JsonWriter | None,
    core: bool,
) -> BlockFacts:
    """Write two JSON arrays and return only small, validated projection facts.

    ``core`` omits model-null fields, exactly like ReadingCoreResponse's
    exclude_none; bundle output retains them. Flatten only paragraph sentences,
    including empty strings, regardless of whether the flat array is requested.
    Any failure leaves caller-owned partial output, never a completed response.
    """
    try:
        return _project(
            index,
            bundle_id=bundle_id,
            progress_unit=progress_unit,
            blocks=blocks,
            sentences=sentences,
            core=core,
        )
    except ValidationError:
        raise _invalid() from None


def _project(index, *, bundle_id, progress_unit, blocks, sentences, core):
    if index.root.kind != "object":
        raise _invalid()
    collection = index.field(index.root, "blocks")
    if collection is not None and collection.kind != "array":
        # artifact_article_from_payload uses `article.get("blocks") or []`.
        empty = (
            index.child_count(collection) == 0
            if collection.kind == "object"
            else not _small(index, collection)
        )
        if not empty:
            raise _invalid()
        collection = None
    count = image_count = block_count = 0
    maximum_page = None
    blocks.write(b"[")
    if sentences is not None:
        sentences.write(b"[")
    for ordinal, block in enumerate(
        index.children(collection) if collection is not None else ()
    ):
        if block.kind != "object":
            raise _invalid()
        inputs, refs = {}, {}
        for name in _STRING_FIELDS:
            span = index.field(block, name)
            if span is not None:
                inputs[name] = _string(index, span, optional=True)
                if span.kind == "string":
                    refs[name] = Ref(index, span)
        for name in _INT_FIELDS:
            span = index.field(block, name)
            if span is not None:
                inputs[name] = _integer(index, span)
        for name in (
            "type",
            "white_space",
            "list_kind",
            "first_line_indent_em",
            "text_align",
        ):
            span = index.field(block, name)
            if span is not None:
                inputs[name] = _small(index, span)
        for name in ("start_time", "end_time"):
            span = index.field(block, name)
            if span is not None:
                inputs[name] = _ignored_float(index, span)
        arrays = {name: _array(index, block, name) for name in _ARRAY_FIELDS}
        model = ContentBlock.model_validate(inputs)
        block_id = f"b{ordinal}"
        model.block_id, model.anchor_id = block_id, f"{bundle_id}#{block_id}"
        refs.pop("block_id", None)
        refs.pop("anchor_id", None)
        if model.type.value == "image":
            if progress_unit == "page":
                model.page_index = image_count
            image_count += 1
        if model.page_index is not None:
            maximum_page = (
                model.page_index
                if maximum_page is None
                else max(maximum_page, model.page_index)
            )
        projected = model.model_dump(
            mode="json", include=set(BUNDLE_BLOCK_FIELDS), exclude_none=core
        )
        projected.update(refs)
        projected["sentences"] = Array(_strings(index, arrays["sentences"]))
        projected["sentence_spans"] = Array(
            _sentence_spans(index, arrays["sentence_spans"])
        )
        projected["inline_spans"] = Array(_inline_spans(index, arrays["inline_spans"]))
        if ordinal:
            blocks.write(b",")
        blocks.value(
            Object(
                (name, projected[name])
                for name in BUNDLE_BLOCK_FIELDS
                if name in projected
            )
        )
        if model.type.value == "paragraph":
            for sentence_index, sentence in enumerate(
                _strings(index, arrays["sentences"])
            ):
                if sentences is not None:
                    if count:
                        sentences.write(b",")
                    sentences.value(
                        Object(
                            (
                                ("index", count),
                                ("text", sentence),
                                (
                                    "anchor_id",
                                    f"{bundle_id}#{block_id}:s{sentence_index}",
                                ),
                                ("block_id", block_id),
                                ("block_sentence_index", sentence_index),
                            )
                        )
                    )
                count += 1
        block_count += 1
    blocks.write(b"]")
    if sentences is not None:
        sentences.write(b"]")
    return BlockFacts(count, image_count, maximum_page, block_count)
