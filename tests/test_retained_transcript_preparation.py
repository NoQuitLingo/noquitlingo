"""Offline worker seam only: independent grammar oracles, not a migration gate."""

from concurrent.futures import ProcessPoolExecutor
import errno
import hashlib
import json
import multiprocessing
import os
from pathlib import Path
import stat
from types import SimpleNamespace
import tracemalloc

import pytest

from app.services.content.audiobook import retained_transcript_preparation as retained
from app.services.content.audiobook.normalized_transcripts import (
    TranscriptPublicationError,
)
from app.services.content.audiobook.transcript_preparation import PreparedTranscriptFile
from app.services.core.managed_storage import StorageError

_POLICIES = ("rss-srt-v1", "local-subtitle-v1")
_ORIGINAL = b"1\n00:00:09,125 --> 00:00:01,500\nkept\n"


def _arguments(original, *, count=1, policy="local-subtitle-v1", maximum=10000):
    return {
        "expected_sha256": hashlib.sha256(original).hexdigest(),
        "expected_size": len(original),
        "expected_segments": count,
        "policy": policy,
        "maximum_output": maximum,
    }


def _paths(tmp_path, original=_ORIGINAL, suffix=".srt"):
    source = tmp_path / ("retained" + suffix)
    source.write_bytes(original)
    return source, tmp_path / "normalized.json"


def _assert_document(prepared, expected_cues):
    # Independent encoding oracle AND independently specified cues. Neither
    # production parser nor its whole-list wrapper computes expected results.
    expected = json.dumps(
        {
            "format_version": 1,
            "segments": [
                {"start_time": start, "end_time": end, "text": text}
                for start, end, text in expected_cues
            ],
        },
        ensure_ascii=False,
        allow_nan=False,
        sort_keys=True,
        separators=(",", ":"),
    ).encode("utf-8")
    assert isinstance(prepared, PreparedTranscriptFile)
    assert prepared.path.read_bytes() == expected
    assert (
        prepared.id,
        prepared.size_bytes,
        prepared.segment_count,
        prepared.format_version,
    ) == (hashlib.sha256(expected).hexdigest(), len(expected), len(expected_cues), 1)


@pytest.mark.parametrize("policy", _POLICIES)
@pytest.mark.parametrize("newline", ["\n", "\r\n", "\r"], ids=["lf", "crlf", "cr"])
@pytest.mark.parametrize(
    "text,rss,local",
    [
        pytest.param(
            "\ufeff1\n00:00:09,125 --> 00:00:01,500\ncafé 世界 🙂\n",
            [(9.125, 1.5, "café 世界 🙂")],
            [(9.125, 1.5, "café 世界 🙂")],
            id="bom-reversed-unicode",
        ),
        pytest.param(
            "00:00:01,000 --> 00:00:02,000\nno index\n",
            [(1.0, 2.0, "no index")],
            [],
            id="optional-index",
        ),
        pytest.param(
            "1\n00:00:01.000 --> 00:00:02.000\ndots\n",
            [(1.0, 2.0, "dots")],
            [],
            id="dot-timestamps",
        ),
        pytest.param(
            "3\n0:00:01.2\t-->0:00:02,34\nflexible\n",
            [(1.2, 2.34, "flexible")],
            [],
            id="hour-width-fraction-arrow-spacing",
        ),
        pytest.param(
            "1\n00:00:01,000 --> 00:00:02,000\n  alpha  \n \t beta  \n\n",
            [(1.0, 2.0, "alpha beta")],
            [(1.0, 2.0, "alpha    \t beta")],
            id="multiline-whitespace",
        ),
        pytest.param(
            "1\n00:00:01,000 --> 00:00:02,000 align:start\nkept\n",
            [(1.0, 2.0, "kept")],
            [],
            id="trailing-timing-metadata",
        ),
        pytest.param(
            "1\n00:00:01,000 --> 00:00:02,000\none\n \nextra",
            [(1.0, 2.0, "one")],
            [(1.0, 2.0, "one   extra")],
            id="whitespace-only-separator",
        ),
        pytest.param(
            "1\n00:00:01,000 --> 00:00:02,000\n \t\n\n",
            [],
            [(1.0, 2.0, "")],
            id="empty-cue-drop-versus-retain",
        ),
        pytest.param(
            "bad index\nnot --> times\nnot a cue\n\n"
            "1\n00:00:01,000 --> 00:00:02,000\nkept\nmalformed tail",
            [(1.0, 2.0, "kept malformed tail")],
            [(1.0, 2.0, "kept malformed tail")],
            id="malformed-prologue-and-text-tail",
        ),
        pytest.param("not a subtitle\n00:no:time --> broken", [], [], id="malformed"),
        pytest.param("", [], [], id="empty-original"),
        pytest.param(
            "1\n00:00:09,125 --> 00:00:01,500\nkept\n\n"
            "1\n00:00:09,125 --> 00:00:01,500\nkept\n",
            [(9.125, 1.5, "kept"), (9.125, 1.5, "kept")],
            [(9.125, 1.5, "kept"), (9.125, 1.5, "kept")],
            id="repeated-cues-not-deduplicated",
        ),
    ],
)
def test_distinct_srt_grammars(tmp_path, policy, newline, text, rss, local):
    original = text.replace("\n", newline).encode("utf-8")
    source, output = _paths(tmp_path, original, ".SRT")
    expected = rss if policy == "rss-srt-v1" else local
    prepared = retained.prepare_retained_transcript(
        source, output, **_arguments(original, count=len(expected), policy=policy)
    )
    _assert_document(prepared, expected)
    assert source.read_bytes() == original
    # Successful descriptors are closed, including on Windows.
    source.rename(source.with_suffix(".closed"))
    output.rename(output.with_suffix(".closed"))


