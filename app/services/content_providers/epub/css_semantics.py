from __future__ import annotations

import posixpath
import re
from collections import Counter
from copy import copy
from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass, field, replace
from functools import lru_cache
from itertools import chain
from types import MappingProxyType
from typing import Any
from urllib.parse import unquote

import soupsieve
from app.services.content_providers.epub.disk_dom import iter_tags, node_identity
import tinycss2
from bs4 import BeautifulSoup, Tag

from app.services.content_providers.epub.asset_service import resolve_document_href
from app.services.content_providers.epub.fixed_layout_images import (
    BackgroundURL,
    BoundBackground,
    FixedLayoutImages,
    fixed_layout_ancestor_safe,
    fixed_layout_declarations,
    fixed_layout_overlay_safe,
    qualified_fixed_layout_image,
)
from app.services.content_providers.epub.rich_content import CssPropertyDisposition


StylesheetLoader = Callable[[str], bytes | None]

_MAX_STYLESHEET_BYTES = 2 * 1024 * 1024
_MAX_SELECTOR_LENGTH = 2048
_MAX_QUALIFIED_RULES = 10_000
_MAX_MATCHED_TAGS = 250_000
_MAX_IMPORT_DEPTH = 8
_MAX_IMPORTED_STYLESHEETS = 64
_MAX_IMPORTED_BYTES = 16 * 1024 * 1024
_MAX_CACHED_CASCADE_SELECTORS = 4096
_MAX_NAMESPACE_BINDINGS = 64
_MAX_NAMESPACE_SELECTOR_GROUPS = 2048
_MAX_MATH_IMAGE_SELECTORS = 1024
_MAX_MATH_IMAGE_MATCHES = 16_384
_SVG_NAMESPACE = "http://www.w3.org/2000/svg"
_MATHML_NAMESPACE = "http://www.w3.org/1998/Math/MathML"
_MATHVARIANT_ELEMENTS = frozenset({"mi", "mn", "mo", "ms", "mstyle", "mtext"})
_MATHVARIANT_AXES = {
    "normal": ("normal", 400),
    "italic": ("italic", 400),
    "bold": ("normal", 700),
    "bold-italic": ("italic", 700),
}
_NamespaceBindings = tuple[tuple[str, str], ...]
_SelectorKey = tuple[str, _NamespaceBindings]
_SUPPORTED_SEMANTIC_KINDS = frozenset(
    {
        "emphasis",
        "strong",
        "underline",
        "strikethrough",
        "superscript",
        "subscript",
    }
)
_SOURCE_LAYOUT_PROPERTIES = frozenset({"text-align", "text-indent"})
_TEXT_ALIGN_VALUES = frozenset({"start", "end", "left", "right", "center", "justify"})
_INHERITED_PROPERTIES = (
    frozenset({"font-style", "font-weight", "visibility"}) | _SOURCE_LAYOUT_PROPERTIES
)
_PROPAGATED_PROPERTIES = frozenset({"text-decoration-line"})
_SUPPORTED_CASCADE_PROPERTIES = frozenset(
    {
        "font-style",
        "font-weight",
        "text-decoration-line",
        "vertical-align",
        "display",
        "visibility",
        "text-align",
        "text-indent",
    }
)
_TEXT_DECORATION_PROPERTIES = frozenset(
    {
        "text-decoration",
        "text-decoration-line",
        "-webkit-text-decoration",
        "-webkit-text-decoration-line",
    }
)
_DEFERRED_PROPERTIES = frozenset(
    {
        "content",
        "font-variant",
        "font-variant-caps",
        "list-style",
        "list-style-image",
        "list-style-position",
        "list-style-type",
        "text-emphasis",
        "text-emphasis-position",
        "text-emphasis-style",
        "text-transform",
        "white-space",
        "-epub-text-emphasis-position",
        "-epub-text-emphasis-style",
        "-webkit-text-emphasis-position",
        "-webkit-text-emphasis-style",
    }
)
_READER_OWNED_PROPERTIES = frozenset(
    {
        "clear",
        "color",
        "cursor",
        "direction",
        "float",
        "font-family",
        "font-feature-settings",
        "font-kerning",
        "font-size",
        "font-stretch",
        "font-synthesis",
        "height",
        "hyphens",
        "letter-spacing",
        "line-height",
        "max-height",
        "max-width",
        "min-height",
        "min-width",
        "opacity",
        "orphans",
        "overflow",
        "overflow-wrap",
        "position",
        "text-align",
        "text-indent",
        "text-justify",
        "text-shadow",
        "unicode-bidi",
        "widows",
        "width",
        "word-break",
        "word-spacing",
        "word-wrap",
        "writing-mode",
        "z-index",
    }
)
_READER_OWNED_PREFIXES = (
    "background",
    "border",
    "box-",
    "break-",
    "column-",
    "filter",
    "flex",
    "gap",
    "grid",
    "inset",
    "margin",
    "mask",
    "object-",
    "outline",
    "padding",
    "page-",
    "perspective",
    "transform",
    "transition",
)
_SELECTOR_ERRORS = (
    AttributeError,
    IndexError,
    NotImplementedError,
    TypeError,
    ValueError,
    soupsieve.SelectorSyntaxError,
)
_GLOBAL_VALUES = frozenset({"inherit", "initial", "revert", "revert-layer", "unset"})
_CANONICAL_VIEWPORT_WIDTH_PX = 1280.0
_CANONICAL_VIEWPORT_HEIGHT_PX = 720.0
_CANONICAL_RESOLUTION_DPI = 96.0
_ROOT_FONT_SIZE_PX = 16.0


@dataclass(frozen=True)
class SourceTextLayout:
    first_line_indent_em: float | None = None
    text_align: str | None = None


_EMPTY_TEXT_LAYOUT = SourceTextLayout()


@dataclass(frozen=True)
class CssSemanticResult:
    """Computed green CSS semantics and bounded diagnostics for one DOM."""

    semantic_kinds_by_tag: Mapping[int, frozenset[str]]
    display_none_tag_ids: frozenset[int]
    visibility_hidden_tag_ids: frozenset[int]
    protected_tag_ids: frozenset[int]
    property_dispositions: tuple[CssPropertyDisposition, ...]
    background_images_by_tag: Mapping[int, str] = field(default_factory=dict)
    image_barrier_tag_ids: frozenset[int] = frozenset()
    non_block_flow_div_tag_ids: frozenset[int] = frozenset()
    text_layout_by_tag: Mapping[int, SourceTextLayout] = field(default_factory=dict)

    def __post_init__(self) -> None:
        object.__setattr__(
            self,
            "semantic_kinds_by_tag",
            MappingProxyType(dict(self.semantic_kinds_by_tag)),
        )
        object.__setattr__(
            self,
            "background_images_by_tag",
            MappingProxyType(dict(self.background_images_by_tag)),
        )
        object.__setattr__(
            self, "text_layout_by_tag", MappingProxyType(dict(self.text_layout_by_tag))
        )

    def block_layout(self, tag: Tag, *, continuation: bool = False) -> dict[str, Any]:
        layout = self.text_layout_by_tag.get(node_identity(tag), _EMPTY_TEXT_LAYOUT)
        result: dict[str, Any] = {}
        if layout.first_line_indent_em is not None:
            result["first_line_indent_em"] = (
                0.0 if continuation else layout.first_line_indent_em
            )
        if layout.text_align is not None:
            result["text_align"] = layout.text_align
        return result

    @classmethod
    def empty(cls) -> CssSemanticResult:
        return cls(
            semantic_kinds_by_tag={},
            display_none_tag_ids=frozenset(),
            visibility_hidden_tag_ids=frozenset(),
            protected_tag_ids=frozenset(),
            property_dispositions=(),
        )

    def semantics_for(self, tag: Tag | None) -> frozenset[str]:
        return (
            self.semantic_kinds_by_tag.get(node_identity(tag), frozenset())
            if tag is not None
            else frozenset()
        )

    def is_display_none(self, tag: Tag) -> bool:
        return node_identity(tag) in self.display_none_tag_ids

    def is_visibility_hidden(self, tag: Tag | None) -> bool:
        return tag is not None and node_identity(tag) in self.visibility_hidden_tag_ids


@dataclass(frozen=True)
class _StylesheetInput:
    content: str | bytes
    applies_to_screen: bool
    resource_path: str = ""
    image_screen_possible: bool = True


@dataclass(frozen=True)
class _CascadeValue:
    value: Any
    priority: tuple[int, int, int, int, int, int]


@dataclass(frozen=True)
class _Declaration:
    property_name: str
    value: Any
    important: bool


def _mathvariant_presentation_declarations(tag: Tag) -> tuple[_Declaration, ...]:
    """Map four explicit MathML variants, not token defaults or math layout."""
    if (
        tag.namespace != _MATHML_NAMESPACE
        or str(tag.name or "").rsplit(":", 1)[-1].rsplit("}", 1)[-1]
        not in _MATHVARIANT_ELEMENTS
    ):
        return ()
    variant = tag.get("mathvariant")
    axes = _MATHVARIANT_AXES.get(variant) if isinstance(variant, str) else None
    if axes is None:
        return ()
    style, weight = axes
    # Both axes matter: bold resets inherited italic, and normal resets both.
    # Author CSS overrides these zero-specificity, non-important hints.
    return (
        _Declaration("font-style", style, False),
        _Declaration("font-weight", weight, False),
    )


@dataclass(frozen=True)
class _StyleRule:
    selectors: tuple[str, ...]
    declarations: tuple[_Declaration, ...]
    namespaces: _NamespaceBindings = ()
    math_image_barrier: bool = False


@dataclass(frozen=True)
class _ImportRule:
    href: str
    applies_to_screen: bool
    image_screen_possible: bool = False


@dataclass(frozen=True)
class _ParsedStylesheet:
    rules: tuple[_StyleRule | _ImportRule, ...]
    dispositions: tuple[tuple[str, str, int], ...]


@dataclass(frozen=True)
class _MatchedSelector:
    selector: str
    declarations: tuple[_Declaration, ...]
    order: int
    namespaces: _NamespaceBindings = ()
    math_image_barrier: bool = False


