from io import BytesIO
from typing import BinaryIO


def read_image_dimensions(data: bytes) -> tuple[int, int] | None:
    try:
        from PIL import Image

        with Image.open(BytesIO(data)) as image:
            return int(image.width), int(image.height)
    except Exception:
        return None


def read_image_dimensions_from_stream(
    stream: BinaryIO,
    *,
    max_bytes: int = 64 * 1024,
) -> tuple[int, int] | None:
    return read_image_dimensions(stream.read(max_bytes))
