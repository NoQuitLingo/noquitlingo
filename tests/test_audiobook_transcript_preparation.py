"""Bounded per-cue preparation, not SQL publication or arbitrary-size API acceptance."""

from contextlib import closing
import hashlib
import json
from pathlib import Path
import tracemalloc

import pytest

from app.models.content.audiobook_transcript_schemas import AudiobookTranscriptSegment
from app.services.content.audiobook.subtitle_codec import (
    iter_subtitle_text,
    parse_subtitle_text,
)
from app.services.content.audiobook.transcript_document import (
    prepare_transcript_document,
)
from app.services.content.audiobook.transcript_preparation import (
    prepare_imported_transcript,
    write_transcript_document,
)
from app.services.core.managed_storage import StorageError


def cue(text="same", start=1.0, end=2.0):
    return AudiobookTranscriptSegment(text=text, start_time=start, end_time=end)


def test_file_encoding_is_byte_identical_to_the_small_document_codec(tmp_path):
    segments = [
        cue("\ufeff café 世界 🙂\n\x00 ", 9.75, 1.125),
        cue("", -0.0, -0.0),
        cue(),
        cue(),
    ]
    expected = prepare_transcript_document(segments)
    path = tmp_path / "transcript.json"
    actual = write_transcript_document(
        path, iter(segments), maximum=expected.size_bytes
    )
    # Independent pre-streaming v1 encoding oracle: changing the physical
    # preparation must not change a normalized document's canonical identity.
    legacy_bytes = json.dumps(
        {
            "format_version": 1,
            "segments": [segment.model_dump(mode="json") for segment in segments],
        },
        ensure_ascii=False,
        allow_nan=False,
        sort_keys=True,
        separators=(",", ":"),
    ).encode("utf-8")
    assert path.read_bytes() == expected.content_json.encode("utf-8") == legacy_bytes
    assert expected.id == hashlib.sha256(legacy_bytes).hexdigest()
    assert (
        actual.id,
        actual.size_bytes,
        actual.segment_count,
        actual.format_version,
    ) == (
        expected.id,
        expected.size_bytes,
        expected.segment_count,
        expected.format_version,
    )
    # The completed writer is closed, including on Windows.
    path.rename(path.with_suffix(".closed"))


def test_empty_present_document_is_still_versioned_and_digest_bound(tmp_path):
    expected = prepare_transcript_document([])
    actual = write_transcript_document(tmp_path / "empty.json", [], maximum=34)
    assert actual.path.read_text() == expected.content_json
    assert actual.segment_count == 0 and actual.id == expected.id


@pytest.mark.parametrize(
    "extension,text",
    [
        (
            ".srt",
            "\ufeff1\n00:00:09,000 --> 00:00:01,000\n  hello\nthere \n\n2\n00:00:02,000 --> 00:00:02,000\n ",
        ),
        (
            ".vtt",
            "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nhello 世界\n\n00:00:01.000 --> 00:00:02.000\nhello 世界",
        ),
        (".lrc", "\ufeff[00:09]first\n[00:01]same\n[00:01]same\n[00:02] \n[00:04]last"),
    ],
)
@pytest.mark.parametrize("newline", ["\n", "\r\n", "\r"])
def test_import_normalizes_verified_original_bytes_with_legacy_parser_semantics(
    tmp_path, extension, text, newline
):
    source = tmp_path / "leased-original"
    original = text.replace("\n", newline).encode("utf-8")
    source.write_bytes(original)
    expected = prepare_transcript_document(
        cue(block.text, block.start_time, block.end_time)
        for block in parse_subtitle_text(
            source.read_text(encoding="utf-8"), extension=extension
        )
    )
    actual = prepare_imported_transcript(
        source,
        tmp_path / "normalized.json",
        expected_sha256=hashlib.sha256(original).hexdigest(),
        expected_size=len(original),
        extension=extension,
        maximum_output=10000,
    )
    assert source.read_bytes() == original
    assert actual.path.read_bytes() == expected.content_json.encode("utf-8")
    assert actual.id == expected.id
    assert actual.segment_count == expected.segment_count


@pytest.mark.parametrize("extension", [".srt", ".vtt", ".lrc"])
def test_retained_zero_byte_original_normalizes_to_present_empty_document(
    tmp_path, extension
):
    source = tmp_path / ("retained" + extension)
    source.write_bytes(b"")
    actual = prepare_imported_transcript(
        source,
        tmp_path / "normalized.json",
        expected_sha256=hashlib.sha256(b"").hexdigest(),
        expected_size=0,
        extension=extension,
        maximum_output=34,
    )
    expected = b'{"format_version":1,"segments":[]}'
    assert actual.path.read_bytes() == expected
    assert (actual.id, actual.size_bytes, actual.segment_count) == (
        hashlib.sha256(expected).hexdigest(),
        len(expected),
        0,
    )
    assert source.read_bytes() == b""


