from __future__ import annotations

import posixpath
import re
from collections import Counter
from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass
from functools import lru_cache
from types import MappingProxyType
from typing import Any

import soupsieve
from app.services.content_providers.epub.disk_dom import iter_tags, node_identity
import tinycss2
from bs4 import BeautifulSoup, Tag

from app.services.content_providers.epub.asset_service import resolve_document_href
from app.services.content_providers.epub.rich_content import CssPropertyDisposition


StylesheetLoader = Callable[[str], bytes | None]

_MAX_STYLESHEET_BYTES = 2 * 1024 * 1024
_MAX_SELECTOR_LENGTH = 2048
_MAX_QUALIFIED_RULES = 10_000
_MAX_MATCHED_TAGS = 250_000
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
_INHERITED_PROPERTIES = frozenset({"font-style", "font-weight", "visibility"})
_PROPAGATED_PROPERTIES = frozenset({"text-decoration-line"})
_SUPPORTED_CASCADE_PROPERTIES = frozenset(
    {
        "font-style",
        "font-weight",
        "text-decoration-line",
        "vertical-align",
        "display",
        "visibility",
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
class CssSemanticResult:
    """Computed green CSS semantics and bounded diagnostics for one DOM."""

    semantic_kinds_by_tag: Mapping[int, frozenset[str]]
    display_none_tag_ids: frozenset[int]
    visibility_hidden_tag_ids: frozenset[int]
    protected_tag_ids: frozenset[int]
    property_dispositions: tuple[CssPropertyDisposition, ...]

    def __post_init__(self) -> None:
        object.__setattr__(
            self,
            "semantic_kinds_by_tag",
            MappingProxyType(dict(self.semantic_kinds_by_tag)),
        )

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


@dataclass(frozen=True)
class _CascadeValue:
    value: Any
    priority: tuple[int, int, int, int, int, int]


@dataclass(frozen=True)
class _Declaration:
    property_name: str
    value: Any
    important: bool


@dataclass(frozen=True)
class _StyleRule:
    selectors: tuple[str, ...]
    declarations: tuple[_Declaration, ...]


@dataclass(frozen=True)
class _ParsedStylesheet:
    rules: tuple[_StyleRule, ...]
    dispositions: tuple[tuple[str, str, int], ...]


@dataclass(frozen=True)
class _MatchedSelector:
    selector: str
    declarations: tuple[_Declaration, ...]
    order: int


def resolve_css_semantics(
    soup: BeautifulSoup,
    *,
    document_path: str,
    stylesheet_loader: StylesheetLoader | None = None,
) -> CssSemanticResult:
    """Resolve the bounded cross-platform author-CSS contract for one document."""

    dispositions: Counter[tuple[str, str]] = Counter()
    stylesheets = _document_stylesheets(
        soup,
        document_path=document_path,
        stylesheet_loader=stylesheet_loader,
        dispositions=dispositions,
    )
    parsed_stylesheets = [
        _parse_stylesheet_bytes(source.content, source.applies_to_screen)
        if isinstance(source.content, bytes)
        else _parse_stylesheet_text(source.content, source.applies_to_screen)
        for source in stylesheets
    ]
    for parsed in parsed_stylesheets:
        for category, property_name, count in parsed.dispositions:
            dispositions[(category, property_name)] += count

    selectors: list[_MatchedSelector] = []
    source_order = 0
    for parsed in parsed_stylesheets:
        for rule in parsed.rules:
            for selector in rule.selectors:
                if not selector or len(selector) > _MAX_SELECTOR_LENGTH:
                    continue
                source_order += 1
                selectors.append(
                    _MatchedSelector(
                        selector=selector,
                        declarations=rule.declarations,
                        order=source_order,
                    )
                )

    invalid_selector_indexes: set[int] = set()
    for index, item in enumerate(selectors):
        if _compile_selector(item.selector) is not None:
            continue
        invalid_selector_indexes.add(index)
        for property_name in {
            declaration.property_name for declaration in item.declarations
        }:
            dispositions[("invalid", property_name)] += 1

    inline_declarations: list[tuple[Tag, tuple[_Declaration, ...]]] = []
    for tag in iter_tags(soup):
        style = str(tag.get("style") or "")
        if not style:
            continue
        declarations, declaration_dispositions = _parse_declarations(style)
        for category, property_name, count in declaration_dispositions:
            dispositions[(category, property_name)] += count
        if declarations:
            inline_declarations.append((tag, declarations))

    if not selectors and not inline_declarations:
        return _result_with_dispositions(dispositions=dispositions)

    potential_tags: dict[int, Tag] = {}
    positive_matches: dict[int, tuple[Any, tuple[int, int, int], tuple[Tag, ...]]] = {}
    for index, item in enumerate(selectors):
        if index in invalid_selector_indexes or not any(
            _is_positive(declaration) for declaration in item.declarations
        ):
            continue
        compiled_data = _compile_selector(item.selector)
        if compiled_data is None:
            continue
        compiled, specificity = compiled_data
        try:
            matches = tuple(
                tag
                for tag in compiled.select(soup, limit=_MAX_MATCHED_TAGS)
                if isinstance(tag, Tag)
            )
        except _SELECTOR_ERRORS:
            for property_name in {
                declaration.property_name for declaration in item.declarations
            }:
                dispositions[("invalid", property_name)] += 1
            continue
        positive_matches[index] = (compiled, specificity, matches)
        if not matches:
            for property_name in {
                declaration.property_name for declaration in item.declarations
            }:
                dispositions[("unmatched", property_name)] += 1
        for tag in matches:
            _add_potential_tag(potential_tags, tag, item.declarations)
            if len(potential_tags) >= _MAX_MATCHED_TAGS:
                break

    for tag, declarations in inline_declarations:
        if any(_is_positive(declaration) for declaration in declarations):
            _add_potential_tag(potential_tags, tag, declarations)
        if len(potential_tags) >= _MAX_MATCHED_TAGS:
            break

    if not potential_tags:
        return _result_with_dispositions(dispositions=dispositions)

    cascaded: dict[int, dict[str, _CascadeValue]] = {}
    matched_supported_tags: dict[str, set[int]] = {}
    for index, item in enumerate(selectors):
        if index in invalid_selector_indexes:
            continue
        cached = positive_matches.get(index)
        if cached is not None:
            _compiled, specificity, matches = cached
        else:
            compiled_data = _compile_selector(item.selector)
            if compiled_data is None:
                continue
            compiled, specificity = compiled_data
            try:
                matches = tuple(
                    tag for tag in potential_tags.values() if compiled.match(tag)
                )
            except _SELECTOR_ERRORS:
                continue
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
    ) -> None:
        specified = cascaded.get(node_identity(tag), {})
        font_style = _computed_font_style(
            specified.get("font-style"), parent_font_style
        )
        font_weight = _computed_font_weight(
            specified.get("font-weight"), parent_font_weight
        )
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
        own_display_none = _computed_display_none(specified.get("display"))
        display_none = parent_display_none or own_display_none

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
                )

    walk(root)
    return _result_with_dispositions(
        semantics=semantic_kinds_by_tag,
        display_none=display_none_tag_ids,
        visibility_hidden=visibility_hidden_tag_ids,
        protected=protected_tag_ids,
        dispositions=dispositions,
        matched_supported_tags=matched_supported_tags,
    )


