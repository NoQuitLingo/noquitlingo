from __future__ import annotations

import hashlib
import json
import math
import re
import shutil
import struct
import unicodedata
import wave
from dataclasses import dataclass
from pathlib import Path, PurePosixPath
from typing import Any
from zipfile import BadZipFile, ZipFile, ZipInfo

from mutagen.mp3 import MP3, HeaderNotFoundError
from mutagen.mp4 import MP4, MP4StreamInfoError
from PIL import Image, UnidentifiedImageError

from app.services.content_providers.audiobook_provider import M4BChapterParser

_AUDIO_EXTENSIONS = {".mp3", ".m4a", ".m4b", ".wav"}
_UNSUPPORTED_AUDIO_EXTENSIONS = {
    ".aa",
    ".aac",
    ".aax",
    ".alac",
    ".flac",
    ".m4p",
    ".mp4",
    ".oga",
    ".ogg",
    ".opus",
    ".wma",
}
_SUBTITLE_EXTENSIONS = {".srt", ".vtt", ".lrc"}
_COVER_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp"}
_JUNK_NAMES = {".ds_store", "thumbs.db", "desktop.ini"}
_CONTROL_RE = re.compile(r"[\x00-\x1f\x7f]")
_NATURAL_RE = re.compile(r"(\d+)")
_DRIVE_RE = re.compile(r"^[A-Za-z]:")
_SRT_TIME_RE = re.compile(
    r"(?P<start>\d{1,2}:\d{2}:\d{2}[,.]\d{1,3})\s*-->\s*"
    r"(?P<end>\d{1,2}:\d{2}:\d{2}[,.]\d{1,3})"
)
_VTT_TIME_RE = re.compile(
    r"(?P<start>(?:\d{1,2}:)?\d{2}:\d{2}\.\d{1,3})\s*-->\s*"
    r"(?P<end>(?:\d{1,2}:)?\d{2}:\d{2}\.\d{1,3})"
)
_LRC_TIME_RE = re.compile(
    r"\[(?P<minutes>\d{1,3}):(?P<seconds>\d{2})(?:[.:](?P<fraction>\d{1,3}))?\]"
)
_FINGERPRINT_DOMAIN = b"lumoralingo:audiobook-package:v1\x00"
_MANIFEST_VERSION = 1
_MAX_METADATA_BYTES = 64 * 1024
_MAX_SUBTITLE_BYTES = 8 * 1024 * 1024
_MAX_COVER_BYTES = 20 * 1024 * 1024
_MAX_COVER_PIXELS = 100_000_000
_MAX_TEXT_LENGTHS = {
    "title": 200,
    "author": 200,
    "narrator": 200,
    "description": 4000,
}
_PCM_SUBFORMAT_GUID = bytes.fromhex("0100000000001000800000aa00389b71")


class AudiobookPackageError(ValueError):
    def __init__(self, code: str):
        self.code = code
        super().__init__(code)


@dataclass(frozen=True, slots=True)
class AudiobookPackageFile:
    relative_path: str
    physical_path: str
    size_bytes: int


@dataclass(frozen=True, slots=True)
class ValidatedAudiobookPackage:
    fingerprint: str
    size_bytes: int
    title: str
    author: str | None
    narrator: str | None
    description: str | None
    track_count: int
    physical_audio_count: int
    manifest_sha256: str | None = None
    manifest_size: int | None = None


@dataclass(frozen=True, slots=True)
class AudiobookPackageValidationResult:
    package: ValidatedAudiobookPackage | None = None
    error_code: str | None = None
    retryable: bool = False

    @property
    def ok(self) -> bool:
        return self.package is not None and self.error_code is None


@dataclass(frozen=True, slots=True)
class _SourceEntry:
    path: str
    physical_path: Path
    size_bytes: int


@dataclass(frozen=True, slots=True)
class _AudioInfo:
    duration: float
    codec: str
    media_type: str
    title: str | None
    author: str | None
    narrator: str | None
    description: str | None
    chapters: tuple[dict[str, Any], ...]
    cover_bytes: bytes | None
    cover_extension: str | None


def _normalize_path(raw_path: str) -> str:
    raw = str(raw_path or "").replace("\\", "/")
    if not raw or raw.startswith("/") or _DRIVE_RE.match(raw):
        raise AudiobookPackageError("content_upload.unsafe_archive")
    if raw.endswith("/"):
        raw = raw[:-1]
    raw_parts = raw.split("/")
    if not raw_parts or any(part in {"", ".", ".."} for part in raw_parts):
        raise AudiobookPackageError("content_upload.unsafe_archive")
    parts = []
    for part in raw_parts:
        normalized = unicodedata.normalize("NFC", part)
        if _CONTROL_RE.search(normalized):
            raise AudiobookPackageError("content_upload.unsafe_archive")
        normalized = normalized.strip()
        if not normalized or normalized in {".", ".."}:
            raise AudiobookPackageError("content_upload.unsafe_archive")
        parts.append(normalized)
    value = "/".join(parts)
    if len(value) > 1024:
        raise AudiobookPackageError("content_upload.unsafe_archive")
    return value


