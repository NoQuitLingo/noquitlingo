"""File projection parity, canonical validation and bounded transcript working set."""

from dataclasses import replace
import hashlib
import json
import tracemalloc

import pytest

from app.models.content.audiobook_transcript_schemas import AudiobookTranscriptSegment
from app.services.content.audiobook import bundle_streaming as streaming
from app.services.content.audiobook.bundle_projection import project_audiobook_bundle
from app.services.content.audiobook.transcript_document import (
    InvalidTranscriptDocument,
    decode_transcript_document,
    prepare_transcript_document,
)
from app.services.content.audiobook.transcript_preparation import (
    PreparedTranscriptFile,
    write_transcript_document,
)
from app.services.content.audiobook.transcript_spans import iter_transcript_cue_spans
from app.services.content.core import canonical_json_stream as primitives
from app.services.core.managed_storage import StorageError
from tests.test_audiobook_bundle_projection import CASES, _prepare, _track


def file_candidate(tmp_path, encoded, *, count):
    path = tmp_path / "transcript.json"
    path.write_bytes(encoded)
    return PreparedTranscriptFile(
        path, hashlib.sha256(encoded).hexdigest(), len(encoded), count
    )


def project(
    tmp_path,
    manifest,
    candidate,
    *,
    revision="selected-v1",
    track_index=0,
    maximum=256 * 1024**2,
):
    return streaming.write_audiobook_bundle(
        manifest,
        tmp_path / "bundle.json",
        track_index=track_index,
        transcript=candidate,
        transcript_revision=revision,
        maximum=maximum,
    )


@pytest.mark.parametrize("extension,text,cues", CASES)
@pytest.mark.parametrize("track_index", [0, 1])
def test_full_model_and_canonical_wire_parity(
    tmp_path, extension, text, cues, track_index
):
    key = f"source-subtitles/000001{extension}"
    tracks = (
        _track(media="media/000001.m4b", subtitle=key, end=10.5),
        _track(1, media="media/000001.m4b", subtitle=key, start=10.5, end=20.0),
    )
    manifest, snapshots = _prepare(tmp_path, tracks, {key: text.encode("utf-8")})
    document, revision, expected = snapshots[track_index]
    frozen = prepare_transcript_document(document.segments)
    candidate = file_candidate(
        tmp_path, frozen.content_json.encode("utf-8"), count=frozen.segment_count
    )
    result = project(
        tmp_path, manifest, candidate, revision=revision, track_index=track_index
    )
    encoded = result.path.read_bytes()
    assert json.loads(encoded) == expected
    assert encoded == json.dumps(
        expected,
        ensure_ascii=False,
        allow_nan=False,
        sort_keys=True,
        separators=(",", ":"),
    ).encode("utf-8")
    assert result.size_bytes == len(encoded)
    assert result.sha256 == hashlib.sha256(encoded).hexdigest()
    assert candidate.path.read_bytes() == frozen.content_json.encode("utf-8")


@pytest.mark.parametrize("core_revision", [None, "retained-v1"])
def test_streamed_metadata_uses_the_selected_subtitle_sample(tmp_path, core_revision):
    manifest, _ = _prepare(tmp_path, (_track(),), {})
    cue = AudiobookTranscriptSegment(
        text="La mesa de la cocina tiene el pan y la leche.", start_time=0, end_time=5
    )
    frozen = prepare_transcript_document([cue])
    result = streaming.write_audiobook_bundle(
        manifest,
        tmp_path / "bundle.json",
        track_index=0,
        transcript=file_candidate(tmp_path, frozen.content_json.encode(), count=1),
        transcript_revision=frozen.id,
        selected_language="und",
        retained_core_revision=core_revision,
        maximum=64 * 1024,
    )
    metadata = json.loads(result.path.read_bytes())["metadata"]
    assert metadata["content_language"] == "es"
    assert metadata["language_source"] == "sample"
    if core_revision is None:
        assert not metadata["capabilities"]["supports_highlight"]
    else:
        assert "capabilities" not in metadata


@pytest.mark.parametrize("present", [False, True])
def test_absent_and_empty_document_keep_revision_and_no_generated_filename(
    tmp_path, present
):
    manifest, _ = _prepare(tmp_path, (_track(),), {})
    frozen = prepare_transcript_document([])
    candidate = (
        file_candidate(tmp_path, frozen.content_json.encode(), count=0)
        if present
        else None
    )
    revision = frozen.id if present else "missing"
    result = project(tmp_path, manifest, candidate, revision=revision)
    expected = project_audiobook_bundle(
        manifest,
        track_index=0,
        transcript=decode_transcript_document(frozen) if present else None,
        transcript_revision=revision,
    ).model_dump(mode="json")
    assert json.loads(result.path.read_bytes()) == expected
    assert expected["metadata"]["subtitle_file"] is None


