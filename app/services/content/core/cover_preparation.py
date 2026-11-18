"""Small cover derivatives built only inside admitted native import workers.

Original images retain their qualified member/object maps. Covers are optional
presentation assets, not new parser/learning identities or another original set.
Unsupported raster formats/oversized pixel work omit variants; disk/publication
failures still fail the candidate rather than activating dangling cover aliases.
"""

from contextlib import ExitStack
import hashlib
from io import BytesIO
import os
from pathlib import Path
import stat
import warnings

from app.content_contracts.cover_variant_schemas import (
    COVER_SOURCE_MAX_BYTES,
    COVER_SOURCE_NAME,
    COVER_VARIANT_MAX_BYTES,
    COVER_VARIANT_SIZES,
    PreparedCoverImage,
    PreparedCoverSource,
    PreparedCoverVariants,
)
from app.content_contracts.content_publication_schemas import (
    ContentResourceSpec,
    WholeObjectDelivery,
)

_MAX_DECODED_PIXELS = 40_000_000


class CoverSourceError(ValueError):
    code = "content.invalid_cover"

    def __init__(self):
        super().__init__(self.code)


def _source_identity(info):
    return (info.st_dev, info.st_ino, info.st_mode, info.st_size, info.st_mtime_ns)


def prepare_cover_source(
    source_path: Path, output_dir: Path
) -> tuple[PreparedCoverSource, PreparedCoverVariants | None]:
    """Preserve an exact standalone original in a caller-admitted workspace.

    No mutable input is reopened for image validation or derivative generation.
    Source and destination directories must remain caller-controlled throughout.
    """
    from PIL import Image

    destination = output_dir / COVER_SOURCE_NAME
    owned = []
    try:
        before = source_path.lstat()
        if not stat.S_ISREG(before.st_mode) or not (
            0 < before.st_size <= COVER_SOURCE_MAX_BYTES
        ):
            raise CoverSourceError()
        # Refuse the complete output set before creating anything, including links.
        for name in (COVER_SOURCE_NAME, "cover-thumb.webp", "cover-large.webp"):
            path = output_dir / name
            if path.exists() or path.is_symlink():
                raise CoverSourceError()
        flags = os.O_RDONLY | getattr(os, "O_BINARY", 0)
        flags |= getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
        with os.fdopen(os.open(source_path, flags), "rb") as original:
            opened = os.fstat(original.fileno())
            if _source_identity(opened) != _source_identity(before):
                raise CoverSourceError()
            digest = hashlib.sha256()
            measured = 0
            with destination.open("xb") as output:
                owned.append(destination)
                while chunk := original.read(64 * 1024):
                    measured += len(chunk)
                    if measured > COVER_SOURCE_MAX_BYTES:
                        raise CoverSourceError()
                    digest.update(chunk)
                    output.write(chunk)
            after = os.fstat(original.fileno())
            if (
                measured != before.st_size
                or _source_identity(after) != _source_identity(opened)
                or after.st_ctime_ns != opened.st_ctime_ns
            ):
                raise CoverSourceError()
        # Compare ctime only within the same stat API (Windows path/fd differ).
        current = source_path.lstat()
        if (
            _source_identity(current) != _source_identity(before)
            or current.st_ctime_ns != before.st_ctime_ns
        ):
            raise CoverSourceError()
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(destination) as image:
                media_type = {
                    "JPEG": "image/jpeg",
                    "PNG": "image/png",
                    "WEBP": "image/webp",
                }.get(image.format)
                if media_type is None:
                    raise CoverSourceError()
                image.verify()
            # verify() alone does not detect truncated JPEG pixel data.
            with Image.open(destination) as image:
                image.load()
        source = PreparedCoverSource(
            sha256=digest.hexdigest(), size_bytes=measured, media_type=media_type
        )
        variants = build_cover_variants(destination, output_dir)
        if variants is not None:
            owned.extend(output_dir / f"{key}.webp" for key, _ in variants.images())
        current = source_path.lstat()
        if (
            _source_identity(current) != _source_identity(before)
            or current.st_ctime_ns != before.st_ctime_ns
        ):
            raise CoverSourceError()
        return source, variants
    except BaseException as exc:
        for path in owned:
            path.unlink(missing_ok=True)
        if isinstance(
            exc,
            (
                OSError,
                ValueError,
                SyntaxError,
                MemoryError,
                Image.DecompressionBombError,
                Image.DecompressionBombWarning,
            ),
        ):
            raise CoverSourceError() from None
        raise


