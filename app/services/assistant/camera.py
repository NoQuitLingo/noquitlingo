"""Accept only small JPEG frames. No files, EXIF, frame history, or billing estimates."""

import base64
import binascii
from io import BytesIO

from PIL import Image

from app.models.assistant import CAMERA_LIMITS


def prepare_jpeg(encoded: str) -> bytes:
    try:
        data = base64.b64decode(encoded, validate=True)
        if not 0 < len(data) <= CAMERA_LIMITS.max_bytes:
            raise ValueError
        with Image.open(BytesIO(data), formats=["JPEG"]) as src:
            if max(src.size) > CAMERA_LIMITS.max_edge:
                raise ValueError
            # Forward pixels only, never embedded location, thumbnails or trailing data.
            with src.convert("RGB") as pixels, BytesIO() as clean:
                pixels.info.clear()
                pixels.save(clean, format="JPEG", quality=65)
                if clean.tell() > CAMERA_LIMITS.max_bytes:
                    raise ValueError
                return clean.getvalue()
    except (ValueError, binascii.Error, OSError, SyntaxError, Image.DecompressionBombError):
        raise ValueError("invalid_camera_frame") from None