@pytest.mark.parametrize("corruption", ["digest", "short", "long", "utf8"])
def test_changed_or_undecodable_input_creates_no_normalized_candidate(
    tmp_path, corruption
):
    original = b"[00:01]hello"
    source = tmp_path / "original"
    changed = {
        "digest": b"[00:01]other",
        "short": original[:-1],
        "long": original + b"extra",
        "utf8": b"\xff" * len(original),
    }[corruption]
    source.write_bytes(changed)
    digest = hashlib.sha256(changed if corruption == "utf8" else original).hexdigest()
    output = tmp_path / "normalized.json"
    with pytest.raises(UnicodeDecodeError if corruption == "utf8" else StorageError):
        prepare_imported_transcript(
            source,
            output,
            expected_sha256=digest,
            expected_size=len(original),
            extension=".lrc",
            maximum_output=10000,
        )
    assert not output.exists()
    assert source.read_bytes() == changed


@pytest.mark.parametrize("failure", ["quota", "producer"])
def test_failed_preparation_closes_iterator_and_removes_only_owned_output(
    tmp_path, failure
):
    output = tmp_path / "normalized.json"
    closed = []

    def segments():
        try:
            yield cue()
            if failure == "producer":
                raise ValueError("producer failed")
            yield cue("too large" * 1000)
        finally:
            closed.append(True)

    with pytest.raises(StorageError if failure == "quota" else ValueError) as caught:
        write_transcript_document(output, segments(), maximum=200)
    if failure == "quota":
        assert (
            caught.value.code == "storage.capacity_exhausted" and caught.value.retryable
        )
    assert closed == [True]
    assert not output.exists()


def test_exclusive_output_never_replaces_or_removes_existing_file(tmp_path):
    output = tmp_path / "normalized.json"
    output.write_bytes(b"existing owner")
    with pytest.raises(FileExistsError):
        write_transcript_document(output, [cue()], maximum=10000)
    assert output.read_bytes() == b"existing owner"


def test_iterator_close_failure_after_complete_write_still_cleans_output(tmp_path):
    class FailingClose:
        def __iter__(self):
            return self

        def __next__(self):
            raise StopIteration

        def close(self):
            raise OSError("close failure")

    output = tmp_path / "normalized.json"
    with pytest.raises(OSError, match="close failure"):
        write_transcript_document(output, FailingClose(), maximum=10000)
    assert not output.exists()


@pytest.mark.parametrize("stage", ["write", "close"])
def test_disk_failure_removes_closed_owned_output(tmp_path, monkeypatch, stage):
    original = Path.open
    output = tmp_path / "normalized.json"
    closed = []

    class FailingWriter:
        def __init__(self, stream):
            self.stream = stream

        def __enter__(self):
            self.stream.__enter__()
            return self

        def __exit__(self, *args):
            result = self.stream.__exit__(*args)
            closed.append(self.stream.closed)
            if stage == "close":
                raise OSError("disk close failed")
            return result

        def write(self, data):
            if stage == "write":
                self.stream.write(data[:1])
                return 1  # A partial write is not a complete normalized candidate.
            return self.stream.write(data)

    def opened(path, mode="r", *args, **kwargs):
        stream = original(path, mode, *args, **kwargs)
        return FailingWriter(stream) if mode == "xb" else stream

    monkeypatch.setattr(Path, "open", opened)
    with pytest.raises(OSError):
        write_transcript_document(output, [cue()], maximum=10000)
    assert closed == [True]
    assert not output.exists()


def test_unicode_file_writes_never_exceed_64_kib(tmp_path, monkeypatch):
    original = Path.open
    sizes = []
    text = "\x00🙂" * 40000
    expected = prepare_transcript_document([cue(text)])

    class ObservedWriter:
        def __init__(self, stream):
            self.stream = stream

        def __enter__(self):
            self.stream.__enter__()
            return self

        def __exit__(self, *args):
            return self.stream.__exit__(*args)

        def write(self, data):
            sizes.append(len(data))
            return self.stream.write(data)

    def opened(path, mode="r", *args, **kwargs):
        stream = original(path, mode, *args, **kwargs)
        return ObservedWriter(stream) if mode == "xb" else stream

    monkeypatch.setattr(Path, "open", opened)
    actual = write_transcript_document(
        tmp_path / "normalized.json", [cue(text)], maximum=expected.size_bytes
    )
    assert max(sizes) <= 64 * 1024
    assert sum(sizes) == expected.size_bytes == actual.size_bytes
    assert actual.path.read_text(encoding="utf-8") == expected.content_json


@pytest.mark.parametrize(
    "extension,source",
    [
        (".srt", "1\n00:00:01,000 --> 00:00:02,000\nword\n\n"),
        (".vtt", "00:00:01.000 --> 00:00:02.000\nword\n\n"),
        (".lrc", "[00:01]word\n"),
    ],
)
def test_incremental_parser_does_not_accumulate_recording_cues(extension, source):
    content = source * 20000
    tracemalloc.start()
    try:
        with closing(iter_subtitle_text(content, extension=extension)) as cues:
            count = sum(1 for _ in cues)
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()
    assert count == 20000
    # Python allocations only, excluding the already-admitted input. This is not
    # a native-worker RSS claim; LRC also owns a StringIO copy of this input.
    assert peak < 2 * 1024**2


def test_incremental_encoder_does_not_collect_all_segments_or_canonical_text(tmp_path):
    tracemalloc.start()
    try:
        output = write_transcript_document(
            tmp_path / "normalized.json",
            (cue(f"word {index}") for index in range(20000)),
            maximum=4 * 1024**2,
        )
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()
    assert output.segment_count == 20000
    assert output.size_bytes > 1024**2
    assert peak < 1024**2
    assert output.path.stat().st_size == output.size_bytes