@pytest.mark.parametrize("newline", ["\n", "\r\n", "\r"], ids=["lf", "crlf", "cr"])
@pytest.mark.parametrize(
    "suffix,text,expected",
    [
        pytest.param(
            ".VTT",
            "WEBVTT\n00:00:01.000 --> 00:00:02.000\nheader cue\n\n"
            "00:00:04.000 --> 00:00:03.000\nbody\n\n"
            "00:00:05.000 --> 00:00:05.000\n ",
            [(4.0, 3.0, "body"), (5.0, 5.0, "")],
            id="vtt-header-skipped",
        ),
        pytest.param(
            ".vtt",
            "\ufeffWEBVTT\n00:00:01.000 --> 00:00:02.000\nheader cue\n\n"
            "00:00:04.000 --> 00:00:03.000\nbody",
            [(1.0, 2.0, "header cue"), (4.0, 3.0, "body")],
            id="vtt-bom-not-stripped",
        ),
        pytest.param(
            ".LRC",
            "\ufeff[00:09.25] first\n[00:01:50] second\n[00:03]  \n"
            "[00:02] last\n[broken] ignored",
            [(9.25, 1.5, "first"), (1.5, 3.0, "second"), (2.0, 7.0, "last")],
            id="lrc-bom-empty-lookahead-reversed",
        ),
        pytest.param(".vtt", "", [], id="empty-vtt"),
        pytest.param(".lrc", "", [], id="empty-lrc"),
    ],
)
def test_local_format_specific_policy(tmp_path, newline, suffix, text, expected):
    original = text.replace("\n", newline).encode("utf-8")
    source, output = _paths(tmp_path, original, suffix)
    prepared = retained.prepare_retained_transcript(
        source, output, **_arguments(original, count=len(expected))
    )
    _assert_document(prepared, expected)
    assert source.read_bytes() == original


def test_rss_replaces_invalid_utf8_after_bom_and_universal_newlines(tmp_path):
    original = b"\xef\xbb\xbf1\r00:00:09,125 --> 00:00:01,500\r\nbad \xff\xfe\r"
    source, output = _paths(tmp_path, original)
    prepared = retained.prepare_retained_transcript(
        source, output, **_arguments(original, policy="rss-srt-v1")
    )
    _assert_document(prepared, [(9.125, 1.5, "bad \ufffd\ufffd")])
    assert source.read_bytes() == original


