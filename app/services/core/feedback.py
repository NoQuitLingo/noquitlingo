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
from PIL import Image, ImageOps
from starlette.datastructures import UploadFile
from starlette.requests import Request

from app.config import settings
from app.models.core.feedback_schemas import FeedbackContext, FeedbackReceipt
from app.services.core.observability import ApplicationError
from app.services.core.process_isolation import run_in_fresh_process

MAX_IMAGE_BYTES = 5 * 1024 * 1024
MAX_IMAGE_PIXELS = 20_000_000
MAX_HEIC_SECONDS = 12
MAX_HEIC_RSS_BYTES = 320 * 1024 * 1024
MAX_REQUEST_BYTES = 16 * 1024 * 1024
MAX_RELAY_SECONDS = 75
_slots = asyncio.Semaphore(2)
logger = logging.getLogger(__name__)

_RASTER_FORMATS = {"image/png": "PNG", "image/jpeg": "JPEG", "image/webp": "WEBP"}
_UNSPECIFIED_TYPES = {"", "application/octet-stream"}
_UPLOAD_IMAGE_TYPES = (
    _RASTER_FORMATS.keys()
    | _UNSPECIFIED_TYPES
    | {
        "image/heic",
        "image/heif",
    }
)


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


def _is_heic_candidate(data: bytes) -> bool:
    # An ISO-BMFF file-type box, not a filename or a declared MIME type.
    # mif1 is generic HEIF; the worker requires an actual HEVC decoder match.
    return (
        len(data) >= 16
        and data[4:8] == b"ftyp"
        and 16 <= int.from_bytes(data[:4], "big") <= len(data)
        and data[8:12] in {b"heic", b"heix", b"mif1"}
    )


def _check_dimensions(width: int, height: int) -> None:
    if width <= 0 or height <= 0 or width * height > MAX_IMAGE_PIXELS:
        raise ValueError("Image dimensions are outside the feedback limit")


def _webp(source: Image.Image) -> bytes:
    _check_dimensions(*source.size)
    with source.convert("RGB") as rgb:
        output = io.BytesIO()
        # Never crop screenshots or carry embedded metadata to the relay.
        rgb.save(output, format="WEBP", quality=88, method=2)
    if not 0 < output.tell() <= MAX_IMAGE_BYTES:
        raise ValueError("Normalized image size is outside the feedback limit")
    return output.getvalue()


def normalize_image(data: bytes, content_type: str) -> bytes:
    if not data or len(data) > MAX_IMAGE_BYTES:
        raise error("feedback.image_invalid")
    declared_format = _RASTER_FORMATS.get(content_type)
    if declared_format is None and content_type not in _UNSPECIFIED_TYPES:
        raise error("feedback.image_invalid")
    try:
        with Image.open(
            io.BytesIO(data), formats=tuple(_RASTER_FORMATS.values())
        ) as source:
            _check_dimensions(*source.size)
            if (
                declared_format is not None and source.format != declared_format
            ) or getattr(source, "n_frames", 1) != 1:
                raise error("feedback.image_invalid")
            with ImageOps.exif_transpose(source) as oriented:
                return _webp(oriented)
    except (OSError, ValueError, Image.DecompressionBombError):
        raise error("feedback.image_invalid") from None


def _normalize_heic(data: bytes) -> bytes:
    # Only the hosted build/dev group needs this decoder. Do not install a
    # Pillow plugin globally or import the native codec into the API process.
    import pylibheif as heif

    try:
        with heif.HeifContext() as container:
            container.set_max_decoding_threads(0)
            container.read_from_memory(data)
            if (
                container.has_sequence()
                or len(container.get_list_of_top_level_image_IDs()) != 1
            ):
                raise ValueError("Feedback requires one still image")
            handle = container.get_primary_image_handle()
            _check_dimensions(handle.width, handle.height)
            options = heif.HeifDecodingOptions()
            options.decoder_id = "libde265"
            options.num_codec_threads = 1
            options.strict_decoding = True
            options.convert_hdr_to_8bit = True
            # libheif applies container rotation/mirroring. Copy only the raster,
            # without EXIF, XMP, ICC data, or auxiliary images.
            decoded = handle.decode(
                heif.HeifColorspace.RGB, heif.HeifChroma.InterleavedRGB, options
            )
            _check_dimensions(decoded.width, decoded.height)
            with Image.fromarray(
                decoded.get_plane(heif.HeifChannel.Interleaved)
            ) as source:
                return _webp(source)
    except heif.HeifError:
        # Send a simple exception through the worker pipe, without native detail.
        raise ValueError("Invalid HEIC image") from None


async def _normalize_upload(data: bytes, content_type: str) -> bytes:
    if (
        not data
        or len(data) > MAX_IMAGE_BYTES
        or content_type not in _UPLOAD_IMAGE_TYPES
    ):
        raise error("feedback.image_invalid")
    if not _is_heic_candidate(data):
        return await run_in_threadpool(normalize_image, data, content_type)
    try:
        return await run_in_fresh_process(
            _normalize_heic,
            data,
            timeout_seconds=MAX_HEIC_SECONDS,
            max_rss_bytes=MAX_HEIC_RSS_BYTES,
        )
    except ImportError:
        logger.warning("Feedback HEIC decoder is not installed")
        raise error("feedback.unavailable", 503) from None
    except (OSError, RuntimeError, ValueError):
        raise error("feedback.image_invalid") from None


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
                normalized = await _normalize_upload(
                    data, (upload.content_type or "").strip().lower()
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