def _result_with_dispositions(
    *,
    semantics: Mapping[int, frozenset[str]] | None = None,
    display_none: Iterable[int] = (),
    visibility_hidden: Iterable[int] = (),
    protected: Iterable[int] = (),
    dispositions: Counter[tuple[str, str]] | None = None,
    matched_supported_tags: Mapping[str, set[int]] | None = None,
) -> CssSemanticResult:
    disposition_rows = []
    for (category, property_name), count in sorted((dispositions or {}).items()):
        disposition_rows.append(
            CssPropertyDisposition(
                category=category,
                property_name=property_name,
                declaration_count=count,
                matched_element_count=len(
                    set().union(
                        *(
                            (matched_supported_tags or {}).get(alias, set())
                            for alias in _matched_property_aliases(property_name)
                        )
                    )
                ),
            )
        )
    return CssSemanticResult(
        semantic_kinds_by_tag=semantics or {},
        display_none_tag_ids=frozenset(display_none),
        visibility_hidden_tag_ids=frozenset(visibility_hidden),
        protected_tag_ids=frozenset(protected),
        property_dispositions=tuple(disposition_rows),
    )


def _matched_property_aliases(property_name: str) -> tuple[str, ...]:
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
            continue
        applies_to_screen = _screen_media_applies(str(stylesheet.get("media") or ""))
        if name == "style":
            content = stylesheet.get_text()
            if len(content.encode("utf-8")) <= _MAX_STYLESHEET_BYTES:
                result.append(
                    _StylesheetInput(
                        content=content,
                        applies_to_screen=applies_to_screen,
                    )
                )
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
            continue
        try:
            resource_path = resolve_document_href(
                posixpath.dirname(document_path), href
            )
            content = stylesheet_loader(resource_path)
        except (FileNotFoundError, KeyError, OSError, ValueError):
            continue
        if content and len(content) <= _MAX_STYLESHEET_BYTES:
            result.append(
                _StylesheetInput(
                    content=content,
                    applies_to_screen=applies_to_screen,
                )
            )
    return result


