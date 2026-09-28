"""Validate a canonical package without materializing its strings or collections.

Inputs are digest-verified, workspace-owned fragments already validated by the
index, not uploaded JSON. Consume these spans and events only inside that same
caller-owned blocking index context; this module never opens or closes it.
Delivery-manifest validation and TOC mapping/normalization belong to the caller.
"""

from contextlib import closing
from dataclasses import dataclass
from typing import Iterator

from app.services.content_providers.epub.artifact_codec import EpubArtifactCodecError
from app.services.content_providers.epub.fragment_index import (
    CanonicalFragmentIndex,
    JsonSpan,
)


@dataclass(frozen=True, slots=True)
class PackageSpans:
    opf_dir: JsonSpan
    toc: JsonSpan


def _invalid() -> EpubArtifactCodecError:
    return EpubArtifactCodecError("invalid canonical EPUB package")


def _array(index: CanonicalFragmentIndex, parent: JsonSpan, name: str) -> JsonSpan:
    span = index.field(parent, name)
    if span is None or span.kind != "array":
        raise _invalid()
    return span


def _required_string(
    index: CanonicalFragmentIndex,
    parent: JsonSpan,
    name: str,
    *,
    allow_empty: bool = False,
) -> JsonSpan:
    span = index.field(parent, name)
    # Canonical syntax was checked in full: only the empty string has two bytes.
    # Escaped controls and multibyte text need neither decoding nor copying here.
    if span is None or span.kind != "string" or (not allow_empty and span.size == 2):
        raise _invalid()
    return span


def _optional_string(
    index: CanonicalFragmentIndex, parent: JsonSpan, name: str
) -> None:
    span = index.field(parent, name)
    if span is not None and span.kind not in {"string", "null"}:
        raise _invalid()


def iter_toc_events(
    index: CanonicalFragmentIndex, toc: JsonSpan
) -> Iterator[tuple[bool, JsonSpan]]:
    """Yield depth-first object enter/exit events with constant Python state.

    Object/children shapes are checked here; string fields are checked by
    validate_package. Disk parent links replace both recursion and an ancestor
    stack. No cursor or other new handle is retained across yields/early exit.
    """
    if toc.kind != "array":
        raise _invalid()
    node = index.child_at(toc, 0)
    while node is not None:
        if node.kind != "object":
            raise _invalid()
        children = _array(index, node, "children")
        yield True, node
        child = index.child_at(children, 0)
        if child is not None:
            node = child
            continue
        while True:
            yield False, node
            sibling = index.next_sibling(node)
            if sibling is not None:
                node = sibling
                break
            container = index.parent(node)
            if container == toc:
                return
            if container is None or (node := index.parent(container)) is None:
                raise _invalid()


def validate_package(index: CanonicalFragmentIndex) -> PackageSpans:
    """Match the package codec's acceptance, retaining only reader context spans.

    All manifest, spine and nested TOC entries are validated, including fields
    not projected by this reader. Unknown fields are ignored after the index's
    canonical syntax validation. Duplicate IDs/paths and arbitrary spine linear
    values remain accepted, as in epub_package_from_payload.
    """
    root = index.root
    if root is None or root.kind != "object":
        raise _invalid()
    manifest = _array(index, root, "manifest")
    spine = _array(index, root, "spine")
    toc = _array(index, root, "toc")
    for collection in (manifest, spine):
        with closing(index.children(collection)) as entries:
            for item in entries:
                if item.kind != "object":
                    raise _invalid()
                for name in ("item_id", "href", "normalized_path"):
                    _required_string(index, item, name)
                _optional_string(index, item, "media_type")
                if collection == manifest:
                    properties = _array(index, item, "properties")
                    with closing(index.children(properties)) as values:
                        for value in values:
                            if value.kind != "string":
                                raise _invalid()
                # Spine linear uses bool(any JSON value) in the codec. No value
                # is invalid and this reader does not need the coerced result.
    for enter, node in iter_toc_events(index, toc):
        if enter:
            _required_string(index, node, "id")
            _required_string(index, node, "title")
            _optional_string(index, node, "href")
    _required_string(index, root, "opf_path")
    opf_dir = _required_string(index, root, "opf_dir", allow_empty=True)
    for name in ("title", "layout", "cover_resource_id"):
        _optional_string(index, root, name)
    return PackageSpans(opf_dir=opf_dir, toc=toc)