def resolve_css_semantics(
    soup: BeautifulSoup,
    *,
    document_path: str,
    stylesheet_loader: StylesheetLoader | None = None,
    fixed_layout_images: FixedLayoutImages | None = None,
    _legacy_v8: bool = False,
    math_image_safety: bool = False,
) -> CssSemanticResult:
    """Resolve the bounded cross-platform author-CSS contract for one document."""

    if _legacy_v8:
        fixed_layout_images = None
        math_image_safety = False
    image_barriers: set[int] = set()
    # XML acceptance does not guarantee that a found html/body is the root.
    # The actual soup/document is an ancestor even for accepted odd XML trees.
    image_document_id = node_identity(soup) if math_image_safety else 0
    image_proof_abandoned = False
    barrier_selector_count = 0

    def abandon_image_proof() -> None:
        nonlocal image_proof_abandoned
        image_proof_abandoned = True
        image_barriers.clear()
        image_barriers.add(image_document_id)

    dispositions: Counter[tuple[str, str]] = Counter()
    stylesheets = _document_stylesheets(
        soup,
        document_path=document_path,
        stylesheet_loader=stylesheet_loader,
        dispositions=dispositions,
        fixed_layout=fixed_layout_images is not None,
        _legacy_v8=_legacy_v8,
        on_unproven_image=abandon_image_proof if math_image_safety else None,
    )
    selectors: list[_MatchedSelector] = []
    source_order = 0
    for rule in _expanded_stylesheet_rules(
        stylesheets,
        document_path=document_path,
        stylesheet_loader=stylesheet_loader,
        dispositions=dispositions,
        legacy_v8=_legacy_v8,
        fixed_layout_images=fixed_layout_images,
        math_image_safety=math_image_safety,
    ):
        for selector in rule.selectors:
            barrier = rule.math_image_barrier and not image_proof_abandoned
            if barrier:
                barrier_selector_count += 1
                if barrier_selector_count > _MAX_MATH_IMAGE_SELECTORS:
                    abandon_image_proof()
                    barrier = False
            if not rule.declarations and not barrier:
                continue
            if not selector or len(selector) > _MAX_SELECTOR_LENGTH:
                if barrier:
                    abandon_image_proof()
                if fixed_layout_images is not None and rule.declarations:
                    dispositions[("deferred", "@fixed-layout-selector-limit")] += 1
                continue
            if rule.declarations:
                source_order += 1
            selectors.append(
                _MatchedSelector(
                    selector=selector,
                    declarations=rule.declarations,
                    order=source_order,
                    namespaces=rule.namespaces,
                    math_image_barrier=barrier,
                )
            )

    invalid_selector_indexes: set[int] = set()
    for index, item in enumerate(selectors):
        if not item.declarations and image_proof_abandoned:
            continue
        if (
            _compile_selector(
                item.selector, namespaces=item.namespaces, _legacy_v8=_legacy_v8
            )
            is not None
        ):
            continue
        invalid_selector_indexes.add(index)
        if item.math_image_barrier:
            abandon_image_proof()
        for property_name in {
            declaration.property_name for declaration in item.declarations
        }:
            dispositions[("invalid", property_name)] += 1

    inline_declarations: list[tuple[Tag, tuple[_Declaration, ...]]] = []
    presentation_declarations: list[tuple[Tag, tuple[_Declaration, ...]]] = []
    mathvariant_tag_ids: set[int] = set()
    tag_names: set[str] = set()
    class_names: set[str] = set()
    ids: set[str] = set()
    for tag in iter_tags(soup):
        name = str(tag.name or "").casefold()
        tag_names.update((name, name.rsplit(":", 1)[-1].rsplit("}", 1)[-1]))
        classes = tag.get("class") or ()
        if isinstance(classes, str):
            # Match SoupSieve's string-valued XML class tokenization: NBSP and
            # other Unicode whitespace can be part of a class name.
            classes = re.findall(r"[^ \t\r\n\f]+", classes)
        class_names.update(str(value).casefold() for value in classes)
        if tag.get("id") is not None:
            ids.add(str(tag.get("id")).casefold())
        if (
            not _legacy_v8
            and tag.namespace == _MATHML_NAMESPACE
            and tag.has_attr("mathvariant")
        ):
            hints = _mathvariant_presentation_declarations(tag)
            category = "supported" if hints else "unsupported_reported"
            # Attribute values never become unbounded diagnostic property names.
            # This is an attribute, not an unknown CSS at-rule that can obscure paint.
            dispositions[(category, "mathvariant")] += 1
            if hints:
                presentation_declarations.append((tag, hints))
                mathvariant_tag_ids.add(node_identity(tag))
        if not _legacy_v8 and tag.namespace == _SVG_NAMESPACE:
            weight = str(tag.get("font-weight") or "").strip(" \t\r\n\f").lower()
            if weight:
                # Presentation values are untrusted attributes, not parsed
                # CSS number tokens. Reject non-ASCII/oversized numbers before
                # int(), without changing historical declaration normalization.
                numeric = weight.lstrip("0") or "0"
                safe_weight = (
                    numeric
                    if numeric.isascii() and numeric.isdigit() and len(numeric) <= 4
                    else weight
                )
                hints = (
                    _normalize_supported_declarations(
                        "font-weight", safe_weight, important=False
                    )
                    if safe_weight
                    in _GLOBAL_VALUES | {"normal", "bold", "bolder", "lighter"}
                    or (
                        safe_weight.isascii()
                        and safe_weight.isdigit()
                        and len(safe_weight) <= 4
                    )
                    else ()
                )
                if hints:
                    presentation_declarations.append((tag, hints))
                    dispositions[("supported", "font-weight")] += 1
                else:
                    dispositions[("invalid", "font-weight")] += 1
        style = str(tag.get("style") or "")
        if not style:
            continue
        declarations, declaration_dispositions = _parse_declarations(
            style, _legacy_v8=_legacy_v8, fixed_layout=fixed_layout_images is not None
        )
        if (
            math_image_safety
            and not image_proof_abandoned
            and _math_image_barrier(style)
        ):
            image_barriers.add(node_identity(tag))
            if len(image_barriers) >= _MAX_MATH_IMAGE_MATCHES:
                abandon_image_proof()
        if fixed_layout_images is not None:
            declarations = tuple(
                replace(
                    item,
                    value=fixed_layout_images.bind(
                        item.value, stylesheet_path=document_path
                    ),
                )
                for item in declarations
            )
        for category, property_name, count in declaration_dispositions:
            dispositions[(category, property_name)] += count
        if declarations:
            inline_declarations.append((tag, declarations))

    if not selectors and not inline_declarations and not presentation_declarations:
        return _result_with_dispositions(
            dispositions=dispositions, image_barriers=image_barriers
        )

    potential_tags: dict[int, Tag] = {}
    positive_matches: dict[
        _SelectorKey, tuple[Any, tuple[int, int, int], tuple[Tag, ...]]
    ] = {}
    barrier_matched_selectors: set[_SelectorKey] = set()

    def has_div_flow_declaration(declarations: tuple[_Declaration, ...]) -> bool:
        return not _legacy_v8 and any(
            value.property_name == "display" for value in declarations
        )

    for index, item in enumerate(selectors):
        semantic_positive = any(_is_positive(value) for value in item.declarations)
        positive = semantic_positive or has_div_flow_declaration(item.declarations)
        barrier = item.math_image_barrier and not image_proof_abandoned
        if index in invalid_selector_indexes or not (positive or barrier):
            continue
        if (
            not positive
            and (item.selector, item.namespaces) in barrier_matched_selectors
        ):
            continue
        compiled_data = _compile_selector(
            item.selector, namespaces=item.namespaces, _legacy_v8=_legacy_v8
        )
        if compiled_data is None:
            continue
        selector_key = (item.selector, item.namespaces)
        cached = positive_matches.get(selector_key)
        if cached is not None:
            compiled, specificity, matches = cached
        else:
            compiled, specificity = compiled_data
            try:
                matches = (
                    tuple(
                        tag
                        for tag in compiled.select(
                            soup,
                            limit=_MAX_MATCHED_TAGS
                            if positive
                            else _MAX_MATH_IMAGE_MATCHES,
                        )
                        if isinstance(tag, Tag)
                    )
                    if _selector_subject_is_present(
                        compiled, tag_names, class_names, ids
                    )
                    else ()
                )
            except _SELECTOR_ERRORS:
                if barrier:
                    abandon_image_proof()
                if positive:
                    for property_name in {
                        declaration.property_name for declaration in item.declarations
                    }:
                        dispositions[("invalid", property_name)] += 1
                continue
            # The DOM is immutable during this resolution. Repeated imports
            # retain every cascade/declaration occurrence, but an identical
            # selector only needs one bounded full-tree match.
            if positive:
                positive_matches[selector_key] = (compiled, specificity, matches)
        if barrier:
            barrier_matched_selectors.add(selector_key)
            if len(matches) >= _MAX_MATH_IMAGE_MATCHES:
                abandon_image_proof()
            else:
                image_barriers.update(node_identity(tag) for tag in matches)
                if len(image_barriers) >= _MAX_MATH_IMAGE_MATCHES:
                    abandon_image_proof()
        if not positive:
            continue
        if not matches:
            for property_name in {
                declaration.property_name for declaration in item.declarations
            }:
                dispositions[("unmatched", property_name)] += 1
        for tag in matches:
            if not semantic_positive and (
                str(tag.name or "").rsplit(":", 1)[-1].casefold() != "div"
            ):
                continue
            _add_potential_tag(potential_tags, tag, item.declarations)
            if len(potential_tags) >= _MAX_MATCHED_TAGS:
                break

    for tag, declarations in chain(presentation_declarations, inline_declarations):
        if any(_is_positive(declaration) for declaration in declarations) or (
            has_div_flow_declaration(declarations)
            and str(tag.name or "").rsplit(":", 1)[-1].casefold() == "div"
        ):
            _add_potential_tag(potential_tags, tag, declarations)
        if len(potential_tags) >= _MAX_MATCHED_TAGS:
            break

    if fixed_layout_images is not None and len(potential_tags) >= _MAX_MATCHED_TAGS:
        dispositions[("deferred", "@fixed-layout-match-limit")] += 1
    if not potential_tags:
        return _result_with_dispositions(
            dispositions=dispositions,
            matched_supported_tags={"mathvariant": mathvariant_tag_ids},
            image_barriers=image_barriers,
        )

    cascaded: dict[int, dict[str, _CascadeValue]] = {}
    matched_supported_tags: dict[str, set[int]] = {"mathvariant": mathvariant_tag_ids}
    cascade_matches: dict[
        _SelectorKey, tuple[Any, tuple[int, int, int], tuple[Tag, ...]]
    ] = {}
    # SVG and explicit MathML presentation attributes have zero specificity
    # and precede every author rule, including universal selectors; never !important.
    for tag, declarations in presentation_declarations:
        if node_identity(tag) not in potential_tags:
            continue
        for declaration in declarations:
            _apply_cascade(cascaded, tag, declaration, (0, 0, 0, 0, 0, -1))
            if node_identity(tag) not in mathvariant_tag_ids:
                matched_supported_tags.setdefault(declaration.property_name, set()).add(
                    node_identity(tag)
                )
    cached_cascade_tag_refs = 0
    for index, item in enumerate(selectors):
        if index in invalid_selector_indexes or not item.declarations:
            continue
        selector_key = (item.selector, item.namespaces)
        cached = (
            positive_matches.get(selector_key)
            if any(_is_positive(value) for value in item.declarations)
            or has_div_flow_declaration(item.declarations)
            else cascade_matches.get(selector_key)
        )
        if cached is not None:
            _compiled, specificity, matches = cached
        else:
            compiled_data = _compile_selector(
                item.selector, namespaces=item.namespaces, _legacy_v8=_legacy_v8
            )
            if compiled_data is None:
                continue
            compiled, specificity = compiled_data
            try:
                matches = (
                    tuple(tag for tag in potential_tags.values() if compiled.match(tag))
                    if _selector_subject_is_present(
                        compiled, tag_names, class_names, ids
                    )
                    else ()
                )
            except _SELECTOR_ERRORS:
                continue
            if (
                len(cascade_matches) < _MAX_CACHED_CASCADE_SELECTORS
                and cached_cascade_tag_refs + len(matches) <= _MAX_MATCHED_TAGS
            ):
                cascade_matches[selector_key] = (compiled, specificity, matches)
                cached_cascade_tag_refs += len(matches)
        for tag in matches:
            for declaration_index, declaration in enumerate(item.declarations):
                priority = (
                    int(declaration.important),
                    0,
                    specificity[0],
                    specificity[1],
                    specificity[2],
                    item.order * 100 + declaration_index,
                )
                _apply_cascade(cascaded, tag, declaration, priority)
                matched_supported_tags.setdefault(declaration.property_name, set()).add(
                    node_identity(tag)
                )

    for inline_index, (tag, declarations) in enumerate(inline_declarations, start=1):
        if node_identity(tag) not in potential_tags:
            continue
        for declaration_index, declaration in enumerate(declarations):
            _apply_cascade(
                cascaded,
                tag,
                declaration,
                (
                    int(declaration.important),
                    1,
                    0,
                    0,
                    0,
                    (source_order + inline_index) * 100 + declaration_index,
                ),
            )
            matched_supported_tags.setdefault(declaration.property_name, set()).add(
                node_identity(tag)
            )

    root = soup.find("html") or soup.find("body") or soup
    semantic_kinds_by_tag: dict[int, frozenset[str]] = {}
    display_none_tag_ids: set[int] = set()
    visibility_hidden_tag_ids: set[int] = set()
    protected_tag_ids: set[int] = set()
    background_images_by_tag: dict[int, str] = {}
    non_block_flow_div_tag_ids: set[int] = set()
    text_layout_by_tag: dict[int, SourceTextLayout] = {}
    layout_values: dict[tuple[float | None, str | None], SourceTextLayout] = {}
    image_css_complete = fixed_layout_images is not None and not any(
        count > 0
        and (
            category == "invalid"
            or (
                category in {"deferred", "unsupported_reported"}
                and name.startswith(("@", "<"))
            )
        )
        for (category, name), count in dispositions.items()
    )
    semantic_sets: dict[tuple[str, ...], frozenset[str]] = {}

    def walk(
        tag: Tag,
        *,
        parent_font_style: str = "normal",
        parent_font_weight: int = 400,
        parent_visibility: str = "visible",
        parent_decorations: frozenset[str] = frozenset(),
        parent_vertical_semantic: str | None = None,
        parent_semantics: frozenset[str] = frozenset(),
        parent_display_none: bool = False,
        parent_paint_safe: bool = True,
        parent_text_layout: SourceTextLayout = _EMPTY_TEXT_LAYOUT,
    ) -> None:
        specified = cascaded.get(node_identity(tag), {})
        layout_key = (
            _computed_layout_value(
                specified.get("text-indent"),
                parent_text_layout.first_line_indent_em,
                0.0,
            ),
            _computed_layout_value(
                specified.get("text-align"), parent_text_layout.text_align, "start"
            ),
        )
        text_layout = layout_values.get(layout_key)
        if text_layout is None:
            text_layout = SourceTextLayout(*layout_key)
            layout_values[layout_key] = text_layout
        if text_layout != _EMPTY_TEXT_LAYOUT:
            text_layout_by_tag[node_identity(tag)] = text_layout
        paint_values = (
            {name: value.value for name, value in specified.items()}
            if fixed_layout_images is not None
            else {}
        )
        paint_safe = (
            parent_paint_safe and fixed_layout_ancestor_safe(paint_values)
            if fixed_layout_images is not None
            else True
        )
        font_style = _computed_font_style(
            specified.get("font-style"), parent_font_style
        )
        weight_value = specified.get("font-weight")
        font_weight = _computed_font_weight(weight_value, parent_font_weight)
        if (
            not _legacy_v8
            and weight_value is None
            and tag.namespace == _MATHML_NAMESPACE
            and str(tag.name).rsplit(":", 1)[-1].rsplit("}", 1)[-1].casefold() == "math"
        ):
            # MathML's root has a normal-weight UA default rather than
            # inheriting a bold prose ancestor. Explicit author declarations
            # (including inherit/unset) still use the ordinary cascade above.
            font_weight = 400
        visibility = _computed_visibility(
            specified.get("visibility"), parent_visibility
        )
        own_decorations = _computed_decorations(
            specified.get("text-decoration-line"), parent_decorations
        )
        decorations = parent_decorations | own_decorations
        vertical_align = _computed_vertical_align(specified.get("vertical-align"))
        vertical_semantic = (
            "superscript"
            if vertical_align == "super"
            else "subscript"
            if vertical_align == "sub"
            else parent_vertical_semantic
        )
        display_value = specified.get("display")
        own_display_none = _computed_display_none(display_value)
        display_none = parent_display_none or own_display_none
        if (
            str(tag.name or "").rsplit(":", 1)[-1].casefold() == "div"
            and display_value is not None
            and display_value.value not in {"block", "flow-root", "list-item"}
        ):
            # Only default/ordinary block flow proves a div paragraph boundary.
            # Keep inline, contents, layout and unresolved global values out of
            # that admission; this is not a general CSS layout implementation.
            non_block_flow_div_tag_ids.add(node_identity(tag))

        semantics: set[str] = set()
        if font_style in {"italic", "oblique"}:
            semantics.add("emphasis")
        if font_weight >= 600:
            semantics.add("strong")
        if "underline" in decorations:
            semantics.add("underline")
        if "line-through" in decorations:
            semantics.add("strikethrough")
        if vertical_semantic is not None:
            semantics.add(vertical_semantic)
        key = tuple(sorted(semantics))
        frozen_semantics = semantic_sets.setdefault(key, frozenset(semantics))
        if frozen_semantics:
            semantic_kinds_by_tag[node_identity(tag)] = frozen_semantics

        if display_none:
            display_none_tag_ids.add(node_identity(tag))
        if visibility in {"hidden", "collapse"}:
            visibility_hidden_tag_ids.add(node_identity(tag))
        if (
            frozen_semantics != parent_semantics
            or own_display_none
            or visibility != parent_visibility
        ):
            protected_tag_ids.add(node_identity(tag))

        if (
            fixed_layout_images is not None
            and image_css_complete
            and not display_none
            and visibility == "visible"
            and tag.namespace in {None, "http://www.w3.org/1999/xhtml"}
        ):
            paint_values["background-image"] = fixed_layout_images.measure(
                paint_values.get("background-image")
            )
            image = qualified_fixed_layout_image(
                paint_values,
                ancestors_paint_safe=parent_paint_safe,
                tag_name=str(tag.name or "").casefold(),
            )
            if image is not None:
                background_images_by_tag[node_identity(tag)] = image.resource

        if display_none:
            for descendant in iter_tags(tag):
                display_none_tag_ids.add(node_identity(descendant))
            return
        for child in tag.children:
            if isinstance(child, Tag):
                walk(
                    child,
                    parent_font_style=font_style,
                    parent_font_weight=font_weight,
                    parent_visibility=visibility,
                    parent_decorations=decorations,
                    parent_vertical_semantic=vertical_semantic,
                    parent_semantics=frozen_semantics,
                    parent_display_none=display_none,
                    parent_paint_safe=paint_safe,
                    parent_text_layout=text_layout,
                )

    walk(root)
    # A single physical page is the only supported paint ownership. Do not
    # turn layers or existing foreground illustrations into extra PAGE totals.
    if len(background_images_by_tag) != 1:
        background_images_by_tag.clear()
    else:
        for tag in iter_tags(soup):
            identity = node_identity(tag)
            if str(tag.name or "").rsplit(":", 1)[-1].casefold() in {
                "img",
                "image",
                "svg",
                "object",
                "canvas",
                "video",
                "iframe",
            }:
                background_images_by_tag.clear()
                break
            if identity not in background_images_by_tag:
                continue
            parent = tag.parent
            if (
                not isinstance(parent, Tag)
                or str(parent.name or "").rsplit(":", 1)[-1].casefold() != "body"
                or sum(isinstance(child, Tag) for child in parent.children) != 1
            ):
                # No general stacking-context/occlusion implementation: only
                # the sole direct body canvas has complete page ownership.
                background_images_by_tag.clear()
                break
            if any(
                node_identity(child) != identity
                and node_identity(child) not in display_none_tag_ids
                and node_identity(child) not in visibility_hidden_tag_ids
                and not fixed_layout_overlay_safe(
                    {
                        name: item.value
                        for name, item in cascaded.get(node_identity(child), {}).items()
                    },
                    tag_name=str(child.name or "").rsplit(":", 1)[-1].casefold(),
                )
                for child in iter_tags(tag)
            ):
                background_images_by_tag.clear()
                break
    protected_tag_ids.update(background_images_by_tag)
    return _result_with_dispositions(
        semantics=semantic_kinds_by_tag,
        display_none=display_none_tag_ids,
        visibility_hidden=visibility_hidden_tag_ids,
        protected=protected_tag_ids,
        dispositions=dispositions,
        matched_supported_tags=matched_supported_tags,
        background_images=background_images_by_tag,
        image_barriers=image_barriers,
        non_block_flow_divs=non_block_flow_div_tag_ids,
        text_layouts=text_layout_by_tag,
    )


