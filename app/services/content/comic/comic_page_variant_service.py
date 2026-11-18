from __future__ import annotations

import hashlib
import os
import time
import re
from dataclasses import dataclass
from io import BytesIO
from pathlib import Path

from PIL import Image, ImageOps

from app.config import settings
from app.services.content.core.resource_paths import content_paths
from app.services.content_providers.comic.types import ComicManifest, ComicPageEntry


COMIC_PAGE_VARIANT_GENERATOR = "comic-page-variant-v1"
SUPPORTED_OUTPUT_FORMATS = {"webp", "jpeg"}


@dataclass(frozen=True)
class ComicPageCacheCleanupStats:
    scanned_files: int = 0
    deleted_files: int = 0
    deleted_bytes: int = 0
    retained_bytes: int = 0


@dataclass(frozen=True)
class ComicPageVariantConfig:
    max_width: int
    output_format: str
    quality: int
    cache_enabled: bool

    @property
    def extension(self) -> str:
        return "jpg" if self.output_format == "jpeg" else self.output_format

    @property
    def media_type(self) -> str:
        return "image/jpeg" if self.output_format == "jpeg" else "image/webp"

    @property
    def pillow_format(self) -> str:
        return "JPEG" if self.output_format == "jpeg" else "WEBP"


def get_optimized_comic_page_asset(
    manifest: ComicManifest,
    page: ComicPageEntry,
    original_data: bytes,
    original_media_type: str,
) -> tuple[bytes, str]:
    if not bool(settings.COMIC_PAGE_OPTIMIZATION_ENABLED):
        return original_data, original_media_type

    config = _current_config()
    cache_path = _safe_page_variant_cache_path(manifest, page, config)
    if config.cache_enabled and cache_path is not None and cache_path.is_file():
        data = cache_path.read_bytes()
        _refresh_cache_file_mtime(cache_path)
        return data, config.media_type

    try:
        optimized = _build_optimized_page_bytes(original_data, config)
    except Exception:
        return original_data, original_media_type

    if len(optimized) >= len(original_data):
        return original_data, original_media_type

    if config.cache_enabled and cache_path is not None:
        cache_path.parent.mkdir(parents=True, exist_ok=True)
        if not cache_path.is_file():
            cache_path.write_bytes(optimized)
    return optimized, config.media_type


def cleanup_comic_page_cache(
    *,
    max_age_days: int | None = None,
    max_bytes: int | None = None,
    now: float | None = None,
) -> ComicPageCacheCleanupStats:
    root = content_paths.comic_page_cache
    if not root.exists():
        return ComicPageCacheCleanupStats()

    current_time = time.time() if now is None else now
    age_days = (
        int(settings.COMIC_PAGE_CACHE_MAX_AGE_DAYS or 0)
        if max_age_days is None
        else int(max_age_days or 0)
    )
    byte_cap = (
        int(settings.COMIC_PAGE_CACHE_MAX_BYTES or 0)
        if max_bytes is None
        else int(max_bytes or 0)
    )

    entries = _collect_cache_files(root)
    scanned_files = len(entries)
    deleted_files = 0
    deleted_bytes = 0
    retained: list[tuple[Path, int, float]] = []
    cutoff = current_time - age_days * 24 * 60 * 60 if age_days > 0 else None

    for path, size, mtime in entries:
        if cutoff is not None and mtime < cutoff:
            if _delete_cache_file(path):
                deleted_files += 1
                deleted_bytes += size
            continue
        retained.append((path, size, mtime))

    retained_bytes = sum(size for _path, size, _mtime in retained)
    if byte_cap > 0 and retained_bytes > byte_cap:
        for path, size, _mtime in sorted(
            retained, key=lambda item: (item[2], str(item[0]))
        ):
            if retained_bytes <= byte_cap:
                break
            if _delete_cache_file(path):
                deleted_files += 1
                deleted_bytes += size
                retained_bytes -= size

    _remove_empty_cache_dirs(root)
    return ComicPageCacheCleanupStats(
        scanned_files=scanned_files,
        deleted_files=deleted_files,
        deleted_bytes=deleted_bytes,
        retained_bytes=retained_bytes,
    )


