from io import BytesIO
from pathlib import Path
from uuid import UUID, uuid4

from PIL import Image, ImageOps, UnidentifiedImageError

from app.config import settings

MAX_AVATAR_BYTES = 5 * 1024 * 1024
MAX_AVATAR_PIXELS = 40_000_000
AVATAR_SIZE = 512
ALLOWED_AVATAR_FORMATS = {"JPEG", "PNG", "WEBP"}


class InvalidAvatarError(ValueError):
    pass


def avatar_directory() -> Path:
    path = settings.home_dir / "avatars"
    path.mkdir(parents=True, exist_ok=True)
    return path


def avatar_path(avatar_key: str) -> Path:
    try:
        normalized_key = str(UUID(avatar_key))
    except (ValueError, AttributeError) as exc:
        raise InvalidAvatarError("Invalid avatar identifier") from exc
    return avatar_directory() / f"{normalized_key}.webp"


def save_avatar(image_bytes: bytes) -> str:
    if not image_bytes:
        raise InvalidAvatarError("Choose a non-empty image")
    if len(image_bytes) > MAX_AVATAR_BYTES:
        raise InvalidAvatarError("Avatar image must be 5 MB or smaller")

    try:
        with Image.open(BytesIO(image_bytes)) as source:
            if source.format not in ALLOWED_AVATAR_FORMATS:
                raise InvalidAvatarError("Avatar must be a JPEG, PNG, or WebP image")
            if source.width * source.height > MAX_AVATAR_PIXELS:
                raise InvalidAvatarError("Avatar image dimensions are too large")

            image = ImageOps.exif_transpose(source)
            image.load()
            output_mode = "RGBA" if "A" in image.getbands() else "RGB"
            image = ImageOps.fit(
                image.convert(output_mode),
                (AVATAR_SIZE, AVATAR_SIZE),
                method=Image.Resampling.LANCZOS,
            )
    except InvalidAvatarError:
        raise
    except (Image.DecompressionBombError, UnidentifiedImageError, OSError) as exc:
        raise InvalidAvatarError("Avatar must be a valid JPEG, PNG, or WebP image") from exc

    avatar_key = str(uuid4())
    destination = avatar_path(avatar_key)
    temporary = destination.with_name(f".{destination.name}.tmp")
    try:
        image.save(temporary, format="WEBP", quality=88, method=6)
        temporary.replace(destination)
    finally:
        temporary.unlink(missing_ok=True)
        image.close()
    return avatar_key


def delete_avatar(avatar_key: str | None) -> None:
    if not avatar_key:
        return
    try:
        avatar_path(avatar_key).unlink(missing_ok=True)
    except (InvalidAvatarError, OSError):
        return
