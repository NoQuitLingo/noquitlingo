"""Run a throwaway Content OCR model spike on local visual-content samples.

This script intentionally keeps OCR dependencies optional. Use it with either the
project environment or an ephemeral `uv run --with ...` environment.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import re
import statistics
import time
import zipfile
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from PIL import Image, ImageDraw, ImageFont


IMAGE_EXTENSIONS = {".avif", ".bmp", ".gif", ".jpeg", ".jpg", ".png", ".webp"}
ARCHIVE_EXTENSIONS = {".cbz", ".zip", ".epub"}
UNSUPPORTED_ARCHIVE_EXTENSIONS = {".cbr", ".rar"}
SANITIZED_RAW_SKIP_KEYS = {"img", "input_img", "output_img"}
API_JOB_URL = "https://paddleocr.aistudio-app.com/api/v2/ocr/jobs"
API_MODEL = "PaddleOCR-VL-1.8"
API_PROVIDER = "paddleocr-vl-1-8-official-api"
LOCAL_VL_PIPELINES = {
    "paddleocr-vl": "v1.8",
    "paddleocr-vl-1-8": "v1.8",
    "paddleocr-vl-1-6": "v1.6",
    "paddleocr-vl-1": "v1",
}


def sanitize_artifact_string(value: str) -> str:
    return re.sub(r"authorization=[^\s\"']+", "authorization=<redacted>", value)


@dataclass(frozen=True)
class SampleCandidate:
    archive_path: Path
    member_name: str
    sample_id: str
    source_kind: str
    member_index: int


@dataclass(frozen=True)
class ExtractedSample:
    candidate: SampleCandidate
    image_path: Path
    width: int
    height: int


def slugify(value: str) -> str:
    slug = re.sub(r"[^A-Za-z0-9._-]+", "-", value).strip("-._")
    return slug[:96] or "sample"


def natural_key(value: str) -> list[Any]:
    return [int(part) if part.isdigit() else part.lower() for part in re.split(r"(\d+)", value)]


def find_archives(library_dir: Path) -> list[Path]:
    archives: list[Path] = []
    for path in library_dir.rglob("*"):
        if path.is_file() and path.suffix.lower() in ARCHIVE_EXTENSIONS:
            archives.append(path)
    return sorted(archives, key=lambda path: natural_key(path.name))


def iter_archive_images(archive_path: Path) -> list[str]:
    with zipfile.ZipFile(archive_path) as archive:
        names = [
            info.filename
            for info in archive.infolist()
            if not info.is_dir() and Path(info.filename).suffix.lower() in IMAGE_EXTENSIONS
        ]
    return sorted(names, key=natural_key)


def pick_members(members: list[str], slots_per_archive: int) -> list[tuple[int, str]]:
    if not members:
        return []
    if len(members) <= slots_per_archive:
        indexes = list(range(len(members)))
    else:
        raw = [round(i * (len(members) - 1) / max(slots_per_archive - 1, 1)) for i in range(slots_per_archive)]
        indexes = []
        for index in raw:
            if index not in indexes:
                indexes.append(index)
    return [(index, members[index]) for index in indexes]


def collect_candidates(library_dir: Path, max_samples: int) -> tuple[list[SampleCandidate], list[dict[str, Any]]]:
    archives = find_archives(library_dir)
    skipped: list[dict[str, Any]] = []
    for path in sorted(library_dir.rglob("*"), key=lambda item: natural_key(item.name)):
        if path.is_file() and path.suffix.lower() in UNSUPPORTED_ARCHIVE_EXTENSIONS:
            skipped.append({"archive": str(path), "reason": "unsupported_without_7z_or_unrar"})
    if not archives:
        return [], skipped

    slots_per_archive = max(1, math.ceil(max_samples / len(archives)))
    candidates: list[SampleCandidate] = []
    for archive_path in archives:
        try:
            members = iter_archive_images(archive_path)
        except Exception as exc:  # pragma: no cover - local spike diagnostics
            skipped.append({"archive": str(archive_path), "reason": f"list_failed: {exc}"})
            continue
        if not members:
            skipped.append({"archive": str(archive_path), "reason": "no_image_members"})
            continue
        for member_index, member_name in pick_members(members, slots_per_archive):
            sample_id = f"{slugify(archive_path.stem)}__p{member_index:04d}"
            candidates.append(
                SampleCandidate(
                    archive_path=archive_path,
                    member_name=member_name,
                    sample_id=sample_id,
                    source_kind=archive_path.suffix.lower().lstrip("."),
                    member_index=member_index,
                )
            )
    return candidates[:max_samples], skipped


def filter_candidates(candidates: list[SampleCandidate], sample_id: str | None) -> list[SampleCandidate]:
    if not sample_id:
        return candidates
    return [candidate for candidate in candidates if candidate.sample_id == sample_id]


def load_env_value(name: str) -> str | None:
    value = os.environ.get(name)
    if value:
        return value
    env_path = Path(".env")
    if not env_path.exists():
        return None
    for line in env_path.read_text(encoding="utf-8").splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#") or "=" not in stripped:
            continue
        key, raw_value = stripped.split("=", 1)
        if key.strip() != name:
            continue
        parsed = raw_value.strip().strip('"').strip("'")
        return parsed or None
    return None


def official_vl_api_payload() -> dict[str, Any]:
    return {
        "markdownIgnoreLabels": [
            "header",
            "header_image",
            "footer",
            "footer_image",
            "number",
            "footnote",
            "aside_text",
        ],
        "useDocOrientationClassify": False,
        "useDocUnwarping": False,
        "useLayoutDetection": True,
        "useLayoutDeform": False,
        "useChartRecognition": False,
        "useSealRecognition": True,
        "useOcrForImageBlock": True,
        "formatBlockContent": True,
        "mergeTables": True,
        "relevelTitles": True,
        "layoutShapeMode": "auto",
        "promptLabel": "ocr",
        "repetitionPenalty": 1,
        "temperature": 0,
        "topP": 1,
        "minPixels": 147384,
        "maxPixels": 2822400,
        "layoutNms": True,
        "restructurePages": True,
    }


def extract_sample(candidate: SampleCandidate, output_dir: Path) -> ExtractedSample:
    sample_dir = output_dir / "samples"
    sample_dir.mkdir(parents=True, exist_ok=True)
    extension = Path(candidate.member_name).suffix.lower() or ".png"
    image_path = sample_dir / f"{candidate.sample_id}{extension}"
    with zipfile.ZipFile(candidate.archive_path) as archive:
        with archive.open(candidate.member_name) as source:
            image_path.write_bytes(source.read())
    with Image.open(image_path) as image:
        width, height = image.size
    return ExtractedSample(candidate=candidate, image_path=image_path, width=width, height=height)


def as_jsonable(value: Any) -> Any:
    if hasattr(value, "tolist"):
        return as_jsonable(value.tolist())
    if isinstance(value, dict):
        return {
            str(key): as_jsonable(item)
            for key, item in value.items()
            if str(key) not in SANITIZED_RAW_SKIP_KEYS
        }
    if isinstance(value, (list, tuple)):
        return [as_jsonable(item) for item in value]
    if hasattr(value, "json"):
        json_value = getattr(value, "json")
        if callable(json_value):
            try:
                json_value = json_value()
            except TypeError:
                pass
        return as_jsonable(json_value)
    if isinstance(value, str):
        return sanitize_artifact_string(value)
    if isinstance(value, (int, float, bool)) or value is None:
        return value
    return repr(value)


def point_list(value: Any) -> list[list[float]]:
    jsonable = as_jsonable(value)
    points: list[list[float]] = []
    if isinstance(jsonable, (list, tuple)):
        if len(jsonable) == 4 and all(isinstance(item, (int, float)) for item in jsonable):
            x1, y1, x2, y2 = [float(item) for item in jsonable]
            return [[x1, y1], [x2, y1], [x2, y2], [x1, y2]]
        for point in jsonable:
            if isinstance(point, (list, tuple)) and len(point) >= 2:
                points.append([float(point[0]), float(point[1])])
    return points


def build_line(
    *,
    line_index: int,
    text: str,
    confidence: float | None,
    points: list[list[float]],
    sample: ExtractedSample,
) -> dict[str, Any] | None:
    text = text.strip()
    if not text or len(points) < 2:
        return None
    xs = [point[0] for point in points]
    ys = [point[1] for point in points]
    x = max(0.0, min(xs))
    y = max(0.0, min(ys))
    right = min(float(sample.width), max(xs))
    bottom = min(float(sample.height), max(ys))
    width = right - x
    height = bottom - y
    if width <= 0 or height <= 0:
        return None
    return {
        "id": f"l{line_index + 1}",
        "text": text,
        "order": line_index,
        "confidence": confidence,
        "bbox": {"x": x, "y": y, "width": width, "height": height},
        "polygon": points,
        "words": [],
        "geometry_trust": "original_image_pixels",
    }


def extract_paddle3_lines(raw_result: Any, sample: ExtractedSample) -> tuple[list[dict[str, Any]], int]:
    pages = as_jsonable(raw_result)
    if not isinstance(pages, list):
        pages = [pages]
    lines: list[dict[str, Any]] = []
    dropped = 0
    for page in pages:
        if not isinstance(page, dict):
            dropped += 1
            continue
        texts = page.get("rec_texts") or page.get("texts") or []
        scores = page.get("rec_scores") or page.get("scores") or []
        polys = page.get("rec_polys") or page.get("dt_polys") or []
        boxes = page.get("rec_boxes") or []
        if not isinstance(texts, list):
            continue
        for index, text in enumerate(texts):
            geometry = polys[index] if isinstance(polys, list) and index < len(polys) else None
            if geometry is None and isinstance(boxes, list) and index < len(boxes):
                geometry = boxes[index]
            confidence = scores[index] if isinstance(scores, list) and index < len(scores) else None
            line = build_line(
                line_index=len(lines),
                text=str(text),
                confidence=float(confidence) if isinstance(confidence, (int, float)) else None,
                points=point_list(geometry),
                sample=sample,
            )
            if line is None:
                dropped += 1
            else:
                lines.append(line)
    return lines, dropped


def normalize_legacy_paddle_result(raw_result: Any, sample: ExtractedSample, latency_ms: float) -> dict[str, Any]:
    paddle3_lines, paddle3_dropped = extract_paddle3_lines(raw_result, sample)
    if paddle3_lines:
        return build_normalized_result(paddle3_lines, sample, latency_ms, paddle3_dropped)

    raw_lines = raw_result
    if isinstance(raw_result, list) and len(raw_result) == 1 and isinstance(raw_result[0], list):
        raw_lines = raw_result[0]

    lines: list[dict[str, Any]] = []
    dropped = 0
    for line_index, item in enumerate(raw_lines if isinstance(raw_lines, list) else []):
        if not isinstance(item, (list, tuple)) or len(item) < 2:
            dropped += 1
            continue
        poly = item[0]
        text_conf = item[1]
        if not isinstance(text_conf, (list, tuple)) or not text_conf:
            dropped += 1
            continue
        text = str(text_conf[0]).strip()
        confidence = float(text_conf[1]) if len(text_conf) > 1 and isinstance(text_conf[1], (int, float)) else None
        line = build_line(
            line_index=len(lines),
            text=text,
            confidence=confidence,
            points=point_list(poly),
            sample=sample,
        )
        if line is None:
            dropped += 1
            continue
        lines.append(line)

    return build_normalized_result(lines, sample, latency_ms, dropped)


def build_normalized_result(
    lines: list[dict[str, Any]],
    sample: ExtractedSample,
    latency_ms: float,
    dropped: int,
    provider: str = "paddleocr",
    notes: list[str] | None = None,
) -> dict[str, Any]:

    text = "\n".join(line["text"] for line in lines)
    return {
        "schema_version": "content-ocr-v1",
        "status": "ready" if lines else "no_text",
        "source": {
            "archive": str(sample.candidate.archive_path),
            "member": sample.candidate.member_name,
            "source_kind": sample.candidate.source_kind,
            "member_index": sample.candidate.member_index,
        },
        "target": {"kind": "page", "index": sample.candidate.member_index},
        "image": {"width": sample.width, "height": sample.height, "unit": "px", "origin": "top-left"},
        "text": text,
        "regions": [
            {
                "id": "r1",
                "text": text,
                "order": 0,
                "confidence": statistics.fmean(
                    [line["confidence"] for line in lines if line["confidence"] is not None]
                )
                if any(line["confidence"] is not None for line in lines)
                else None,
                "bbox": union_bbox([line["bbox"] for line in lines]),
                "lines": lines,
                "geometry_trust": "original_image_pixels",
            }
        ]
        if lines
        else [],
        "diagnostics": {
            "provider": provider,
            "latency_ms": round(latency_ms, 1),
            "dropped_items": dropped,
            "preprocessing": [],
            "geometry_interactive": bool(lines),
            "notes": notes or ["Legacy PaddleOCR normalization path; word boxes not enabled."],
        },
    }


def union_bbox(boxes: list[dict[str, float]]) -> dict[str, float] | None:
    if not boxes:
        return None
    left = min(box["x"] for box in boxes)
    top = min(box["y"] for box in boxes)
    right = max(box["x"] + box["width"] for box in boxes)
    bottom = max(box["y"] + box["height"] for box in boxes)
    return {"x": left, "y": top, "width": right - left, "height": bottom - top}


def create_paddleocr() -> Any:
    try:
        from paddleocr import PaddleOCR  # type: ignore
    except Exception as exc:  # pragma: no cover - local spike diagnostics
        raise RuntimeError(f"PaddleOCR import failed: {exc}") from exc

    errors: list[str] = []
    constructors = [
        lambda: PaddleOCR(
            lang="en",
            use_doc_orientation_classify=False,
            use_doc_unwarping=False,
            use_textline_orientation=False,
            return_word_box=True,
        ),
        lambda: PaddleOCR(
            lang="en",
            use_doc_orientation_classify=False,
            use_doc_unwarping=False,
            use_textline_orientation=False,
        ),
        lambda: PaddleOCR(lang="en", use_textline_orientation=True),
        lambda: PaddleOCR(lang="en"),
    ]
    for constructor in constructors:
        try:
            return constructor()
        except Exception as exc:
            errors.append(str(exc))
    raise RuntimeError("PaddleOCR initialization failed: " + " | ".join(errors))


def run_paddleocr(sample: ExtractedSample, ocr: Any) -> tuple[dict[str, Any], Any]:
    started = time.perf_counter()
    if hasattr(ocr, "predict"):
        raw_result = ocr.predict(str(sample.image_path))
    elif hasattr(ocr, "ocr"):
        try:
            raw_result = ocr.ocr(str(sample.image_path), cls=True)
        except TypeError:
            raw_result = ocr.ocr(str(sample.image_path))
    else:
        raise RuntimeError("PaddleOCR object has neither ocr() nor predict()")
    latency_ms = (time.perf_counter() - started) * 1000
    normalized = normalize_legacy_paddle_result(raw_result, sample, latency_ms)
    return normalized, raw_result


def create_easyocr() -> Any:
    try:
        import easyocr  # type: ignore
    except Exception as exc:  # pragma: no cover - local spike diagnostics
        raise RuntimeError(f"EasyOCR import failed: {exc}") from exc

    try:
        return easyocr.Reader(["en"], gpu=False)
    except Exception as exc:
        raise RuntimeError(f"EasyOCR initialization failed: {exc}") from exc


def normalize_easyocr_result(raw_result: Any, sample: ExtractedSample, latency_ms: float) -> dict[str, Any]:
    lines: list[dict[str, Any]] = []
    dropped = 0
    for item in raw_result if isinstance(raw_result, list) else []:
        if not isinstance(item, (list, tuple)) or len(item) < 3:
            dropped += 1
            continue
        points = point_list(item[0])
        confidence = item[2]
        line = build_line(
            line_index=len(lines),
            text=str(item[1]),
            confidence=float(confidence) if isinstance(confidence, (int, float)) else None,
            points=points,
            sample=sample,
        )
        if line is None:
            dropped += 1
        else:
            lines.append(line)
    return build_normalized_result(
        lines,
        sample,
        latency_ms,
        dropped,
        provider="easyocr",
        notes=["EasyOCR English CPU reader output normalized from polygon/text/confidence triples."],
    )


def run_easyocr(sample: ExtractedSample, reader: Any) -> tuple[dict[str, Any], Any]:
    started = time.perf_counter()
    raw_result = reader.readtext(str(sample.image_path), detail=1, paragraph=False)
    latency_ms = (time.perf_counter() - started) * 1000
    normalized = normalize_easyocr_result(raw_result, sample, latency_ms)
    return normalized, raw_result


def official_vl16_payload() -> dict[str, Any]:
    return {
        "markdown_ignore_labels": [
            "header",
            "header_image",
            "footer",
            "footer_image",
            "number",
            "footnote",
            "aside_text",
        ],
        "use_doc_orientation_classify": False,
        "use_doc_unwarping": False,
        "use_layout_detection": True,
        "use_chart_recognition": False,
        "use_seal_recognition": True,
        "use_ocr_for_image_block": True,
        "format_block_content": True,
        "merge_tables": True,
        "relevel_titles": True,
        "layout_shape_mode": "auto",
        "prompt_label": "ocr",
        "repetition_penalty": 1,
        "temperature": 0,
        "top_p": 1,
        "min_pixels": 147384,
        "max_pixels": 2822400,
        "layout_nms": True,
        "restructure_pages": True,
    }


def official_vl16_init_kwargs() -> dict[str, Any]:
    payload = official_vl16_payload()
    init_keys = {
        "markdown_ignore_labels",
        "use_doc_orientation_classify",
        "use_doc_unwarping",
        "use_layout_detection",
        "use_chart_recognition",
        "use_seal_recognition",
        "use_ocr_for_image_block",
        "format_block_content",
        "layout_nms",
    }
    return {key: payload[key] for key in init_keys}


def official_vl16_predict_kwargs() -> dict[str, Any]:
    payload = official_vl16_payload()
    predict_keys = {
        "markdown_ignore_labels",
        "use_doc_orientation_classify",
        "use_doc_unwarping",
        "use_layout_detection",
        "use_chart_recognition",
        "use_seal_recognition",
        "use_ocr_for_image_block",
        "format_block_content",
        "layout_shape_mode",
        "prompt_label",
        "repetition_penalty",
        "temperature",
        "top_p",
        "min_pixels",
        "max_pixels",
        "layout_nms",
    }
    return {key: payload[key] for key in predict_keys}


def official_vl16_python_omitted_keys() -> list[str]:
    return ["merge_tables", "relevel_titles", "restructure_pages"]


def create_paddleocr_vl(pipeline_version: str = "v1.8", init_kwargs: dict[str, Any] | None = None) -> Any:
    try:
        from paddleocr import PaddleOCRVL  # type: ignore
    except Exception as exc:  # pragma: no cover - local spike diagnostics
        raise RuntimeError(f"PaddleOCRVL import failed: {exc}") from exc

    # Never label a run as an older baseline after retrying on the default model.
    return PaddleOCRVL(pipeline_version=pipeline_version, **(init_kwargs or {}))


def extract_text_fragments(value: Any, fragments: list[str] | None = None) -> list[str]:
    if fragments is None:
        fragments = []
    value = as_jsonable(value)
    if isinstance(value, str):
        if value.strip():
            fragments.append(value.strip())
    elif isinstance(value, list):
        for item in value:
            extract_text_fragments(item, fragments)
    elif isinstance(value, dict):
        preferred_keys = ["text", "content", "markdown", "rec_text", "rec_texts", "html"]
        for key in preferred_keys:
            if key in value:
                extract_text_fragments(value[key], fragments)
        if not any(key in value for key in preferred_keys):
            for item in value.values():
                extract_text_fragments(item, fragments)
    return fragments


def normalize_geometryless_result(
    *, provider: str, raw_result: Any, sample: ExtractedSample, latency_ms: float, note: str
) -> dict[str, Any]:
    fragments = extract_text_fragments(raw_result)
    text = "\n".join(dict.fromkeys(fragments))[:20000]
    return {
        "schema_version": "content-ocr-v1",
        "status": "ready" if text else "no_text",
        "source": {
            "archive": str(sample.candidate.archive_path),
            "member": sample.candidate.member_name,
            "source_kind": sample.candidate.source_kind,
            "member_index": sample.candidate.member_index,
        },
        "target": {"kind": "page", "index": sample.candidate.member_index},
        "image": {"width": sample.width, "height": sample.height, "unit": "px", "origin": "top-left"},
        "text": text,
        "regions": [],
        "diagnostics": {
            "provider": provider,
            "latency_ms": round(latency_ms, 1),
            "dropped_items": 0,
            "preprocessing": [],
            "geometry_interactive": False,
            "notes": [note],
        },
    }


def parse_vl_parsing_block(block: str, order: int, sample: ExtractedSample) -> dict[str, Any] | None:
    label_match = re.search(r"label:\s*([^\n]+)", block)
    bbox_match = re.search(r"bbox:\s*\[([^\]]+)\]", block)
    if not label_match or not bbox_match:
        return None
    raw_content = ""
    if "content:" in block:
        raw_content = block.split("content:", 1)[1].split("\n#################", 1)[0].strip()
    if not raw_content:
        return None
    values = [float(part.strip()) for part in bbox_match.group(1).split(",") if part.strip()]
    if len(values) != 4:
        return None
    x1, y1, x2, y2 = values
    x1 = max(0.0, min(float(sample.width), x1))
    x2 = max(0.0, min(float(sample.width), x2))
    y1 = max(0.0, min(float(sample.height), y1))
    y2 = max(0.0, min(float(sample.height), y2))
    width = x2 - x1
    height = y2 - y1
    if width <= 0 or height <= 0:
        return None
    lines = []
    for line_text in [line.strip() for line in raw_content.splitlines() if line.strip()]:
        lines.append(
            {
                "id": f"r{order + 1}l{len(lines) + 1}",
                "text": line_text,
                "order": len(lines),
                "confidence": None,
                "bbox": {"x": x1, "y": y1, "width": width, "height": height},
                "polygon": [[x1, y1], [x2, y1], [x2, y2], [x1, y2]],
                "words": [],
                "geometry_trust": "provider_layout_unverified",
            }
        )
    return {
        "id": f"r{order + 1}",
        "label": label_match.group(1).strip(),
        "text": raw_content,
        "order": order,
        "confidence": None,
        "bbox": {"x": x1, "y": y1, "width": width, "height": height},
        "lines": lines,
        "geometry_trust": "provider_layout_unverified",
    }


def normalize_paddleocr_vl_result(
    raw_result: Any, sample: ExtractedSample, latency_ms: float, provider: str
) -> dict[str, Any]:
    pages = as_jsonable(raw_result)
    if not isinstance(pages, list):
        pages = [pages]
    regions: list[dict[str, Any]] = []
    for page in pages:
        if not isinstance(page, dict):
            continue
        parsing_blocks = page.get("parsing_res_list") or []
        if not isinstance(parsing_blocks, list):
            continue
        for block in parsing_blocks:
            if isinstance(block, str):
                region = parse_vl_parsing_block(block, len(regions), sample)
                if region is not None:
                    regions.append(region)
    text = "\n".join(region["text"] for region in regions if region.get("text"))
    if not text:
        return {
            "schema_version": "content-ocr-v1",
            "status": "no_text",
            "source": {
                "archive": str(sample.candidate.archive_path),
                "member": sample.candidate.member_name,
                "source_kind": sample.candidate.source_kind,
                "member_index": sample.candidate.member_index,
            },
            "target": {"kind": "page", "index": sample.candidate.member_index},
            "image": {"width": sample.width, "height": sample.height, "unit": "px", "origin": "top-left"},
            "text": "",
            "regions": [],
            "diagnostics": {
                "provider": provider,
                "latency_ms": round(latency_ms, 1),
                "dropped_items": 0,
                "preprocessing": [],
                "geometry_interactive": False,
                "notes": [f"{provider} output did not expose parsing text in the expected smoke format."],
            },
        }
    return {
        "schema_version": "content-ocr-v1",
        "status": "ready",
        "source": {
            "archive": str(sample.candidate.archive_path),
            "member": sample.candidate.member_name,
            "source_kind": sample.candidate.source_kind,
            "member_index": sample.candidate.member_index,
        },
        "target": {"kind": "page", "index": sample.candidate.member_index},
        "image": {"width": sample.width, "height": sample.height, "unit": "px", "origin": "top-left"},
        "text": text,
        "regions": regions,
        "diagnostics": {
            "provider": provider,
            "latency_ms": round(latency_ms, 1),
            "dropped_items": 0,
            "preprocessing": [],
            "geometry_interactive": False,
            "notes": [
                f"{provider} output is normalized as unverified layout geometry; do not enable direct taps from this artifact."
            ],
        },
    }


def run_paddleocr_vl(
    sample: ExtractedSample, pipeline: Any, provider: str, predict_kwargs: dict[str, Any] | None = None
) -> tuple[dict[str, Any], Any]:
    started = time.perf_counter()
    if hasattr(pipeline, "predict"):
        try:
            raw_result = pipeline.predict(input=str(sample.image_path), **(predict_kwargs or {}))
        except TypeError:
            raw_result = pipeline.predict(str(sample.image_path), **(predict_kwargs or {}))
    else:
        raise RuntimeError("PaddleOCRVL object has no predict()")
    latency_ms = (time.perf_counter() - started) * 1000
    normalized = normalize_paddleocr_vl_result(raw_result, sample, latency_ms, provider)
    return normalized, raw_result


def request_error_text(response: Any) -> str:
    text = getattr(response, "text", "") or ""
    return text[:1000]


def require_requests() -> Any:
    try:
        import requests  # type: ignore
    except Exception as exc:  # pragma: no cover - optional spike dependency
        raise RuntimeError("The official API provider requires `requests`; run with `uv run --with requests ...`.") from exc
    return requests


def submit_official_api_job(sample: ExtractedSample, token: str, timeout_seconds: int) -> tuple[str, dict[str, Any]]:
    requests = require_requests()
    headers = {"Authorization": f"bearer {token}"}
    data = {"model": API_MODEL, "optionalPayload": json.dumps(official_vl_api_payload(), ensure_ascii=False)}
    with sample.image_path.open("rb") as handle:
        response = requests.post(
            API_JOB_URL,
            headers=headers,
            data=data,
            files={"file": (sample.image_path.name, handle)},
            timeout=timeout_seconds,
        )
    if response.status_code != 200:
        raise RuntimeError(f"Official API job submission failed: HTTP {response.status_code}: {request_error_text(response)}")
    payload = response.json()
    job_id = payload.get("data", {}).get("jobId")
    if not job_id:
        raise RuntimeError(f"Official API job submission response missing jobId: {payload}")
    return str(job_id), payload


def poll_official_api_job(
    job_id: str, token: str, timeout_seconds: int, poll_interval_seconds: float
) -> dict[str, Any]:
    requests = require_requests()
    headers = {"Authorization": f"bearer {token}"}
    deadline = time.monotonic() + timeout_seconds
    last_payload: dict[str, Any] | None = None
    while time.monotonic() < deadline:
        response = requests.get(f"{API_JOB_URL}/{job_id}", headers=headers, timeout=timeout_seconds)
        if response.status_code != 200:
            raise RuntimeError(f"Official API job poll failed: HTTP {response.status_code}: {request_error_text(response)}")
        payload = response.json()
        last_payload = payload
        data = payload.get("data", {})
        state = data.get("state")
        if state == "done":
            return payload
        if state == "failed":
            raise RuntimeError(f"Official API job failed: {data.get('errorMsg') or payload}")
        time.sleep(poll_interval_seconds)
    raise RuntimeError(f"Official API job timed out after {timeout_seconds}s; last payload: {last_payload}")


def download_official_api_jsonl(done_payload: dict[str, Any], timeout_seconds: int) -> tuple[str, list[dict[str, Any]]]:
    requests = require_requests()
    jsonl_url = done_payload.get("data", {}).get("resultUrl", {}).get("jsonUrl")
    if not jsonl_url:
        raise RuntimeError(f"Official API done payload missing resultUrl.jsonUrl: {done_payload}")
    response = requests.get(jsonl_url, timeout=timeout_seconds)
    if response.status_code != 200:
        raise RuntimeError(f"Official API JSONL download failed: HTTP {response.status_code}: {request_error_text(response)}")
    records: list[dict[str, Any]] = []
    for line in response.text.splitlines():
        stripped = line.strip()
        if stripped:
            records.append(json.loads(stripped))
    return response.text, records


def region_from_box(
    *,
    region_id: str,
    label: str | None,
    text: str,
    order: int,
    box_value: Any,
    sample: ExtractedSample,
) -> dict[str, Any] | None:
    points = point_list(box_value)
    if not text.strip() or len(points) < 2:
        return None
    xs = [point[0] for point in points]
    ys = [point[1] for point in points]
    x1 = max(0.0, min(xs))
    y1 = max(0.0, min(ys))
    x2 = min(float(sample.width), max(xs))
    y2 = min(float(sample.height), max(ys))
    width = x2 - x1
    height = y2 - y1
    if width <= 0 or height <= 0:
        return None
    line_texts = [line.strip() for line in text.splitlines() if line.strip()] or [text.strip()]
    lines = [
        {
            "id": f"{region_id}l{index + 1}",
            "text": line_text,
            "order": index,
            "confidence": None,
            "bbox": {"x": x1, "y": y1, "width": width, "height": height},
            "polygon": points,
            "words": [],
            "geometry_trust": "provider_layout_unverified",
        }
        for index, line_text in enumerate(line_texts)
    ]
    region: dict[str, Any] = {
        "id": region_id,
        "text": text.strip(),
        "order": order,
        "confidence": None,
        "bbox": {"x": x1, "y": y1, "width": width, "height": height},
        "lines": lines,
        "geometry_trust": "provider_layout_unverified",
    }
    if label:
        region["label"] = label
    return region


def collect_api_regions(value: Any, sample: ExtractedSample, regions: list[dict[str, Any]]) -> None:
    value = as_jsonable(value)
    if isinstance(value, str) and "bbox:" in value and "content:" in value:
        region = parse_vl_parsing_block(value, len(regions), sample)
        if region is not None:
            regions.append(region)
        return
    if isinstance(value, list):
        for item in value:
            collect_api_regions(item, sample, regions)
        return
    if not isinstance(value, dict):
        return

    text_value = None
    for key in ("content", "text", "blockContent", "block_content"):
        candidate = value.get(key)
        if isinstance(candidate, str) and candidate.strip():
            text_value = candidate.strip()
            break
    box_value = None
    for key in (
        "bbox",
        "coordinate",
        "box",
        "polygon_points",
        "polygon",
        "poly",
        "block_bbox",
        "block_polygon_points",
    ):
        if key in value:
            box_value = value[key]
            break
    if text_value and box_value is not None:
        region = region_from_box(
            region_id=f"r{len(regions) + 1}",
            label=str(value.get("label")) if value.get("label") else None,
            text=text_value,
            order=len(regions),
            box_value=box_value,
            sample=sample,
        )
        if region is not None:
            regions.append(region)

    for item in value.values():
        collect_api_regions(item, sample, regions)


def collect_api_markdown_text(records: list[dict[str, Any]]) -> str:
    texts: list[str] = []
    for record in records:
        result = record.get("result") if isinstance(record, dict) else None
        if not isinstance(result, dict):
            continue
        for layout_result in result.get("layoutParsingResults", []) or []:
            if not isinstance(layout_result, dict):
                continue
            markdown = layout_result.get("markdown")
            if isinstance(markdown, dict) and isinstance(markdown.get("text"), str):
                text = markdown["text"].strip()
                if text:
                    texts.append(text)
    return "\n".join(texts)


def normalize_official_api_result(records: list[dict[str, Any]], sample: ExtractedSample, latency_ms: float) -> dict[str, Any]:
    regions: list[dict[str, Any]] = []
    collect_api_regions(records, sample, regions)
    text = "\n".join(region["text"] for region in regions if region.get("text"))
    if not text:
        text = collect_api_markdown_text(records)
    return {
        "schema_version": "content-ocr-v1",
        "status": "ready" if text else "no_text",
        "source": {
            "archive": str(sample.candidate.archive_path),
            "member": sample.candidate.member_name,
            "source_kind": sample.candidate.source_kind,
            "member_index": sample.candidate.member_index,
        },
        "target": {"kind": "page", "index": sample.candidate.member_index},
        "image": {"width": sample.width, "height": sample.height, "unit": "px", "origin": "top-left"},
        "text": text,
        "regions": regions,
        "diagnostics": {
            "provider": API_PROVIDER,
            "latency_ms": round(latency_ms, 1),
            "dropped_items": 0,
            "preprocessing": [],
            "geometry_interactive": False,
            "notes": [
                "Official API output is normalized as unverified layout geometry; do not enable direct taps from this artifact."
            ],
        },
    }


def save_official_api_outputs(records: list[dict[str, Any]], output_dir: Path, sample_id: str, timeout_seconds: int) -> None:
    requests = require_requests()
    sample_output_dir = output_dir / "api-output" / API_PROVIDER / sample_id
    sample_output_dir.mkdir(parents=True, exist_ok=True)
    page_num = 0
    for record in records:
        result = record.get("result") if isinstance(record, dict) else None
        if not isinstance(result, dict):
            continue
        for layout_result in result.get("layoutParsingResults", []) or []:
            if not isinstance(layout_result, dict):
                continue
            markdown = layout_result.get("markdown") or {}
            if isinstance(markdown, dict) and isinstance(markdown.get("text"), str):
                (sample_output_dir / f"doc_{page_num}.md").write_text(markdown["text"], encoding="utf-8")
            if isinstance(markdown, dict):
                for image_path, image_url in (markdown.get("images") or {}).items():
                    if not isinstance(image_path, str) or not isinstance(image_url, str):
                        continue
                    response = requests.get(image_url, timeout=timeout_seconds)
                    response.raise_for_status()
                    full_image_path = sample_output_dir / image_path
                    full_image_path.parent.mkdir(parents=True, exist_ok=True)
                    full_image_path.write_bytes(response.content)
            for image_name, image_url in (layout_result.get("outputImages") or {}).items():
                if not isinstance(image_name, str) or not isinstance(image_url, str):
                    continue
                response = requests.get(image_url, timeout=timeout_seconds)
                response.raise_for_status()
                (sample_output_dir / f"{image_name}_{page_num}.jpg").write_bytes(response.content)
            page_num += 1


def run_official_api(sample: ExtractedSample, output_dir: Path, args: argparse.Namespace) -> tuple[dict[str, Any], dict[str, Any]]:
    token = load_env_value("BAIDU_AISTUDIO_ACCESS_TOKEN")
    if not token:
        raise RuntimeError("BAIDU_AISTUDIO_ACCESS_TOKEN is not set in the environment or project .env")
    started = time.perf_counter()
    job_id, submit_payload = submit_official_api_job(sample, token, args.api_request_timeout_seconds)
    done_payload = poll_official_api_job(job_id, token, args.api_timeout_seconds, args.api_poll_interval_seconds)
    jsonl_text, records = download_official_api_jsonl(done_payload, args.api_request_timeout_seconds)
    latency_ms = (time.perf_counter() - started) * 1000
    if args.api_download_outputs:
        save_official_api_outputs(records, output_dir, sample.candidate.sample_id, args.api_request_timeout_seconds)
    normalized = normalize_official_api_result(records, sample, latency_ms)
    raw_result = {
        "job_url": API_JOB_URL,
        "model": API_MODEL,
        "optional_payload": official_vl_api_payload(),
        "job_id": job_id,
        "submit_response": submit_payload,
        "done_response": done_payload,
        "jsonl_records": records,
        "jsonl_line_count": len(records),
        "jsonl_text_length": len(jsonl_text),
    }
    return normalized, raw_result


def draw_overlay(sample: ExtractedSample, normalized: dict[str, Any], output_path: Path) -> None:
    output_path.parent.mkdir(parents=True, exist_ok=True)
    with Image.open(sample.image_path) as image:
        canvas = image.convert("RGB")
    draw = ImageDraw.Draw(canvas, "RGBA")
    try:
        font = ImageFont.truetype("arial.ttf", 18)
    except Exception:
        font = ImageFont.load_default()

    for region in normalized.get("regions", []):
        for line in region.get("lines", []):
            bbox = line.get("bbox") or {}
            x = float(bbox.get("x", 0))
            y = float(bbox.get("y", 0))
            width = float(bbox.get("width", 0))
            height = float(bbox.get("height", 0))
            if width <= 0 or height <= 0:
                continue
            draw.rectangle([x, y, x + width, y + height], outline=(255, 80, 40, 230), width=3)
            label = f"{line.get('order', 0) + 1}: {line.get('text', '')}"
            label_y = max(0, y - 22)
            draw.rectangle([x, label_y, min(canvas.width, x + 8 * len(label) + 16), label_y + 22], fill=(20, 20, 20, 190))
            draw.text((x + 4, label_y + 3), label, fill=(255, 255, 255, 255), font=font)
    canvas.save(output_path)


def write_json(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")


def run(args: argparse.Namespace) -> int:
    library_dir = Path(args.library).expanduser().resolve()
    output_dir = Path(args.out_dir).expanduser().resolve()
    output_dir.mkdir(parents=True, exist_ok=True)

    candidates, skipped = collect_candidates(library_dir, args.max_samples)
    candidates = filter_candidates(candidates, args.sample_id)
    if args.sample_id and not candidates:
        skipped.append({"sample_id": args.sample_id, "reason": "sample_id_not_selected"})
    extracted = [extract_sample(candidate, output_dir) for candidate in candidates]

    manifest: dict[str, Any] = {
        "created_at": datetime.now(timezone.utc).isoformat(),
        "library_dir": str(library_dir),
        "max_samples": args.max_samples,
        "samples": [],
        "skipped": skipped,
        "providers": [],
    }
    if args.vl16_official_payload:
        manifest["vl16_official_payload"] = official_vl16_payload()
        manifest["vl16_official_init_kwargs"] = official_vl16_init_kwargs()
        manifest["vl16_official_predict_kwargs"] = official_vl16_predict_kwargs()
        manifest["vl16_official_python_omitted_keys"] = official_vl16_python_omitted_keys()
    if args.provider == API_PROVIDER:
        manifest["official_api"] = {
            "job_url": API_JOB_URL,
            "model": API_MODEL,
            "optional_payload": official_vl_api_payload(),
            "token_source": "BAIDU_AISTUDIO_ACCESS_TOKEN",
        }
    provider_instance = None
    provider_init_error = None
    if args.provider == "paddleocr":
        try:
            provider_instance = create_paddleocr()
        except Exception as exc:  # pragma: no cover - local spike diagnostics
            provider_init_error = str(exc)
    elif args.provider == "easyocr":
        try:
            provider_instance = create_easyocr()
        except Exception as exc:  # pragma: no cover - local spike diagnostics
            provider_init_error = str(exc)
    elif args.provider in LOCAL_VL_PIPELINES:
        try:
            version = LOCAL_VL_PIPELINES[args.provider]
            init_kwargs = official_vl16_init_kwargs() if args.vl16_official_payload else {}
            if version in {"v1.6", "v1.8"}:
                init_kwargs.update(
                    use_layout_detection=True,
                    use_doc_orientation_classify=False,
                    use_doc_unwarping=False,
                    use_ocr_for_image_block=True,
                    format_block_content=True,
                    use_queues=False,
                )
            if version == "v1.8":
                init_kwargs["use_layout_deform"] = False
            provider_instance = create_paddleocr_vl(version, init_kwargs)
        except Exception as exc:  # pragma: no cover - local spike diagnostics
            provider_init_error = str(exc)

    for sample in extracted:
        sample_record: dict[str, Any] = {
            "sample_id": sample.candidate.sample_id,
            "archive": str(sample.candidate.archive_path),
            "member": sample.candidate.member_name,
            "source_kind": sample.candidate.source_kind,
            "member_index": sample.candidate.member_index,
            "image_path": str(sample.image_path),
            "width": sample.width,
            "height": sample.height,
            "providers": {},
        }
        if args.provider == "paddleocr":
            try:
                if provider_instance is None:
                    raise RuntimeError(provider_init_error or "PaddleOCR initialization failed")
                normalized, raw_result = run_paddleocr(sample, provider_instance)
                raw_path = output_dir / "raw" / args.provider / f"{sample.candidate.sample_id}.json"
                normalized_path = output_dir / "normalized" / args.provider / f"{sample.candidate.sample_id}.json"
                overlay_path = output_dir / "overlays" / args.provider / f"{sample.candidate.sample_id}.png"
                write_json(raw_path, as_jsonable(raw_result))
                write_json(normalized_path, normalized)
                draw_overlay(sample, normalized, overlay_path)
                sample_record["providers"][args.provider] = {
                    "status": normalized.get("status"),
                    "text_length": len(normalized.get("text") or ""),
                    "region_count": len(normalized.get("regions", [])),
                    "line_count": sum(len(region.get("lines", [])) for region in normalized.get("regions", [])),
                    "raw_json": str(raw_path),
                    "normalized_json": str(normalized_path),
                    "overlay": str(overlay_path),
                    "latency_ms": normalized.get("diagnostics", {}).get("latency_ms"),
                }
            except Exception as exc:  # pragma: no cover - local spike diagnostics
                sample_record["providers"][args.provider] = {"status": "failed", "error": str(exc)}
        elif args.provider == "easyocr":
            try:
                if provider_instance is None:
                    raise RuntimeError(provider_init_error or "EasyOCR initialization failed")
                normalized, raw_result = run_easyocr(sample, provider_instance)
                raw_path = output_dir / "raw" / args.provider / f"{sample.candidate.sample_id}.json"
                normalized_path = output_dir / "normalized" / args.provider / f"{sample.candidate.sample_id}.json"
                overlay_path = output_dir / "overlays" / args.provider / f"{sample.candidate.sample_id}.png"
                write_json(raw_path, as_jsonable(raw_result))
                write_json(normalized_path, normalized)
                draw_overlay(sample, normalized, overlay_path)
                sample_record["providers"][args.provider] = {
                    "status": normalized.get("status"),
                    "text_length": len(normalized.get("text") or ""),
                    "region_count": len(normalized.get("regions", [])),
                    "line_count": sum(len(region.get("lines", [])) for region in normalized.get("regions", [])),
                    "raw_json": str(raw_path),
                    "normalized_json": str(normalized_path),
                    "overlay": str(overlay_path),
                    "latency_ms": normalized.get("diagnostics", {}).get("latency_ms"),
                }
            except Exception as exc:  # pragma: no cover - local spike diagnostics
                sample_record["providers"][args.provider] = {"status": "failed", "error": str(exc)}
        elif args.provider in LOCAL_VL_PIPELINES:
            try:
                if provider_instance is None:
                    raise RuntimeError(provider_init_error or "PaddleOCR-VL initialization failed")
                normalized, raw_result = run_paddleocr_vl(
                    sample,
                    provider_instance,
                    args.provider,
                    official_vl16_predict_kwargs() if args.vl16_official_payload else None,
                )
                raw_path = output_dir / "raw" / args.provider / f"{sample.candidate.sample_id}.json"
                normalized_path = output_dir / "normalized" / args.provider / f"{sample.candidate.sample_id}.json"
                overlay_path = output_dir / "overlays" / args.provider / f"{sample.candidate.sample_id}.png"
                write_json(raw_path, as_jsonable(raw_result))
                write_json(normalized_path, normalized)
                draw_overlay(sample, normalized, overlay_path)
                sample_record["providers"][args.provider] = {
                    "status": normalized.get("status"),
                    "text_length": len(normalized.get("text") or ""),
                    "region_count": len(normalized.get("regions", [])),
                    "line_count": sum(len(region.get("lines", [])) for region in normalized.get("regions", [])),
                    "raw_json": str(raw_path),
                    "normalized_json": str(normalized_path),
                    "overlay": str(overlay_path),
                    "latency_ms": normalized.get("diagnostics", {}).get("latency_ms"),
                }
            except Exception as exc:  # pragma: no cover - local spike diagnostics
                sample_record["providers"][args.provider] = {"status": "failed", "error": str(exc)}
        elif args.provider == API_PROVIDER:
            try:
                normalized, raw_result = run_official_api(sample, output_dir, args)
                raw_path = output_dir / "raw" / args.provider / f"{sample.candidate.sample_id}.json"
                normalized_path = output_dir / "normalized" / args.provider / f"{sample.candidate.sample_id}.json"
                overlay_path = output_dir / "overlays" / args.provider / f"{sample.candidate.sample_id}.png"
                write_json(raw_path, as_jsonable(raw_result))
                write_json(normalized_path, normalized)
                draw_overlay(sample, normalized, overlay_path)
                sample_record["providers"][args.provider] = {
                    "status": normalized.get("status"),
                    "text_length": len(normalized.get("text") or ""),
                    "region_count": len(normalized.get("regions", [])),
                    "line_count": sum(len(region.get("lines", [])) for region in normalized.get("regions", [])),
                    "raw_json": str(raw_path),
                    "normalized_json": str(normalized_path),
                    "overlay": str(overlay_path),
                    "latency_ms": normalized.get("diagnostics", {}).get("latency_ms"),
                }
            except Exception as exc:  # pragma: no cover - local spike diagnostics
                sample_record["providers"][args.provider] = {"status": "failed", "error": str(exc)}
        manifest["samples"].append(sample_record)

    if args.provider:
        manifest["providers"].append(args.provider)
    write_json(output_dir / "manifest.json", manifest)
    print(json.dumps({"manifest": str(output_dir / "manifest.json"), "sample_count": len(extracted)}, indent=2))
    return 0


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--library", required=True, help="Comic/image-backed content library directory")
    parser.add_argument("--out-dir", required=True, help="Artifact output directory")
    parser.add_argument("--max-samples", type=int, default=8)
    parser.add_argument("--sample-id", default=None, help="Run only the selected generated sample id")
    parser.add_argument(
        "--provider",
        choices=[
            "paddleocr",
            "easyocr",
            *LOCAL_VL_PIPELINES,
            API_PROVIDER,
        ],
        default=None,
    )
    parser.add_argument(
        "--vl16-official-payload",
        action="store_true",
        help="Compare with the historical 1.6 API tuning preset on the selected local model",
    )
    parser.add_argument("--api-timeout-seconds", type=int, default=1800)
    parser.add_argument("--api-request-timeout-seconds", type=int, default=120)
    parser.add_argument("--api-poll-interval-seconds", type=float, default=5)
    parser.add_argument("--api-download-outputs", action="store_true")
    return parser.parse_args()


if __name__ == "__main__":
    raise SystemExit(run(parse_args()))
