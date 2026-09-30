"""Validate owned generated raster files without changing their exact bytes."""

from dataclasses import dataclass
from pathlib import Path
import warnings

from PIL import Image, UnidentifiedImageError

from app.services.core.managed_storage import FileIdentity, fingerprint

MAX_IMAGE_BYTES = 16 * 1024 * 1024
MAX_IMAGE_PIXELS = 40_000_000
IMAGE_WORKSPACE_BYTES = MAX_IMAGE_BYTES + 1024 * 1024
_IMAGE_TYPES = {"PNG": "image/png", "JPEG": "image/jpeg", "WEBP": "image/webp"}


class GeneratedImagePreparationError(ValueError):
    def __init__(self, code: str = "image.invalid_bytes"):
        if code != "image.invalid_bytes":
            raise ValueError("Unknown generated image validation error")
        super().__init__(code)


@dataclass(frozen=True, slots=True)
class PreparedGeneratedImage:
    identity: FileIdentity
    mime_type: str


def validate_generated_image(path: Path) -> PreparedGeneratedImage:
    """Run in the fresh-process supervisor after bounded exclusive staging.

    No re-encoding, resizing or metadata rewriting. The worker's RSS/deadline and
    workspace lease remain active until all native work exits.
    """
    try:
        if not 0 < path.stat().st_size <= MAX_IMAGE_BYTES:
            raise GeneratedImagePreparationError()
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(path) as image:
                if (
                    image.format not in _IMAGE_TYPES
                    or image.width * image.height > MAX_IMAGE_PIXELS
                    or getattr(image, "n_frames", 1) != 1
                ):
                    raise GeneratedImagePreparationError()
                mime_type = _IMAGE_TYPES[image.format]
                image.verify()
            with Image.open(path) as image:
                image.load()
        identity = fingerprint(path)
        if not 0 < identity.size_bytes <= MAX_IMAGE_BYTES:
            raise GeneratedImagePreparationError()
        return PreparedGeneratedImage(identity, mime_type)
    except (
        OSError,
        ValueError,
        UnidentifiedImageError,
        Image.DecompressionBombWarning,
        Image.DecompressionBombError,
    ):
        raise GeneratedImagePreparationError() from None