@pytest.mark.parametrize("suffix", [".srt", ".vtt", ".lrc"])
def test_local_refuses_invalid_utf8_without_leaking_content(tmp_path, suffix):
    original = b"private transcript \xff"
    source, output = _paths(tmp_path, original, suffix)
    with pytest.raises(TranscriptPublicationError) as caught:
        retained.prepare_retained_transcript(
            source, output, **_arguments(original, count=0)
        )
    assert str(caught.value) == "audiobook.transcript.integrity_failed"
    assert not output.exists()
    assert source.read_bytes() == original


@pytest.mark.parametrize(
    "field,value",
    [
        ("expected_sha256", "0" * 64),
        ("expected_size", len(_ORIGINAL) - 1),
        ("expected_size", len(_ORIGINAL) + 1),
        ("expected_size", 0),
    ],
)
def test_receipt_mismatch_preserves_original_and_creates_nothing(
    tmp_path, field, value
):
    source, output = _paths(tmp_path)
    arguments = _arguments(_ORIGINAL)
    arguments[field] = value
    with pytest.raises(StorageError, match="^storage.integrity_failed$"):
        retained.prepare_retained_transcript(source, output, **arguments)
    assert not output.exists()
    assert source.read_bytes() == _ORIGINAL


@pytest.mark.parametrize("policy", _POLICIES)
@pytest.mark.parametrize("count", [0, 2])
def test_reviewed_count_is_exact_not_a_maximum(tmp_path, policy, count):
    source, output = _paths(tmp_path)
    with pytest.raises(
        TranscriptPublicationError, match="^audiobook.transcript.integrity_failed$"
    ):
        retained.prepare_retained_transcript(
            source, output, **_arguments(_ORIGINAL, count=count, policy=policy)
        )
    assert not output.exists()
    assert source.read_bytes() == _ORIGINAL
    source.rename(source.with_suffix(".closed"))


@pytest.mark.parametrize(
    "field,value",
    [
        ("expected_size", -1),
        ("expected_size", True),
        ("expected_size", 1.0),
        ("expected_segments", -1),
        ("expected_segments", True),
        ("expected_segments", 1.0),
        ("expected_sha256", "A" * 64),
        ("expected_sha256", "0" * 63),
        ("expected_sha256", None),
        ("maximum_output", -1),
        ("maximum_output", True),
        ("maximum_output", 1.0),
        ("policy", "new-provider"),
        ("policy", None),
        ("policy", []),
    ],
)
def test_invalid_review_controls_fail_before_io(tmp_path, monkeypatch, field, value):
    arguments = _arguments(_ORIGINAL)
    arguments[field] = value

    def forbidden(*args, **kwargs):
        pytest.fail("invalid review must not open input or output")

    monkeypatch.setattr(retained.os, "open", forbidden)
    monkeypatch.setattr(Path, "open", forbidden)
    with pytest.raises(StorageError, match="^storage.invalid_request$"):
        retained.prepare_retained_transcript(
            tmp_path / "input.srt", tmp_path / "out", **arguments
        )


def test_policy_is_a_required_keyword_not_inferred_from_a_book_or_suffix(tmp_path):
    arguments = _arguments(_ORIGINAL)
    del arguments["policy"]
    with pytest.raises(TypeError, match="policy"):
        retained.prepare_retained_transcript(
            tmp_path / "rss-book.srt", tmp_path / "out", **arguments
        )


@pytest.mark.parametrize(
    "policy,suffix",
    [
        ("rss-srt-v1", ".vtt"),
        ("rss-srt-v1", ".lrc"),
        ("rss-srt-v1", ".txt"),
        ("local-subtitle-v1", ".txt"),
        ("local-subtitle-v1", ""),
    ],
)
def test_policy_constrains_source_suffix(tmp_path, policy, suffix):
    source, output = _paths(tmp_path, suffix=suffix)
    with pytest.raises(StorageError, match="^storage.invalid_request$"):
        retained.prepare_retained_transcript(
            source, output, **_arguments(_ORIGINAL, policy=policy)
        )
    assert source.read_bytes() == _ORIGINAL
    assert not output.exists()