@pytest.mark.parametrize("chunk", [1, 7, 64 * 1024])
def test_utf8_escape_boundaries_empty_cues_repeated_and_negative_zero_times(
    tmp_path, monkeypatch, chunk
):
    manifest, _ = _prepare(tmp_path, (_track(),), {})
    texts = [
        "",
        '\ufeff  café 世界 🙂 \n\t\x00\x1f\\/"  ',
        "",
        " ",
        "repeated",
        "repeated",
    ]
    frozen = prepare_transcript_document(
        AudiobookTranscriptSegment(text=text, start_time=-0.0, end_time=-1e-30)
        for text in texts
    )
    candidate = file_candidate(
        tmp_path, frozen.content_json.encode("utf-8"), count=len(texts)
    )
    monkeypatch.setattr(primitives, "_CHUNK", chunk)
    result = project(tmp_path, manifest, candidate)
    expected = project_audiobook_bundle(
        manifest,
        track_index=0,
        transcript=decode_transcript_document(frozen),
        transcript_revision="selected-v1",
    ).model_dump(mode="json")
    assert json.loads(result.path.read_bytes()) == expected
    assert expected["full_text"] == " ".join(text for text in texts if text)
    assert b'"start_time":-0.0' in result.path.read_bytes()


GOOD = b'{"format_version":1,"segments":[{"end_time":2.0,"start_time":1.0,"text":"x"}]}'
INVALID = [
    b"",
    b"null",
    b"{}",
    b"[1]",
    b" " + GOOD,
    GOOD + b"\n",
    GOOD + GOOD,
    GOOD.replace(b'"format_version":1', b'"format_version":true'),
    GOOD.replace(b'"format_version":1', b'"format_version":1.0'),
    GOOD.replace(b'"format_version":1', b'"format_version":2'),
    GOOD.replace(b'"segments":', b'"segments":null,"unused":'),
    GOOD.replace(
        b'"end_time":2.0,"start_time":1.0', b'"start_time":1.0,"end_time":2.0'
    ),
    GOOD.replace(b'"text":"x"', b'"text":"x","unused":0'),
    GOOD.replace(b'"text":"x"', b'"text":"x","text":"x"'),
    GOOD.replace(b'"text":"x"', b'"text":null'),
    GOOD.replace(b'"text":"x"', b'"text":["x"]'),
    GOOD.replace(b'"text":"x"', b'"text":"\\u0078"'),
    GOOD.replace(b'"text":"x"', b'"text":"\\ud800"'),
    GOOD.replace(b'"text":"x"', b'"text":"\xff"'),
    GOOD.replace(b'"text":"x"', b'"text":"unterminated'),
    GOOD.replace(b":2.0,", b":2,"),
    GOOD.replace(b":2.0,", b":2.00,"),
    GOOD.replace(b":2.0,", b":NaN,"),
    GOOD.replace(b":2.0,", b":Infinity,"),
    GOOD.replace(b":2.0,", b":1e+999,"),
    GOOD.replace(b":2.0,", b":false,"),
    GOOD.replace(b":2.0,", b":" + b"8" * 10000 + b","),
    GOOD[:-1],
    GOOD.replace(b"}]}", b"},]}"),
]


@pytest.mark.parametrize("encoded", INVALID)
def test_wrong_canonical_schema_with_matching_digest_cannot_publish_output(
    tmp_path, encoded
):
    manifest, _ = _prepare(tmp_path, (_track(),), {})
    candidate = file_candidate(tmp_path, encoded, count=1)
    with pytest.raises(InvalidTranscriptDocument):
        project(tmp_path, manifest, candidate)
    assert not (tmp_path / "bundle.json").exists()
    assert candidate.path.read_bytes() == encoded


@pytest.mark.parametrize(
    "changed",
    [
        {"id": "f" * 64},
        {"id": "not-a-digest"},
        {"size_bytes": 1},
        {"size_bytes": True},
        {"segment_count": 0},
        {"segment_count": 2},
        {"segment_count": -1},
        {"segment_count": True},
        {"format_version": 2},
        {"format_version": True},
    ],
)
def test_document_identity_and_count_match_after_full_consumption(tmp_path, changed):
    manifest, _ = _prepare(tmp_path, (_track(),), {})
    candidate = replace(file_candidate(tmp_path, GOOD, count=1), **changed)
    with pytest.raises(InvalidTranscriptDocument):
        project(tmp_path, manifest, candidate)
    assert not (tmp_path / "bundle.json").exists()


