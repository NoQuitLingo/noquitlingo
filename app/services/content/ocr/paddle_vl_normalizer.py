from __future__ import annotations

import re
from collections.abc import Iterable
from dataclasses import dataclass
from html.parser import HTMLParser
from typing import Any

from app.models.content.content_schemas import (
    ContentOcrBBox,
    ContentOcrDiagnostics,
    ContentOcrLine,
    ContentOcrRegion,
)
from app.services.content.ocr.providers import ContentOcrProviderResult

_BBOX_RE = re.compile(r"bbox:\s*\[([^\]]+)\]", re.IGNORECASE)
_PADDLE_BLOCK_DELIMITER_RE = re.compile(r"(?:^|\n)\s*#{3,}\s*(?:\n|$)")
_PADDLE_LABEL_RE = re.compile(r"(?:^|\n)\s*label:[ \t]*([^\n]+)", re.IGNORECASE)
_FORMATTED_BLOCK_LABELS = frozenset({"table", "html", "formatted_text"})
PADDLE_VL_VERSION = "1.8"
PADDLE_VL_MODEL = f"PaddleOCR-VL-{PADDLE_VL_VERSION}"
PADDLE_VL_PARSER_SIGNATURE = "paddle-vl-parser:v2"


def paddle_vl_signature(engine: str) -> str:
    return f"{PADDLE_VL_MODEL.lower()}:{engine}:{PADDLE_VL_PARSER_SIGNATURE}"


def can_reuse_paddle_vl_result(engine_signature: str, *, provider: str | None) -> bool:
    # Only explicit scans use this gate. Status keeps showing saved evidence
    # across engine upgrades, provider changes and failed rescans.
    if provider == "local":
        return engine_signature in {
            paddle_vl_signature("local:cpu"),
            paddle_vl_signature("local:gpu"),
        }
    if provider == "official_api":
        return engine_signature == paddle_vl_signature("official-api")
    return not engine_signature.startswith("paddleocr-vl-")


class _FormattedTextParser(HTMLParser):
    """Extract inert provider text; never render HTML or inspect its attributes."""

    _NON_TEXT_TAGS = frozenset(
        {"script", "style", "template", "noscript", "iframe", "object", "svg", "head"}
    )
    _ROW_TAGS = frozenset(
        {
            "table",
            "tr",
            "caption",
            "p",
            "div",
            "li",
            "br",
            "h1",
            "h2",
            "h3",
            "h4",
            "h5",
            "h6",
        }
    )
    _CELL_TAGS = frozenset({"td", "th"})

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self._parts: list[str] = []
        self._suppressed: list[str] = []

    def handle_starttag(self, tag: str, attrs) -> None:
        if tag in self._NON_TEXT_TAGS:
            self._suppressed.append(tag)
        if self._suppressed:
            return
        self._separate(tag)

    def handle_endtag(self, tag: str) -> None:
        if self._suppressed:
            if tag == self._suppressed[-1]:
                self._suppressed.pop()
            return
        self._separate(tag)

    def handle_data(self, data: str) -> None:
        if not self._suppressed:
            self._parts.append(data)

    def _separate(self, tag: str) -> None:
        if tag in self._ROW_TAGS:
            self._parts.append("\n")
        elif tag in self._CELL_TAGS:
            self._parts.append(" ")

    def text(self) -> str:
        # Decode entities once through HTMLParser. Re-parsing decoded text would
        # erase literal examples such as &lt;word&gt; inside a table cell.
        lines = (" ".join(line.split()) for line in "".join(self._parts).splitlines())
        return "\n".join(line for line in lines if line)


def _block_text(text: str, label: Any) -> str:
    if str(label or "").strip().lower() not in _FORMATTED_BLOCK_LABELS:
        return text
    parser = _FormattedTextParser()
    parser.feed(text)
    parser.close()
    return parser.text()


@dataclass(frozen=True)
class _Block:
    text: str
    bbox: list[float]
    block_id: int | str | None = None
    reading_order: int | None = None


def normalize_paddle_vl_payload(
    payload: Any,
    *,
    image_width: int,
    image_height: int,
    provider: str,
    engine_signature: str,
    latency_ms: int | None = None,
) -> ContentOcrProviderResult:
    _ = provider
    payload = _as_jsonable(payload)
    regions: list[ContentOcrRegion] = []
    dropped_invalid_region_count = 0

    for block in _iter_blocks(payload):
        text = block.text.strip()
        if not text:
            continue

        bbox = _clip_bbox(
            block.bbox, image_width=image_width, image_height=image_height
        )
        if bbox is None:
            dropped_invalid_region_count += 1
            continue

        region_index = len(regions)
        region_id = (
            f"r{block.block_id}" if block.block_id is not None else f"r{region_index}"
        )
        reading_order = (
            block.reading_order if block.reading_order is not None else region_index
        )
        polygon = _bbox_polygon(bbox)
        line_texts = [line.strip() for line in text.splitlines() if line.strip()]
        lines = [
            ContentOcrLine(
                id=f"{region_id}l{line_index}",
                text=line_text,
                reading_order=line_index,
                bbox=bbox,
                polygon=polygon,
                geometry_quality="provider",
                geometry_source="layout_block",
            )
            for line_index, line_text in enumerate(line_texts)
        ]
        regions.append(
            ContentOcrRegion(
                id=region_id,
                text=text,
                reading_order=reading_order,
                reading_order_path=[reading_order],
                bbox=bbox,
                polygon=polygon,
                geometry_quality="provider",
                geometry_source="layout_block",
                provider_granularity="region",
                interaction_granularity="region_token_chooser",
                lines=lines,
                words=[],
            )
        )

    regions.sort(key=lambda region: region.reading_order)
    return ContentOcrProviderResult(
        image_width=image_width,
        image_height=image_height,
        regions=regions,
        engine_signature=engine_signature,
        latency_ms=latency_ms,
        diagnostics=ContentOcrDiagnostics(
            latency_ms=latency_ms,
            dropped_invalid_region_count=dropped_invalid_region_count,
            truncated=False,
        ),
    )