def normalize_audiobook_relative_path(raw_path: str) -> str:
    """Normalize a client manifest path using the package validator contract."""

    return _normalize_path(raw_path)


def _is_junk(path: str) -> bool:
    parts = PurePosixPath(path).parts
    return any(part.casefold() == "__macosx" for part in parts) or (
        bool(parts) and parts[-1].casefold() in _JUNK_NAMES
    )


def _entry_kind(path: str) -> str | None:
    suffix = PurePosixPath(path).suffix.casefold()
    if suffix in _AUDIO_EXTENSIONS:
        return "audio"
    if suffix in _UNSUPPORTED_AUDIO_EXTENSIONS:
        return "unsupported_audio"
    if suffix in _SUBTITLE_EXTENSIONS:
        return "subtitle"
    if suffix in _COVER_EXTENSIONS:
        return "image"
    if PurePosixPath(path).name.casefold() == "metadata.json":
        return "metadata"
    return None


def _strip_common_wrapper(entries: list[_SourceEntry]) -> list[_SourceEntry]:
    if not entries:
        return entries
    split = [PurePosixPath(entry.path).parts for entry in entries]
    if not all(len(parts) > 1 for parts in split):
        return entries
    first = split[0][0]
    if not all(parts[0] == first for parts in split):
        return entries
    return [
        _SourceEntry(
            path="/".join(parts[1:]),
            physical_path=entry.physical_path,
            size_bytes=entry.size_bytes,
        )
        for entry, parts in zip(entries, split, strict=True)
    ]


def _natural_component(value: str) -> tuple[tuple[int, object, object], ...]:
    pieces: list[tuple[int, object, object]] = []
    for part in _NATURAL_RE.split(value.casefold()):
        if not part:
            continue
        if part.isdigit():
            pieces.append((0, int(part), len(part)))
        else:
            pieces.append((1, part, part))
    return tuple(pieces)


def _natural_path_key(value: str) -> tuple[Any, ...]:
    path = PurePosixPath(value)
    return tuple(_natural_component(part) for part in path.parts) + (
        value.casefold(),
        value,
    )


def _safe_text(value: object, *, max_length: int) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str):
        raise AudiobookPackageError("content_upload.invalid_metadata")
    normalized = unicodedata.normalize("NFKC", value)
    normalized = _CONTROL_RE.sub("", normalized)
    normalized = re.sub(r"\s+", " ", normalized).strip()
    if not normalized:
        return None
    if len(normalized) > max_length:
        raise AudiobookPackageError("content_upload.invalid_metadata")
    return normalized


def _fallback_title(name: str) -> str:
    basename = PurePosixPath(str(name or "").replace("\\", "/")).name
    stem = Path(basename).stem if Path(basename).suffix else basename
    try:
        normalized = _safe_text(stem, max_length=200)
    except AudiobookPackageError:
        normalized = None
    return normalized or "Untitled audiobook"


def _extract_zip(
    package_path: Path,
    *,
    extract_root: Path,
    max_bytes: int,
    max_entries: int,
    max_ratio: int,
) -> list[_SourceEntry]:
    try:
        archive = ZipFile(package_path)
    except (BadZipFile, OSError) as exc:
        raise AudiobookPackageError("content_upload.invalid_audiobook_package") from exc

    with archive:
        infos = archive.infolist()
        if len(infos) > max_entries:
            raise AudiobookPackageError("content_upload.too_many_files")
        total_expanded = 0
        normalized_seen: set[str] = set()
        folded_seen: set[str] = set()
        selected: list[tuple[ZipInfo, str]] = []
        for info in infos:
            normalized = _normalize_path(info.filename)
            if info.is_dir():
                continue
            if normalized in normalized_seen or normalized.casefold() in folded_seen:
                raise AudiobookPackageError("content_upload.unsafe_archive")
            normalized_seen.add(normalized)
            folded_seen.add(normalized.casefold())
            mode = (info.external_attr >> 16) & 0o170000
            if mode == 0o120000 or info.flag_bits & 0x1:
                raise AudiobookPackageError("content_upload.unsafe_archive")
            total_expanded += int(info.file_size)
            if total_expanded > max_bytes:
                raise AudiobookPackageError("content_upload.too_large")
            compressed = max(1, int(info.compress_size))
            if info.file_size > 1024 * 1024 and info.file_size / compressed > max_ratio:
                raise AudiobookPackageError("content_upload.unsafe_archive")
            if _is_junk(normalized):
                continue
            kind = _entry_kind(normalized)
            if kind == "unsupported_audio":
                raise AudiobookPackageError("content_upload.unsupported_audio_format")
            if kind is not None:
                selected.append((info, normalized))

        if not selected:
            raise AudiobookPackageError("content_upload.invalid_audiobook_package")
        extract_root.mkdir(parents=True, exist_ok=False)
        result: list[_SourceEntry] = []
        for ordinal, (info, normalized) in enumerate(selected):
            destination = extract_root / f"{ordinal:06d}.source"
            try:
                with (
                    archive.open(info, "r") as source,
                    destination.open("xb") as output,
                ):
                    shutil.copyfileobj(source, output, length=1024 * 1024)
            except (BadZipFile, OSError, RuntimeError) as exc:
                raise AudiobookPackageError(
                    "content_upload.invalid_audiobook_package"
                ) from exc
            if destination.stat().st_size != int(info.file_size):
                raise AudiobookPackageError("content_upload.invalid_audiobook_package")
            result.append(
                _SourceEntry(
                    path=normalized,
                    physical_path=destination,
                    size_bytes=int(info.file_size),
                )
            )
        return result


