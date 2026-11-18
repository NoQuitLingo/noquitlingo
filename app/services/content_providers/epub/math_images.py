"""Bounded publisher-provided formula images, not a MathML or CSS renderer.

Only qualification metadata survives inspection. The caller owns the immutable
archive reader and keeps selectable formula text and its existing block owner.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass
from io import BytesIO
import math
import posixpath
import re
from urllib.parse import urlsplit
from typing import NoReturn
import warnings

from lxml import etree

from app.services.content.core.zip_members import (
    ZipMemberMissingError,
    ZipMemberReadUnsupportedError,
)
from app.services.content_providers.epub.asset_service import resolve_document_href

MAX_MATH_IMAGE_BYTES = 1024 * 1024
MAX_MATH_IMAGE_DIMENSION = 65535
MAX_MATH_IMAGE_PIXELS = 16 * 1024 * 1024
_MAX_SVG_ELEMENTS = 8192
_MAX_SVG_DEPTH = 64
_MAX_PATH_CHARACTERS = 512 * 1024
_MAX_REFERENCE_DEPTH = 16
_MAX_REFERENCE_EXPANSIONS = 65536
_SVG = "http://www.w3.org/2000/svg"
_XLINK = "http://www.w3.org/1999/xlink"
_NUMBER = r"[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?"
_NUMBER_RE = re.compile(_NUMBER)
_ID_RE = re.compile(r"[A-Za-z_][A-Za-z0-9_.-]{0,127}")
_RASTERS = {"image/png": "PNG", "image/jpeg": "JPEG", "image/webp": "WEBP"}
MATH_IMAGE_MEDIA_TYPES = frozenset((*_RASTERS, "image/svg+xml"))
_PAINT = {
    "fill",
    "stroke",
    "stroke-width",
    "fill-rule",
    "clip-rule",
    "opacity",
    "fill-opacity",
    "stroke-opacity",
    "stroke-linecap",
    "stroke-linejoin",
    "stroke-miterlimit",
}
_ATTRIBUTES = {
    "svg": {"version", "width", "height", "viewBox", "preserveAspectRatio"},
    "defs": {"id"},
    "g": {"id", "transform"} | _PAINT,
    "path": {"id", "d", "transform"} | _PAINT,
    "use": {"id", "x", "y", "href", f"{{{_XLINK}}}href", "transform"} | _PAINT,
    "rect": {"id", "x", "y", "width", "height", "rx", "ry", "transform"} | _PAINT,
}


class MathImageRefusal(ValueError):
    """An optional companion is unavailable; its live text must remain."""


@dataclass(frozen=True)
class MathImage:
    resource: str
    width: int
    height: int
    media_type: str


def _refuse(reason: str) -> NoReturn:
    raise MathImageRefusal(reason)


def _numbers(value: str) -> list[float]:
    residue = _NUMBER_RE.sub("", value)
    if residue.strip(" ,\t\n\r"):
        _refuse("unsupported_svg_number")
    numbers = [float(token) for token in _NUMBER_RE.findall(value)]
    if any(not math.isfinite(number) or abs(number) > 1_000_000 for number in numbers):
        _refuse("unsafe_svg_number")
    return numbers


def _length(value: str) -> float:
    match = re.fullmatch(rf"\s*({_NUMBER})(px|pt|pc|in|cm|mm)?\s*", value)
    if match is None:
        _refuse("unsupported_svg_geometry")
    number = float(match[1])
    scale = {
        None: 1,
        "px": 1,
        "pt": 96 / 72,
        "pc": 16,
        "in": 96,
        "cm": 96 / 2.54,
        "mm": 96 / 25.4,
    }[match[2]]
    return number * scale


def _geometry(width: float, height: float) -> tuple[int, int]:
    if (
        not math.isfinite(width)
        or not math.isfinite(height)
        or not 0 < width <= MAX_MATH_IMAGE_DIMENSION
        or not 0 < height <= MAX_MATH_IMAGE_DIMENSION
        or width * height > MAX_MATH_IMAGE_PIXELS
    ):
        _refuse("image_geometry_budget")
    # Reserve an enclosing box before decode; contain preserves the image's own
    # aspect ratio even when an SVG's intrinsic pixel dimensions are fractional.
    dimensions = math.ceil(width), math.ceil(height)
    if dimensions[0] * dimensions[1] > MAX_MATH_IMAGE_PIXELS:
        _refuse("image_geometry_budget")
    return dimensions


def _transform(value: str) -> None:
    end = 0
    for match in re.finditer(
        r"(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^()]*)\)", value
    ):
        if value[end : match.start()].strip(" ,\t\n\r"):
            _refuse("unsupported_svg_transform")
        numbers = _numbers(match[2])
        sizes = {
            "matrix": {6},
            "translate": {1, 2},
            "scale": {1, 2},
            "rotate": {1, 3},
            "skewX": {1},
            "skewY": {1},
        }
        if len(numbers) not in sizes[match[1]]:
            _refuse("unsupported_svg_transform")
        end = match.end()
    if not end or value[end:].strip(" ,\t\n\r"):
        _refuse("unsupported_svg_transform")


def _paint(name: str, value: str) -> None:
    if name in {"fill", "stroke"}:
        if value not in {
            "black",
            "white",
            "none",
            "currentColor",
            "transparent",
        } and not re.fullmatch(
            r"#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})", value
        ):
            _refuse("unsupported_svg_paint")
    elif name in {"fill-rule", "clip-rule"}:
        if value not in {"nonzero", "evenodd"}:
            _refuse("unsupported_svg_paint")
    elif name == "stroke-linecap":
        if value not in {"butt", "round", "square"}:
            _refuse("unsupported_svg_paint")
    elif name == "stroke-linejoin":
        if value not in {"miter", "round", "bevel"}:
            _refuse("unsupported_svg_paint")
    else:
        numbers = _numbers(value)
        maximum = (
            1 if name in {"opacity", "fill-opacity", "stroke-opacity"} else 1_000_000
        )
        if len(numbers) != 1 or not 0 <= numbers[0] <= maximum:
            _refuse("unsupported_svg_paint")


def _svg_geometry(content: bytes) -> tuple[int, int]:
    try:
        text = content.decode("utf-8-sig")
    except UnicodeDecodeError:
        _refuse("unsupported_svg_encoding")
    if re.search(r"<!\s*(?:DOCTYPE|ENTITY)\b", text, re.IGNORECASE):
        _refuse("unsafe_svg_declaration")
    parser = etree.XMLParser(
        recover=False,
        resolve_entities=False,
        no_network=True,
        load_dtd=False,
        huge_tree=False,
        remove_comments=True,
        remove_pis=False,
    )
    try:
        root = etree.fromstring(content, parser=parser)
    except (etree.XMLSyntaxError, ValueError):
        _refuse("invalid_svg")
    if root.tag != f"{{{_SVG}}}svg" or root.getroottree().docinfo.doctype:
        _refuse("unsupported_svg_root")
    if root.getprevious() is not None or root.getnext() is not None:
        _refuse("unsafe_svg_instruction")
    if any(not isinstance(node.tag, str) for node in root.iter()):
        _refuse("unsafe_svg_instruction")
    width, height = _length(root.get("width", "")), _length(root.get("height", ""))
    geometry = _geometry(width, height)
    view = _numbers(root.get("viewBox", ""))
    if len(view) != 4 or view[2] <= 0 or view[3] <= 0:
        _refuse("unsupported_svg_geometry")
    ids = {}
    uses = []
    elements = path_characters = 0
    pending = [(root, 0)]
    while pending:
        node, depth = pending.pop()
        elements += 1
        if elements > _MAX_SVG_ELEMENTS or depth > _MAX_SVG_DEPTH:
            _refuse("svg_complexity_budget")
        if not node.tag.startswith(f"{{{_SVG}}}"):
            _refuse("unsupported_svg_namespace")
        name = node.tag[len(_SVG) + 2 :]
        allowed = _ATTRIBUTES.get(name)
        if allowed is None or (name == "svg" and node is not root):
            _refuse("unsupported_svg_element")
        if any(attribute not in allowed for attribute in node.attrib):
            _refuse("unsupported_svg_attribute")
        identifier = node.get("id")
        if identifier is not None:
            if not _ID_RE.fullmatch(identifier) or identifier in ids:
                _refuse("ambiguous_svg_reference")
            ids[identifier] = node
        for attribute, value in node.attrib.items():
            if attribute == "transform":
                _transform(value)
            elif attribute in _PAINT:
                _paint(attribute, value)
            elif attribute in {"x", "y", "rx", "ry"} or (
                name == "rect" and attribute in {"width", "height"}
            ):
                numbers = _numbers(value)
                if len(numbers) != 1 or (
                    attribute in {"rx", "ry", "width", "height"} and numbers[0] < 0
                ):
                    _refuse("unsupported_svg_geometry")
        if name == "svg" and node.get("preserveAspectRatio", "xMidYMid meet") not in {
            "xMidYMid",
            "xMidYMid meet",
        }:
            _refuse("unsupported_svg_aspect")
        if name in {"path", "rect"} and len(node):
            # Reference expansion treats paths as leaves; malformed child uses
            # must not introduce containment edges outside that graph proof.
            _refuse("unsupported_svg_leaf_children")
        if name == "path":
            data = node.get("d", "")
            path_characters += len(data)
            if path_characters > _MAX_PATH_CHARACTERS:
                _refuse("svg_complexity_budget")
            residue = _NUMBER_RE.sub("", data)
            if re.search(r"[^MmZzLlHhVvCcSsQqTtAa,\s]", residue):
                _refuse("unsupported_svg_path")
            for token in _NUMBER_RE.findall(data):
                number = float(token)
                if not math.isfinite(number) or abs(number) > 1_000_000:
                    _refuse("unsafe_svg_number")
        if name == "use":
            if len(node):
                _refuse("unsupported_svg_reference")
            references = [
                node.get(key)
                for key in ("href", f"{{{_XLINK}}}href")
                if key in node.attrib
            ]
            if (
                len(references) != 1
                or not references[0].startswith("#")
                or not _ID_RE.fullmatch(references[0][1:])
            ):
                _refuse("unsupported_svg_reference")
            uses.append((node, references[0][1:]))
        pending.extend((child, depth + 1) for child in node)
    targets = dict(uses)
    memo = {}

    def expansion(node, visiting):
        if node in memo:
            return memo[node]
        if node in visiting or len(visiting) >= _MAX_REFERENCE_DEPTH:
            _refuse("unsafe_svg_reference_graph")
        if node.tag == f"{{{_SVG}}}path":
            return 1
        if node.tag != f"{{{_SVG}}}use" or targets.get(node) not in ids:
            _refuse("unsupported_svg_reference")
        cost = 1 + expansion(ids[targets[node]], visiting | {node})
        if cost > _MAX_REFERENCE_DEPTH:
            _refuse("svg_reference_budget")
        memo[node] = cost
        return cost

    if (
        sum(expansion(node, set()) for node, _target in uses)
        > _MAX_REFERENCE_EXPANSIONS
    ):
        _refuse("svg_reference_budget")
    return geometry


def inspect_math_image(content: bytes, media_type: str) -> tuple[int, int]:
    """Validate a small original, not glyph ink or CSS/layout equivalence."""
    if len(content) > MAX_MATH_IMAGE_BYTES:
        _refuse("image_byte_budget")
    if media_type == "image/svg+xml":
        return _svg_geometry(content)
    expected = _RASTERS.get(media_type)
    if expected is None:
        _refuse("unsupported_image_type")
    from PIL import Image

    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(BytesIO(content)) as image:
                if image.format != expected or getattr(image, "is_animated", False):
                    _refuse("unsupported_raster_format")
                dimensions = _geometry(*image.size)
                image.verify()
                return dimensions
    except (
        OSError,
        ValueError,
        SyntaxError,
        Image.DecompressionBombWarning,
        Image.DecompressionBombError,
    ) as exc:
        if isinstance(exc, MathImageRefusal):
            raise
        _refuse("invalid_raster")


class MathImages:
    """Per-book unique manifest resources; retain no bodies or open handles."""

    def __init__(
        self,
        resources: Mapping[str, str],
        read_bounded: Callable[[str, int], bytes | None],
    ) -> None:
        self.resources = dict(resources)
        self._read_bounded = read_bounded
        self._cache: dict[str, tuple[MathImage | None, str | None]] = {}

    def bind(
        self, href: str, *, document_path: str
    ) -> tuple[MathImage | None, str | None]:
        try:
            parsed = urlsplit(href)
            if (
                not href
                or "%" in href
                or parsed.scheme
                or parsed.netloc
                or parsed.query
                or parsed.fragment
            ):
                return None, "unsafe_reference"
            path = resolve_document_href(posixpath.dirname(document_path), href)
        except ValueError:
            return None, "unsafe_reference"
        media_type = self.resources.get(path)
        if media_type not in MATH_IMAGE_MEDIA_TYPES:
            return None, "unqualified_manifest_image"
        if path not in self._cache:
            try:
                content = self._read_bounded(path, MAX_MATH_IMAGE_BYTES)
                if content is None:
                    self._cache[path] = (None, "image_byte_budget")
                else:
                    width, height = inspect_math_image(content, media_type)
                    self._cache[path] = (
                        MathImage(path, width, height, media_type),
                        None,
                    )
            except ZipMemberMissingError:
                self._cache[path] = (None, "missing_image")
            except ZipMemberReadUnsupportedError:
                self._cache[path] = (None, "unsupported_zip_codec")
            except MathImageRefusal as exc:
                self._cache[path] = (None, str(exc))
        return self._cache[path]
