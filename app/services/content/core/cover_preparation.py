"""Small cover derivatives built only inside admitted native import workers.

Original images retain their qualified member/object maps. Covers are optional
presentation assets, not new parser/learning identities or another original set.
Unsupported raster formats/oversized pixel work omit variants; disk/publication
failures still fail the candidate rather than activating dangling cover aliases.
"""

from contextlib import ExitStack
import hashlib
from io import BytesIO
from pathlib import Path

from app.models.content.cover_variant_schemas import (
    COVER_VARIANT_MAX_BYTES,
    COVER_VARIANT_SIZES,
    PreparedCoverImage,
    PreparedCoverVariants,
)
from app.models.content.content_publication_schemas import (
    ContentResourceSpec,
    WholeObjectDelivery,
)

_MAX_DECODED_PIXELS = 40_000_000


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
