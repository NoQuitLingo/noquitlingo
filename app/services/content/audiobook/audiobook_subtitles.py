"""On-disk subtitle identity and atomic publication, independent of job storage."""

from dataclasses import dataclass
import hashlib
import os
from pathlib import Path
import tempfile
import re

SUBTITLE_EXTENSIONS = (".srt", ".vtt", ".lrc")
_SRT_BLOCK_RE = re.compile(
    r"(?:^|\n)\s*(?:\d+\s*\n)?"
    r"(?P<start>\d{1,2}:\d{2}:\d{2}[,.]\d{1,3})\s*-->\s*"
    r"(?P<end>\d{1,2}:\d{2}:\d{2}[,.]\d{1,3})[^\n]*\n"
    r"(?P<text>.*?)(?=\n\s*\n|\Z)",
    re.DOTALL,
)


def _srt_time_seconds(value: str) -> float:
    hours, minutes, seconds = value.replace(",", ".").split(":")
    return int(hours) * 3600 + int(minutes) * 60 + float(seconds)


def parse_srt_segments(path: Path) -> list[dict[str, object]]:
    content = path.read_text(encoding="utf-8-sig", errors="replace").replace(
        "\r\n", "\n"
    )
    segments: list[dict[str, object]] = []
    for match in _SRT_BLOCK_RE.finditer(content):
        text = re.sub(r"\s*\n\s*", " ", match.group("text")).strip()
        if not text:
            continue
        segments.append(
            {
                "start_time": _srt_time_seconds(match.group("start")),
                "end_time": _srt_time_seconds(match.group("end")),
                "text": text,
            }
        )
    return segments


def subtitle_revision(path: Path | None) -> str:
    if path is None:
        return "missing"
    try:
        stat = path.stat()
    except FileNotFoundError:
        return "missing"
    return hashlib.sha256(
        f"{path.name}:{stat.st_mtime_ns}:{stat.st_size}:{stat.st_ino}".encode()
    ).hexdigest()


@dataclass(frozen=True)
class AudiobookTranscriptionTarget:
    book_id: str
    track_index: int
    audio_path: Path
    subtitle_path: Path
    resource_key: str
    audio_revision: str
    subtitle_revisions: tuple[tuple[Path, str], ...]
    subtitle_revision: str


def prepare_transcription_target(
    *,
    root: Path,
    book_id: str,
    track_index: int,
    audio_path: Path,
    current_subtitle: Path | None,
    output_path: Path | None = None,
    observed_subtitles: tuple[Path, ...] | None = None,
) -> AudiobookTranscriptionTarget:
    root = root.resolve()
    audio = audio_path.resolve(strict=True)
    relative = audio.relative_to(root)
    output = (output_path or audio.with_suffix(".srt")).resolve()
    if not output.is_relative_to(root):
        raise ValueError("Subtitle target escaped the audiobook root")
    output.parent.mkdir(parents=True, exist_ok=True)
    if output.is_symlink() or output.resolve() != output:
        raise ValueError("Subtitle target must be a regular content file")
    candidates = observed_subtitles or tuple(
        audio.with_suffix(ext) for ext in SUBTITLE_EXTENSIONS
    )
    key = relative.as_posix()
    if os.name == "nt":
        key = key.casefold()
    return AudiobookTranscriptionTarget(
        book_id,
        track_index,
        audio,
        output,
        hashlib.sha256(key.encode()).hexdigest(),
        subtitle_revision(audio),
        tuple((path, subtitle_revision(path)) for path in candidates),
        subtitle_revision(current_subtitle),
    )


def stage_subtitles(target: AudiobookTranscriptionTarget, content: str) -> Path:
    # Both generation and this potentially large write happen outside DB phases.
    descriptor, filename = tempfile.mkstemp(
        prefix=".noquitlingo-subtitles-", suffix=".tmp", dir=target.subtitle_path.parent
    )
    staged = Path(filename)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8", newline="\n") as stream:
            stream.write(content)
            stream.flush()
            os.fsync(stream.fileno())
        return staged
    except BaseException:
        staged.unlink(missing_ok=True)
        raise


class AudiobookContentChangedError(ValueError):
    """The guarded local file changed before subtitle publication."""


def publish_subtitles(target: AudiobookTranscriptionTarget, staged: Path) -> None:
    """Only the final local rename belongs inside the short writer fence."""
    if (
        target.audio_path.resolve() != target.audio_path
        or target.subtitle_path.resolve() != target.subtitle_path
        or subtitle_revision(target.audio_path) != target.audio_revision
        or any(
            subtitle_revision(path) != revision
            for path, revision in target.subtitle_revisions
        )
    ):
        raise AudiobookContentChangedError(
            "Audiobook content changed during transcription"
        )
    os.replace(staged, target.subtitle_path)
