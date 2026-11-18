"""Bounded, authenticated hosted relay. Does not retain feedback locally."""

import asyncio
import io
import json
import logging
import re
from urllib.parse import urlsplit
from uuid import UUID

import httpx
from fastapi.concurrency import run_in_threadpool
from PIL import Image, ImageOps, UnidentifiedImageError
from starlette.datastructures import UploadFile
from starlette.requests import Request

from app.config import settings
from app.models.core.feedback_schemas import FeedbackContext, FeedbackReceipt
from app.services.core.observability import ApplicationError

MAX_IMAGE_BYTES = 5 * 1024 * 1024
MAX_REQUEST_BYTES = 16 * 1024 * 1024
MAX_RELAY_SECONDS = 75
_slots = asyncio.Semaphore(2)
logger = logging.getLogger(__name__)


def error(code: str = "feedback.invalid", status: int = 422) -> ApplicationError:
    return ApplicationError(
        code=code,
        status_code=status,
        safe_message="Feedback could not be submitted. Check your message and screenshots, then try again.",
        retryable=status >= 500 or status == 429,
    )


def available() -> bool:
    try:
        url = urlsplit(settings.FEEDBACK_RELAY_URL)
        port = url.port
    except ValueError:
        return False
    # The operator-owned relay credential, not AI usage mode, authorizes intake.
    return (
        settings.FEEDBACK_ENABLED
        and not settings.LUMORALINGO_EMBEDDED_BACKEND
        and len(settings.FEEDBACK_RELAY_SECRET.get_secret_value()) >= 32
        and url.scheme == "https"
        and bool(url.hostname)
        and port in (None, 443)
        and not url.username
        and not url.password
        and not url.query
        and not url.fragment
        and url.path == "/v1/feedback"
    )


def normalize_image(data: bytes, content_type: str) -> bytes:
    if not data or len(data) > MAX_IMAGE_BYTES:
        raise error("feedback.image_invalid")
    formats = {"image/png": "PNG", "image/jpeg": "JPEG", "image/webp": "WEBP"}
    if content_type not in formats:
        raise error("feedback.image_invalid")
    try:
        with Image.open(io.BytesIO(data)) as source:
            if (
                source.format != formats[content_type]
                or source.width * source.height > 20_000_000
                or getattr(source, "n_frames", 1) != 1
            ):
                raise error("feedback.image_invalid")
            with ImageOps.exif_transpose(source) as oriented:
                with oriented.convert("RGB") as normalized:
                    output = io.BytesIO()
                    # Re-encoding removes embedded metadata; never crop a screenshot.
                    normalized.save(output, format="WEBP", quality=88, method=2)
                    result = output.getvalue()
    except (
        UnidentifiedImageError,
        OSError,
        ValueError,
        Image.DecompressionBombError,
    ) as exc:
        raise error("feedback.image_invalid") from exc
    if len(result) > MAX_IMAGE_BYTES:
        raise error("feedback.image_invalid")
    return result


async def read_body(request: Request) -> bytes:
    declared = request.headers.get("content-length")
    if declared is not None and (
        not declared.isdecimal() or int(declared) > MAX_REQUEST_BYTES
    ):
        raise error("feedback.too_large", 413)
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > MAX_REQUEST_BYTES:
            raise error("feedback.too_large", 413)
        body.extend(chunk)
    return bytes(body)


async def relay(request: Request, user_id: int, submission_id: UUID) -> FeedbackReceipt:
    if not available():
        raise error("feedback.unavailable", 404)
    try:
        await asyncio.wait_for(_slots.acquire(), timeout=0.1)
    except TimeoutError as exc:
        raise error("feedback.busy", 429) from exc
    try:
        try:
            # Includes request streaming: authenticated slow uploads must not
            # occupy both relay slots indefinitely.
            async with asyncio.timeout(MAX_RELAY_SECONDS):
                return await _relay(request, user_id, submission_id)
        except TimeoutError as exc:
            logger.warning("Feedback request timed out")
            raise error("feedback.unavailable", 503) from exc
    finally:
        _slots.release()