def _current_config() -> ComicPageVariantConfig:
    output_format = (
        str(settings.COMIC_PAGE_OPTIMIZATION_FORMAT or "webp").strip().lower()
    )
    if output_format in {"jpg", "jpeg"}:
        output_format = "jpeg"
    if output_format not in SUPPORTED_OUTPUT_FORMATS:
        output_format = "webp"
    return ComicPageVariantConfig(
        max_width=max(int(settings.COMIC_PAGE_OPTIMIZATION_MAX_WIDTH or 0), 0),
        output_format=output_format,
        quality=max(1, min(100, int(settings.COMIC_PAGE_OPTIMIZATION_QUALITY or 80))),
        cache_enabled=bool(settings.COMIC_PAGE_OPTIMIZATION_CACHE_ENABLED),
    )


def _build_optimized_page_bytes(
    image_data: bytes,
    config: ComicPageVariantConfig,
) -> bytes:
    with Image.open(BytesIO(image_data)) as image:
        normalized = ImageOps.exif_transpose(image)
        if config.max_width > 0 and normalized.width > config.max_width:
            ratio = config.max_width / normalized.width
            target_height = max(1, round(normalized.height * ratio))
            normalized = normalized.resize(
                (config.max_width, target_height),
                Image.Resampling.LANCZOS,
            )
        if config.output_format == "jpeg":
            normalized = _jpeg_ready_image(normalized)
        elif normalized.mode not in {"RGB", "RGBA"}:
            normalized = normalized.convert("RGBA" if "A" in normalized.mode else "RGB")
        output = BytesIO()
        save_options = {"quality": config.quality}
        if config.output_format == "webp":
            save_options["method"] = 4
        normalized.save(output, format=config.pillow_format, **save_options)
        return output.getvalue()


def _collect_cache_files(root: Path) -> list[tuple[Path, int, float]]:
    entries: list[tuple[Path, int, float]] = []
    for path in root.rglob("*"):
        try:
            if not path.is_file():
                continue
            stat = path.stat()
        except OSError:
            continue
        entries.append((path, int(stat.st_size), float(stat.st_mtime)))
    return entries


def _delete_cache_file(path: Path) -> bool:
    try:
        path.unlink()
        return True
    except FileNotFoundError:
        return False
    except OSError:
        return False


def _remove_empty_cache_dirs(root: Path) -> None:
    if not root.exists():
        return
    directories = [path for path in root.rglob("*") if path.is_dir()]
    for directory in sorted(
        directories, key=lambda path: len(path.parts), reverse=True
    ):
        try:
            directory.rmdir()
        except OSError:
            continue


def _refresh_cache_file_mtime(path: Path) -> None:
    try:
        now = time.time()
        os.utime(path, (now, now))
    except OSError:
        return


def _jpeg_ready_image(image: Image.Image) -> Image.Image:
    if image.mode == "RGB":
        return image
    if image.mode == "RGBA":
        background = Image.new("RGB", image.size, "white")
        background.paste(image, mask=image.getchannel("A"))
        return background
    return image.convert("RGB")


def _safe_page_variant_cache_path(
    manifest: ComicManifest,
    page: ComicPageEntry,
    config: ComicPageVariantConfig,
) -> Path | None:
    fingerprint = _variant_set_fingerprint(manifest, config)
    asset_key = (
        f"comic/{_safe_cache_segment(manifest.item_id)}/"
        f"{fingerprint}/pages/{_page_cache_filename(page, config)}"
    )
    relative = Path(asset_key)
    if relative.is_absolute() or any(part in {"", ".."} for part in relative.parts):
        return None
    root = content_paths.comic_page_cache.resolve()
    target = (root / relative).resolve()
    try:
        target.relative_to(root)
    except ValueError:
        return None
    return target


def _variant_set_fingerprint(
    manifest: ComicManifest,
    config: ComicPageVariantConfig,
) -> str:
    fingerprint = manifest.fingerprint
    value = "|".join(
        [
            COMIC_PAGE_VARIANT_GENERATOR,
            fingerprint.document_revision,
            fingerprint.resolved_path,
            str(fingerprint.size_bytes),
            str(fingerprint.modified_ns),
            manifest.item_id,
            str(config.max_width),
            config.output_format,
            str(config.quality),
        ]
    )
    return hashlib.sha256(value.encode("utf-8")).hexdigest()[:24]


def _safe_cache_segment(value: str) -> str:
    return re.sub(r"[^A-Za-z0-9._-]", "_", value).strip("._") or "comic"


def _page_cache_filename(page: ComicPageEntry, config: ComicPageVariantConfig) -> str:
    return f"{max(int(page.index), 0):04d}.{config.extension}"