def _collect_entries(
    files: list[AudiobookPackageFile],
    *,
    input_kind: str,
    work_dir: Path,
    max_bytes: int,
    max_entries: int,
    max_ratio: int,
) -> list[_SourceEntry]:
    if input_kind == "zip":
        if len(files) != 1 or Path(files[0].relative_path).suffix.casefold() != ".zip":
            raise AudiobookPackageError("content_upload.invalid_audiobook_package")
        package = Path(files[0].physical_path)
        if not package.is_file() or package.stat().st_size != files[0].size_bytes:
            raise AudiobookPackageError("content_upload.invalid_audiobook_package")
        return _extract_zip(
            package,
            extract_root=work_dir / ".source",
            max_bytes=max_bytes,
            max_entries=max_entries,
            max_ratio=max_ratio,
        )

    entries: list[_SourceEntry] = []
    seen: set[str] = set()
    folded: set[str] = set()
    total = 0
    for item in files:
        normalized = _normalize_path(item.relative_path)
        if normalized in seen or normalized.casefold() in folded:
            raise AudiobookPackageError("content_upload.unsafe_archive")
        seen.add(normalized)
        folded.add(normalized.casefold())
        physical = Path(item.physical_path)
        if not physical.is_file() or physical.stat().st_size != item.size_bytes:
            raise AudiobookPackageError("content_upload.invalid_audiobook_package")
        total += int(item.size_bytes)
        if total > max_bytes:
            raise AudiobookPackageError("content_upload.too_large")
        if _is_junk(normalized):
            continue
        kind = _entry_kind(normalized)
        if kind == "unsupported_audio":
            raise AudiobookPackageError("content_upload.unsupported_audio_format")
        if kind is not None:
            entries.append(
                _SourceEntry(
                    path=normalized,
                    physical_path=physical,
                    size_bytes=int(item.size_bytes),
                )
            )
    return entries


def _first_tag(tags: Any, keys: tuple[str, ...]) -> str | None:
    if not tags:
        return None
    for key in keys:
        value = tags.get(key)
        if not value:
            continue
        if isinstance(value, (list, tuple)):
            value = value[0] if value else None
        if hasattr(value, "text"):
            text = getattr(value, "text")
            value = text[0] if isinstance(text, list) and text else text
        if value is not None:
            try:
                return _safe_text(str(value), max_length=200)
            except AudiobookPackageError:
                return None
    return None


def _validated_chapters(
    raw: list[tuple[float, str]], *, duration: float
) -> tuple[dict[str, Any], ...]:
    if not raw:
        return ()
    starts = [item[0] for item in raw]
    if (
        not all(math.isfinite(start) and 0 <= start < duration for start in starts)
        or starts != sorted(starts)
        or len(set(starts)) != len(starts)
    ):
        return ()
    chapters = []
    for index, (start, title) in enumerate(raw):
        end = starts[index + 1] if index + 1 < len(starts) else duration
        if end <= start:
            return ()
        chapters.append(
            {
                "title": _safe_text(title, max_length=200) or f"Chapter {index + 1}",
                "start_time": float(start),
                "end_time": float(end),
            }
        )
    return tuple(chapters)


