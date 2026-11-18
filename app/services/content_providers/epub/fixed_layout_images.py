"""Conservative image evidence for explicitly pre-paginated EPUB documents.

This is not a CSS renderer. The caller must use the ordinary CSS cascade and
visibility rules, then retain only a manifest-backed, uncropped page image.
"""

from __future__ import annotations

import math
import posixpath
import re
from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass
from enum import Enum
from typing import Any
from urllib.parse import urlsplit

import tinycss2

from app.services.content_providers.epub.asset_service import resolve_document_href


class _Unavailable(Enum):
    PAINT = "unqualified_paint"


UNQUALIFIED_PAINT = _Unavailable.PAINT


@dataclass(frozen=True)
class BackgroundURL:
    href: str


@dataclass(frozen=True)
class BoundBackground:
    archive_path: str
    resource: str


@dataclass(frozen=True)
class FixedLayoutImage:
    archive_path: str
    resource: str
    width: int
    height: int


class FixedLayoutImages:
    """Per-book, unique-image allowlist; cache geometry, never image bodies."""

    def __init__(
        self,
        resources: Iterable[str],
        read_dimensions: Callable[[str], tuple[int, int] | None],
    ) -> None:
        self.resources = frozenset(resources)
        self._read_dimensions = read_dimensions
        self._geometry: dict[str, tuple[int, int] | None] = {}

    def bind(self, value: Any, *, stylesheet_path: str) -> Any:
        if not isinstance(value, BackgroundURL):
            return value
        try:
            parsed = urlsplit(value.href)
            # Raster fragments can crop an image; queries must not manufacture
            # aliases for immutable archive resources either.
            if parsed.scheme or parsed.netloc or parsed.query or parsed.fragment:
                return UNQUALIFIED_PAINT
            archive_path = resolve_document_href(
                posixpath.dirname(stylesheet_path), value.href
            )
        except ValueError:
            return UNQUALIFIED_PAINT
        if archive_path not in self.resources:
            return UNQUALIFIED_PAINT
        # Keep the archive-qualified identity. An OPF-relative spelling can
        # collide with a different root-relative manifest image at delivery.
        return BoundBackground(archive_path, archive_path)

    def measure(self, value: Any) -> Any:
        if not isinstance(value, BoundBackground):
            return value
        archive_path = value.archive_path
        if archive_path not in self._geometry:
            self._geometry[archive_path] = self._read_dimensions(archive_path)
        dimensions = self._geometry[archive_path]
        if dimensions is None:
            return UNQUALIFIED_PAINT
        width, height = dimensions
        if not (0 < width <= 65535 and 0 < height <= 65535):
            return UNQUALIFIED_PAINT
        return FixedLayoutImage(archive_path, value.resource, width, height)


_BACKGROUND = frozenset(
    {
        "background-image",
        "background-repeat",
        "background-size",
        "background-position",
        "background-color",
    }
)
_BORDER_SIDES = ("top", "right", "bottom", "left")
_RADIUS_CORNERS = ("top-left", "top-right", "bottom-right", "bottom-left")
_ZERO_MARGIN = frozenset({"margin-top", "margin-right", "margin-bottom", "margin-left"})
_ZERO_BOX = frozenset(
    {
        "padding-top",
        "padding-right",
        "padding-bottom",
        "padding-left",
        "border-top-width",
        "border-right-width",
        "border-bottom-width",
        "border-left-width",
    }
)
_SAFE_PAINT = {
    "opacity": frozenset({"1", "1.0", "100%"}),
    "transform": frozenset({"none"}),
    "translate": frozenset({"none"}),
    "rotate": frozenset({"none"}),
    "scale": frozenset({"none"}),
    "perspective": frozenset({"none"}),
    "filter": frozenset({"none"}),
    "clip": frozenset({"auto"}),
    "clip-path": frozenset({"none"}),
    "mask": frozenset({"none"}),
    "mask-image": frozenset({"none"}),
    "mix-blend-mode": frozenset({"normal"}),
    "background-blend-mode": frozenset({"normal"}),
    "overflow": frozenset({"visible"}),
    "overflow-x": frozenset({"visible"}),
    "overflow-y": frozenset({"visible"}),
    "contain": frozenset({"none"}),
    "content-visibility": frozenset({"visible"}),
    "zoom": frozenset({"1", "normal"}),
    "animation": frozenset({"none"}),
    "animation-name": frozenset({"none"}),
    "transition": frozenset({"none"}),
    "background-attachment": frozenset({"scroll"}),
    "background-origin": frozenset({"padding-box", "border-box", "content-box"}),
    "background-clip": frozenset({"padding-box", "border-box", "content-box"}),
    "z-index": frozenset({"auto", "0"}),
    "border-image": frozenset({"none"}),
    "box-shadow": frozenset({"none"}),
    "content": frozenset({"none", "normal"}),
    "__page-display": frozenset(
        {
            "block",
            "inline",
            "inline-block",
            "flex",
            "grid",
            "flow-root",
            "contents",
            "none",
        }
    ),
    "__page-visibility": frozenset({"visible", "hidden", "collapse", "inherit"}),
    "__page-logical-geometry": frozenset(),
    **{f"__page-radius-{corner}": frozenset() for corner in _RADIUS_CORNERS},
    **{f"__page-border-{side}-style": frozenset() for side in _BORDER_SIDES},
}
_SAFE_BOX = {
    "max-width": frozenset({"none"}),
    "max-height": frozenset({"none"}),
    "min-width": frozenset({"0", "0px", "auto"}),
    "min-height": frozenset({"0", "0px", "auto"}),
    "box-sizing": frozenset({"content-box", "border-box"}),
    "aspect-ratio": frozenset({"auto"}),
}
FIXED_LAYOUT_PROPERTIES = (
    _BACKGROUND
    | _ZERO_BOX
    | _ZERO_MARGIN
    | frozenset(_SAFE_PAINT)
    | frozenset(_SAFE_BOX)
    | {
        "width",
        "height",
        "position",
        "left",
        "top",
        "right",
        "bottom",
        "background-color",
    }
)


