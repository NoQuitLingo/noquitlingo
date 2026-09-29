"""Pure subtitle parsing for imported and provider-owned audiobooks.

This preserves the provider's strict parsing semantics, not the separate,
forgiving RSS ``audiobook_subtitles.parse_srt_segments`` contract.
"""

from collections.abc import Iterator
from io import StringIO
import re

from app.models.content.content_schemas import BlockType, ContentBlock


def parse_subtitle_text(content: str, *, extension: str) -> list[ContentBlock]:
    """Retain the provider's list interface over the incremental cue parser."""
    return list(iter_subtitle_text(content, extension=extension))


def iter_subtitle_text(content: str, *, extension: str) -> Iterator[ContentBlock]:
    """Parse decoded subtitle text without collecting all cues or filesystem access.

    The decoding owner must supply text with universal newlines (CRLF and CR
    normalized to LF), as with ``Path.read_text(encoding="utf-8")``. Do not
    strip a BOM during decoding: its handling is format-specific below.
    Extensions are case-insensitive dotted suffixes (``.srt``, ``.vtt``,
    ``.lrc``); unsupported formats yield no cues.
    """
    ext = extension.lower()
    if ext == ".srt":
        yield from _parse_srt(content)
    elif ext == ".vtt":
        yield from _parse_vtt(content)
    elif ext == ".lrc":
        yield from _parse_lrc(content)


def _parse_srt(content: str) -> Iterator[ContentBlock]:

    # SRT format:
    # 1
    # 00:00:01,000 --> 00:00:04,000
    # Text content

    pattern = r"(\d+)\n(\d{2}:\d{2}:\d{2},\d{3}) --> (\d{2}:\d{2}:\d{2},\d{3})\n(.*?)(?=\n\n|\Z)"
    for match in re.finditer(pattern, content, re.DOTALL):
        _idx, start, end, text = match.groups()
        start_sec = time_to_seconds(start)
        end_sec = time_to_seconds(end)
        text = text.strip().replace("\n", " ")

        yield ContentBlock(
            type=BlockType.AUDIO_SEGMENT,
            text=text,
            sentences=[text],
            start_time=start_sec,
            end_time=end_sec,
        )


def _parse_vtt(content: str) -> Iterator[ContentBlock]:

    # Skip WEBVTT header
    if content.startswith("WEBVTT"):
        content = content.split("\n\n", 1)[1] if "\n\n" in content else ""

    # VTT format similar to SRT, but time uses . instead of ,
    pattern = (
        r"(\d{2}:\d{2}:\d{2}\.\d{3}) --> (\d{2}:\d{2}:\d{2}\.\d{3})\n(.*?)(?=\n\n|\Z)"
    )
    for match in re.finditer(pattern, content, re.DOTALL):
        start, end, text = match.groups()
        start_sec = time_to_seconds(start.replace(".", ","))
        end_sec = time_to_seconds(end.replace(".", ","))
        text = text.strip().replace("\n", " ")

        yield ContentBlock(
            type=BlockType.AUDIO_SEGMENT,
            text=text,
            sentences=[text],
            start_time=start_sec,
            end_time=end_sec,
        )


def _lrc_timestamps(content: str):

    # Remove UTF-8 BOM if present
    if content.startswith("\ufeff"):
        content = content[1:]

    # Parse timestamps - support multiple formats
    # Format 1: [mm:ss.xx] or [mm:ss:xx] with centiseconds
    # Format 2: [mm:ss] without centiseconds
    for line in StringIO(content):
        line = line.strip()
        if not line:
            continue

        # Try to match timestamp at start of line
        # Pattern: [mm:ss] or [mm:ss.xx] or [mm:ss:xx]
        match = re.match(r"\[(\d{1,2}):(\d{2})(?:[.:])(\d{2})?\](.*)", line)
        if not match:
            # Fallback: [mm:ss] without centiseconds
            match = re.match(r"\[(\d{1,2}):(\d{2})\](.*)", line)
            if match:
                mm = int(match.group(1))
                ss = int(match.group(2))
                text = match.group(3).strip()
                start_sec = mm * 60 + ss
                yield start_sec, text
                continue
        if match:
            mm = int(match.group(1))
            ss = int(match.group(2))
            cs = int(match.group(3)) if match.group(3) else 0
            text = match.group(4).strip()

            start_sec = mm * 60 + ss + cs / 100
            yield start_sec, text


def _parse_lrc(content: str) -> Iterator[ContentBlock]:
    previous = None
    # One valid timestamp of lookahead preserves empty-cue timing and ordering
    # without retaining a second whole-recording list of timestamp/text tuples.
    for current in _lrc_timestamps(content):
        if previous is not None and previous[1]:
            yield ContentBlock(
                type=BlockType.AUDIO_SEGMENT,
                text=previous[1],
                sentences=[previous[1]],
                start_time=previous[0],
                end_time=current[0],
            )
        previous = current
    if previous is not None and previous[1]:
        yield ContentBlock(
            type=BlockType.AUDIO_SEGMENT,
            text=previous[1],
            sentences=[previous[1]],
            start_time=previous[0],
            end_time=previous[0] + 5,
        )


def time_to_seconds(time_str: str) -> float:
    """Convert time string to seconds with the provider's legacy semantics."""
    # Format: HH:MM:SS,mmm or MM:SS,mmm
    parts = time_str.replace(",", ".").split(":")
    if len(parts) == 3:
        h, m, s = parts
        return int(h) * 3600 + int(m) * 60 + float(s)
    elif len(parts) == 2:
        m, s = parts
        return int(m) * 60 + float(s)
    return 0