class _Reader:
    def __init__(self, stream, read):
        self.stream, self.on_read = stream, read

    def __enter__(self):
        self.stream.__enter__()
        return self

    def __exit__(self, *args):
        return self.stream.__exit__(*args)

    def fileno(self):
        return self.stream.fileno()

    def read(self, size):
        return self.on_read(self.stream, size)


@pytest.mark.parametrize("policy", _POLICIES)
def test_measured_read_and_tiny_input_do_not_allocate_a_format_ceiling(
    tmp_path, monkeypatch, policy
):
    source, output = _paths(tmp_path)
    original_fdopen = os.fdopen
    requests = []

    def read(stream, size):
        requests.append(size)
        return stream.read(size)

    def fdopen(*args, **kwargs):
        assert kwargs["buffering"] == 0
        return _Reader(original_fdopen(*args, **kwargs), read)

    monkeypatch.setattr(retained.os, "fdopen", fdopen)
    tracemalloc.start()
    try:
        prepared = retained.prepare_retained_transcript(
            source, output, **_arguments(_ORIGINAL, policy=policy, maximum=2**40)
        )
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()
    assert requests == [len(_ORIGINAL) + 1]  # Reopen is metadata only.
    assert peak < 1024**2  # Python allocations only, not native RSS qualification.
    _assert_document(prepared, [(9.125, 1.5, "kept")])


@pytest.mark.parametrize("change", ["grow", "shrink"])
def test_actual_length_is_checked_even_after_matching_initial_stat(
    tmp_path, monkeypatch, change
):
    source, output = _paths(tmp_path)
    changed = _ORIGINAL + b"extra" if change == "grow" else _ORIGINAL[:-1]
    original_fdopen = os.fdopen
    requests = []

    def read(stream, size):
        requests.append(size)
        source.write_bytes(changed)
        return stream.read(size)

    monkeypatch.setattr(
        retained.os,
        "fdopen",
        lambda *args, **kwargs: _Reader(original_fdopen(*args, **kwargs), read),
    )
    with pytest.raises(StorageError, match="^storage.integrity_failed$"):
        retained.prepare_retained_transcript(source, output, **_arguments(_ORIGINAL))
    assert requests == [len(_ORIGINAL) + 1]
    assert not output.exists()
    assert source.read_bytes() == changed


@pytest.mark.parametrize("policy", _POLICIES)
def test_retained_history_does_not_inherit_fresh_upload_eight_mib_limit(
    tmp_path, policy
):
    original = b"x" * (8 * 1024**2 + 1) + b"\n\n" + _ORIGINAL
    source, output = _paths(tmp_path, original)
    prepared = retained.prepare_retained_transcript(
        source, output, **_arguments(original, policy=policy, maximum=200)
    )
    _assert_document(prepared, [(9.125, 1.5, "kept")])
    assert source.read_bytes() == original


@pytest.mark.parametrize("maximum", [0, 32, 80])
def test_output_reservation_exhaustion_removes_only_new_output(tmp_path, maximum):
    source, output = _paths(tmp_path)
    with pytest.raises(StorageError) as caught:
        retained.prepare_retained_transcript(
            source, output, **_arguments(_ORIGINAL, maximum=maximum)
        )
    assert caught.value.code == "storage.capacity_exhausted" and caught.value.retryable
    assert source.read_bytes() == _ORIGINAL
    assert not output.exists()


@pytest.mark.parametrize("same_as_source", [False, True])
@pytest.mark.parametrize("failure", ["none", "digest", "count", "capacity"])
def test_existing_destination_is_never_replaced_or_removed(
    tmp_path, same_as_source, failure
):
    source, output = _paths(tmp_path)
    if same_as_source:
        output = source
        existing = _ORIGINAL
    else:
        existing = b"another operation owns this"
        output.write_bytes(existing)
    arguments = _arguments(_ORIGINAL)
    if failure == "digest":
        arguments["expected_sha256"] = "0" * 64
    elif failure == "count":
        arguments["expected_segments"] = 0
    elif failure == "capacity":
        arguments["maximum_output"] = 0
    with pytest.raises(StorageError):
        retained.prepare_retained_transcript(source, output, **arguments)
    assert output.read_bytes() == existing
    assert source.read_bytes() == _ORIGINAL