def _inspect_mp3(path: Path) -> _AudioInfo:
    try:
        media = MP3(path)
    except (HeaderNotFoundError, OSError, ValueError) as exc:
        raise AudiobookPackageError("content_upload.invalid_audio") from exc
    info = media.info
    if getattr(info, "layer", None) != 3:
        raise AudiobookPackageError("content_upload.audio_format_mismatch")
    duration = float(getattr(info, "length", 0) or 0)
    if not math.isfinite(duration) or duration <= 0:
        raise AudiobookPackageError("content_upload.invalid_audio")
    tags = media.tags
    cover_bytes = None
    cover_extension = None
    if tags:
        pictures = tags.getall("APIC")
        if pictures:
            cover_bytes = bytes(pictures[0].data)
            mime = str(getattr(pictures[0], "mime", "")).casefold()
            cover_extension = ".png" if mime == "image/png" else ".jpg"
    return _AudioInfo(
        duration=duration,
        codec="mp3",
        media_type="audio/mpeg",
        title=_first_tag(tags, ("TALB", "TIT2")),
        author=_first_tag(tags, ("TPE1", "TPE2")),
        narrator=_first_tag(tags, ("TPE2",)),
        description=_first_tag(tags, ("COMM::eng", "COMM::XXX")),
        chapters=(),
        cover_bytes=cover_bytes,
        cover_extension=cover_extension,
    )


def _inspect_mp4(path: Path) -> _AudioInfo:
    try:
        media = MP4(path)
    except (MP4StreamInfoError, OSError, ValueError, KeyError) as exc:
        raise AudiobookPackageError("content_upload.invalid_audio") from exc
    codec = str(getattr(media.info, "codec", "") or "")
    if codec == "enca":
        raise AudiobookPackageError("content_upload.protected_audio")
    if codec == "alac":
        raise AudiobookPackageError("content_upload.unsupported_audio_format")
    if codec != "mp4a.40.2":
        raise AudiobookPackageError("content_upload.audio_format_mismatch")
    duration = float(getattr(media.info, "length", 0) or 0)
    channels = int(getattr(media.info, "channels", 0) or 0)
    sample_rate = int(getattr(media.info, "sample_rate", 0) or 0)
    if (
        not math.isfinite(duration)
        or duration <= 0
        or channels not in {1, 2}
        or not 8_000 <= sample_rate <= 192_000
    ):
        raise AudiobookPackageError("content_upload.invalid_audio")
    tags = media.tags
    raw_chapters: list[tuple[float, str]] = []
    if media.chapters:
        raw_chapters = [
            (float(chapter.start), str(chapter.title or ""))
            for chapter in media.chapters
        ]
    chapters = _validated_chapters(raw_chapters, duration=duration)
    if not chapters:
        quicktime = M4BChapterParser(path).parse()
        chapters = _validated_chapters(
            [
                (
                    float(chapter.get("start_time") or 0),
                    str(chapter.get("title") or ""),
                )
                for chapter in quicktime
            ],
            duration=duration,
        )
    cover_bytes = None
    cover_extension = None
    if tags:
        covers = tags.get("covr") or []
        if covers:
            cover = covers[0]
            cover_bytes = bytes(cover)
            image_format = int(getattr(cover, "imageformat", 0) or 0)
            cover_extension = ".png" if image_format == 14 else ".jpg"
    return _AudioInfo(
        duration=duration,
        codec="aac_lc",
        media_type="audio/mp4",
        title=_first_tag(tags, ("\xa9alb", "\xa9nam")),
        author=_first_tag(tags, ("aART", "\xa9ART")),
        narrator=_first_tag(tags, ("\xa9nrt",)),
        description=_first_tag(tags, ("desc", "ldes", "\xa9cmt")),
        chapters=chapters,
        cover_bytes=cover_bytes,
        cover_extension=cover_extension,
    )