@pytest.mark.parametrize("maximum", [0, 100, 1000])
def test_output_pressure_is_retryable_and_keeps_input(tmp_path, maximum):
    manifest, _ = _prepare(tmp_path, (_track(),), {})
    candidate = file_candidate(tmp_path, GOOD, count=1)
    with pytest.raises(StorageError) as caught:
        project(tmp_path, manifest, candidate, maximum=maximum)
    assert caught.value.code == "storage.capacity_exhausted" and caught.value.retryable
    assert not (tmp_path / "bundle.json").exists()
    assert candidate.path.read_bytes() == GOOD


def test_partial_file_failure_releases_both_scanner_and_output(tmp_path, monkeypatch):
    manifest, _ = _prepare(tmp_path, (_track(),), {})
    candidate = file_candidate(tmp_path, GOOD, count=1)
    original = streaming.BoundedJsonWriter.write

    def fail(writer, encoded):
        result = original(writer, encoded)
        if writer.size > 500:
            raise OSError("injected output failure")
        return result

    monkeypatch.setattr(streaming.BoundedJsonWriter, "write", fail)
    with pytest.raises(OSError, match="injected output failure"):
        project(tmp_path, manifest, candidate)
    assert not (tmp_path / "bundle.json").exists()
    candidate.path.rename(candidate.path.with_suffix(".closed"))


def test_existing_output_is_not_overwritten_or_unlinked(tmp_path):
    manifest, _ = _prepare(tmp_path, (_track(),), {})
    candidate = file_candidate(tmp_path, GOOD, count=1)
    (tmp_path / "bundle.json").write_bytes(b"another owner")
    with pytest.raises(FileExistsError):
        project(tmp_path, manifest, candidate)
    assert (tmp_path / "bundle.json").read_bytes() == b"another owner"


def test_changed_file_between_projection_passes_is_rejected(tmp_path, monkeypatch):
    manifest, _ = _prepare(tmp_path, (_track(),), {})
    candidate = file_candidate(tmp_path, GOOD, count=1)
    original = streaming._full_text

    def mutate(writer, prepared):
        prepared.path.write_bytes(GOOD.replace(b'"x"', b'"y"'))
        original(writer, prepared)

    monkeypatch.setattr(streaming, "_full_text", mutate)
    with pytest.raises(InvalidTranscriptDocument):
        project(tmp_path, manifest, candidate)
    assert not (tmp_path / "bundle.json").exists()


@pytest.mark.parametrize("shape", ["giant-text", "dense-cues"])
def test_transcript_working_memory_is_not_proportional_to_wire_size(
    tmp_path, monkeypatch, shape
):
    manifest, _ = _prepare(tmp_path, (_track(),), {})
    if shape == "giant-text":
        segments = [
            AudiobookTranscriptSegment(
                text=(("世界 🙂 " * 4096 + "\\") * 512), start_time=1.0, end_time=2.0
            )
        ]
    else:
        segments = (
            AudiobookTranscriptSegment(
                text=f"Cue {i}", start_time=float(i), end_time=float(i + 1)
            )
            for i in range(20000)
        )
    candidate = write_transcript_document(
        tmp_path / "transcript.json", segments, maximum=64 * 1024**2
    )
    del segments
    original = json.loads

    def only_small_token(value, *args, **kwargs):
        assert len(value) <= 32, "projection hydrated a complete cue/document"
        return original(value, *args, **kwargs)

    with monkeypatch.context() as guard:
        guard.setattr(json, "loads", only_small_token)
        tracemalloc.start()
        try:
            result = project(tmp_path, manifest, candidate)
            _, peak = tracemalloc.get_traced_memory()
        finally:
            tracemalloc.stop()
    assert result.size_bytes > 8 * 1024**2
    assert peak < 4 * 1024**2  # Only Python projection, not native worker RSS.
    with result.path.open("rb") as stream:
        assert hashlib.file_digest(stream, "sha256").hexdigest() == result.sha256
    assert {path.name for path in tmp_path.iterdir() if path.is_file()} == {
        "transcript.json",
        "bundle.json",
    }


def test_exhausted_or_closed_scanner_releases_its_input_handle(tmp_path):
    candidate = file_candidate(tmp_path, GOOD, count=1)
    cues = iter_transcript_cue_spans(candidate)
    assert next(cues).has_text
    cues.close()
    renamed = candidate.path.with_suffix(".closed")
    candidate.path.rename(renamed)
    with pytest.raises(FileNotFoundError):
        list(iter_transcript_cue_spans(candidate))