async def _relay(
    request: Request, user_id: int, submission_id: UUID
) -> FeedbackReceipt:
    if (
        not request.headers.get("content-type", "")
        .lower()
        .startswith("multipart/form-data;")
    ):
        raise error()
    body = await read_body(request)
    delivered = False

    async def receive():
        nonlocal delivered
        if delivered:
            return {"type": "http.request", "body": b"", "more_body": False}
        delivered = True
        return {"type": "http.request", "body": body, "more_body": False}

    bounded = Request(request.scope, receive)
    try:
        async with bounded.form(max_files=3, max_fields=2, max_part_size=32768) as form:
            if any(key not in {"message", "context", "screenshots"} for key in form):
                raise error()
            if len(form.getlist("message")) != 1 or len(form.getlist("context")) > 1:
                raise error()
            message = form.get("message")
            context = form.get("context", "{}")
            if (
                not isinstance(message, str)
                or len(message.encode("utf-16-le")) > 5000 * 2
            ):
                raise error()
            # Match the browser/Worker's UTF-16 limits, including emoji, and
            # reject JS-trim whitespace before it can become an upstream 400.
            message = re.sub(r"^[\s\ufeff]+|[\s\ufeff]+$", "", message)
            if not message or not isinstance(context, str):
                raise error()
            try:
                metadata = FeedbackContext.model_validate_json(context)
                if any(
                    len(value.encode("utf-16-le")) > 128 * 2
                    for value in metadata.model_dump().values()
                ):
                    raise error()
            except ValueError as exc:
                raise error() from exc
            uploads = form.getlist("screenshots")
            if len(uploads) > 3:
                raise error()
            files = []
            for index, upload in enumerate(uploads):
                if not isinstance(upload, UploadFile):
                    raise error("feedback.image_invalid")
                data = await upload.read(MAX_IMAGE_BYTES + 1)
                normalized = await run_in_threadpool(
                    normalize_image, data, upload.content_type or ""
                )
                files.append(
                    (
                        "screenshots",
                        (f"screenshot-{index}.webp", normalized, "image/webp"),
                    )
                )
    except ApplicationError:
        raise
    except Exception as exc:
        # Includes malformed multipart; never echo parser text or filenames.
        raise error() from exc

    fields = {
        "submission_id": str(submission_id),
        "user_id": str(user_id),
        "message": message.strip(),
        "context": metadata.model_dump_json(),
    }
    # httpx uses multipart only with a nonempty files argument, even for text-only reports.
    multipart = [(key, (None, value)) for key, value in fields.items()] + files
    try:
        async with httpx.AsyncClient(
            timeout=httpx.Timeout(45, connect=10),
            follow_redirects=False,
            trust_env=False,
            # Retry only connection establishment, never an HTTP response/body.
            # The explicit runtime credential must not follow ambient proxies.
            transport=httpx.AsyncHTTPTransport(retries=2, trust_env=False),
        ) as client:
            async with client.stream(
                "POST",
                settings.FEEDBACK_RELAY_URL,
                headers={
                    "Authorization": "Bearer "
                    + settings.FEEDBACK_RELAY_SECRET.get_secret_value()
                },
                files=multipart,
            ) as response:
                payload = bytearray()
                async for chunk in response.aiter_bytes():
                    if len(payload) + len(chunk) > 4096:
                        raise error("feedback.unavailable", 503)
                    payload.extend(chunk)
                if response.status_code == 429:
                    raise error("feedback.rate_limited", 429)
                if response.status_code == 409:
                    raise error("feedback.conflict", 409)
                if response.status_code != 201:
                    # Operational classification only; never log upstream bodies,
                    # request headers, account references or feedback contents.
                    logger.warning(
                        "Feedback relay failed (HTTP %s)", response.status_code
                    )
                    raise error("feedback.unavailable", 503)
                return FeedbackReceipt.model_validate(json.loads(payload))
    except ApplicationError:
        raise
    except Exception as exc:
        logger.warning("Feedback relay failed (%s)", type(exc).__name__)
        raise error("feedback.unavailable", 503) from exc
