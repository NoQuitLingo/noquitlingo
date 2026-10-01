"""Full legacy bundle parity for admitted fixtures, not import/API admission tests."""

import builtins
import hashlib
import io
import json
import os
from pathlib import Path
import uuid

import pytest

from app.models.content.audiobook_transcript_schemas import (
    AudiobookTranscriptDocumentV1,
    AudiobookTranscriptSegment,
)
from app.services.content.audiobook.audiobook_identity import (
    build_audiobook_source_id,
    build_local_audiobook_track_id,
)
from app.services.content.audiobook.audiobook_subtitles import subtitle_revision
from app.services.content.audiobook.bundle_projection import project_audiobook_bundle
from app.services.content.audiobook.delivery_manifest import (
    AudiobookDeliveryComponent,
    AudiobookDeliveryManifest,
    AudiobookDeliveryTrack,
)
from app.services.content.audiobook.subtitle_codec import parse_subtitle_text
from app.services.content.audiobook.transcript_document import (
    decode_transcript_document,
    prepare_transcript_document,
)
from app.services.content_providers.audiobook_provider import AudiobookProvider


ASSET_ID = "12345678-1234-4567-89ab-123456789abc"
BOOK_ID = f"managed-{ASSET_ID}"


def _track(index=0, *, media="media/000001.mp3", subtitle=None, start=0.0, end=None):
    return AudiobookDeliveryTrack(
        index=index,
        title=f"Track {index + 1}",
        media_path=media,
        subtitle_path=subtitle,
        start_time=start,
        end_time=end,
    )


def _prepare(tmp_path, tracks, subtitles, **descriptive):
    """Snapshot validated directory facts and the unchanged path-based reader.

    Audio bytes stand in for already-inspected recordings; no probing, SQL
    authorization or storage receipts are claimed by these projection tests.
    """
    payloads = {track.media_path: b"admitted recording fixture" for track in tracks}
    payloads.update(subtitles)
    media_types = {
        ".mp3": "audio/mpeg",
        ".m4b": "audio/mp4",
        ".wav": "audio/wav",
        ".srt": "application/x-subrip",
        ".vtt": "text/vtt",
        ".lrc": "text/plain",
    }
    codecs = {".mp3": "mp3", ".m4b": "aac_lc", ".wav": "pcm_s16le"}
    components = []
    book_path = tmp_path / "managed-uploads" / ASSET_ID[:2] / ASSET_ID
    for key, payload in payloads.items():
        path = book_path / key
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(payload)
        audio = key.startswith("media/")
        components.append(
            AudiobookDeliveryComponent(
                key=key,
                kind="audio" if audio else "subtitle",
                sha256=hashlib.sha256(payload).hexdigest(),
                size_bytes=len(payload),
                media_type=media_types[path.suffix],
                duration=4000.0 if audio else None,
                codec=codecs[path.suffix] if audio else None,
            )
        )
    manifest = AudiobookDeliveryManifest(
        book_id=BOOK_ID,
        fingerprint="a" * 64,
        build_fingerprint="b" * 64,
        accepted_size_bytes=sum(map(len, payloads.values())),
        physical_audio_count=len({track.media_path for track in tracks}),
        cover_path=None,
        components=tuple(components),
        tracks=tracks,
        **{"title": "Book title", **descriptive},
    )
    (book_path / "manifest.json").write_text(
        json.dumps(
            {
                **manifest.model_dump(mode="json"),
                "version": 1,
                "kind": "managed_audiobook",
                "asset_id": ASSET_ID,
            }
        ),
        encoding="utf-8",
    )
    provider = AudiobookProvider()
    provider.AUDIOBOOK_DIR = tmp_path
    snapshots = []
    for track in tracks:
        path = book_path / track.subtitle_path if track.subtitle_path else None
        document = None
        if path is not None:
            # UTF-8/universal newlines and format-specific BOM handling are
            # upstream of the projection, exactly as in the provider wrappers.
            blocks = parse_subtitle_text(
                path.read_text(encoding="utf-8"), extension=path.suffix
            )
            document = decode_transcript_document(
                prepare_transcript_document(
                    AudiobookTranscriptSegment(
                        text=block.text,
                        start_time=block.start_time,
                        end_time=block.end_time,
                    )
                    for block in blocks
                )
            )
        revision = subtitle_revision(path)
        expected = provider._fetch_sync(
            book_id=BOOK_ID, track_index=track.index
        ).model_dump()
        # One intentional metadata extension to the frozen legacy reader shape:
        # bind playback/choice to the accepted package, not the subtitle digest.
        expected["metadata"]["source_revision"] = "a" * 64
        snapshots.append((document, revision, expected))
    return manifest, snapshots


