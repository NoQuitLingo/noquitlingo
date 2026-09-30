"""Path-only, bounded avatar normalization in an owned fresh worker.

Only normalized WebP bytes are durable. The received image and all raster work
belong to the caller's admitted workspace; no user filename becomes an identity.
"""

from contextlib import ExitStack
from pathlib import Path
from typing import BinaryIO

from PIL import Image, ImageOps, UnidentifiedImageError

from app.services.core.managed_storage import FileIdentity, fingerprint

MAX_AVATAR_BYTES = 5 * 1024 * 1024
MAX_AVATAR_PIXELS = 40_000_000
MAX_NORMALIZED_AVATAR_BYTES = 2 * 1024 * 1024
AVATAR_SIZE = 512
AVATAR_WORKSPACE_BYTES = 16 * 1024 * 1024


class AvatarPreparationError(ValueError):
    """Finite validation codes; native exception messages never cross the API."""


def stage_avatar(source: BinaryIO, destination: Path) -> None:
    """Copy at most the accepted input bound, outside SQL and the event loop."""
    source.seek(0)
    size = 0
    with destination.open("xb") as output:
        while chunk := source.read(min(64 * 1024, MAX_AVATAR_BYTES + 1 - size)):
            size += len(chunk)
            if size > MAX_AVATAR_BYTES:
                raise AvatarPreparationError("avatar.too_large")
            output.write(chunk)
    if size == 0:
        raise AvatarPreparationError("avatar.invalid_image")


def prepare_avatar(source_path: Path, destination: Path) -> FileIdentity:
    """Run only through the fresh-process supervisor with the workspace lease."""
    if not 0 < source_path.stat().st_size <= MAX_AVATAR_BYTES:
        raise AvatarPreparationError("avatar.too_large")
    with ExitStack() as images:
        try:
            source = images.enter_context(Image.open(source_path))
            if source.format not in {"JPEG", "PNG", "WEBP"} or (
                source.width * source.height > MAX_AVATAR_PIXELS
            ):
                raise AvatarPreparationError("avatar.invalid_image")
            oriented = ImageOps.exif_transpose(source)
            images.callback(oriented.close)
            mode = "RGBA" if "A" in oriented.getbands() else "RGB"
            converted = oriented.convert(mode)
            images.callback(converted.close)
            output = ImageOps.fit(
                converted,
                (AVATAR_SIZE, AVATAR_SIZE),
                method=Image.Resampling.LANCZOS,
            )
            images.callback(output.close)
        except (Image.DecompressionBombError, UnidentifiedImageError, OSError) as exc:
            raise AvatarPreparationError("avatar.invalid_image") from exc
        # Release full-size rasters before the WebP encoder runs. Output IO
        # failures are not invalid user images and must not replace the old link.
        source.close()
        oriented.close()
        converted.close()
        with destination.open("xb") as target:
            output.save(target, format="WEBP", quality=88, method=6)
    identity = fingerprint(destination)
    if not 0 < identity.size_bytes <= MAX_NORMALIZED_AVATAR_BYTES:
        raise AvatarPreparationError("avatar.invalid_image")
    return identity
