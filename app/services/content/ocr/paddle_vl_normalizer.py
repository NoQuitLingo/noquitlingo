from __future__ import annotations

import re
from collections.abc import Iterable
from dataclasses import dataclass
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

        bbox = _clip_bbox(block.bbox, image_width=image_width, image_height=image_height)
        if bbox is None:
            dropped_invalid_region_count += 1
            continue

        region_index = len(regions)
        region_id = f"r{block.block_id}" if block.block_id is not None else f"r{region_index}"
        reading_order = block.reading_order if block.reading_order is not None else region_index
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
            text=text,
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
    return _Block(text=text.strip(), bbox=bbox)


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
