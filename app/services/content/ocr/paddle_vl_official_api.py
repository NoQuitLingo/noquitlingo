from __future__ import annotations

import asyncio
import json
import time
from io import BytesIO
from typing import Any, Callable
from urllib.parse import urlparse

import httpx

from app.services.content.ocr.content_ocr_service import ContentOcrUnavailable
from app.services.content.ocr.paddle_vl_normalizer import (
    PADDLE_VL_PARSER_SIGNATURE,
    normalize_paddle_vl_payload,
)

API_JOB_URL = "https://paddleocr.aistudio-app.com/api/v2/ocr/jobs"
API_MODEL = "PaddleOCR-VL-1.6"
DEFAULT_REQUEST_TIMEOUT_SECONDS = 180.0
DEFAULT_JOB_TIMEOUT_SECONDS = 3600.0
DEFAULT_POLL_INTERVAL_SECONDS = 5.0

OFFICIAL_API_OPTIONAL_PAYLOAD = {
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


class PaddleOcrVlOfficialApiProvider:
    def __init__(
        self,
        *,
        api_token: str,
        client_factory: Callable[[], httpx.AsyncClient] | None = None,
        request_timeout_seconds: float = DEFAULT_REQUEST_TIMEOUT_SECONDS,
        job_timeout_seconds: float = DEFAULT_JOB_TIMEOUT_SECONDS,
        poll_interval_seconds: float = DEFAULT_POLL_INTERVAL_SECONDS,
    ) -> None:
        self._api_token = api_token
        self._client_factory = client_factory or (
            lambda: httpx.AsyncClient(timeout=request_timeout_seconds)
        )
        self._request_timeout_seconds = request_timeout_seconds
        self._job_timeout_seconds = job_timeout_seconds
        self._poll_interval_seconds = poll_interval_seconds

    async def scan_image(
        self,
        image_bytes: bytes,
        media_type: str,
        *,
        language_hint: str | None = None,
        mode: str = "ocr",
    ):
        _ = (language_hint, mode)
        started_at = time.perf_counter()
        headers = {"Authorization": f"bearer {self._api_token}"}
        try:
            async with self._client_factory() as client:
                job_id = await self._submit_job(
                    client, headers, image_bytes, media_type
                )
                done_payload = await self._poll_job(client, headers, job_id)
                records = await self._download_jsonl(client, done_payload)
        except ContentOcrUnavailable:
            raise
        except (httpx.HTTPError, json.JSONDecodeError, ValueError) as exc:
            raise ContentOcrUnavailable(
                f"Official API OCR failed: {_safe_error(exc, self._api_token)}"
            ) from exc

        image_width, image_height = _read_image_dimensions(
            image_bytes
        ) or _infer_dimensions(records)
        latency_ms = max(0, int((time.perf_counter() - started_at) * 1000))
        return normalize_paddle_vl_payload(
            records,
            image_width=image_width,
            image_height=image_height,
            provider="paddleocr-vl-1.6-api",
            engine_signature=f"paddleocr-vl-1.6:official-api:{PADDLE_VL_PARSER_SIGNATURE}",
            latency_ms=latency_ms,
        )

    async def _submit_job(
        self,
        client: httpx.AsyncClient,
        headers: dict[str, str],
        image_bytes: bytes,
        media_type: str,
    ) -> str:
        response = await client.post(
            API_JOB_URL,
            headers=headers,
            data={
                "model": API_MODEL,
                "optionalPayload": json.dumps(
                    OFFICIAL_API_OPTIONAL_PAYLOAD,
                    ensure_ascii=False,
                ),
            },
            files={
                "file": (
                    f"content-ocr{_suffix_for_media_type(media_type)}",
                    image_bytes,
                    media_type,
                )
            },
            timeout=self._request_timeout_seconds,
        )
        payload = _checked_json(response, "Official API job submission")
        job_id = payload.get("data", {}).get("jobId")
        if not job_id:
            raise ContentOcrUnavailable(
                "Official API job submission response missing jobId"
            )
        return str(job_id)

    async def _poll_job(
        self,
        client: httpx.AsyncClient,
        headers: dict[str, str],
        job_id: str,
    ) -> dict[str, Any]:
        deadline = time.monotonic() + self._job_timeout_seconds
        while time.monotonic() < deadline:
            response = await client.get(
                f"{API_JOB_URL}/{job_id}",
                headers=headers,
                timeout=self._request_timeout_seconds,
            )
            payload = _checked_json(response, "Official API job poll")
            data = payload.get("data", {})
            state = str(data.get("state") or "").lower()
            if state == "done":
                return payload
            if state == "failed":
                raise ContentOcrUnavailable("Official API OCR job failed")
            await asyncio.sleep(self._poll_interval_seconds)
        raise ContentOcrUnavailable("Official API OCR job timed out")

    async def _download_jsonl(
        self, client: httpx.AsyncClient, done_payload: dict[str, Any]
    ) -> list[dict[str, Any]]:
        jsonl_url = done_payload.get("data", {}).get("resultUrl", {}).get("jsonUrl")
        if not isinstance(jsonl_url, str) or not _is_http_url(jsonl_url):
            raise ContentOcrUnavailable(
                "Official API done payload missing resultUrl.jsonUrl"
            )
        response = await client.get(jsonl_url, timeout=self._request_timeout_seconds)
        if response.status_code != 200:
            raise ContentOcrUnavailable(
                f"Official API JSONL download failed with HTTP {response.status_code}"
            )
        records = []
        for line in response.text.splitlines():
            stripped = line.strip()
            if stripped:
                records.append(json.loads(stripped))
        return records


def _checked_json(response: httpx.Response, context: str) -> dict[str, Any]:
    if response.status_code != 200:
        raise ContentOcrUnavailable(
            f"{context} failed with HTTP {response.status_code}"
        )
    payload = response.json()
    if not isinstance(payload, dict):
        raise ContentOcrUnavailable(f"{context} returned malformed JSON")
    code = payload.get("code")
    if code not in (None, 0):
        raise ContentOcrUnavailable(f"{context} returned error code {code}")
    return payload


def _read_image_dimensions(image_bytes: bytes) -> tuple[int, int] | None:
    try:
        from PIL import Image

        with Image.open(BytesIO(image_bytes)) as image:
            return image.size
    except Exception:
        return None


def _infer_dimensions(records: list[dict[str, Any]]) -> tuple[int, int]:
    max_x = 1.0
    max_y = 1.0
    for bbox in _iter_bboxes(records):
        if len(bbox) >= 4:
            try:
                max_x = max(max_x, float(bbox[2]))
                max_y = max(max_y, float(bbox[3]))
            except (TypeError, ValueError):
                continue
    return max(1, int(max_x)), max(1, int(max_y))


def _iter_bboxes(value: Any):
    if isinstance(value, list):
        for item in value:
            yield from _iter_bboxes(item)
        return
    if not isinstance(value, dict):
        return
    bbox = value.get("block_bbox") or value.get("bbox")
    if isinstance(bbox, list):
        yield bbox
    for nested in value.values():
        if isinstance(nested, (dict, list)):
            yield from _iter_bboxes(nested)


def _suffix_for_media_type(media_type: str) -> str:
    normalized = (media_type or "").split(";")[0].strip().lower()
    if normalized in {"image/jpeg", "image/jpg"}:
        return ".jpg"
    if normalized == "image/png":
        return ".png"
    if normalized == "image/webp":
        return ".webp"
    return ".img"


def _is_http_url(value: str) -> bool:
    parsed = urlparse(value)
    return parsed.scheme in {"http", "https"} and bool(parsed.netloc)


def _safe_error(exc: Exception, api_token: str) -> str:
    message = str(exc)
    if api_token:
        message = message.replace(api_token, "<redacted>")
    return message.replace("bearer ", "bearer <redacted> ")
