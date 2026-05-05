from io import BytesIO

from PIL import Image

from app.services.content_providers.comic.image_metadata import (
    read_image_dimensions,
    read_image_dimensions_from_stream,
)


def _png(width: int, height: int) -> bytes:
    image = Image.new("RGB", (width, height), color="white")
    buffer = BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


def test_read_image_dimensions_returns_size():
    assert read_image_dimensions(_png(320, 480)) == (320, 480)


def test_read_image_dimensions_returns_none_for_invalid_image():
    assert read_image_dimensions(b"not image") is None


def test_read_image_dimensions_from_stream_uses_bounded_prefix():
    stream = BytesIO(_png(320, 480) + (b"x" * 1024 * 1024))

    assert read_image_dimensions_from_stream(stream, max_bytes=64 * 1024) == (320, 480)
    assert stream.tell() <= 64 * 1024
