"""Native-worker preparation for explicitly reviewed historical subtitle bytes.

The offline caller owns measured input/memory admission, native worker time and
memory bounds, and a private output workspace with reserved disk capacity. This
is not fresh upload validation: retained originals have no new 8 MiB ceiling.
One decoded input and per-cue expansion remain worker-owned; no complete cue list
or canonical document is hydrated. No SQL, provider, discovery, publication or
permanent temporary-file authority belongs here.
"""

from collections.abc import Iterator
from contextlib import closing, contextmanager
import errno
import hashlib
import os
from pathlib import Path
import re
import stat
from typing import BinaryIO, Literal

from app.models.content.audiobook_transcript_schemas import AudiobookTranscriptSegment
from app.services.content.audiobook.audiobook_subtitles import (
    _SRT_BLOCK_RE,
    _srt_time_seconds,
)
from app.services.content.audiobook.normalized_transcripts import (
    TranscriptPublicationError,
)
from app.services.content.audiobook.subtitle_codec import iter_subtitle_text
from app.services.content.audiobook.transcript_preparation import (
    PreparedTranscriptFile,
    write_transcript_document,
)
from app.services.core.managed_storage import StorageError


def _plain(info: os.stat_result, *, directory: bool = False) -> bool:
    return (
        not getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
        and (stat.S_ISDIR(info.st_mode) if directory else stat.S_ISREG(info.st_mode))
        and (directory or info.st_nlink == 1)
        and bool(info.st_ino)
    )


def _source_stat(path: Path) -> os.stat_result:
    # Never resolve away a link/junction ancestor. The caller owns the approved
    # offline root; these checks are not a sandbox against hostile root changes.
    for directory in reversed(path.parents):
        if not _plain(directory.lstat(), directory=True):
            raise StorageError("storage.invalid_request")
    info = path.lstat()
    if not _plain(info):
        raise StorageError("storage.invalid_request")
    return info


def _controls(info: os.stat_result) -> tuple[int, ...]:
    return (
        info.st_dev,
        info.st_ino,
        info.st_mode,
        info.st_nlink,
        info.st_size,
        info.st_mtime_ns,
        info.st_ctime_ns,
    )


@contextmanager
def _open_source(path: Path) -> Iterator[tuple[BinaryIO, os.stat_result]]:
    before = _source_stat(path)
    flags = os.O_RDONLY | getattr(os, "O_BINARY", 0)
    flags |= getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
    descriptor = os.open(path, flags)
    try:
        # No buffered read-ahead beyond the caller's measured size plus one.
        stream = os.fdopen(descriptor, "rb", buffering=0)
    except BaseException:
        os.close(descriptor)
        raise
    with stream:
        opened = os.fstat(stream.fileno())
        # Windows lstat and fstat can expose different ctime meanings. Compare
        # identity/size/mtime across APIs, and full controls within each API.
        if not _plain(opened) or _controls(opened)[:-1] != _controls(before)[:-1]:
            raise StorageError("storage.source_changed")
        yield stream, opened
        if _controls(os.fstat(stream.fileno())) != _controls(opened) or _controls(
            _source_stat(path)
        ) != _controls(before):
            raise StorageError("storage.source_changed")


def _rss_segments(content: str) -> Iterator[AudiobookTranscriptSegment]:
    # EXACT historical RSS grammar and whitespace/empty policy. Do not route
    # this through the distinct local codec or the RSS whole-list path parser.
    for match in _SRT_BLOCK_RE.finditer(content):
        text = re.sub(r"\s*\n\s*", " ", match.group("text")).strip()
        if text:
            yield AudiobookTranscriptSegment(
                start_time=_srt_time_seconds(match.group("start")),
                end_time=_srt_time_seconds(match.group("end")),
                text=text,
            )


def _local_segments(
    content: str, extension: str
) -> Iterator[AudiobookTranscriptSegment]:
    with closing(iter_subtitle_text(content, extension=extension)) as blocks:
        for block in blocks:
            yield AudiobookTranscriptSegment(
                text=block.text,
                start_time=block.start_time,
                end_time=block.end_time,
            )


def prepare_retained_transcript(
    source: Path,
    destination: Path,
    *,
    expected_sha256: str,
    expected_size: int,
    expected_segments: int,
    policy: Literal["rss-srt-v1", "local-subtitle-v1"],
    maximum_output: int,
) -> PreparedTranscriptFile:
    """Freeze one reviewed historical original, without inferring parser policy.

    Verify bytes before decoding and file controls through normalization, including
    a metadata-only reopen of the pathname. The canonical writer alone encodes
    the result; its exact cue count must match review evidence. An empty present
    original is valid. Success transfers cleanup ownership to the caller; failure
    removes only this call's newly created output, never an existing destination.
    """
    if (
        not isinstance(source, Path)
        or not isinstance(destination, Path)
        or type(expected_size) is not int
        or expected_size < 0
        or type(expected_segments) is not int
        or expected_segments < 0
        or type(maximum_output) is not int
        or maximum_output < 0
        or not isinstance(expected_sha256, str)
        or re.fullmatch(r"[0-9a-f]{64}", expected_sha256) is None
        or policy not in ("rss-srt-v1", "local-subtitle-v1")
        or ".." in source.parts
        or source.anchor.startswith(("\\\\", "//"))
    ):
        raise StorageError("storage.invalid_request")
    extension = source.suffix.lower()
    if extension not in (
        (".srt",) if policy == "rss-srt-v1" else (".srt", ".vtt", ".lrc")
    ):
        raise StorageError("storage.invalid_request")

    prepared = None
    complete = False
    try:
        source = source.absolute()
        with _open_source(source) as (stream, before):
            if before.st_size != expected_size:
                raise StorageError("storage.integrity_failed")
            encoded = stream.read(expected_size + 1)
            if (
                len(encoded) != expected_size
                or hashlib.sha256(encoded).hexdigest() != expected_sha256
            ):
                raise StorageError("storage.integrity_failed")
            # Emulate the respective Path.read_text policy, including universal
            # newlines. Local BOM handling remains format-specific in the codec.
            content = (
                (
                    encoded.decode("utf-8-sig", errors="replace")
                    if policy == "rss-srt-v1"
                    else encoded.decode("utf-8")
                )
                .replace("\r\n", "\n")
                .replace("\r", "\n")
            )
            encoded = None
            prepared = write_transcript_document(
                destination,
                _rss_segments(content)
                if policy == "rss-srt-v1"
                else _local_segments(content, extension),
                maximum=maximum_output,
            )
            if prepared.segment_count != expected_segments:
                raise TranscriptPublicationError()
            # Reopen even while the original descriptor remains alive: fstat on
            # the old handle alone cannot attest to the current pathname.
            with _open_source(source) as (_, reopened):
                if _controls(reopened) != _controls(before):
                    raise StorageError("storage.source_changed")
        complete = True
        return prepared
    except (StorageError, TranscriptPublicationError):
        raise
    except MemoryError:
        raise StorageError("storage.capacity_exhausted", retryable=True) from None
    except OSError as exc:
        if exc.errno in (errno.ENOSPC, errno.EDQUOT):
            raise StorageError("storage.capacity_exhausted", retryable=True) from None
        raise StorageError("storage.local_io_failed") from None
    except (ValueError, OverflowError):
        # Includes strict local UTF-8 and model validation, never raw text/path.
        raise TranscriptPublicationError() from None
    finally:
        if prepared is not None and not complete:
            try:
                destination.unlink(missing_ok=True)
            except OSError:
                pass  # Caller retains workspace cleanup ownership; keep cause.