def _result_with_dispositions(
    *,
    semantics: Mapping[int, frozenset[str]] | None = None,
    display_none: Iterable[int] = (),
    visibility_hidden: Iterable[int] = (),
    protected: Iterable[int] = (),
    dispositions: Counter[tuple[str, str]] | None = None,
    matched_supported_tags: Mapping[str, set[int]] | None = None,
    background_images: Mapping[int, str] | None = None,
    image_barriers: Iterable[int] = (),
    non_block_flow_divs: Iterable[int] = (),
    text_layouts: Mapping[int, SourceTextLayout] | None = None,
) -> CssSemanticResult:
    image_barriers = frozenset(image_barriers)
    disposition_rows = []
    for (category, property_name), count in sorted((dispositions or {}).items()):
        if count <= 0:
            continue
        disposition_rows.append(
            CssPropertyDisposition(
                category=category,
                property_name=property_name,
                declaration_count=count,
                matched_element_count=len(
                    set().union(
                        *(
                            (matched_supported_tags or {}).get(alias, set())
                            for alias in _matched_property_aliases(
                                property_name, category=category
                            )
                        )
                    )
                ),
            )
        )
    return CssSemanticResult(
        semantic_kinds_by_tag=semantics or {},
        display_none_tag_ids=frozenset(display_none),
        visibility_hidden_tag_ids=frozenset(visibility_hidden),
        protected_tag_ids=frozenset(protected) | frozenset(image_barriers),
        property_dispositions=tuple(disposition_rows),
        background_images_by_tag=background_images or {},
        image_barrier_tag_ids=frozenset(image_barriers),
        non_block_flow_div_tag_ids=frozenset(non_block_flow_divs),
        text_layout_by_tag=text_layouts or {},
    )


