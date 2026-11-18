"""Retained-only controls cannot relax fresh intake or their measured admission."""

from copy import deepcopy
from dataclasses import replace
import hashlib
import tracemalloc

from pydantic import ValidationError
import pytest

from app.services.content.audiobook import audiobook_relocation as relocation
from app.services.content.audiobook.audiobook_import import (
    load_audiobook_import_candidate,
)
from app.services.content.audiobook.delivery_manifest import (
    AudiobookDeliveryManifest,
    RetainedAudiobookManifest,
    RetainedAudiobookTrack,
    decode_delivery_manifest,
)
from app.services.content.audiobook.managed_audiobook_read import (
    AudiobookMediaRead,
    directory_memory_charge,
    load_audiobook_directory,
)
from app.services.content.audiobook.bundle_streaming import write_audiobook_bundle
from app.services.content_providers.epub.artifact_codec import canonical_json_bytes
from tests.test_audiobook_relocation import fixture, prepare
from tests.test_managed_audiobook_read_unit import resource


def test_retained_inactive_controls_are_valid_without_reviving_units(tmp_path):
    case = fixture(tmp_path)
    for entry in case.entries:
        entry["status"] = "inactive"
    before = deepcopy(case.entries)
    summary = prepare(case)
    assert summary.track_count == len(before)
    assert case.entries == before


def test_measured_map_charge_refuses_growth_before_reading_json(tmp_path):
    case = fixture(tmp_path)
    measured = case.map_path.stat().st_size
    with case.map_path.open("ab") as source:
        source.write(b" " * 1024)
    with pytest.raises(
        relocation.AudiobookImportError, match="candidate_metadata_limit"
    ):
        relocation.audiobook_relocation_inputs(
            case.root, case.map_path, maximum_map_bytes=measured
        )
    # This is not a smaller product ceiling: fresh measured admission still works.
    assert (
        relocation.audiobook_relocation_inputs(case.root, case.map_path)["map"][
            "size_bytes"
        ]
        == measured + 1024
    )


@pytest.mark.parametrize("name", ["audio_file", "subtitle_file"])
@pytest.mark.parametrize(
    "value", ["../private", "a/b.wav", "a\\b.wav", "a\x00b", "a\nb"]
)
def test_retained_wire_names_are_basenames(tmp_path, name, value):
    case = fixture(tmp_path)
    track = {**case.raw["tracks"][0], name: value}
    with pytest.raises(ValidationError):
        RetainedAudiobookTrack.model_validate(track)


def test_v2_directory_keeps_fresh_v1_contract_strict(tmp_path):
    case = fixture(tmp_path)
    summary = prepare(case)
    candidate = load_audiobook_import_candidate(case.output, summary)
    assert isinstance(candidate, RetainedAudiobookManifest)
    assert candidate.format_version == 2
    assert (
        decode_delivery_manifest((case.output / "resources.json").read_bytes())
        == candidate
    )
    # Removing the new fields still cannot admit retained OGG or zero/outside clips as V1.
    raw = candidate.model_dump(mode="json")
    raw["format_version"] = 1
    raw["components"] = [
        c for c in raw["components"] if c["kind"] != "generated_subtitle"
    ]
    for track in raw["tracks"]:
        for field in (
            "original_subtitle_path",
            "audio_file",
            "subtitle_file",
            "subtitle_revision",
            "subtitle_language",
            "subtitle_status",
        ):
            track.pop(field)
        if track["subtitle_path"] is not None:
            track["subtitle_path"] = "source-subtitles/000000.srt"
    with pytest.raises(ValidationError):
        AudiobookDeliveryManifest.model_validate_json(canonical_json_bytes(raw))


def test_large_retained_controls_fit_the_existing_reader_charge(tmp_path):
    # Independently authored valid retained directory: maximum tracks/recordings,
    # both original and generated defaults, UTF-8 titles and public path basenames.
    digest = hashlib.sha256(b"x").hexdigest()
    component = dict(
        sha256=digest, size_bytes=1, duration=None, codec=None, embedded=False
    )
    components = [
        dict(
            component,
            key=f"media/{i:06}.ogg",
            kind="audio",
            duration=1.0,
            codec="vorbis",
            media_type="audio/ogg",
        )
        for i in range(2048)
    ]
    for prefix, kind in (
        ("source-subtitles", "subtitle"),
        ("generated-subtitles", "generated_subtitle"),
    ):
        components.extend(
            dict(
                component,
                key=f"{prefix}/{i:06}.srt",
                kind=kind,
                media_type="application/x-subrip",
            )
            for i in range(4096)
        )
    raw = dict(
        format_version=2,
        fingerprint_version=1,
        book_id="book",
        fingerprint="b" * 64,
        build_fingerprint="c" * 64,
        title="Retained",
        accepted_size_bytes=6144,
        physical_audio_count=2048,
        cover_path=None,
        components=components,
        tracks=[
            dict(
                index=i,
                title="😀" * 100,
                media_path=f"media/{i // 2:06}.ogg",
                subtitle_path=f"generated-subtitles/{i:06}.srt",
                original_subtitle_path=f"source-subtitles/{i:06}.srt",
                start_time=1.0,
                end_time=1.0,
                audio_file=f"old-{i // 2}.ogg",
                subtitle_file=f"old-{i}.srt",
                subtitle_revision="d" * 64,
                subtitle_language="und",
                subtitle_status="completed",
            )
            for i in range(4096)
        ],
    )
    encoded = canonical_json_bytes(raw)
    assert len(encoded) <= 8 * 1024**2
    directory = resource("resources", "resource_manifest", encoded, "application/json")
    directory = replace(directory, revision="b" * 64)
    audio = resource("media/000000.ogg", "audio", b"x", "audio/ogg")
    audio = replace(audio, revision="b" * 64)
    read = AudiobookMediaRead("book", 0, directory, audio)
    path = tmp_path / "directory.json"
    path.write_bytes(encoded)
    del encoded, raw, components
    tracemalloc.start()
    try:
        manifest = load_audiobook_directory(path, read)
        body = write_audiobook_bundle(
            manifest,
            tmp_path / "bundle.json",
            track_index=0,
            transcript=None,
            transcript_revision="missing",
            maximum=4 * directory.object_size + 65536,
        )
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()
    assert peak < directory_memory_charge(directory.object_size)
    assert len(manifest.tracks) == 4096
    assert body.size_bytes == body.path.stat().st_size