async def publish_cover_source(
    publish, output_dir: Path, source: PreparedCoverSource
) -> tuple[ContentResourceSpec, ContentResourceSpec]:
    """Publish one immutable original with preservation and display aliases."""
    object_id = await publish(
        "cover-source",
        output_dir / COVER_SOURCE_NAME,
        source.media_type,
        source.sha256,
        source.size_bytes,
    )
    return tuple(
        ContentResourceSpec(
            key=key,
            role="cover",
            object_id=object_id,
            media_type=source.media_type,
            delivery=WholeObjectDelivery(),
        )
        for key in ("cover-source", "cover")
    )


def build_cover_variants(source, output_dir: Path) -> PreparedCoverVariants | None:
    """Read a caller-owned file/stream; write two new bounded WebP files.

    The caller owns source validation, the fresh-process RSS guard, and workspace
    admission. No source path, picker name or provider location is persisted.
    """
    from PIL import Image, ImageOps, UnidentifiedImageError

    encoded = {}
    try:
        with ExitStack() as stack:
            image = stack.enter_context(Image.open(source))
            # JPEG can decode directly at lower resolution. Other decoders still
            # require a bounded pixel working set before load/transposition.
            image.draft("RGB", COVER_VARIANT_SIZES["cover-large"])
            if image.width * image.height > _MAX_DECODED_PIXELS:
                return None
            normalized = ImageOps.exif_transpose(image)
            stack.callback(normalized.close)
            if normalized.mode not in {"RGB", "RGBA"}:
                normalized = normalized.convert(
                    "RGBA" if "transparency" in image.info else "RGB"
                )
                stack.callback(normalized.close)
            for key in ("cover-large", "cover-thumb"):
                normalized.thumbnail(COVER_VARIANT_SIZES[key])
                with BytesIO() as output:
                    normalized.save(output, format="WEBP", quality=82, method=4)
                    data = output.getvalue()
                if not 0 < len(data) <= COVER_VARIANT_MAX_BYTES:
                    return None
                encoded[key] = (data, normalized.width, normalized.height)
    except (UnidentifiedImageError, Image.DecompressionBombError, OSError, ValueError):
        return None

    owned = []
    images = {}
    try:
        for key, (data, width, height) in encoded.items():
            path = output_dir / f"{key}.webp"
            with path.open("xb") as output:
                owned.append(path)
                output.write(data)
            images[key] = PreparedCoverImage(
                sha256=hashlib.sha256(data).hexdigest(),
                size_bytes=len(data),
                width=width,
                height=height,
            )
        return PreparedCoverVariants(
            thumb=images["cover-thumb"], large=images["cover-large"]
        )
    except BaseException:
        for path in owned:
            path.unlink(missing_ok=True)
        raise


async def publish_cover_variants(publish, output_dir, variants):
    """Publish all prepared covers before the containing map can activate."""
    resources = []
    if variants is not None:
        for key, image in variants.images():
            object_id = await publish(
                key,
                output_dir / f"{key}.webp",
                "image/webp",
                image.sha256,
                image.size_bytes,
            )
            resources.append(
                ContentResourceSpec(
                    key=key,
                    role="cover",
                    object_id=object_id,
                    media_type="image/webp",
                    delivery=WholeObjectDelivery(),
                )
            )
    return tuple(resources)
