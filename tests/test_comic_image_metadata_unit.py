from io import BytesIO

from PIL import Image

from app.services.content_providers.comic.image_metadata import read_image_dimensions


def _png(width: int, height: int) -> bytes:
    image = Image.new("RGB", (width, height), color="white")
    buffer = BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


def test_read_image_dimensions_returns_size():
    assert read_image_dimensions(_png(320, 480)) == (320, 480)


def test_read_image_dimensions_returns_none_for_invalid_image():
    assert read_image_dimensions(b"not image") is None