@pytest.mark.parametrize("stage", ["write", "close"])
def test_disk_errors_are_safe_and_cleanup_follows_writer_close(
    tmp_path, monkeypatch, stage
):
    source, output = _paths(tmp_path)
    original_open = Path.open
    closed = []

    class Writer:
        def __init__(self, stream):
            self.stream = stream

        def __enter__(self):
            self.stream.__enter__()
            return self

        def __exit__(self, *args):
            self.stream.__exit__(*args)
            closed.append(self.stream.closed)
            if stage == "close":
                raise OSError(errno.EIO, "private native failure", str(output))

        def write(self, chunk):
            if stage == "write":
                self.stream.write(chunk[:1])
                raise OSError(errno.ENOSPC, "private disk failure", str(output))
            return self.stream.write(chunk)

    def opened(path, mode="r", *args, **kwargs):
        stream = original_open(path, mode, *args, **kwargs)
        return Writer(stream) if path == output and mode == "xb" else stream

    monkeypatch.setattr(Path, "open", opened)
    with pytest.raises(StorageError) as caught:
        retained.prepare_retained_transcript(source, output, **_arguments(_ORIGINAL))
    assert str(caught.value) == (
        "storage.capacity_exhausted" if stage == "write" else "storage.local_io_failed"
    )
    assert closed == [True]
    assert not output.exists()
    assert source.read_bytes() == _ORIGINAL


def test_hard_link_input_is_refused_before_read(tmp_path):
    source, output = _paths(tmp_path)
    alias = tmp_path / "alias.srt"
    os.link(source, alias)
    with pytest.raises(StorageError, match="^storage.invalid_request$"):
        retained.prepare_retained_transcript(source, output, **_arguments(_ORIGINAL))
    assert source.read_bytes() == alias.read_bytes() == _ORIGINAL
    assert not output.exists()


@pytest.mark.parametrize("ancestor", [False, True])
def test_symlink_input_or_ancestor_is_refused(tmp_path, ancestor):
    real = tmp_path / "real"
    real.mkdir()
    target, output = _paths(real)
    link = tmp_path / ("linked" if ancestor else "linked.srt")
    try:
        link.symlink_to(real if ancestor else target, target_is_directory=ancestor)
    except (OSError, NotImplementedError):
        pytest.skip(
            "host cannot create symlinks; deterministic reparse tests also cover refusal"
        )
    source = link / target.name if ancestor else link
    with pytest.raises(StorageError, match="^storage.invalid_request$"):
        retained.prepare_retained_transcript(source, output, **_arguments(_ORIGINAL))
    assert target.read_bytes() == _ORIGINAL
    assert link.is_symlink()
    assert not output.exists()


def _stat_copy(info, **changes):
    fields = {name: getattr(info, name) for name in dir(info) if name.startswith("st_")}
    return SimpleNamespace(**(fields | changes))


@pytest.mark.parametrize("kind", ["reparse", "ancestor-reparse", "fifo", "directory"])
def test_unsafe_file_metadata_never_reaches_open(tmp_path, monkeypatch, kind):
    source, output = _paths(tmp_path)
    original_lstat = Path.lstat

    def lstat(path, *args, **kwargs):
        info = original_lstat(path, *args, **kwargs)
        target = source.parent if kind == "ancestor-reparse" else source
        if path == target:
            if "reparse" in kind:
                return _stat_copy(
                    info, st_file_attributes=stat.FILE_ATTRIBUTE_REPARSE_POINT
                )
            return _stat_copy(
                info, st_mode=stat.S_IFIFO if kind == "fifo" else stat.S_IFDIR
            )
        return info

    def forbidden(*args, **kwargs):
        pytest.fail("unsafe source must be rejected before opening")

    monkeypatch.setattr(Path, "lstat", lstat)
    monkeypatch.setattr(retained.os, "open", forbidden)
    with pytest.raises(StorageError, match="^storage.invalid_request$"):
        retained.prepare_retained_transcript(source, output, **_arguments(_ORIGINAL))
    assert source.read_bytes() == _ORIGINAL
    assert not output.exists()