def _matched_property_aliases(property_name: str, *, category: str) -> tuple[str, ...]:
    if property_name == "mathvariant":
        return (property_name,) if category == "supported" else ()
    if property_name == "all" and category == "supported":
        return tuple(sorted(_SUPPORTED_CASCADE_PROPERTIES))
    if property_name == "font":
        return ("font-style", "font-weight")
    if property_name in _TEXT_DECORATION_PROPERTIES:
        return ("text-decoration-line",)
    return (property_name,)


def _document_stylesheets(
    soup: BeautifulSoup,
    *,
    document_path: str,
    stylesheet_loader: StylesheetLoader | None,
    dispositions: Counter[tuple[str, str]],
    fixed_layout: bool = False,
    _legacy_v8: bool = False,
    on_unproven_image: Callable[[], None] | None = None,
) -> list[_StylesheetInput]:
    result: list[_StylesheetInput] = []
    for stylesheet in soup.find_all(["link", "style"]):
        name = str(stylesheet.name or "").rsplit(":", 1)[-1].lower()
        declared_type = (
            str(stylesheet.get("type") or "").split(";", 1)[0].strip().lower()
        )
        if name == "link" and stylesheet.has_attr("disabled"):
            dispositions[("non_screen", "@stylesheet-disabled")] += 1
            continue
        if declared_type and declared_type != "text/css":
            dispositions[
                ("unsupported_reported", f"@stylesheet-mime:{declared_type}")
            ] += 1
            relation_value = stylesheet.get("rel") or ()
            relations = {
                str(value).lower()
                for value in (
                    relation_value
                    if isinstance(relation_value, list)
                    else str(relation_value).split()
                )
            }
            if (
                on_unproven_image is not None
                and (name == "style" or "stylesheet" in relations)
                and "alternate" not in relations
                and str(stylesheet.get("media") or "").strip().lower() != "print"
            ):
                on_unproven_image()
            continue
        media = str(stylesheet.get("media") or "")
        applies_to_screen = _screen_media_applies(media)
        # Only unconditional print is excluded from this optional screen proof.
        # Other conditions can change independently of the canonical viewport.
        image_screen_possible = media.strip().lower() != "print"
        if fixed_layout and not _fixed_layout_media_known(media):
            dispositions[("deferred", "@fixed-layout-media")] += 1
        if name == "style":
            # HTML5 recovery can use ordinary NavigableString children here,
            # which BeautifulSoup's default style-string filter excludes.
            content = (
                stylesheet.get_text() if _legacy_v8 else stylesheet.get_text(types=None)
            )
            if len(content.encode("utf-8")) <= _MAX_STYLESHEET_BYTES:
                result.append(
                    _StylesheetInput(
                        content=content,
                        applies_to_screen=applies_to_screen,
                        resource_path=document_path,
                        image_screen_possible=image_screen_possible,
                    )
                )
            else:
                if fixed_layout:
                    dispositions[("deferred", "@fixed-layout-stylesheet-limit")] += 1
                if on_unproven_image is not None and image_screen_possible:
                    on_unproven_image()
            continue
        relations = {
            str(value).lower()
            for value in (
                stylesheet.get("rel")
                if isinstance(stylesheet.get("rel"), list)
                else str(stylesheet.get("rel") or "").split()
            )
        }
        if "stylesheet" not in relations or "alternate" in relations:
            continue
        href = str(stylesheet.get("href") or "").strip()
        if not href or stylesheet_loader is None:
            if fixed_layout:
                dispositions[("deferred", "@fixed-layout-stylesheet-unavailable")] += 1
            if on_unproven_image is not None and image_screen_possible:
                on_unproven_image()
            continue
        try:
            if _legacy_v8:
                original_href = href.split("#", 1)[0].split("?", 1)[0]
                decoded = unquote(original_href)
                if decoded != original_href and ".." in decoded.split("/"):
                    continue
            resource_path = resolve_document_href(
                posixpath.dirname(document_path), href
            )
            content = stylesheet_loader(resource_path)
        except (FileNotFoundError, KeyError, OSError, ValueError):
            if fixed_layout:
                dispositions[("deferred", "@fixed-layout-stylesheet-unavailable")] += 1
            if on_unproven_image is not None and image_screen_possible:
                on_unproven_image()
            continue
        if content is None or len(content) > _MAX_STYLESHEET_BYTES:
            if fixed_layout:
                dispositions[("deferred", "@fixed-layout-stylesheet-unavailable")] += 1
            if on_unproven_image is not None and image_screen_possible:
                on_unproven_image()
        if content and len(content) <= _MAX_STYLESHEET_BYTES:
            result.append(
                _StylesheetInput(
                    content=content,
                    applies_to_screen=applies_to_screen,
                    resource_path=resource_path,
                    image_screen_possible=image_screen_possible,
                )
            )
    return result


def _expanded_stylesheet_rules(
    sources: Iterable[_StylesheetInput],
    *,
    document_path: str,
    stylesheet_loader: StylesheetLoader | None,
    dispositions: Counter[tuple[str, str]],
    legacy_v8: bool,
    fixed_layout_images: FixedLayoutImages | None = None,
    math_image_safety: bool = False,
) -> Iterable[_StyleRule]:
    """Expand local imports at their cascade position under separate new-work limits."""
    imported_count = imported_bytes = imported_rules = 0

    def parse(source: _StylesheetInput) -> _ParsedStylesheet:
        if isinstance(source.content, bytes):
            return _parse_stylesheet_bytes(
                source.content,
                source.applies_to_screen,
                _legacy_v8=legacy_v8,
                fixed_layout=fixed_layout_images is not None,
                math_image_safety=math_image_safety and source.image_screen_possible,
            )
        return _parse_stylesheet_text(
            source.content,
            source.applies_to_screen,
            _legacy_v8=legacy_v8,
            fixed_layout=fixed_layout_images is not None,
            math_image_safety=math_image_safety and source.image_screen_possible,
        )

    def walk(
        source: _StylesheetInput,
        parsed: _ParsedStylesheet,
        ancestors: frozenset[str],
        depth: int,
    ) -> Iterable[_StyleRule]:
        nonlocal imported_count, imported_bytes, imported_rules
        for category, property_name, count in parsed.dispositions:
            dispositions[(category, property_name)] += count
        for rule in parsed.rules:
            if isinstance(rule, _StyleRule):
                if fixed_layout_images is not None:
                    # Cached stylesheet syntax has no per-book URL base. Bind
                    # only in this expansion frame, including nested imports.
                    yield replace(
                        rule,
                        declarations=tuple(
                            replace(
                                item,
                                value=fixed_layout_images.bind(
                                    item.value,
                                    stylesheet_path=source.resource_path
                                    or document_path,
                                ),
                            )
                            for item in rule.declarations
                        ),
                    )
                else:
                    yield rule
                continue
            if legacy_v8 or stylesheet_loader is None:
                if math_image_safety and rule.image_screen_possible:
                    yield _StyleRule(("",), (), math_image_barrier=True)
                continue
            if (
                depth >= _MAX_IMPORT_DEPTH
                or imported_count >= _MAX_IMPORTED_STYLESHEETS
            ):
                dispositions[("deferred", "@import-limits")] += 1
                if math_image_safety and rule.image_screen_possible:
                    yield _StyleRule(("",), (), math_image_barrier=True)
                continue
            try:
                resource = resolve_document_href(
                    posixpath.dirname(source.resource_path or document_path), rule.href
                )
                if resource in ancestors:
                    dispositions[("deferred", "@import-cycle")] += 1
                    if math_image_safety and rule.image_screen_possible:
                        yield _StyleRule(("",), (), math_image_barrier=True)
                    continue
                imported_count += 1
                content = stylesheet_loader(resource)
            except (FileNotFoundError, KeyError, OSError, ValueError):
                content = None
            if content is None:
                dispositions[("deferred", "@import-unavailable")] += 1
                if math_image_safety and rule.image_screen_possible:
                    yield _StyleRule(("",), (), math_image_barrier=True)
                continue
            if (
                len(content) > _MAX_STYLESHEET_BYTES
                or imported_bytes + len(content) > _MAX_IMPORTED_BYTES
            ):
                dispositions[("deferred", "@import-limits")] += 1
                if math_image_safety and rule.image_screen_possible:
                    yield _StyleRule(("",), (), math_image_barrier=True)
                continue
            child = _StylesheetInput(
                content, rule.applies_to_screen, resource, rule.image_screen_possible
            )
            child_parsed = parse(child)
            own_rules = sum(
                isinstance(item, _StyleRule) and bool(item.declarations)
                for item in child_parsed.rules
            )
            if imported_rules + own_rules > _MAX_QUALIFIED_RULES:
                dispositions[("deferred", "@import-limits")] += 1
                if math_image_safety and rule.image_screen_possible:
                    yield _StyleRule(("",), (), math_image_barrier=True)
                continue
            imported_bytes += len(content)
            imported_rules += own_rules
            dispositions[("deferred", "@import")] -= 1
            dispositions[
                ("applied" if rule.applies_to_screen else "non_screen", "@import")
            ] += 1
            yield from walk(child, child_parsed, ancestors | {resource}, depth + 1)

    for source in sources:
        path = source.resource_path or document_path
        yield from walk(source, parse(source), frozenset({path}), 0)