@lru_cache(maxsize=32)
def _parse_stylesheet_bytes(
    content: bytes,
    applies_to_screen: bool,
) -> _ParsedStylesheet:
    rules, _encoding = tinycss2.parse_stylesheet_bytes(
        content,
        skip_comments=True,
        skip_whitespace=True,
    )
    return _extract_stylesheet(rules, applies_to_screen=applies_to_screen)


@lru_cache(maxsize=32)
def _parse_stylesheet_text(
    content: str,
    applies_to_screen: bool,
) -> _ParsedStylesheet:
    return _extract_stylesheet(
        tinycss2.parse_stylesheet(
            content,
            skip_comments=True,
            skip_whitespace=True,
        ),
        applies_to_screen=applies_to_screen,
    )


def _extract_stylesheet(
    rules: Iterable[Any],
    *,
    applies_to_screen: bool,
) -> _ParsedStylesheet:
    result: list[_StyleRule] = []
    dispositions: Counter[tuple[str, str]] = Counter()
    qualified_rule_count = 0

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
                    nested.content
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
    ) -> None:
        nonlocal qualified_rule_count
        for rule in nested_rules:
            if qualified_rule_count >= _MAX_QUALIFIED_RULES:
                return
            if rule.type == "error":
                dispositions[("invalid", "<rule>")] += 1
                continue
            if rule.type == "at-rule":
                keyword = str(rule.lower_at_keyword or "")
                if keyword == "media" and rule.content is not None:
                    nested_applies = active_for_screen and _screen_media_applies(
                        tinycss2.serialize(rule.prelude)
                    )
                    walk(
                        tinycss2.parse_rule_list(
                            rule.content,
                            skip_comments=True,
                            skip_whitespace=True,
                        ),
                        active_for_screen=nested_applies,
                    )
                elif keyword in {"supports", "layer", "import"}:
                    dispositions[("deferred", f"@{keyword}")] += 1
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
                continue
            if rule.type != "qualified-rule":
                continue
            qualified_rule_count += 1
            declarations, declaration_dispositions = _parse_declarations(rule.content)
            if not active_for_screen:
                record_with_category(
                    declaration_dispositions,
                    category="non_screen",
                )
                continue
            for category, property_name, count in declaration_dispositions:
                dispositions[(category, property_name)] += count
            if declarations:
                result.append(
                    _StyleRule(
                        selectors=_selector_groups(rule.prelude),
                        declarations=declarations,
                    )
                )

    walk(rules, active_for_screen=applies_to_screen)
    return _ParsedStylesheet(
        rules=tuple(result),
        dispositions=tuple(
            (category, property_name, count)
            for (category, property_name), count in sorted(dispositions.items())
        ),
    )


def _parse_declarations(
    content: Any,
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
        normalized = _normalize_supported_declarations(
            property_name,
            value,
            important=bool(declaration.important),
        )
        categories = _disposition_categories(property_name, value, normalized)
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
    if "var(" in value or "env(" in value:
        return ()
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
    if property_name in {"font", "font-style", "font-weight"} and normalized:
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
        in (_INHERITED_PROPERTIES | _PROPAGATED_PROPERTIES | {"display"})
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


@lru_cache(maxsize=4096)
def _compile_selector(
    selector: str,
) -> tuple[Any, tuple[int, int, int]] | None:
    try:
        compiled = soupsieve.compile(selector)
        return compiled, _selector_specificity(compiled)
    except _SELECTOR_ERRORS:
        return None


def _selector_specificity(compiled: Any) -> tuple[int, int, int]:
    selectors = tuple(compiled.selectors.selectors)
    if len(selectors) != 1:
        return (0, 0, 0)
    return _specificity_for_selector(selectors[0])


def _specificity_for_selector(selector: Any) -> tuple[int, int, int]:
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
        related_specificity = _specificity_for_selector(related)
        ids += related_specificity[0]
        classes += related_specificity[1]
        types += related_specificity[2]

    for nested_list in selector.selectors:
        nested = [_specificity_for_selector(item) for item in nested_list.selectors]
        if nested:
            nested_specificity = max(nested)
            ids += nested_specificity[0]
            classes += nested_specificity[1]
            types += nested_specificity[2]

    for nth in selector.nth:
        nested = [_specificity_for_selector(item) for item in nth.selectors.selectors]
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