def test_source_replaced_between_lstat_and_initial_open_is_refused(
    tmp_path, monkeypatch
):
    source, output = _paths(tmp_path)
    replacement = tmp_path / "replacement.srt"
    replacement.write_bytes(_ORIGINAL)
    original_stat = source.stat()
    os.utime(replacement, ns=(original_stat.st_atime_ns, original_stat.st_mtime_ns))
    saved = tmp_path / "original.srt"
    original_open = os.open

    def opened(path, *args, **kwargs):
        if Path(path) == source:
            source.rename(saved)
            replacement.rename(source)
        return original_open(path, *args, **kwargs)

    monkeypatch.setattr(retained.os, "open", opened)
    with pytest.raises(StorageError, match="^storage.source_changed$"):
        retained.prepare_retained_transcript(source, output, **_arguments(_ORIGINAL))
    assert source.read_bytes() == saved.read_bytes() == _ORIGINAL
    assert not output.exists()


@pytest.mark.parametrize("stage", ["after-read", "during-cues", "after-write"])
def test_source_mutation_through_decode_and_normalization_is_fenced(
    tmp_path, monkeypatch, stage
):
    source, output = _paths(tmp_path)
    changed = _ORIGINAL.replace(b"kept", b"else")
    original_fdopen = os.fdopen
    original_write = retained.write_transcript_document
    mutated = []

    def mutate():
        source.write_bytes(changed)
        # Same length and content digest were already verified; a changed mtime
        # is enough here. The independent reopened-ctime test covers that fence.
        before = source.stat()
        os.utime(source, ns=(before.st_atime_ns, before.st_mtime_ns + 2_000_000_000))
        mutated.append(True)

    def read(stream, size):
        value = stream.read(size)
        mutate()
        return value

    def write(destination, segments, *, maximum):
        def cues():
            for segment in segments:
                yield segment
                mutate()

        result = original_write(
            destination, cues() if stage == "during-cues" else segments, maximum=maximum
        )
        if stage == "after-write":
            mutate()
        return result

    if stage == "after-read":
        monkeypatch.setattr(
            retained.os,
            "fdopen",
            lambda *args, **kwargs: _Reader(original_fdopen(*args, **kwargs), read),
        )
    else:
        monkeypatch.setattr(retained, "write_transcript_document", write)
    with pytest.raises(StorageError, match="^storage.source_changed$"):
        retained.prepare_retained_transcript(source, output, **_arguments(_ORIGINAL))
    assert mutated == [True]
    assert source.read_bytes() == changed
    assert not output.exists()
    source.rename(source.with_suffix(".closed"))


@pytest.mark.parametrize("change", ["identity", "ctime"])
def test_reopened_pathname_is_compared_with_original_descriptor(
    tmp_path, monkeypatch, change
):
    source, output = _paths(tmp_path)
    alternate = tmp_path / "alternate.srt"
    alternate.write_bytes(_ORIGINAL)
    info = source.stat()
    os.utime(alternate, ns=(info.st_atime_ns, info.st_mtime_ns))
    original_open, original_fstat = os.open, os.fstat
    descriptors = []

    def opened(path, *args, **kwargs):
        if Path(path) == source:
            if descriptors and change == "identity":
                path = alternate
            descriptor = original_open(path, *args, **kwargs)
            descriptors.append(descriptor)
            return descriptor
        return original_open(path, *args, **kwargs)

    def fstat(descriptor):
        info = original_fstat(descriptor)
        if change == "ctime" and len(descriptors) == 2 and descriptor == descriptors[1]:
            return _stat_copy(info, st_ctime_ns=info.st_ctime_ns + 1_000_000)
        return info

    monkeypatch.setattr(retained.os, "open", opened)
    monkeypatch.setattr(retained.os, "fstat", fstat)
    with pytest.raises(StorageError, match="^storage.source_changed$"):
        retained.prepare_retained_transcript(source, output, **_arguments(_ORIGINAL))
    assert len(descriptors) == 2
    assert source.read_bytes() == alternate.read_bytes() == _ORIGINAL
    assert not output.exists()