@lru_cache(maxsize=32)
def _parse_stylesheet_bytes(
    content: bytes,
    applies_to_screen: bool,
    *,
    _legacy_v8: bool = False,
    fixed_layout: bool = False,
    math_image_safety: bool = False,
) -> _ParsedStylesheet:
    rules, _encoding = tinycss2.parse_stylesheet_bytes(
        content,
        skip_comments=True,
        skip_whitespace=True,
    )
    return _extract_stylesheet(
        rules,
        applies_to_screen=applies_to_screen,
        _legacy_v8=_legacy_v8,
        fixed_layout=fixed_layout,
        math_image_safety=math_image_safety,
    )


@lru_cache(maxsize=32)
def _parse_stylesheet_text(
    content: str,
    applies_to_screen: bool,
    *,
    _legacy_v8: bool = False,
    fixed_layout: bool = False,
    math_image_safety: bool = False,
) -> _ParsedStylesheet:
    return _extract_stylesheet(
        tinycss2.parse_stylesheet(
            content,
            skip_comments=True,
            skip_whitespace=True,
        ),
        applies_to_screen=applies_to_screen,
        _legacy_v8=_legacy_v8,
        fixed_layout=fixed_layout,
        math_image_safety=math_image_safety,
    )


def _fixed_layout_media_known(media: str) -> bool:
    # Layout media queries need the actual page viewport, not the canonical
    # prose viewport used by the existing semantic resolver.
    return media.strip().lower() in {"", "all", "screen", "print"}


def _simple_import(prelude: Iterable[Any]) -> tuple[str, str] | None:
    original_tokens = list(prelude)
    tokens = [
        token
        for token in original_tokens
        if token.type not in {"whitespace", "comment"}
    ]
    if not tokens:
        return None
    first = tokens[0]
    if first.type in {"string", "url"}:
        href = str(first.value)
    elif first.type == "function" and first.lower_name == "url":
        arguments = [
            t for t in first.arguments if t.type not in {"whitespace", "comment"}
        ]
        if len(arguments) != 1 or arguments[0].type not in {"string", "url", "ident"}:
            return None
        href = str(arguments[0].value)
    else:
        return None
    # Layer/supports imports need their own cascade/condition policy; leave
    # them explicitly deferred rather than applying them as unlayered rules.
    if not href or any(
        (token.type == "ident" and token.value.lower() == "layer")
        or (token.type == "function" and token.lower_name in {"layer", "supports"})
        for token in tokens[1:]
    ):
        return None
    return href, tinycss2.serialize(original_tokens[original_tokens.index(first) + 1 :])


def _namespace_declaration(prelude: Iterable[Any]) -> tuple[str, str] | None:
    tokens = [token for token in prelude if token.type not in {"whitespace", "comment"}]
    prefix = ""
    if len(tokens) == 2 and tokens[0].type == "ident":
        prefix = str(tokens.pop(0).value)
    if len(tokens) != 1:
        return None
    token = tokens[0]
    if token.type in {"string", "url"}:
        return prefix, str(token.value)
    if token.type == "function" and token.lower_name == "url":
        arguments = [
            item
            for item in token.arguments
            if item.type not in {"whitespace", "comment"}
        ]
        if len(arguments) == 1 and arguments[0].type in {"string", "url"}:
            return prefix, str(arguments[0].value)
    return None


def _extract_stylesheet(
    rules: Iterable[Any],
    *,
    applies_to_screen: bool,
    _legacy_v8: bool = False,
    fixed_layout: bool = False,
    math_image_safety: bool = False,
) -> _ParsedStylesheet:
    result: list[_StyleRule | _ImportRule] = []
    dispositions: Counter[tuple[str, str]] = Counter()
    qualified_rule_count = 0
    namespace_bindings: dict[str, str] = {}
    namespace_scope: _NamespaceBindings = ()
    namespace_scope_valid = True

    def record_with_category(
        declaration_dispositions: tuple[tuple[str, str, int], ...],
        *,
        category: str,
    ) -> None:
        property_counts: Counter[str] = Counter()
        for disposition, property_name, count in declaration_dispositions:
            if disposition == "invalid":
                dispositions[(disposition, property_name)] += count
            else:
                property_counts[property_name] = max(
                    property_counts[property_name], count
                )
        for property_name, count in property_counts.items():
            dispositions[(category, property_name)] += count

    def record_deferred_nested_rules(content: Iterable[Any]) -> None:
        for nested in tinycss2.parse_rule_list(
            content,
            skip_comments=True,
            skip_whitespace=True,
        ):
            if nested.type == "error":
                dispositions[("invalid", "<rule>")] += 1
            elif nested.type == "qualified-rule":
                _declarations, declaration_dispositions = _parse_declarations(
                    nested.content, _legacy_v8=_legacy_v8, fixed_layout=fixed_layout
                )
                record_with_category(
                    declaration_dispositions,
                    category="deferred",
                )
            elif nested.type == "at-rule" and nested.content is not None:
                record_deferred_nested_rules(nested.content)

    def walk(
        nested_rules: Iterable[Any],
        *,
        active_for_screen: bool,
        active_for_images: bool,
        allow_imports: bool = True,
        allow_namespaces: bool = True,
    ) -> None:
        nonlocal qualified_rule_count, namespace_scope, namespace_scope_valid
        imports_allowed = allow_imports
        namespaces_allowed = allow_namespaces
        for rule in nested_rules:
            if qualified_rule_count >= _MAX_QUALIFIED_RULES:
                if fixed_layout:
                    dispositions[("deferred", "@fixed-layout-rule-limit")] += 1
                if active_for_images:
                    result.append(_StyleRule(("",), (), math_image_barrier=True))
                return
            if rule.type == "error":
                dispositions[("invalid", "<rule>")] += 1
                if active_for_images:
                    result.append(_StyleRule(("",), (), math_image_barrier=True))
                continue
            if rule.type == "at-rule":
                keyword = str(rule.lower_at_keyword or "")
                if keyword == "namespace" and not _legacy_v8:
                    imports_allowed = False
                    declaration = (
                        _namespace_declaration(rule.prelude)
                        if namespaces_allowed and rule.content is None
                        else None
                    )
                    if declaration is None:
                        dispositions[("invalid", "@namespace")] += 1
                        if active_for_images:
                            result.append(
                                _StyleRule(("",), (), math_image_barrier=True)
                            )
                    elif (
                        declaration[0] not in namespace_bindings
                        and len(namespace_bindings) >= _MAX_NAMESPACE_BINDINGS
                    ):
                        dispositions[("deferred", "@namespace-limits")] += 1
                        namespace_scope_valid = False
                        if active_for_images:
                            result.append(
                                _StyleRule(("",), (), math_image_barrier=True)
                            )
                    else:
                        namespace_bindings[declaration[0]] = declaration[1]
                        namespace_scope = tuple(sorted(namespace_bindings.items()))
                        dispositions[("supported", "@namespace")] += 1
                    continue
                if keyword not in {"charset", "import"}:
                    namespaces_allowed = False
                if keyword == "import":
                    dispositions[("deferred", "@import")] += 1
                    parsed_import = (
                        _simple_import(rule.prelude)
                        if imports_allowed and rule.content is None
                        else None
                    )
                    if parsed_import is not None:
                        href, media = parsed_import
                        if fixed_layout and not _fixed_layout_media_known(media):
                            dispositions[("deferred", "@fixed-layout-media")] += 1
                        result.append(
                            _ImportRule(
                                href,
                                active_for_screen and _screen_media_applies(media),
                                active_for_images and media.strip().lower() != "print",
                            )
                        )
                    elif active_for_images:
                        result.append(_StyleRule(("",), (), math_image_barrier=True))
                    continue
                if keyword not in {"charset", "layer"} or rule.content is not None:
                    imports_allowed = False
                if keyword == "media" and rule.content is not None:
                    media = tinycss2.serialize(rule.prelude)
                    if fixed_layout and not _fixed_layout_media_known(media):
                        dispositions[("deferred", "@fixed-layout-media")] += 1
                    nested_applies = active_for_screen and _screen_media_applies(media)
                    walk(
                        tinycss2.parse_rule_list(
                            rule.content,
                            skip_comments=True,
                            skip_whitespace=True,
                        ),
                        active_for_screen=nested_applies,
                        active_for_images=(
                            active_for_images and media.strip().lower() != "print"
                        ),
                        allow_imports=False,
                        allow_namespaces=False,
                    )
                elif keyword in {"supports", "layer"}:
                    dispositions[("deferred", f"@{keyword}")] += 1
                    if active_for_images:
                        result.append(_StyleRule(("",), (), math_image_barrier=True))
                    if rule.content is not None:
                        record_deferred_nested_rules(rule.content)
                elif keyword in {
                    "font-face",
                    "font-feature-values",
                    "keyframes",
                    "page",
                    "viewport",
                    "-webkit-keyframes",
                }:
                    dispositions[("reader_owned", f"@{keyword}")] += 1
                else:
                    dispositions[("unsupported_reported", f"@{keyword}")] += 1
                    if active_for_images and keyword != "charset":
                        result.append(_StyleRule(("",), (), math_image_barrier=True))
                continue
            if rule.type != "qualified-rule":
                continue
            imports_allowed = False
            namespaces_allowed = False
            qualified_rule_count += 1
            declarations, declaration_dispositions = _parse_declarations(
                rule.content, _legacy_v8=_legacy_v8, fixed_layout=fixed_layout
            )
            barrier = active_for_images and _math_image_barrier(rule.content)
            if not active_for_screen or not namespace_scope_valid:
                record_with_category(
                    declaration_dispositions,
                    category="non_screen" if not active_for_screen else "deferred",
                )
                if not namespace_scope_valid or not barrier:
                    continue
                # Potentially active conditional paint still needs matching,
                # without entering the canonical semantic cascade/diagnostics.
                declarations = ()
            else:
                for category, property_name, count in declaration_dispositions:
                    dispositions[(category, property_name)] += count
            if declarations or barrier:
                selectors = (
                    _selector_groups(rule.prelude)
                    if _legacy_v8
                    else _namespace_safe_selector_groups(rule.prelude, namespace_scope)
                )
                if selectors is None:
                    if declarations:
                        dispositions[("invalid", "<selector>")] += 1
                    if barrier:
                        result.append(_StyleRule(("",), (), math_image_barrier=True))
                    continue
                if not _legacy_v8 and namespace_scope:
                    if len(selectors) > _MAX_NAMESPACE_SELECTOR_GROUPS or any(
                        len(selector) > _MAX_SELECTOR_LENGTH for selector in selectors
                    ):
                        if declarations:
                            dispositions[("deferred", "<selector-limit>")] += 1
                        if barrier:
                            result.append(
                                _StyleRule(("",), (), math_image_barrier=True)
                            )
                        continue
                    if any(
                        _compile_selector(selector, namespaces=namespace_scope) is None
                        for selector in selectors
                    ):
                        if declarations:
                            dispositions[("invalid", "<selector>")] += 1
                        if barrier:
                            result.append(
                                _StyleRule(("",), (), math_image_barrier=True)
                            )
                        continue
                result.append(
                    _StyleRule(
                        selectors=selectors,
                        declarations=declarations,
                        namespaces=namespace_scope,
                        math_image_barrier=barrier,
                    )
                )

    walk(
        rules,
        active_for_screen=applies_to_screen,
        active_for_images=math_image_safety,
    )
    return _ParsedStylesheet(
        rules=tuple(result),
        dispositions=tuple(
            (category, property_name, count)
            for (category, property_name), count in sorted(dispositions.items())
        ),
    )