def _project(monkeypatch, manifest, index, document, revision):
    """Forbid path access/content hashing after fixture prep, through model_dump."""

    def forbidden(*args, **kwargs):
        raise AssertionError(
            "bundle projection attempted file access or fresh identity"
        )

    with monkeypatch.context() as guard:
        for owner, names in (
            (builtins, ("open",)),
            (io, ("open",)),
            (
                os,
                ("open", "stat", "lstat", "listdir", "scandir", "readlink"),
            ),
            (
                Path,
                (
                    "open",
                    "read_text",
                    "read_bytes",
                    "stat",
                    "lstat",
                    "exists",
                    "is_file",
                    "is_dir",
                    "iterdir",
                    "glob",
                    "rglob",
                    "resolve",
                ),
            ),
            # Deterministic UUID5 track identity remains the existing helper's
            # policy; neither transcript/content hashes nor fresh IDs belong here.
            (hashlib, ("sha256", "file_digest")),
            (uuid, ("uuid4",)),
        ):
            for name in names:
                guard.setattr(owner, name, forbidden)
        return project_audiobook_bundle(
            manifest,
            track_index=index,
            transcript=document,
            transcript_revision=revision,
        ).model_dump()


CASES = [
    pytest.param(
        ".srt",
        "\ufeff9\n00:00:09,750 --> 00:00:01,125\n  Café <i>世界</i>\nagain  \n\n"
        "2\n00:00:02,000 --> 00:00:02,000\nsame\n\n"
        "2\n00:00:02,000 --> 00:00:02,000\nsame\n\n"
        "3\n00:00:03,000 --> 00:00:04,000\n \t\n",
        [
            (9.75, 1.125, "Café <i>世界</i> again"),
            (2, 2, "same"),
            (2, 2, "same"),
            (3, 4, ""),
        ],
        id="srt",
    ),
    pytest.param(
        ".vtt",
        "\ufeffWEBVTT\n\ncue-id\n00:00:09.750 --> 00:00:01.125\n  Café <i>世界</i>\nagain  \n\n"
        "00:00:02.000 --> 00:00:02.000\nsame\n\n"
        "00:00:02.000 --> 00:00:02.000\nsame\n\n"
        "00:00:03.000 --> 00:00:04.000\n \t\n",
        [
            (9.75, 1.125, "Café <i>世界</i> again"),
            (2, 2, "same"),
            (2, 2, "same"),
            (3, 4, ""),
        ],
        id="vtt",
    ),
    pytest.param(
        ".lrc",
        "\ufeff[00:09.75]  Café <i>世界</i>\n[00:02]same\n[00:02]same\n"
        "[00:03]  \n[00:04]last\n",
        [(9.75, 2, "Café <i>世界</i>"), (2, 2, "same"), (2, 3, "same"), (4, 9, "last")],
        id="lrc",
    ),
]


@pytest.mark.parametrize("extension,text,cues", CASES)
@pytest.mark.parametrize("newline", ["\n", "\r\n", "\r"], ids=["lf", "crlf", "cr"])
def test_full_legacy_bundle_parity_preserves_cues_and_defaults(
    tmp_path, monkeypatch, extension, text, cues, newline
):
    key = f"source-subtitles/000009{extension}"
    manifest, [(document, revision, expected)] = _prepare(
        tmp_path,
        (_track(subtitle=key),),
        {key: text.replace("\n", newline).encode("utf-8")},
    )
    frozen = manifest.model_dump(), document.model_dump()
    actual = _project(monkeypatch, manifest, 0, document, revision)
    assert actual == expected
    assert actual == _project(monkeypatch, manifest, 0, document, revision)
    assert (manifest.model_dump(), document.model_dump()) == frozen
    assert [
        (b["start_time"], b["end_time"], b["text"]) for b in actual["blocks"]
    ] == cues
    assert [b["sentences"] for b in actual["blocks"]] == [[text] for _, _, text in cues]
    assert actual["full_text"] == " ".join(text for _, _, text in cues if text)
    assert actual["title"] == "Book title"  # Not the single track's title.
    assert actual["metadata"]["audio_file"] == "000001.mp3"
    assert actual["metadata"]["subtitle_file"] == f"000009{extension}"
    assert actual["metadata"]["managed"] is True