def _pixel_length(value: str) -> float | None:
    if not re.fullmatch(r"\+?(?:\d+(?:\.\d*)?|\.\d+)px", value):
        return None
    number = float(value[:-2])
    return number if math.isfinite(number) and 0 < number <= 65535 else None


def fixed_layout_declarations(
    name: str, tokens: Sequence[Any]
) -> tuple[tuple[str, Any], ...] | None:
    """Return proof values, including blockers for unsupported winning values.

    None delegates an unrelated property to the ordinary semantic parser. A
    blocker is intentionally retained in the cascade: dropping it could expose
    an earlier URL that the author cancelled or replaced.
    """
    if name.startswith("__page-"):
        return None
    corner = re.fullmatch(
        r"border-(top-left|top-right|bottom-right|bottom-left)-radius", name
    )
    if name == "border-radius" or corner:
        zero = tinycss2.serialize(tokens).strip().lower() in {"0", "0px", "0%"}
        targets = _RADIUS_CORNERS if name == "border-radius" else (corner[1],)
        return tuple(
            (f"__page-radius-{target}", "safe" if zero else UNQUALIFIED_PAINT)
            for target in targets
        )
    if name.startswith("border-") and name.endswith("radius"):
        return (("__page-logical-geometry", UNQUALIFIED_PAINT),)
    side_style = re.fullmatch(r"border-(top|right|bottom|left)-style", name)
    if name == "border-style" or side_style:
        value = tinycss2.serialize(tokens).strip().lower()
        item = (
            "safe"
            if value in {"none", "hidden", "initial", "unset"}
            else UNQUALIFIED_PAINT
        )
        targets = _BORDER_SIDES if name == "border-style" else (side_style[1],)
        return tuple((f"__page-border-{target}-style", item) for target in targets)
    if name.startswith(
        (
            "inline-size",
            "block-size",
            "min-inline-size",
            "max-inline-size",
            "min-block-size",
            "max-block-size",
            "inset",
            "padding-inline",
            "padding-block",
            "margin-inline",
            "margin-block",
        )
    ):
        return (("__page-logical-geometry", UNQUALIFIED_PAINT),)
    if name in {"display", "visibility"}:
        name = f"__page-{name}"
    if name in {"background-position-x", "background-position-y"}:
        return (("background-position", UNQUALIFIED_PAINT),)
    if name.startswith(("-webkit-mask", "mask-border", "border-image-")):
        return (("mask" if "mask" in name else "border-image", UNQUALIFIED_PAINT),)
    border_side = re.fullmatch(r"border-(top|right|bottom|left)", name)
    if border_side:
        return ((f"border-{border_side[1]}-width", UNQUALIFIED_PAINT),)
    if name not in FIXED_LAYOUT_PROPERTIES | {
        "all",
        "background",
        "padding",
        "border",
        "border-width",
        "margin",
    }:
        return None
    raw = tinycss2.serialize(tokens).strip()
    value = re.sub(r"\s+", " ", raw).lower()
    if name == "all":
        item = "initial" if value in {"initial", "unset"} else UNQUALIFIED_PAINT
        return tuple((key, item) for key in sorted(FIXED_LAYOUT_PROPERTIES))
    if name == "background":
        item = "initial" if value in {"none", "initial", "unset"} else UNQUALIFIED_PAINT
        return tuple((key, item) for key in sorted(_BACKGROUND))
    if name in {"padding", "border", "border-width", "margin"}:
        zero = value in {"0", "0px", "initial", "unset"} or (
            name == "border" and value == "none"
        )
        item = 0.0 if zero else UNQUALIFIED_PAINT
        prefix = "padding-" if name == "padding" else "border-"
        keys = (
            _ZERO_MARGIN
            if name == "margin"
            else {key for key in _ZERO_BOX if key.startswith(prefix)}
        )
        result = tuple((key, item) for key in sorted(keys))
        if name == "border":
            result += tuple(
                (f"__page-border-{side}-style", "safe" if zero else UNQUALIFIED_PAINT)
                for side in _BORDER_SIDES
            )
        return result
    if value in {"initial", "unset"}:
        return ((name, "initial"),)
    if value in {"inherit", "revert", "revert-layer"}:
        return ((name, UNQUALIFIED_PAINT),)
    if name == "background-image":
        selected = [
            token for token in tokens if token.type not in {"whitespace", "comment"}
        ]
        image: Any = UNQUALIFIED_PAINT
        if value == "none":
            image = None
        elif len(selected) == 1:
            token = selected[0]
            if token.type == "url":
                image = BackgroundURL(str(token.value))
            elif token.type == "function" and token.lower_name == "url":
                arguments = [
                    item
                    for item in token.arguments
                    if item.type not in {"whitespace", "comment"}
                ]
                if len(arguments) == 1 and arguments[0].type in {"string", "url"}:
                    image = BackgroundURL(str(arguments[0].value))
        return ((name, image),)
    if name in {"width", "height"}:
        return ((name, _pixel_length(value) or UNQUALIFIED_PAINT),)
    if name in _ZERO_BOX | _ZERO_MARGIN:
        return (
            (
                name,
                0.0
                if re.fullmatch(r"0(?:\.0+)?(?:px|em|rem|%)?", value)
                else UNQUALIFIED_PAINT,
            ),
        )
    if name in {"left", "top"}:
        return ((name, 0.0 if value in {"0", "0px", "0%"} else UNQUALIFIED_PAINT),)
    if name in {"right", "bottom"}:
        return ((name, "safe" if value == "auto" else UNQUALIFIED_PAINT),)
    if name in _SAFE_PAINT | _SAFE_BOX:
        allowed = (_SAFE_PAINT | _SAFE_BOX)[name]
        return ((name, "safe" if value in allowed else UNQUALIFIED_PAINT),)
    return ((name, value),)