def _math_image_barrier(content: Any) -> bool:
    """Matched conservative paint hazards, never rendering declarations.

    A non-neutral occurrence stays a barrier even if another might cancel it.
    This optional proof does not change the semantic cascade or its diagnostics.
    """
    for declaration in tinycss2.parse_declaration_list(
        content, skip_comments=True, skip_whitespace=True
    ):
        if declaration.type == "error":
            return True
        if declaration.type != "declaration":
            if getattr(declaration, "content", None) is not None:
                return True
            continue
        name = declaration.lower_name
        value = re.sub(
            r"\s+", " ", tinycss2.serialize(declaration.value).strip().lower()
        )
        if name in {"display", "visibility"}:
            # Value comments survive parse_declaration_list(skip_comments=True).
            # The existing semantic normalizer cannot prove these declarations;
            # do not interpret its missing hiding flag as proof of visibility.
            if (
                any(
                    token.type in {"function", "comment", "error"}
                    for token in declaration.value
                )
                or (name == "display" and value == "none")
                or (name == "visibility" and value in {"hidden", "collapse"})
            ):
                return True
            continue
        if name == "all":
            return True
        family = (
            name.removeprefix("-webkit-")
            .removeprefix("-moz-")
            .removeprefix("-ms-")
            .removeprefix("-o-")
        )
        if family == "opacity":
            if value not in {"1", "1.0", "100%", "initial", "unset", "inherit"}:
                return True
        elif family in {"overflow", "overflow-x", "overflow-y", "content-visibility"}:
            if value not in {"visible", "initial", "unset", "inherit"}:
                return True
        elif family in {
            "filter",
            "backdrop-filter",
            "clip",
            "clip-path",
            "transform",
            "translate",
            "rotate",
            "scale",
            "perspective",
        } or family.startswith(("mask", "animation", "transition")):
            if value not in {"none", "initial", "unset", "inherit"}:
                return True
    return False


def _parse_declarations(
    content: Any,
    *,
    _legacy_v8: bool = False,
    fixed_layout: bool = False,
) -> tuple[tuple[_Declaration, ...], tuple[tuple[str, str, int], ...]]:
    # Both policy modes are part of the key. Stylesheet AST token lists are
    # mutable and deliberately bypass this small per-process string cache.
    if type(content) is str and len(content) <= 2048:
        return _cached_inline_declarations(content, _legacy_v8, fixed_layout)
    return _parse_declarations_uncached(
        content, _legacy_v8=_legacy_v8, fixed_layout=fixed_layout
    )


@lru_cache(maxsize=128)
def _cached_inline_declarations(content: str, legacy: bool, fixed: bool):
    # Declarations, their normalized values, and disposition counts are immutable.
    # Callers still account for dispositions separately for every source node.
    return _parse_declarations_uncached(content, _legacy_v8=legacy, fixed_layout=fixed)


def _parse_declarations_uncached(
    content: Any,
    *,
    _legacy_v8: bool = False,
    fixed_layout: bool = False,
) -> tuple[tuple[_Declaration, ...], tuple[tuple[str, str, int], ...]]:
    parsed = tinycss2.parse_declaration_list(
        content,
        skip_comments=True,
        skip_whitespace=True,
    )
    dispositions: Counter[tuple[str, str]] = Counter()
    winners: dict[str, tuple[_Declaration, int]] = {}
    for index, declaration in enumerate(parsed):
        if declaration.type == "error":
            dispositions[("invalid", "<declaration>")] += 1
            continue
        if declaration.type != "declaration":
            continue
        property_name = declaration.lower_name
        value = re.sub(
            r"\s+", " ", tinycss2.serialize(declaration.value).strip().lower()
        )
        normalized = (
            ()
            if _legacy_v8 and property_name in (_SOURCE_LAYOUT_PROPERTIES | {"all"})
            else _normalize_supported_declarations(
                property_name,
                value,
                important=bool(declaration.important),
            )
        )
        categories = _disposition_categories(property_name, value, normalized)
        if fixed_layout and not _legacy_v8:
            proof = fixed_layout_declarations(property_name, declaration.value)
            if proof is not None:
                normalized += tuple(
                    _Declaration(name, item, bool(declaration.important))
                    for name, item in proof
                )
                if property_name == "background-image":
                    categories = (
                        frozenset({"supported"})
                        if all(
                            isinstance(item, BackgroundURL)
                            or item is None
                            or item == "initial"
                            for _name, item in proof
                        )
                        else frozenset({"unsupported_reported"})
                    )
                elif categories & {"unsupported_reported", "deferred"} and all(
                    item in {0.0, "safe", "initial"} for _name, item in proof
                ):
                    # These no-op/zero values are now explicitly consumed by
                    # the page-paint proof, rather than silently ignored.
                    categories = frozenset({"supported"})
        for category in categories:
            dispositions[(category, property_name)] += 1
        for candidate in normalized:
            previous = winners.get(candidate.property_name)
            if previous is None or (candidate.important, index) >= (
                previous[0].important,
                previous[1],
            ):
                winners[candidate.property_name] = (candidate, index)
    return (
        tuple(
            candidate
            for candidate, _index in sorted(winners.values(), key=lambda item: item[1])
        ),
        tuple(
            (category, property_name, count)
            for (category, property_name), count in sorted(dispositions.items())
        ),
    )


def _normalize_supported_declarations(
    property_name: str,
    value: str,
    *,
    important: bool,
) -> tuple[_Declaration, ...]:
    if property_name in _SOURCE_LAYOUT_PROPERTIES:
        return _source_layout_declarations(property_name, value, important=important)
    if property_name == "all" and value.strip() in _GLOBAL_VALUES - {"initial"}:
        return tuple(
            _Declaration(name, value.strip(), important)
            for name in sorted(_SOURCE_LAYOUT_PROPERTIES)
        )
    if "var(" in value or "env(" in value:
        if property_name == "all":
            return tuple(
                _Declaration(name, None, important)
                for name in sorted(_SOURCE_LAYOUT_PROPERTIES)
            )
        return ()
    if property_name == "all" and value.strip() == "initial":
        # Expand only the canonical semantic properties. This is not a full
        # layout reset or support for layer/origin rollback; keep other all
        # values explicitly unsupported and historical v8 entirely independent.
        return tuple(
            _Declaration(name, "initial", important)
            for name in sorted(_SUPPORTED_CASCADE_PROPERTIES)
        )
    if property_name == "font-style":
        token = value.strip()
        if (
            token in _GLOBAL_VALUES
            or token in {"normal", "italic"}
            or token.startswith("oblique")
        ):
            return (_Declaration("font-style", token, important),)
        return ()
    if property_name == "font-weight":
        token = value.strip()
        if token in _GLOBAL_VALUES | {"normal", "bold", "bolder", "lighter"}:
            return (_Declaration("font-weight", token, important),)
        if token.isdigit() and 1 <= int(token) <= 1000:
            return (_Declaration("font-weight", int(token), important),)
        return ()
    if property_name == "font":
        return _font_shorthand_declarations(value, important=important)
    if property_name in _TEXT_DECORATION_PROPERTIES:
        if value.strip() in _GLOBAL_VALUES:
            normalized_value: Any = value.strip()
        else:
            normalized_value = frozenset(
                token
                for token in re.findall(r"[a-z-]+", value)
                if token in {"underline", "line-through", "overline"}
            )
        return (_Declaration("text-decoration-line", normalized_value, important),)
    if property_name == "vertical-align":
        return (_Declaration("vertical-align", value.strip(), important),)
    if property_name == "display":
        return (_Declaration("display", value.strip(), important),)
    if property_name == "visibility":
        token = value.strip()
        if token in _GLOBAL_VALUES | {"visible", "hidden", "collapse"}:
            return (_Declaration("visibility", token, important),)
    return ()