@pytest.mark.parametrize("bom", ["", "\ufeff"])
def test_vtt_bom_header_behavior_is_decided_before_projection(
    tmp_path, monkeypatch, bom
):
    key = "source-subtitles/000001.vtt"
    manifest, [(document, revision, expected)] = _prepare(
        tmp_path,
        (_track(subtitle=key),),
        {key: f"{bom}WEBVTT\r00:00:01.000 --> 00:00:02.000\rx".encode("utf-8")},
    )
    actual = _project(monkeypatch, manifest, 0, document, revision)
    assert actual == expected
    # Without the BOM the legacy header consumes this malformed first cue.
    assert actual["full_text"] == ("x" if bom else "")
    assert actual["metadata"]["subtitle_revision"] == revision != "missing"


@pytest.mark.parametrize("extension", [None, ".srt", ".vtt", ".lrc"])
def test_absent_and_empty_present_documents_stay_distinct(
    tmp_path, monkeypatch, extension
):
    key = f"source-subtitles/000001{extension}" if extension else None
    manifest, [(document, revision, expected)] = _prepare(
        tmp_path, (_track(subtitle=key),), {key: b"\n \t\n"} if key else {}
    )
    actual = _project(monkeypatch, manifest, 0, document, revision)
    assert actual == expected
    assert actual["blocks"] == []
    assert actual["full_text"] == ""
    assert (document is None) == (extension is None)
    assert (actual["metadata"]["subtitle_revision"] == "missing") == (extension is None)
    assert actual["metadata"]["subtitle_file"] == (
        f"000001{extension}" if extension else None
    )


@pytest.mark.parametrize(
    "descriptive",
    [
        {},
        {
            "title": "  Book 世界  ",
            "author": "  Author ",
            "narrator": "Narrator",
            "description": "First\nSecond",
        },
        {"author": "", "narrator": "", "description": ""},
    ],
)
def test_manifest_descriptive_fields_are_present_only_when_non_none(
    tmp_path, monkeypatch, descriptive
):
    manifest, [(document, revision, expected)] = _prepare(
        tmp_path, (_track(),), {}, **descriptive
    )
    actual = _project(monkeypatch, manifest, 0, document, revision)
    assert actual == expected
    assert actual["title"] == manifest.title
    for key in ("title", "author", "narrator", "description"):
        value = getattr(manifest, key)
        assert (key in actual["metadata"]) == (value is not None)
        if value is not None:
            assert actual["metadata"][key] == value


def test_manifest_order_and_missing_track_do_not_fall_back_to_another_sidecar(
    tmp_path, monkeypatch
):
    key = "source-subtitles/000003.srt"
    tracks = (
        _track(media="media/000009.mp3", subtitle=key),
        _track(1, media="media/000002.wav"),
    )
    manifest, snapshots = _prepare(
        tmp_path, tracks, {key: b"1\n00:00:01,000 --> 00:00:02,000\nfirst track\n"}
    )
    for index, (document, revision, expected) in enumerate(snapshots):
        actual = _project(monkeypatch, manifest, index, document, revision)
        assert actual == expected
        assert actual["title"] == f"Book title - Track {index + 1}"
        assert actual["id"] == build_audiobook_source_id(BOOK_ID, index)
        assert actual["metadata"]["track_id"] == build_local_audiobook_track_id(
            BOOK_ID, index
        )
        assert [track["index"] for track in actual["metadata"]["tracks"]] == [0, 1]
    assert actual["blocks"] == []
    assert actual["metadata"]["subtitle_file"] is None
    assert actual["metadata"]["subtitle_revision"] == "missing"


