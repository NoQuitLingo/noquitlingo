"""Exact normalized-document semantics; storage/admission belongs to its callers."""

from dataclasses import replace
import hashlib
import json

from pydantic import ValidationError
import pytest

from app.models.content.audiobook_transcript_schemas import AudiobookTranscriptSegment
from app.services.content.audiobook.subtitle_codec import parse_subtitle_text
from app.services.content.audiobook.transcript_document import (
    InvalidTranscriptDocument,
    PreparedTranscriptDocument,
    decode_transcript_document,
    prepare_transcript_document,
)


def segment(text="Hello", start=1.0, end=2.0):
    return AudiobookTranscriptSegment(text=text, start_time=start, end_time=end)


def with_json(content, *, count=1, version=1):
    encoded = content.encode("utf-8")
    return PreparedTranscriptDocument(
        id=hashlib.sha256(encoded).hexdigest(),
        content_json=content,
        size_bytes=len(encoded),
        segment_count=count,
        format_version=version,
    )


@pytest.mark.parametrize("text,start,end", [("", -1.5, -2.75), ("  雪\n", 0.0, 0.0)])
def test_public_segment_schema_preserves_canonical_cues(text, start, end):
    from app.models.content.audiobook_schemas import (
        AudiobookTranscriptSegment as PublicSegment,
    )

    cue = segment(text, start, end)
    assert (
        PublicSegment.model_validate(cue.model_dump()).model_dump() == cue.model_dump()
    )
    for invalid in (float("nan"), float("inf"), float("-inf")):
        with pytest.raises(ValidationError):
            PublicSegment(start_time=invalid, end_time=end, text=text)


def test_empty_document_has_explicit_versioned_representation():
    prepared = prepare_transcript_document([])
    assert prepared.content_json == '{"format_version":1,"segments":[]}'
    assert prepared.size_bytes == 34
    assert prepared.id == hashlib.sha256(prepared.content_json.encode()).hexdigest()
    assert prepared.segment_count == 0
    assert decode_transcript_document(prepared).segments == ()


def test_document_keeps_unicode_whitespace_repeats_order_and_unusual_timing():
    segments = (
        segment("\ufeff  café 世界 🎧\n\x00 ", 7.75, 1.125),
        segment("", -0.0, -0.0),
        segment("repeat", -1.5, 0.0),
        segment("repeat", -1.5, 0.0),
    )
    prepared = prepare_transcript_document(iter(segments))
    decoded = decode_transcript_document(prepared)
    assert decoded.segments == segments
    assert prepared.segment_count == 4
    assert "café 世界 🎧" in prepared.content_json
    assert prepared.size_bytes == len(prepared.content_json.encode("utf-8"))
    assert prepared.size_bytes > len(prepared.content_json)
    assert '"start_time":-0.0' in prepared.content_json
    assert prepare_transcript_document(decoded.segments) == prepared
    with pytest.raises(ValidationError):
        decoded.segments[0].text = "changed"
    with pytest.raises(ValidationError):
        decoded.segments = ()


@pytest.mark.parametrize("field", ["text", "start_time", "end_time"])
def test_every_timed_text_component_changes_identity(field):
    original = segment()
    values = original.model_dump()
    values[field] = "different" if field == "text" else 9.0
    assert (
        prepare_transcript_document([original]).id
        != prepare_transcript_document([AudiobookTranscriptSegment(**values)]).id
    )


@pytest.mark.parametrize(
    "time", [float("inf"), float("-inf"), float("nan"), "1", True, None]
)
@pytest.mark.parametrize("field", ["start_time", "end_time"])
def test_normalized_times_do_not_coerce_invalid_values(field, time):
    values = segment().model_dump()
    values[field] = time
    with pytest.raises(ValidationError):
        AudiobookTranscriptSegment(**values)


@pytest.mark.parametrize(
    "changes",
    [
        {"id": "a" * 64},
        {"id": "NOT-A-DIGEST"},
        {"size_bytes": 1},
        {"size_bytes": 0},
        {"size_bytes": True},
        {"segment_count": 2},
        {"segment_count": -1},
        {"segment_count": True},
        {"format_version": 2},
        {"format_version": True},
        {"content_json": "changed"},
        {"content_json": "\ud800"},
    ],
)
def test_metadata_or_byte_corruption_is_not_silently_accepted(changes):
    prepared = prepare_transcript_document([segment()])
    with pytest.raises(InvalidTranscriptDocument):
        decode_transcript_document(replace(prepared, **changes))


@pytest.mark.parametrize(
    "content,count",
    [
        ("[]", 0),
        ('{"segments":[]}', 0),
        ('{"format_version":2,"segments":[]}', 0),
        ('{"format_version":true,"segments":[]}', 0),
        ('{"format_version":1, "segments":[]}', 0),
        ('{"segments":[],"format_version":1}', 0),
        ('{"format_version":1,"format_version":1,"segments":[]}', 0),
        ('{"extra":"not allowed","format_version":1,"segments":[]}', 0),
        (
            '{"format_version":1,"segments":[{"end_time":2,"start_time":1,"text":"Hello"}]}',
            1,
        ),
        (
            '{"format_version":1,"segments":[{"end_time":2.0,"start_time":1.0,"text":null}]}',
            1,
        ),
        (
            '{"format_version":1,"segments":[{"end_time":NaN,"start_time":1.0,"text":"Hello"}]}',
            1,
        ),
        ('{"format_version":1,"segments":[{"end_time":2.0,"text":"Hello"}]}', 1),
        (
            '{"format_version":1,"segments":[{"end_time":2.0,"start_time":1.0,"text":"\\ud800"}]}',
            1,
        ),
        ("not-json", 0),
    ],
)
def test_matching_digest_does_not_admit_invalid_or_noncanonical_json(content, count):
    with pytest.raises(InvalidTranscriptDocument):
        decode_transcript_document(with_json(content, count=count))


@pytest.mark.parametrize(
    "extension,content",
    [
        (
            ".srt",
            "1\n00:00:05,500 --> 00:00:01,250\n  Hello\nthere  \n\n2\n00:00:02,000 --> 00:00:02,000\n",
        ),
        (
            ".vtt",
            "WEBVTT\n\n00:00:01.000 --> 00:00:04.500\nWorld\n\n00:00:01.000 --> 00:00:04.500\nWorld",
        ),
        (".lrc", "\ufeff[00:10]Later\n[00:05]Earlier\n[00:07]"),
    ],
)
def test_pure_codec_output_roundtrips_without_additional_parser_policy(
    extension, content
):
    blocks = parse_subtitle_text(content, extension=extension)
    cues = tuple(segment(b.text, b.start_time, b.end_time) for b in blocks)
    prepared = prepare_transcript_document(cues)
    assert decode_transcript_document(prepared).segments == cues
    assert json.loads(prepared.content_json)["segments"] == [
        c.model_dump() for c in cues
    ]