@pytest.mark.parametrize("changed", [False, True])
def test_lstat_and_fstat_ctime_semantics_are_compared_within_each_api(
    tmp_path, monkeypatch, changed
):
    source, output = _paths(tmp_path)
    original_lstat, original_write = Path.lstat, retained.write_transcript_document
    finished = False

    def lstat(path, *args, **kwargs):
        info = original_lstat(path, *args, **kwargs)
        if path == source:
            # Model Windows creation time versus descriptor change time. Stable
            # cross-API differences are valid; a path-only change is not.
            delta = 20_000_000_000 + int(finished and changed)
            return _stat_copy(info, st_ctime_ns=info.st_ctime_ns + delta)
        return info

    def write(*args, **kwargs):
        nonlocal finished
        result = original_write(*args, **kwargs)
        finished = True
        return result

    monkeypatch.setattr(Path, "lstat", lstat)
    monkeypatch.setattr(retained, "write_transcript_document", write)
    if changed:
        with pytest.raises(StorageError, match="^storage.source_changed$"):
            retained.prepare_retained_transcript(
                source, output, **_arguments(_ORIGINAL)
            )
        assert not output.exists()
    else:
        prepared = retained.prepare_retained_transcript(
            source, output, **_arguments(_ORIGINAL)
        )
        _assert_document(prepared, [(9.125, 1.5, "kept")])
    assert source.read_bytes() == _ORIGINAL


def test_rss_yields_cues_without_using_the_whole_list_parser(tmp_path, monkeypatch):
    from app.services.content.audiobook import audiobook_subtitles

    original = _ORIGINAL + b"\n" + _ORIGINAL
    source, output = _paths(tmp_path, original)
    original_write = retained.write_transcript_document
    observed = []

    def forbidden(*args, **kwargs):
        pytest.fail("historical worker cannot hydrate the RSS list parser")

    def write(destination, segments, *, maximum):
        assert iter(segments) is segments
        observed.append(True)
        return original_write(destination, segments, maximum=maximum)

    monkeypatch.setattr(audiobook_subtitles, "parse_srt_segments", forbidden)
    monkeypatch.setattr(retained, "iter_subtitle_text", forbidden)
    monkeypatch.setattr(retained, "write_transcript_document", write)
    prepared = retained.prepare_retained_transcript(
        source, output, **_arguments(original, count=2, policy="rss-srt-v1")
    )
    assert observed == [True]
    _assert_document(prepared, [(9.125, 1.5, "kept"), (9.125, 1.5, "kept")])


def test_local_delegates_to_unchanged_incremental_codec(tmp_path, monkeypatch):
    source, output = _paths(tmp_path)
    original_iter = retained.iter_subtitle_text
    observed = []

    def blocks(content, *, extension):
        observed.append((content, extension))
        yield from original_iter(content, extension=extension)

    monkeypatch.setattr(retained, "iter_subtitle_text", blocks)
    prepared = retained.prepare_retained_transcript(
        source, output, **_arguments(_ORIGINAL)
    )
    assert observed == [(_ORIGINAL.decode(), ".srt")]
    _assert_document(prepared, [(9.125, 1.5, "kept")])


def test_native_spawn_returns_only_the_prepared_file_receipt(tmp_path):
    source, output = _paths(tmp_path)
    # Spawn only inside the test, never during module import. The pytest/runner
    # entrypoints retain their normal __main__ guards on Windows.
    with ProcessPoolExecutor(
        max_workers=1, mp_context=multiprocessing.get_context("spawn")
    ) as pool:
        prepared = pool.submit(
            retained.prepare_retained_transcript,
            source,
            output,
            **_arguments(_ORIGINAL),
        ).result(timeout=30)
    _assert_document(prepared, [(9.125, 1.5, "kept")])
    assert source.read_bytes() == _ORIGINAL