def fixed_layout_paint_safe(specified: Mapping[str, Any]) -> bool:
    return all(specified.get(name) in {None, "initial", "safe"} for name in _SAFE_PAINT)


def fixed_layout_ancestor_safe(specified: Mapping[str, Any]) -> bool:
    return (
        fixed_layout_paint_safe(specified)
        and specified.get("position")
        in {None, "initial", "static", "relative", "absolute"}
        and all(
            specified.get(name) in {None, "initial", 0.0}
            for name in {"left", "top"} | _ZERO_MARGIN | _ZERO_BOX
        )
        and all(
            specified.get(name) in {None, "initial", "safe"}
            for name in {"right", "bottom"}
        )
    )


def fixed_layout_overlay_safe(specified: Mapping[str, Any], *, tag_name: str) -> bool:
    # A foreground box must not act as an opaque redaction over the source
    # raster. This policy preserves live text, not arbitrary stacked painting.
    return (
        tag_name
        in {
            "div",
            "span",
            "p",
            "a",
            "b",
            "strong",
            "i",
            "em",
            "u",
            "s",
            "del",
            "ins",
            "sup",
            "sub",
            "br",
            "code",
            "pre",
            "blockquote",
            "h1",
            "h2",
            "h3",
            "h4",
            "h5",
            "h6",
        }
        and fixed_layout_paint_safe(specified)
        and specified.get("background-image") in {None, "initial"}
        and specified.get("background-color")
        in {None, "initial", "transparent", "rgba(0, 0, 0, 0)", "rgba(0,0,0,0)"}
        and all(
            specified.get(name) in {None, "initial", 0.0}
            for name in _ZERO_BOX
            if name.startswith("border-")
        )
    )


def qualified_fixed_layout_image(
    specified: Mapping[str, Any], *, ancestors_paint_safe: bool, tag_name: str
) -> FixedLayoutImage | None:
    """Qualify a single, natural-size page image; caller checks visibility."""
    image = specified.get("background-image")
    if not ancestors_paint_safe or not isinstance(image, FixedLayoutImage):
        return None
    if not fixed_layout_paint_safe(specified):
        return None
    # Keep the first policy to ordinary, absolutely positioned page containers.
    # In particular display:contents has no paint box, and inline/replaced/SVG
    # intrinsic geometry is not proven by a CSS width declaration alone.
    if tag_name not in {"div", "section", "article", "main"}:
        return None
    if (
        specified.get("position") != "absolute"
        or specified.get("display") == "contents"
    ):
        return None
    if any(specified.get(name) != 0.0 for name in {"left", "top"}):
        return None
    if any(
        specified.get(name) not in {None, "initial", "safe"}
        for name in _SAFE_BOX | {"right": (), "bottom": ()}
    ):
        return None
    if any(
        specified.get(name) not in {None, "initial", 0.0}
        for name in _ZERO_BOX | _ZERO_MARGIN
    ):
        return None
    if specified.get("width") != image.width or specified.get("height") != image.height:
        return None
    if specified.get("background-repeat") not in {"no-repeat", "no-repeat no-repeat"}:
        return None
    if specified.get("background-size") not in {
        "auto 100%",
        "100% auto",
        "contain",
        "auto",
        "auto auto",
    }:
        return None
    if specified.get("background-position") not in {
        "center",
        "center center",
        "50%",
        "50% 50%",
        "0",
        "0 0",
        "0% 0%",
        "0px 0px",
    }:
        return None
    return image