def _source_layout_declarations(
    property_name: str, value: str, *, important: bool
) -> tuple[_Declaration, ...]:
    token = value.strip()
    if token in _GLOBAL_VALUES:
        return (_Declaration(property_name, token, important),)
    if any(
        token.startswith(name + "(")
        for name in ("var", "env", "calc", "min", "max", "clamp")
    ):
        return (_Declaration(property_name, None, important),)
    if property_name == "text-align":
        if token in _TEXT_ALIGN_VALUES:
            return (_Declaration(property_name, token, important),)
        return (
            (_Declaration(property_name, None, important),)
            if token == "match-parent"
            else ()
        )
    length = re.fullmatch(
        r"([+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:e[+-]?[0-9]+)?)"
        r"(r?(?:em|ex|ch|cap|ic|lh)|px|pt|pc|cm|mm|q|in|"
        r"[sld]?v(?:w|h|i|b|min|max)|cq(?:w|h|i|b|min|max)|%)?",
        token,
    )
    if length:
        number = float(length[1])
        unit = length[2]
        if number == 0 or (unit == "em" and 0 <= number <= 4):
            return (_Declaration(property_name, max(0.0, number), important),)
        if unit is not None:
            return (_Declaration(property_name, None, important),)
    if "hanging" in token.split() or "each-line" in token.split():
        return (_Declaration(property_name, None, important),)
    return ()


def _font_shorthand_declarations(
    value: str, *, important: bool
) -> tuple[_Declaration, ...]:
    token = value.strip()
    if token in _GLOBAL_VALUES:
        return (
            _Declaration("font-style", token, important),
            _Declaration("font-weight", token, important),
        )
    if token in {
        "caption",
        "icon",
        "menu",
        "message-box",
        "small-caption",
        "status-bar",
    }:
        return (
            _Declaration("font-style", "normal", important),
            _Declaration("font-weight", "normal", important),
        )
    words = re.findall(r"(?:\d+(?:\.\d+)?(?:px|pt|pc|em|rem|%))|[a-z-]+|\d+", token)
    if not words:
        return ()
    style = "normal"
    weight: str | int = "normal"
    for word in words:
        if word in {"italic"} or word.startswith("oblique"):
            style = word
        elif word in {"bold", "bolder", "lighter"}:
            weight = word
        elif word.isdigit() and 1 <= int(word) <= 1000:
            weight = int(word)
        if re.fullmatch(r"\d+(?:\.\d+)?(?:px|pt|pc|em|rem|%)", word):
            return (
                _Declaration("font-style", style, important),
                _Declaration("font-weight", weight, important),
            )
    return ()


def _disposition_categories(
    property_name: str,
    value: str,
    normalized: tuple[_Declaration, ...],
) -> frozenset[str]:
    token = value.strip()
    categories: set[str] = set()
    if property_name in _SOURCE_LAYOUT_PROPERTIES and normalized:
        categories.add(
            "supported"
            if normalized[0].value is not None
            and normalized[0].value not in {"revert", "revert-layer"}
            else "deferred"
        )
    elif property_name == "all" and normalized:
        categories.add("supported" if token == "initial" else "deferred")
    elif property_name in {"font", "font-style", "font-weight"} and normalized:
        categories.add("supported")
    elif property_name in _TEXT_DECORATION_PROPERTIES:
        decorations = {
            item
            for item in re.findall(r"[a-z-]+", token)
            if item in {"underline", "line-through", "overline"}
        }
        if token in _GLOBAL_VALUES | {"none"} or decorations & {
            "underline",
            "line-through",
        }:
            categories.add("supported")
        if "overline" in decorations:
            categories.add("deferred")
    elif property_name == "vertical-align":
        if token in _GLOBAL_VALUES | {"baseline", "normal", "sub", "super"}:
            categories.add("supported")
        else:
            categories.add("reader_owned")
    elif property_name == "display":
        if token in _GLOBAL_VALUES | {"none"}:
            categories.add("supported")
        else:
            categories.add("deferred")
    elif property_name == "visibility" and normalized:
        categories.add("supported")
    elif property_name in _DEFERRED_PROPERTIES or property_name.startswith("--"):
        categories.add("deferred")
    elif property_name in _READER_OWNED_PROPERTIES or property_name.startswith(
        _READER_OWNED_PREFIXES
    ):
        categories.add("reader_owned")
    else:
        categories.add("unsupported_reported")
    if not categories:
        categories.add("unsupported_reported")
    return frozenset(categories)


def _is_positive(declaration: _Declaration) -> bool:
    value = declaration.value
    # Zero and reset/unsupported winning layout declarations participate too.
    if declaration.property_name in _SOURCE_LAYOUT_PROPERTIES:
        return True
    if declaration.property_name == "background-image":
        return isinstance(value, BoundBackground)
    if declaration.property_name == "font-style":
        return isinstance(value, str) and (
            value == "italic" or value.startswith("oblique")
        )
    if declaration.property_name == "font-weight":
        return value in {"bold", "bolder"} or (isinstance(value, int) and value >= 600)
    if declaration.property_name == "text-decoration-line":
        return isinstance(value, frozenset) and bool(
            value & {"underline", "line-through"}
        )
    if declaration.property_name == "vertical-align":
        return value in {"super", "sub"}
    if declaration.property_name == "display":
        return value == "none"
    if declaration.property_name == "visibility":
        return value in {"hidden", "collapse"}
    return False


def _add_potential_tag(
    potential_tags: dict[int, Tag],
    tag: Tag,
    declarations: tuple[_Declaration, ...],
) -> None:
    potential_tags[node_identity(tag)] = tag
    for ancestor in tag.parents:
        if not isinstance(ancestor, Tag):
            continue
        potential_tags[node_identity(ancestor)] = ancestor
        if len(potential_tags) >= _MAX_MATCHED_TAGS:
            return
    if any(
        declaration.property_name
        in (
            _INHERITED_PROPERTIES
            | _PROPAGATED_PROPERTIES
            | {"display", "background-image"}
        )
        for declaration in declarations
        if _is_positive(declaration)
    ):
        for descendant in iter_tags(tag):
            potential_tags[node_identity(descendant)] = descendant
            if len(potential_tags) >= _MAX_MATCHED_TAGS:
                return


def _apply_cascade(
    cascaded: dict[int, dict[str, _CascadeValue]],
    tag: Tag,
    declaration: _Declaration,
    priority: tuple[int, int, int, int, int, int],
) -> None:
    tag_values = cascaded.setdefault(node_identity(tag), {})
    previous = tag_values.get(declaration.property_name)
    if previous is None or priority >= previous.priority:
        tag_values[declaration.property_name] = _CascadeValue(
            value=declaration.value,
            priority=priority,
        )


def _computed_layout_value(
    value: _CascadeValue | None, parent: Any, initial: Any
) -> Any:
    if value is None or value.value in {"inherit", "unset"}:
        return parent
    if value.value == "initial":
        return initial
    if value.value in {"revert", "revert-layer"}:
        return None
    return value.value


def _computed_font_style(value: _CascadeValue | None, parent: str) -> str:
    if value is None:
        return parent
    raw = str(value.value)
    if raw in {"inherit", "unset"}:
        return parent
    if raw in {"initial", "revert", "revert-layer", "normal"}:
        return "normal"
    return "oblique" if raw.startswith("oblique") else raw


def _computed_font_weight(value: _CascadeValue | None, parent: int) -> int:
    if value is None:
        return parent
    raw = value.value
    if raw in {"inherit", "unset"}:
        return parent
    if raw in {"initial", "revert", "revert-layer", "normal"}:
        return 400
    if raw == "bold":
        return 700
    if raw == "bolder":
        if parent < 400:
            return 400
        if parent < 600:
            return 700
        return 900
    if raw == "lighter":
        if parent < 600:
            return 100
        if parent < 800:
            return 400
        return 700
    return int(raw) if isinstance(raw, int) else 400


def _computed_visibility(value: _CascadeValue | None, parent: str) -> str:
    if value is None:
        return parent
    raw = str(value.value)
    if raw in {"inherit", "unset"}:
        return parent
    if raw in {"initial", "revert", "revert-layer", "visible"}:
        return "visible"
    return "hidden" if raw in {"hidden", "collapse"} else "visible"


def _computed_decorations(
    value: _CascadeValue | None, parent: frozenset[str]
) -> frozenset[str]:
    if value is None:
        return frozenset()
    raw = value.value
    if raw == "inherit":
        return parent
    if isinstance(raw, str) and raw in _GLOBAL_VALUES:
        return frozenset()
    return raw if isinstance(raw, frozenset) else frozenset()


def _computed_vertical_align(value: _CascadeValue | None) -> str:
    if value is None:
        return "baseline"
    raw = str(value.value)
    return raw if raw in {"super", "sub"} else "baseline"


def _computed_display_none(value: _CascadeValue | None) -> bool:
    return value is not None and value.value == "none"


def _selector_groups(prelude: Iterable[Any]) -> tuple[str, ...]:
    groups: list[str] = []
    current: list[Any] = []
    for token in prelude:
        if token.type == "literal" and token.value == ",":
            groups.append(tinycss2.serialize(current).strip())
            current = []
        else:
            current.append(token)
    groups.append(tinycss2.serialize(current).strip())
    return tuple(groups)


def _namespace_safe_selector_groups(
    prelude: Iterable[Any], namespaces: _NamespaceBindings
) -> tuple[str, ...] | None:
    """Validate namespace prefixes before splitting a non-forgiving rule list.

    SoupSieve treats an undeclared prefix as a nonmatch, not a syntax error.
    Only :is()/:where() have forgiving lists: remove their invalid arms from
    BOTH matching and specificity, leaving all other lists all-or-nothing.
    """
    bindings = dict(namespaces)

    def rewrite(tokens: Iterable[Any]) -> list[Any] | None:
        values = list(tokens)
        result = []
        for index, token in enumerate(values):
            if (
                token.type == "ident"
                and index + 1 < len(values)
                and values[index + 1].type == "literal"
                and values[index + 1].value == "|"
                and token.value not in bindings
            ):
                return None
            if token.type == "function":
                replacement = copy(token)
                if token.lower_name in {"is", "where"}:
                    groups: list[list[Any]] = [[]]
                    for argument in token.arguments:
                        if argument.type == "literal" and argument.value == ",":
                            groups.append([])
                        else:
                            groups[-1].append(argument)
                    arguments = []
                    for group in groups:
                        valid = rewrite(group)
                        if valid is None:
                            continue
                        if arguments:
                            arguments.append(tinycss2.ast.LiteralToken(0, 0, ","))
                        arguments.extend(valid)
                else:
                    arguments = rewrite(token.arguments)
                    if arguments is None:
                        return None
                replacement.arguments = arguments
                result.append(replacement)
            elif token.type in {"() block", "[] block", "{} block"}:
                content = rewrite(token.content)
                if content is None:
                    return None
                replacement = copy(token)
                replacement.content = content
                result.append(replacement)
            else:
                result.append(token)
        return result

    rewritten = rewrite(prelude)
    return _selector_groups(rewritten) if rewritten is not None else None