def _iter_blocks(value: Any):
    if value is None:
        return
    if isinstance(value, (list, tuple)):
        for item in value:
            yield from _iter_blocks(item)
        return
    if not isinstance(value, dict):
        return

    parsing_list = value.get("parsing_res_list")
    if isinstance(parsing_list, list):
        for item in parsing_list:
            block = _parse_block(item)
            if block is not None:
                yield block

    for key in ("result", "prunedResult"):
        nested = value.get(key)
        if nested is not None:
            yield from _iter_blocks(nested)

    layout_results = value.get("layoutParsingResults")
    if isinstance(layout_results, list):
        for item in layout_results:
            yield from _iter_blocks(item)


def _as_jsonable(value: Any) -> Any:
    # PaddleX 3.8 page results are dicts and may also hold entire decoded
    # images. Read only the parsing blocks instead of expanding pixels to lists.
    if isinstance(value, dict) and isinstance(value.get("parsing_res_list"), list):
        return {"parsing_res_list": _as_jsonable(value["parsing_res_list"])}
    # Read PaddleOCRVLBlock fields directly, independent of its display repr.
    if hasattr(value, "bbox") and hasattr(value, "content"):
        return {
            "block_label": getattr(value, "label", None),
            "block_bbox": _as_jsonable(value.bbox),
            "block_content": value.content,
        }
    if hasattr(value, "tolist"):
        try:
            return _as_jsonable(value.tolist())
        except TypeError:
            pass
    if isinstance(value, dict):
        return {str(key): _as_jsonable(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_as_jsonable(item) for item in value]
    if hasattr(value, "json"):
        json_value = getattr(value, "json")
        if callable(json_value):
            try:
                json_value = json_value()
            except TypeError:
                pass
        return _as_jsonable(json_value)
    if isinstance(value, Iterable) and not isinstance(value, (str, bytes, bytearray)):
        return [_as_jsonable(item) for item in value]
    if isinstance(value, (str, int, float, bool)) or value is None:
        return value
    return repr(value)


def _parse_block(value: Any) -> _Block | None:
    if isinstance(value, str):
        return _parse_string_block(value)
    if isinstance(value, dict):
        text = str(value.get("block_content") or value.get("content") or "")
        bbox = value.get("block_bbox") or value.get("bbox")
        if not isinstance(bbox, list):
            return None
        return _Block(
            text=_block_text(text, value.get("block_label") or value.get("label")),
            bbox=bbox,
            block_id=value.get("block_id"),
            reading_order=_parse_int(value.get("block_order")),
        )
    return None


def _parse_string_block(value: str) -> _Block | None:
    bbox_match = _BBOX_RE.search(value)
    if bbox_match is None:
        return None
    bbox = []
    for item in bbox_match.group(1).split(","):
        try:
            bbox.append(float(item.strip()))
        except ValueError:
            return None
    content_marker = "content:"
    content_index = value.lower().find(content_marker)
    text = value[content_index + len(content_marker) :] if content_index >= 0 else ""
    delimiter_match = _PADDLE_BLOCK_DELIMITER_RE.search(text)
    if delimiter_match is not None:
        text = text[: delimiter_match.start()]
    label_match = (
        _PADDLE_LABEL_RE.search(value[:content_index]) if content_index >= 0 else None
    )
    label = label_match.group(1) if label_match is not None else None
    return _Block(text=_block_text(text.strip(), label), bbox=bbox)


def _clip_bbox(
    raw_bbox: list[Any], *, image_width: int, image_height: int
) -> ContentOcrBBox | None:
    if len(raw_bbox) < 4:
        return None
    try:
        x1, y1, x2, y2 = [float(value) for value in raw_bbox[:4]]
    except (TypeError, ValueError):
        return None
    x1 = max(0.0, min(float(image_width), x1))
    y1 = max(0.0, min(float(image_height), y1))
    x2 = max(0.0, min(float(image_width), x2))
    y2 = max(0.0, min(float(image_height), y2))
    width = x2 - x1
    height = y2 - y1
    if width <= 0 or height <= 0:
        return None
    return ContentOcrBBox(x=x1, y=y1, width=width, height=height)


def _bbox_polygon(bbox: ContentOcrBBox) -> list[list[float]]:
    x2 = bbox.x + bbox.width
    y2 = bbox.y + bbox.height
    return [[bbox.x, bbox.y], [x2, bbox.y], [x2, y2], [bbox.x, y2]]


def _parse_int(value: Any) -> int | None:
    try:
        return int(value)
    except (TypeError, ValueError):
        return None