def test_m4b_chapters_share_whole_recording_transcript_with_url_only_clipping(
    tmp_path, monkeypatch
):
    key = "source-subtitles/000011.srt"
    tracks = tuple(
        _track(index, media="media/000007.m4b", subtitle=key, start=start, end=end)
        for index, (start, end) in enumerate(((0.0, 10.5), (10.5, 20.0), (20.0, None)))
    )
    manifest, snapshots = _prepare(
        tmp_path,
        tracks,
        {
            key: b"1\n00:00:01,000 --> 00:00:04,000\nbefore\n\n"
            b"2\n00:00:09,000 --> 00:00:11,000\ncrossing\n\n"
            b"3\n00:00:23,000 --> 00:00:31,000\nafter\n"
        },
    )
    whole_recording = snapshots[0][2]["blocks"]
    # The normalized publication can reuse one document for every chapter.
    document, revision, _ = snapshots[0]
    for index, fragment in enumerate(("#t=0.0,10.5", "#t=10.5,20.0", "#t=20.0")):
        actual = _project(monkeypatch, manifest, index, document, revision)
        assert actual == snapshots[index][2]
        assert actual["blocks"] == whole_recording
        assert actual["full_text"] == "before crossing after"
        assert (
            actual["audio_url"]
            == f"/api/content/audiobook/{BOOK_ID}/audio?track={index}{fragment}"
        )
        assert actual["metadata"]["audio_file"] == "000007.m4b"
        assert actual["metadata"]["subtitle_file"] == "000011.srt"
    assert manifest.physical_audio_count == 1


@pytest.mark.parametrize("index", [-1, 1, 4096, True, False, 0.0, "0", None])
def test_invalid_indices_raise_instead_of_using_chapter_zero(
    tmp_path, monkeypatch, index
):
    manifest, [(document, revision, _)] = _prepare(tmp_path, (_track(),), {})
    with pytest.raises(ValueError, match="track_index"):
        _project(monkeypatch, manifest, index, document, revision)


@pytest.mark.parametrize(
    "revision", [None, 0, True, "", " ", "missing", " missing", "missing "]
)
@pytest.mark.parametrize("empty", [False, True])
def test_present_document_requires_a_valid_nonmissing_revision(
    tmp_path, monkeypatch, revision, empty
):
    manifest, _ = _prepare(tmp_path, (_track(),), {})
    document = AudiobookTranscriptDocumentV1(
        segments=()
        if empty
        else (AudiobookTranscriptSegment(text="x", start_time=1.0, end_time=2.0),)
    )
    with pytest.raises(ValueError, match="transcript_revision"):
        _project(monkeypatch, manifest, 0, document, revision)


@pytest.mark.parametrize(
    "revision", [None, 0, True, "", " ", "selected-revision", " missing", "missing "]
)
def test_missing_document_requires_exact_missing_revision(
    tmp_path, monkeypatch, revision
):
    manifest, _ = _prepare(tmp_path, (_track(),), {})
    with pytest.raises(ValueError, match="transcript_revision"):
        _project(monkeypatch, manifest, 0, None, revision)


@pytest.mark.parametrize("empty", [False, True])
def test_supplied_document_needs_no_original_sidecar_or_invented_filename(
    tmp_path, monkeypatch, empty
):
    manifest, _ = _prepare(tmp_path, (_track(),), {})
    text = "\ufeff  café 世界\n  "
    document = decode_transcript_document(
        prepare_transcript_document(
            []
            if empty
            else [AudiobookTranscriptSegment(text=text, start_time=7.75, end_time=-1.5)]
        )
    )
    actual = _project(monkeypatch, manifest, 0, document, "selected-publication-v2")
    assert actual["metadata"]["subtitle_revision"] == "selected-publication-v2"
    assert actual["metadata"]["subtitle_file"] is None
    assert actual["full_text"] == ("" if empty else text)
    if empty:
        assert actual["blocks"] == []
    else:
        [block] = actual["blocks"]
        assert block["text"] == text
        assert block["sentences"] == [text]
        assert (block["start_time"], block["end_time"]) == (7.75, -1.5)


def test_missing_document_does_not_read_an_available_original_sidecar(
    tmp_path, monkeypatch
):
    key = "source-subtitles/000001.srt"
    manifest, _ = _prepare(
        tmp_path,
        (_track(subtitle=key),),
        {key: b"1\n00:00:01,000 --> 00:00:02,000\nnot selected here\n"},
    )
    actual = _project(monkeypatch, manifest, 0, None, "missing")
    assert actual["blocks"] == []
    assert actual["full_text"] == ""
    assert actual["metadata"]["subtitle_revision"] == "missing"
    assert actual["metadata"]["subtitle_file"] == "000001.srt"