@lru_cache(maxsize=4096)
def _compile_selector(
    selector: str,
    *,
    namespaces: _NamespaceBindings = (),
    _legacy_v8: bool = False,
) -> tuple[Any, tuple[int, int, int]] | None:
    namespace_map = dict(namespaces) if not _legacy_v8 else None
    try:
        try:
            compiled = soupsieve.compile(selector, namespaces=namespace_map)
        except soupsieve.SelectorSyntaxError:
            if _legacy_v8:
                raise
            # The pinned matcher rejects valid repeated whitespace before
            # explicit combinators. Normalize CSS whitespace tokens only;
            # strings, escaped identifiers and attribute values stay intact.
            tokens = tinycss2.parse_component_value_list(selector)

            def normalize_whitespace(values):
                for token in values:
                    if token.type == "whitespace":
                        token.value = " "
                    elif token.type == "function":
                        normalize_whitespace(token.arguments)
                    elif token.type in {"() block", "[] block", "{} block"}:
                        normalize_whitespace(token.content)

            normalize_whitespace(tokens)
            compiled = soupsieve.compile(
                tinycss2.serialize(tokens), namespaces=namespace_map
            )
        return compiled, _selector_specificity(compiled, _legacy_v8=_legacy_v8)
    except _SELECTOR_ERRORS:
        return None


def _selector_subject_is_present(
    compiled: Any,
    tag_names: set[str],
    class_names: set[str],
    ids: set[str],
) -> bool:
    """Reject only impossible subjects, without replacing SoupSieve matching.

    These direct compound-selector constraints are conjunctive. Nested
    alternatives, negations, relations and attributes are deliberately ignored:
    presence is only a conservative prefilter, never proof of a match. Folding
    case and retaining both full/local names can only admit extra candidates.
    """
    selectors = tuple(compiled.selectors.selectors)
    if not selectors:
        return True
    for selector in selectors:
        tag = getattr(selector, "tag", None)
        name = getattr(tag, "name", None)
        if name not in {None, "*"} and name.casefold() not in tag_names:
            continue
        if any(value.casefold() not in class_names for value in selector.classes):
            continue
        if any(value.casefold() not in ids for value in selector.ids):
            continue
        return True
    return False


def _selector_specificity(
    compiled: Any, *, _legacy_v8: bool = False
) -> tuple[int, int, int]:
    selectors = tuple(compiled.selectors.selectors)
    if len(selectors) != 1:
        return (0, 0, 0)
    return _specificity_for_selector(selectors[0], _legacy_v8=_legacy_v8)


def _specificity_for_selector(
    selector: Any, *, _legacy_v8: bool = False
) -> tuple[int, int, int]:
    ids = len(selector.ids)
    classes = (
        len(selector.classes)
        + len(selector.attributes)
        + len(selector.nth)
        + len(selector.lang)
        + len(selector.contains)
        + int(bool(selector.flags))
    )
    tag = getattr(selector, "tag", None)
    types = int(bool(tag and getattr(tag, "name", None) not in {None, "*"}))

    for related in selector.relation.selectors:
        related_specificity = _specificity_for_selector(related, _legacy_v8=_legacy_v8)
        ids += related_specificity[0]
        classes += related_specificity[1]
        types += related_specificity[2]

    for nested_list in selector.selectors:
        if not _legacy_v8 and nested_list.is_html:
            # SoupSieve lowers simple HTML pseudo-classes such as :link into
            # synthetic tag/attribute selectors. They still contribute ONE
            # source pseudo-class, not the specificity of their matching AST.
            # Migration-only v8 replay must retain the historical ranking.
            classes += 1
            continue
        nested = [
            _specificity_for_selector(item, _legacy_v8=_legacy_v8)
            for item in nested_list.selectors
        ]
        if nested:
            nested_specificity = max(nested)
            ids += nested_specificity[0]
            classes += nested_specificity[1]
            types += nested_specificity[2]

    for nth in selector.nth:
        nested = [
            _specificity_for_selector(item, _legacy_v8=_legacy_v8)
            for item in nth.selectors.selectors
        ]
        if nested:
            nested_specificity = max(nested)
            ids += nested_specificity[0]
            classes += nested_specificity[1]
            types += nested_specificity[2]

    return ids, classes, types


def _screen_media_applies(value: str) -> bool:
    media = value.strip().lower()
    if not media:
        return True
    return any(
        _screen_media_query_applies(query)
        for query in _split_media_queries(media)
        if query
    )


def _split_media_queries(media: str) -> tuple[str, ...]:
    queries: list[str] = []
    start = 0
    depth = 0
    for index, character in enumerate(media):
        if character == "(":
            depth += 1
        elif character == ")":
            depth = max(0, depth - 1)
        elif character == "," and depth == 0:
            queries.append(media[start:index].strip())
            start = index + 1
    queries.append(media[start:].strip())
    return tuple(queries)


def _screen_media_query_applies(query: str) -> bool:
    query = query.strip()
    negated = query.startswith("not ")
    query = re.sub(r"^(?:not|only)\s+", "", query, count=1).strip()
    media_type_match = re.match(r"^([a-z][a-z0-9-]*)", query)
    media_type = media_type_match.group(1) if media_type_match else "all"
    type_applies = media_type in {"all", "screen"}
    if media_type not in {"all", "screen", "print", "speech"}:
        type_applies = False

    features = re.findall(r"\(([^()]*)\)", query)
    applies = type_applies and all(
        _screen_media_feature_applies(feature.strip()) for feature in features
    )
    return not applies if negated else applies


def _screen_media_feature_applies(feature: str) -> bool:
    if not feature:
        return False
    if ":" not in feature:
        return feature in {"color", "height", "resolution", "width"}
    name, raw_value = (part.strip() for part in feature.split(":", 1))
    webkit_ratio = re.fullmatch(
        r"-webkit-(?:(min|max)-)?device-pixel-ratio",
        name,
    )
    minimum = name.startswith("min-") or bool(
        webkit_ratio and webkit_ratio.group(1) == "min"
    )
    maximum = name.startswith("max-") or bool(
        webkit_ratio and webkit_ratio.group(1) == "max"
    )
    base_name = (
        "-webkit-device-pixel-ratio"
        if webkit_ratio
        else re.sub(r"^(?:min|max)-", "", name)
    )

    dimensions = {
        "width": _CANONICAL_VIEWPORT_WIDTH_PX,
        "device-width": _CANONICAL_VIEWPORT_WIDTH_PX,
        "height": _CANONICAL_VIEWPORT_HEIGHT_PX,
        "device-height": _CANONICAL_VIEWPORT_HEIGHT_PX,
    }
    if base_name in dimensions:
        expected = _css_length_to_px(raw_value)
        if expected is None:
            return False
        actual = dimensions[base_name]
        if minimum:
            return actual >= expected
        if maximum:
            return actual <= expected
        return abs(actual - expected) < 0.01

    if base_name in {"resolution", "-webkit-device-pixel-ratio"}:
        expected = _css_resolution_to_dpi(raw_value, ratio=base_name.endswith("ratio"))
        if expected is None:
            return False
        if minimum:
            return _CANONICAL_RESOLUTION_DPI >= expected
        if maximum:
            return _CANONICAL_RESOLUTION_DPI <= expected
        return abs(_CANONICAL_RESOLUTION_DPI - expected) < 0.01

    if name == "orientation":
        actual = (
            "landscape"
            if _CANONICAL_VIEWPORT_WIDTH_PX >= _CANONICAL_VIEWPORT_HEIGHT_PX
            else "portrait"
        )
        return raw_value == actual
    if base_name == "aspect-ratio":
        expected = _css_ratio(raw_value)
        if expected is None:
            return False
        actual = _CANONICAL_VIEWPORT_WIDTH_PX / _CANONICAL_VIEWPORT_HEIGHT_PX
        if minimum:
            return actual >= expected
        if maximum:
            return actual <= expected
        return abs(actual - expected) < 0.001
    if name == "prefers-color-scheme":
        return raw_value == "light"
    if name == "prefers-reduced-motion":
        return raw_value == "reduce"
    if name in {"hover", "any-hover"}:
        return raw_value == "hover"
    if name in {"pointer", "any-pointer"}:
        return raw_value == "fine"
    return False


def _css_length_to_px(value: str) -> float | None:
    match = re.fullmatch(r"(-?\d+(?:\.\d+)?)(px|em|rem|pt|pc|in|cm|mm)?", value)
    if match is None:
        return None
    amount = float(match.group(1))
    unit = match.group(2) or ("px" if amount == 0 else "")
    factors = {
        "px": 1.0,
        "em": _ROOT_FONT_SIZE_PX,
        "rem": _ROOT_FONT_SIZE_PX,
        "pt": 96.0 / 72.0,
        "pc": 16.0,
        "in": 96.0,
        "cm": 96.0 / 2.54,
        "mm": 96.0 / 25.4,
    }
    factor = factors.get(unit)
    return amount * factor if factor is not None else None


def _css_resolution_to_dpi(value: str, *, ratio: bool) -> float | None:
    if ratio:
        try:
            return float(value) * 96.0
        except ValueError:
            return None
    match = re.fullmatch(r"(\d+(?:\.\d+)?)(dpi|dppx|dpcm)", value)
    if match is None:
        return None
    amount = float(match.group(1))
    return (
        amount
        if match.group(2) == "dpi"
        else amount * 96.0
        if match.group(2) == "dppx"
        else amount * 2.54
    )


def _css_ratio(value: str) -> float | None:
    match = re.fullmatch(r"(\d+(?:\.\d+)?)\s*/\s*(\d+(?:\.\d+)?)", value)
    if match is None or float(match.group(2)) == 0:
        return None
    return float(match.group(1)) / float(match.group(2))