def _inspect_wav(path: Path) -> _AudioInfo:
    payload_size = path.stat().st_size
    with path.open("rb") as stream:
        header = stream.read(12)
        if len(header) != 12 or header[:4] != b"RIFF" or header[8:] != b"WAVE":
            raise AudiobookPackageError("content_upload.audio_format_mismatch")
        declared_riff_size = struct.unpack("<I", header[4:8])[0] + 8
        if declared_riff_size > payload_size:
            raise AudiobookPackageError("content_upload.invalid_audio")
        fmt: bytes | None = None
        data_size: int | None = None
        while stream.tell() + 8 <= payload_size:
            chunk_header = stream.read(8)
            chunk_id = chunk_header[:4]
            chunk_size = struct.unpack("<I", chunk_header[4:])[0]
            chunk_start = stream.tell()
            chunk_end = chunk_start + chunk_size
            if chunk_end > payload_size:
                raise AudiobookPackageError("content_upload.invalid_audio")
            if chunk_id == b"fmt ":
                fmt = stream.read(chunk_size)
            elif chunk_id == b"data":
                data_size = chunk_size
                stream.seek(chunk_size, 1)
            else:
                stream.seek(chunk_size, 1)
            if chunk_size % 2:
                if stream.tell() >= payload_size:
                    raise AudiobookPackageError("content_upload.invalid_audio")
                stream.seek(1, 1)
        if fmt is None or data_size is None or len(fmt) < 16:
            raise AudiobookPackageError("content_upload.invalid_audio")

    format_tag, channels, sample_rate, byte_rate, block_align, bits = struct.unpack(
        "<HHIIHH", fmt[:16]
    )
    if format_tag == 0xFFFE:
        if len(fmt) < 40 or fmt[24:40] != _PCM_SUBFORMAT_GUID:
            raise AudiobookPackageError("content_upload.unsupported_audio_format")
    elif format_tag != 1:
        raise AudiobookPackageError("content_upload.unsupported_audio_format")
    if (
        channels not in {1, 2}
        or bits not in {8, 16, 24, 32}
        or not 8_000 <= sample_rate <= 192_000
        or block_align != channels * ((bits + 7) // 8)
        or byte_rate != sample_rate * block_align
        or data_size <= 0
        or data_size % block_align != 0
    ):
        raise AudiobookPackageError("content_upload.invalid_audio")
    duration = data_size / byte_rate
    if not math.isfinite(duration) or duration <= 0:
        raise AudiobookPackageError("content_upload.invalid_audio")
    # wave performs an independent structural parse for ordinary PCM files.
    try:
        with wave.open(str(path), "rb") as reader:
            if reader.getnframes() <= 0:
                raise AudiobookPackageError("content_upload.invalid_audio")
    except wave.Error:
        if format_tag != 0xFFFE:
            raise AudiobookPackageError("content_upload.invalid_audio") from None
    return _AudioInfo(
        duration=duration,
        codec=f"pcm_s{bits}le",
        media_type="audio/wav",
        title=None,
        author=None,
        narrator=None,
        description=None,
        chapters=(),
        cover_bytes=None,
        cover_extension=None,
    )


def _inspect_audio(entry: _SourceEntry) -> _AudioInfo:
    suffix = PurePosixPath(entry.path).suffix.casefold()
    if suffix == ".mp3":
        return _inspect_mp3(entry.physical_path)
    if suffix in {".m4a", ".m4b"}:
        return _inspect_mp4(entry.physical_path)
    if suffix == ".wav":
        return _inspect_wav(entry.physical_path)
    raise AudiobookPackageError("content_upload.unsupported_audio_format")


def _timestamp_seconds(value: str) -> float:
    parts = value.replace(",", ".").split(":")
    try:
        if len(parts) == 3:
            hours, minutes, seconds = parts
        elif len(parts) == 2:
            hours, minutes, seconds = "0", parts[0], parts[1]
        else:
            raise ValueError
        result = int(hours) * 3600 + int(minutes) * 60 + float(seconds)
    except (TypeError, ValueError) as exc:
        raise AudiobookPackageError("content_upload.invalid_audiobook_package") from exc
    if not math.isfinite(result) or result < 0:
        raise AudiobookPackageError("content_upload.invalid_audiobook_package")
    return result


def _validate_subtitle(entry: _SourceEntry) -> None:
    if entry.size_bytes > _MAX_SUBTITLE_BYTES:
        raise AudiobookPackageError("content_upload.invalid_audiobook_package")
    try:
        content = entry.physical_path.read_text(encoding="utf-8-sig")
    except (OSError, UnicodeDecodeError) as exc:
        raise AudiobookPackageError("content_upload.invalid_audiobook_package") from exc
    suffix = PurePosixPath(entry.path).suffix.casefold()
    timings: list[tuple[float, float]] = []
    if suffix == ".srt":
        timings = [
            (_timestamp_seconds(match["start"]), _timestamp_seconds(match["end"]))
            for match in _SRT_TIME_RE.finditer(content)
        ]
    elif suffix == ".vtt":
        if not content.lstrip().startswith("WEBVTT"):
            raise AudiobookPackageError("content_upload.invalid_audiobook_package")
        timings = [
            (_timestamp_seconds(match["start"]), _timestamp_seconds(match["end"]))
            for match in _VTT_TIME_RE.finditer(content)
        ]
    else:
        starts = []
        for match in _LRC_TIME_RE.finditer(content):
            fraction = match["fraction"] or "0"
            scale = 10 ** len(fraction)
            starts.append(
                int(match["minutes"]) * 60
                + int(match["seconds"])
                + int(fraction) / scale
            )
        timings = [
            (start, starts[index + 1] if index + 1 < len(starts) else start + 5)
            for index, start in enumerate(starts)
        ]
    if not timings or any(
        not math.isfinite(start) or not math.isfinite(end) or start < 0 or end <= start
        for start, end in timings
    ):
        raise AudiobookPackageError("content_upload.invalid_audiobook_package")


def _validate_cover(path: Path, *, size_bytes: int) -> str:
    if size_bytes <= 0 or size_bytes > _MAX_COVER_BYTES:
        raise AudiobookPackageError("content_upload.invalid_audiobook_package")
    try:
        with Image.open(path) as image:
            width, height = image.size
            image_format = str(image.format or "").upper()
            image.verify()
    except (OSError, UnidentifiedImageError, Image.DecompressionBombError) as exc:
        raise AudiobookPackageError("content_upload.invalid_audiobook_package") from exc
    if width <= 0 or height <= 0 or width * height > _MAX_COVER_PIXELS:
        raise AudiobookPackageError("content_upload.invalid_audiobook_package")
    extension = {"JPEG": ".jpg", "PNG": ".png", "WEBP": ".webp"}.get(image_format)
    if extension is None:
        raise AudiobookPackageError("content_upload.invalid_audiobook_package")
    return extension


def _metadata(entry: _SourceEntry | None) -> dict[str, str | None]:
    result: dict[str, str | None] = {
        "title": None,
        "author": None,
        "narrator": None,
        "description": None,
    }
    if entry is None:
        return result
    if entry.size_bytes > _MAX_METADATA_BYTES:
        raise AudiobookPackageError("content_upload.invalid_metadata")
    try:
        payload = json.loads(entry.physical_path.read_text(encoding="utf-8-sig"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise AudiobookPackageError("content_upload.invalid_metadata") from exc
    if not isinstance(payload, dict):
        raise AudiobookPackageError("content_upload.invalid_metadata")
    for field, max_length in _MAX_TEXT_LENGTHS.items():
        if field in payload:
            result[field] = _safe_text(payload[field], max_length=max_length)
    return result


def _consistent(values: list[str | None]) -> str | None:
    present = [value for value in values if value]
    if not present:
        return None
    folded = {value.casefold() for value in present}
    return present[0] if len(folded) == 1 else None


def _fingerprint(entries: list[_SourceEntry]) -> tuple[str, dict[str, dict[str, Any]]]:
    digest = hashlib.sha256()
    digest.update(_FINGERPRINT_DOMAIN)
    identities = {}
    for entry in sorted(entries, key=lambda item: item.path):
        path_bytes = entry.path.encode("utf-8")
        digest.update(len(path_bytes).to_bytes(8, "big"))
        digest.update(path_bytes)
        digest.update(int(entry.size_bytes).to_bytes(8, "big"))
        file_digest = hashlib.sha256()
        size = 0
        with entry.physical_path.open("rb") as stream:
            for chunk in iter(lambda: stream.read(1024 * 1024), b""):
                size += len(chunk)
                if size > entry.size_bytes:
                    raise AudiobookPackageError(
                        "content_upload.invalid_audiobook_package"
                    )
                digest.update(chunk)
                file_digest.update(chunk)
        if size != entry.size_bytes:
            raise AudiobookPackageError("content_upload.invalid_audiobook_package")
        identities[entry.path] = {"sha256": file_digest.hexdigest(), "size_bytes": size}
    return digest.hexdigest(), identities


def _copy(source: Path, destination: Path, *, expected: dict[str, Any]) -> None:
    """Bind worker output to the bytes that determined the accepted package identity."""
    destination.parent.mkdir(parents=True, exist_ok=True)
    digest = hashlib.sha256()
    size = 0
    with source.open("rb") as input_stream, destination.open("xb") as output_stream:
        while chunk := input_stream.read(1024 * 1024):
            size += len(chunk)
            if size > expected["size_bytes"]:
                raise AudiobookPackageError("content_upload.invalid_audiobook_package")
            digest.update(chunk)
            output_stream.write(chunk)
    if size != expected["size_bytes"] or digest.hexdigest() != expected["sha256"]:
        raise AudiobookPackageError("content_upload.invalid_audiobook_package")


def validate_audiobook_package(
    files: list[AudiobookPackageFile],
    *,
    input_kind: str,
    original_name: str,
    work_dir: str,
    max_bytes: int,
    max_entries: int = 4096,
    max_compression_ratio: int = 200,
) -> AudiobookPackageValidationResult:
    work = Path(work_dir)
    try:
        if input_kind not in {"file", "zip", "folder"} or not files:
            raise AudiobookPackageError("content_upload.invalid_audiobook_package")
        entries = _collect_entries(
            files,
            input_kind=input_kind,
            work_dir=work,
            max_bytes=max_bytes,
            max_entries=max_entries,
            max_ratio=max_compression_ratio,
        )
        entries = _strip_common_wrapper(entries) if input_kind != "file" else entries
        paths = [entry.path for entry in entries]
        if len(paths) != len(set(paths)) or len(paths) != len(
            {path.casefold() for path in paths}
        ):
            raise AudiobookPackageError("content_upload.unsafe_archive")

        audio_entries = sorted(
            [entry for entry in entries if _entry_kind(entry.path) == "audio"],
            key=lambda entry: _natural_path_key(entry.path),
        )
        if not audio_entries:
            raise AudiobookPackageError("content_upload.invalid_audiobook_package")
        if len(audio_entries) > 2048:
            raise AudiobookPackageError("content_upload.too_many_files")

        metadata_entries = [
            entry
            for entry in entries
            if PurePosixPath(entry.path).parent == PurePosixPath(".")
            and PurePosixPath(entry.path).name.casefold() == "metadata.json"
        ]
        if len(metadata_entries) > 1:
            raise AudiobookPackageError("content_upload.invalid_metadata")
        metadata_entry = metadata_entries[0] if metadata_entries else None

        root_images = [
            entry
            for entry in entries
            if _entry_kind(entry.path) == "image"
            and PurePosixPath(entry.path).parent == PurePosixPath(".")
        ]
        cover_entry = None
        if len(root_images) == 1:
            cover_entry = root_images[0]
        elif len(root_images) > 1:
            conventional = [
                entry
                for entry in root_images
                if PurePosixPath(entry.path).stem.casefold() == "cover"
            ]
            if len(conventional) != 1:
                raise AudiobookPackageError("content_upload.ambiguous_cover")
            cover_entry = conventional[0]

        subtitles = [
            entry for entry in entries if _entry_kind(entry.path) == "subtitle"
        ]
        subtitle_by_audio: dict[str, _SourceEntry] = {}
        audio_keys = {
            (
                str(PurePosixPath(entry.path).parent).casefold(),
                PurePosixPath(entry.path).stem.casefold(),
            ): entry.path
            for entry in audio_entries
        }
        for subtitle in subtitles:
            key = (
                str(PurePosixPath(subtitle.path).parent).casefold(),
                PurePosixPath(subtitle.path).stem.casefold(),
            )
            audio_path = audio_keys.get(key)
            if audio_path is None:
                raise AudiobookPackageError("content_upload.unmatched_subtitle")
            if audio_path in subtitle_by_audio:
                raise AudiobookPackageError("content_upload.unmatched_subtitle")
            subtitle_by_audio[audio_path] = subtitle

        accepted_entries = [*audio_entries, *subtitle_by_audio.values()]
        if metadata_entry is not None:
            accepted_entries.append(metadata_entry)
        if cover_entry is not None:
            accepted_entries.append(cover_entry)
        accepted_entries = list(
            {entry.path: entry for entry in accepted_entries}.values()
        )
        accepted_size = sum(entry.size_bytes for entry in accepted_entries)
        if accepted_size <= 0 or accepted_size > max_bytes:
            raise AudiobookPackageError("content_upload.too_large")
        # Fingerprint before media inspection. Every later copy must match these
        # bytes, so a changed input cannot combine old probe facts with new audio.
        fingerprint, identities = _fingerprint(accepted_entries)
        for subtitle in subtitle_by_audio.values():
            _validate_subtitle(subtitle)

        infos = [_inspect_audio(entry) for entry in audio_entries]
        root_metadata = _metadata(metadata_entry)
        embedded = {
            "title": _consistent([info.title for info in infos]),
            "author": _consistent([info.author for info in infos]),
            "narrator": _consistent([info.narrator for info in infos]),
            "description": _consistent([info.description for info in infos]),
        }
        title = (
            root_metadata["title"]
            or embedded["title"]
            or _fallback_title(original_name)
        )
        author = root_metadata["author"] or embedded["author"]
        narrator = root_metadata["narrator"] or embedded["narrator"]
        description = root_metadata["description"] or embedded["description"]

        selected_cover_extension = None
        selected_cover_source = None
        selected_cover_bytes = None
        if cover_entry is not None:
            selected_cover_extension = _validate_cover(
                cover_entry.physical_path, size_bytes=cover_entry.size_bytes
            )
            selected_cover_source = cover_entry.physical_path
        else:
            for info in infos:
                if info.cover_bytes:
                    embedded_path = work / ".embedded-cover"
                    embedded_path.write_bytes(info.cover_bytes)
                    selected_cover_extension = _validate_cover(
                        embedded_path, size_bytes=len(info.cover_bytes)
                    )
                    selected_cover_bytes = info.cover_bytes
                    break

        # Internal component evidence for managed publication; never a public
        # filesystem contract or authority to import a caller-supplied hash.
        components: dict[str, dict[str, Any]] = {}
        manifest_tracks: list[dict[str, Any]] = []
        for physical_index, (entry, info) in enumerate(
            zip(audio_entries, infos, strict=True), start=1
        ):
            extension = PurePosixPath(entry.path).suffix.casefold()
            media_rel = f"media/{physical_index:06d}{extension}"
            _copy(
                entry.physical_path, work / media_rel, expected=identities[entry.path]
            )
            components[media_rel] = {
                **identities[entry.path],
                "kind": "audio",
                "media_type": info.media_type,
                "duration": info.duration,
                "codec": info.codec,
            }
            subtitle_rel = None
            subtitle = subtitle_by_audio.get(entry.path)
            if subtitle is not None:
                subtitle_extension = PurePosixPath(subtitle.path).suffix.casefold()
                subtitle_rel = (
                    f"source-subtitles/{physical_index:06d}{subtitle_extension}"
                )
                _copy(
                    subtitle.physical_path,
                    work / subtitle_rel,
                    expected=identities[subtitle.path],
                )
                components[subtitle_rel] = {
                    **identities[subtitle.path],
                    "kind": "subtitle",
                    "media_type": {
                        ".srt": "application/x-subrip",
                        ".vtt": "text/vtt",
                        ".lrc": "text/plain",
                    }[subtitle_extension],
                }
            logical_parts = info.chapters or (
                {
                    "title": _safe_text(PurePosixPath(entry.path).stem, max_length=200)
                    or f"Track {physical_index}",
                    "start_time": 0.0,
                    "end_time": None,
                },
            )
            for chapter in logical_parts:
                manifest_tracks.append(
                    {
                        "index": len(manifest_tracks),
                        "title": chapter["title"],
                        "media_path": media_rel,
                        "media_type": info.media_type,
                        "codec": info.codec,
                        "start_time": float(chapter.get("start_time") or 0),
                        "end_time": chapter.get("end_time"),
                        "subtitle_path": subtitle_rel,
                    }
                )
        if len(manifest_tracks) > 4096:
            raise AudiobookPackageError("content_upload.too_many_files")

        cover_rel = None
        if selected_cover_extension:
            cover_rel = f"cover/cover{selected_cover_extension}"
            if selected_cover_source is not None:
                _copy(
                    selected_cover_source,
                    work / cover_rel,
                    expected=identities[cover_entry.path],
                )
            elif selected_cover_bytes is not None:
                (work / cover_rel).parent.mkdir(parents=True, exist_ok=True)
                (work / cover_rel).write_bytes(selected_cover_bytes)
            cover_identity = (
                identities[cover_entry.path]
                if cover_entry is not None
                else {
                    "sha256": hashlib.sha256(selected_cover_bytes).hexdigest(),
                    "size_bytes": len(selected_cover_bytes),
                }
            )
            components[cover_rel] = {
                **cover_identity,
                "kind": "cover",
                "embedded": cover_entry is None,
                "media_type": {
                    ".jpg": "image/jpeg",
                    ".png": "image/png",
                    ".webp": "image/webp",
                }[selected_cover_extension],
            }
        if metadata_entry is not None:
            metadata_rel = "source-metadata/metadata.json"
            _copy(
                metadata_entry.physical_path,
                work / metadata_rel,
                expected=identities[metadata_entry.path],
            )
            components[metadata_rel] = {
                **identities[metadata_entry.path],
                "kind": "metadata",
                "media_type": "application/json",
            }

        manifest = {
            "version": _MANIFEST_VERSION,
            "kind": "managed_audiobook",
            "fingerprint_version": 1,
            "fingerprint": fingerprint,
            "title": title,
            "author": author,
            "narrator": narrator,
            "description": description,
            "cover_path": cover_rel,
            "accepted_size_bytes": accepted_size,
            "physical_audio_count": len(audio_entries),
            "tracks": manifest_tracks,
            "components": components,
        }
        encoded_manifest = json.dumps(
            manifest, ensure_ascii=False, separators=(",", ":")
        ).encode("utf-8")
        if len(encoded_manifest) > 8 * 1024 * 1024:
            raise AudiobookPackageError("content_upload.invalid_audiobook_package")
        (work / "manifest.json").write_bytes(encoded_manifest)
        shutil.rmtree(work / ".source", ignore_errors=True)
        (work / ".embedded-cover").unlink(missing_ok=True)
        return AudiobookPackageValidationResult(
            package=ValidatedAudiobookPackage(
                fingerprint=fingerprint,
                size_bytes=accepted_size,
                title=title,
                author=author,
                narrator=narrator,
                description=description,
                track_count=len(manifest_tracks),
                physical_audio_count=len(audio_entries),
                manifest_sha256=hashlib.sha256(encoded_manifest).hexdigest(),
                manifest_size=len(encoded_manifest),
            )
        )
    except AudiobookPackageError as exc:
        return AudiobookPackageValidationResult(error_code=exc.code)
    except (BadZipFile, OSError, ValueError, KeyError, TypeError, struct.error):
        return AudiobookPackageValidationResult(
            error_code="content_upload.invalid_audiobook_package"
        )
