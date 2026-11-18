"""Reviewed synthetic receipts, not native codec qualification or fresh intake.

The old order/SQL controls are authored independently of today's natural sort.
Even deliberately opaque retained bytes must never reach a media/text probe.
"""

from contextlib import contextmanager
from copy import deepcopy
import hashlib
import json
import os
from pathlib import Path
from types import SimpleNamespace

from pydantic import ValidationError
import pytest

from app.services.content.audiobook import audiobook_relocation as relocation
from app.services.content.audiobook import audiobook_import
from app.services.content.audiobook.audiobook_identity import (
    build_audiobook_source_id,
    build_local_audiobook_track_id,
)
from app.services.content.audiobook.delivery_manifest import RetainedAudiobookManifest
from app.services.content.upload import audiobook_validation
from app.services.content_providers.audiobook_provider import AudiobookProvider
from app.services.content_providers.epub.artifact_codec import canonical_json_bytes

BOOK = "retained-edition"
TITLE = "The approved indexed title"
ORIGINAL = "source-subtitles/000000.srt"
GENERATED = "generated-subtitles/000000.srt"
ERRORS = (relocation.AudiobookImportError, ValidationError)


def sha(value):
    return hashlib.sha256(value).hexdigest()


def save(case):
    case.map_path.write_bytes(canonical_json_bytes(case.raw))


def fixture(tmp_path, *, revision=None, generated=True, empty_original=False):
    root = tmp_path / "retained"
    root.mkdir()
    components = []
    # These are explicitly authored *retained evidence*, not valid media samples.
    files = [
        (
            "media/000000.ogg",
            "audio",
            "recordings/10.ogg",
            b"reviewed OGG bytes",
            "audio/ogg",
            10.0,
            "vorbis.observed-v1",
        ),
        (
            "media/000001.wav",
            "audio",
            "recordings/2.wav",
            b"reviewed WAV bytes",
            "audio/wav",
            8.0,
            "pcm_s16le",
        ),
        (
            ORIGINAL,
            "subtitle",
            "original/10.srt",
            b"" if empty_original else b"retained original subtitle\r\n",
            "application/x-subrip",
            None,
            None,
        ),
        (
            "cover/cover.png",
            "cover",
            "art/old.png",
            b"reviewed cover bytes",
            "image/png",
            None,
            None,
        ),
        (
            "source-metadata/metadata.json",
            "metadata",
            "metadata.json",
            b'{"title":"Do not derive titles from me"}',
            "application/json",
            None,
            None,
        ),
    ]
    if generated:
        files.append(
            (
                GENERATED,
                "generated_subtitle",
                "derived/10.srt",
                b"",
                "application/x-subrip",
                None,
                None,
            )
        )
    for key, kind, relative, body, media_type, duration, codec in files:
        path = root / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(body)
        components.append(
            {
                "key": key,
                "kind": kind,
                "path": relative,
                "sha256": sha(body),
                "size_bytes": len(body),
                "media_type": media_type,
                "duration": duration,
                "codec": codec,
                "embedded": False,
            }
        )
    tracks = []
    for index, title, start, end in (
        (0, "Old tenth recording, first chapter", 0.0, 3.0),
        (1, "Retained zero clip", 3.0, 3.0),
        (2, "Retained beyond-duration clip", 12.0, 15.0),
    ):
        tracks.append(
            {
                "index": index,
                "title": title,
                "media_path": "media/000000.ogg",
                "subtitle_path": GENERATED if generated else ORIGINAL,
                "original_subtitle_path": ORIGINAL,
                "start_time": start,
                "end_time": end,
                "audio_file": "10.ogg",
                "subtitle_file": "10.srt",
                # A retained public revision need not be the physical sidecar digest.
                "subtitle_revision": "d" * 64,
                "subtitle_language": "und",
                "subtitle_status": "completed" if generated else "has_original",
            }
        )
    tracks.append(
        {
            "index": 3,
            "title": "Old second recording, last",
            "media_path": "media/000001.wav",
            "subtitle_path": None,
            "original_subtitle_path": None,
            "start_time": 0.0,
            "end_time": None,
            "audio_file": "2.wav",
            "subtitle_file": None,
            "subtitle_revision": None,
            "subtitle_language": "und",
            "subtitle_status": None,
        }
    )
    raw = {
        "version": 1,
        "book_id": BOOK,
        "source_revision": revision,
        "title": TITLE,
        "author": "Reviewed author",
        "narrator": "Reviewed narrator",
        "description": "Reviewed description",
        "cover_path": "cover/cover.png",
        "components": components,
        "tracks": tracks,
    }
    # Independent, detached SourceItemUnit snapshots. Do not build these from raw.
    entries = tuple(
        {
            "id": 40 + index,
            "source_item_id": 20,
            "source_type": "audiobook",
            "source_id": build_audiobook_source_id(BOOK, index),
            "unit_index": index,
            "title": title,
            "status": "active",
            "progress_total": total,
            "detail_json": {
                "book_id": BOOK,
                "track_id": build_local_audiobook_track_id(BOOK, index),
                "track_index": index,
                "display_order": index,
                "title": title,
                "start_time": start,
                "end_time": end,
                "has_subtitles": has_subtitles,
                "availability": "available",
            },
        }
        for index, title, start, end, has_subtitles, total in (
            (0, "Old tenth recording, first chapter", 0, 3, True, 3),
            (1, "Retained zero clip", 3, 3, True, 0),
            (2, "Retained beyond-duration clip", 12, 15, True, 3),
            (3, "Old second recording, last", 0, None, False, 0),
        )
    )
    case = SimpleNamespace(
        root=root,
        map_path=tmp_path / "reviewed.json",
        raw=raw,
        entries=entries,
        output=tmp_path / "candidate",
    )
    save(case)
    return case


def prepare(case, **overrides):
    return relocation.build_audiobook_relocation_candidate(
        case.root,
        case.map_path,
        case.output,
        **{
            "book_id": BOOK,
            "source_revision": case.raw["source_revision"],
            "title": TITLE,
            "entries": case.entries,
            **overrides,
        },
    )


def snapshot(case):
    return (
        {
            component["path"]: (case.root / component["path"]).read_bytes()
            for component in case.raw["components"]
        },
        case.map_path.read_bytes(),
        deepcopy(case.entries),
    )


def load(case, summary):
    encoded = (case.output / "resources.json").read_bytes()
    assert sha(encoded) == summary.manifest_sha256
    assert len(encoded) == summary.manifest_size
    manifest = RetainedAudiobookManifest.model_validate_json(encoded)
    assert canonical_json_bytes(manifest.model_dump(mode="json")) == encoded
    return manifest


@pytest.mark.parametrize("revision", [None, "a" * 64], ids=["operator", "uploaded"])
@pytest.mark.parametrize("generated,empty_original", [(True, False), (False, True)])
def test_exact_old_order_clips_and_empty_present_defaults(
    tmp_path, monkeypatch, revision, generated, empty_original
):
    case = fixture(
        tmp_path, revision=revision, generated=generated, empty_original=empty_original
    )
    before = snapshot(case)
    (case.root / "1.wav").write_bytes(b"unselected earlier-sort recording")
    (case.root / "2.srt").write_bytes(b"do not discover a missing transcript")

    def forbidden(*args, **kwargs):
        raise AssertionError("relocation must not discover, probe, parse, or copy")

    with monkeypatch.context() as patch:
        for name in (
            "_collect_entries",
            "_natural_path_key",
            "_inspect_audio",
            "_validated_chapters",
            "_validate_subtitle",
            "validate_audiobook_package",
            "_copy",
        ):
            patch.setattr(audiobook_validation, name, forbidden)
        for name in (
            "_find_all_tracks",
            "_extract_chapters",
            "_parse_subtitle",
            "get_tracks",
            "list_audiobooks",
        ):
            patch.setattr(AudiobookProvider, name, forbidden)
        for name in ("copy", "copyfile", "copy2"):
            patch.setattr(relocation.shutil, name, forbidden)
        for name in ("glob", "rglob", "iterdir"):
            patch.setattr(Path, name, forbidden)
        patch.setattr(os, "link", forbidden)
        summary = prepare(case)
    manifest = load(case, summary)
    assert set(path.name for path in case.output.iterdir()) == {"resources.json"}
    assert manifest.format_version == 2
    assert manifest.physical_audio_count == 2 and summary.track_count == 4
    assert [track.audio_file for track in manifest.tracks] == [
        "10.ogg",
        "10.ogg",
        "10.ogg",
        "2.wav",
    ]
    assert [(t.start_time, t.end_time) for t in manifest.tracks] == [
        (0.0, 3.0),
        (3.0, 3.0),
        (12.0, 15.0),
        (0.0, None),
    ]
    assert [track.title for track in manifest.tracks] == [
        entry["title"] for entry in before[2]
    ]
    assert all(
        track.original_subtitle_path == ORIGINAL for track in manifest.tracks[:3]
    )
    assert all(
        track.subtitle_path == (GENERATED if generated else ORIGINAL)
        for track in manifest.tracks[:3]
    )
    assert manifest.tracks[0].subtitle_revision == "d" * 64
    assert manifest.tracks[3].subtitle_path is None
    empty = next(
        c
        for c in manifest.components
        if c.key == (GENERATED if generated else ORIGINAL)
    )
    assert empty.size_bytes == 0 and empty.sha256 == sha(b"")
    assert manifest.components[0].codec == "vorbis.observed-v1"
    assert manifest.author == "Reviewed author"
    assert manifest.narrator == "Reviewed narrator"
    assert manifest.description == "Reviewed description"
    retained = relocation.read_audiobook_relocation_map(case.map_path)
    assert summary.fingerprint == (
        revision or relocation.retained_audiobook_fingerprint(retained)
    )
    expected_build = sha(
        canonical_json_bytes(
            {
                "import_version": audiobook_import.AUDIOBOOK_IMPORT_BUILD_VERSION,
                "retained": manifest.model_dump(
                    mode="json", exclude={"build_fingerprint"}
                ),
            }
        )
    )
    assert manifest.build_fingerprint == expected_build
    assert b'"path"' not in (case.output / "resources.json").read_bytes()
    assert before == snapshot(case)


def test_inputs_are_exact_json_safe_receipts_without_bodies_or_absolute_paths(tmp_path):
    case = fixture(tmp_path)
    before = snapshot(case)
    inputs = relocation.audiobook_relocation_inputs(case.root, case.map_path)
    assert inputs == {
        "map": {"size_bytes": len(before[1]), "sha256": sha(before[1])},
        "components": {
            c["key"]: {
                "path": c["path"],
                "size_bytes": c["size_bytes"],
                "sha256": c["sha256"],
            }
            for c in case.raw["components"]
        },
    }
    assert json.loads(json.dumps(inputs)) == inputs
    assert str(case.root) not in json.dumps(inputs)
    assert "retained original subtitle" not in json.dumps(inputs)
    assert before == snapshot(case)


def test_read_map_reads_measured_length_plus_one_and_no_component_bodies(
    tmp_path, monkeypatch
):
    case = fixture(tmp_path)
    reads = []
    real_open = relocation._open_source

    @contextmanager
    def observed(root, relative):
        assert relative == case.map_path.name
        with real_open(root, relative) as (stream, info):

            def read(size):
                reads.append(size)
                return stream.read(size)

            yield SimpleNamespace(read=read), info

    monkeypatch.setattr(relocation, "_open_source", observed)
    retained = relocation.read_audiobook_relocation_map(case.map_path)
    assert reads == [case.map_path.stat().st_size + 1]
    assert isinstance(retained.components, tuple) and isinstance(retained.tracks, tuple)


@pytest.mark.parametrize("size", [0, 8 * 1024 * 1024 + 1])
def test_map_size_is_rejected_before_body_read(tmp_path, monkeypatch, size):
    path = tmp_path / "reviewed.json"
    with path.open("wb") as stream:
        stream.truncate(size)
    real_open = relocation._open_source

    @contextmanager
    def unreadable(root, relative):
        with real_open(root, relative) as (stream, info):

            def read(_size):
                raise AssertionError("oversized map body read")

            yield SimpleNamespace(read=read), info

    monkeypatch.setattr(relocation, "_open_source", unreadable)
    with pytest.raises(relocation.AudiobookImportError, match="metadata_limit"):
        relocation.read_audiobook_relocation_map(path)


@pytest.mark.parametrize(
    "field,value",
    [
        ("book_id", "another"),
        ("source_revision", "f" * 64),
        ("title", "changed"),
        ("source_revision", ""),
        ("source_revision", True),
    ],
)
def test_supplied_sql_book_controls_must_match_before_output(tmp_path, field, value):
    case = fixture(tmp_path)
    before = snapshot(case)
    with pytest.raises(relocation.AudiobookImportError, match="revision_changed"):
        prepare(case, **{field: value})
    assert not case.output.exists() and before == snapshot(case)


@pytest.mark.parametrize(
    "map_revision,sql_revision",
    [("a" * 64, None), (None, "a" * 64), ("a" * 64, "b" * 64)],
)
def test_null_operator_revision_is_not_an_uploaded_revision(
    tmp_path, map_revision, sql_revision
):
    case = fixture(tmp_path, revision=map_revision)
    with pytest.raises(relocation.AudiobookImportError, match="revision_changed"):
        prepare(case, source_revision=sql_revision)
    assert not case.output.exists()


@pytest.mark.parametrize(
    "field,value",
    [
        ("source_id", "audiobook:foreign:0"),
        ("unit_index", 1),
        ("unit_index", True),
        ("title", "different SQL title"),
        ("source_type", "podcast"),
        ("status", "processing"),
        ("detail_json.book_id", "foreign"),
        ("detail_json.track_id", "atrk_wrong"),
        ("detail_json.track_index", 1),
        ("detail_json.display_order", 1),
        ("detail_json.title", "different detail title"),
        ("detail_json.start_time", 0.5),
        ("detail_json.end_time", 2.0),
        ("detail_json.has_subtitles", False),
        ("detail_json.has_subtitles", 1),
        ("detail_json.start_time", False),
        ("detail_json.end_time", "3"),
        ("detail_json", None),
    ],
)
def test_exact_detached_index_controls_are_required(tmp_path, field, value):
    case = fixture(tmp_path)
    entries = deepcopy(case.entries)
    if "." in field:
        entries[0]["detail_json"][field.split(".")[1]] = value
    else:
        entries[0][field] = value
    with pytest.raises(relocation.AudiobookImportError, match="unit_identity_changed"):
        prepare(case, entries=entries)
    assert not case.output.exists()


@pytest.mark.parametrize(
    "change", ["missing", "duplicate", "extra", "missing_null", "list"]
)
def test_index_set_is_complete_and_never_infers_missing_controls(tmp_path, change):
    case = fixture(tmp_path)
    entries = deepcopy(case.entries)
    if change == "missing":
        entries = entries[:-1]
    elif change == "duplicate":
        entries = (entries[0], entries[0], *entries[2:])
    elif change == "extra":
        entries += (deepcopy(entries[0]),)
    elif change == "missing_null":
        del entries[3]["detail_json"]["end_time"]
    else:
        entries = list(entries)
    with pytest.raises(relocation.AudiobookImportError, match="unit_identity_changed"):
        prepare(case, entries=entries)
    assert not case.output.exists()


def test_detached_set_order_does_not_reorder_approved_tracks_or_mutate_sql(tmp_path):
    case = fixture(tmp_path)
    entries = tuple(reversed(case.entries))
    before = deepcopy(entries)
    manifest = load(case, prepare(case, entries=entries))
    assert entries == before
    assert [track.index for track in manifest.tracks] == [0, 1, 2, 3]


@pytest.mark.parametrize(
    "change",
    [
        "version",
        "bool_version",
        "revision",
        "map_extra",
        "component_extra",
        "track_extra",
        "missing_author",
        "missing_codec",
        "missing_end",
        "missing_language",
        "duplicate_key",
        "duplicate_path",
        "missing_original",
        "unreferenced_audio",
        "ordinal",
        "negative_clip",
        "reversed_clip",
        "codec_too_long",
        "ogg_type",
        "cover",
        "generated_namespace",
    ],
)
def test_strict_map_rejects_ambiguous_or_incomplete_review(tmp_path, change):
    case = fixture(tmp_path)
    raw = case.raw
    if change == "version":
        raw["version"] = 2
    elif change == "bool_version":
        raw["version"] = True
    elif change == "revision":
        raw["source_revision"] = "not-sha256"
    elif change == "map_extra":
        raw["discover"] = True
    elif change == "component_extra":
        raw["components"][0]["extra"] = "not approved"
    elif change == "track_extra":
        raw["tracks"][0]["extra"] = "not approved"
    elif change == "missing_author":
        del raw["author"]
    elif change == "missing_codec":
        del raw["components"][2]["codec"]
    elif change == "missing_end":
        del raw["tracks"][3]["end_time"]
    elif change == "missing_language":
        del raw["tracks"][3]["subtitle_language"]
    elif change == "duplicate_key":
        raw["components"][1]["key"] = raw["components"][0]["key"]
    elif change == "duplicate_path":
        raw["components"][1]["path"] = raw["components"][0]["path"]
    elif change == "missing_original":
        raw["components"].pop(2)
    elif change == "unreferenced_audio":
        raw["tracks"][3]["media_path"] = "media/000000.ogg"
    elif change == "ordinal":
        raw["tracks"][0]["index"] = 1
    elif change == "negative_clip":
        raw["tracks"][0]["start_time"] = -1
    elif change == "reversed_clip":
        raw["tracks"][1]["end_time"] = 2
    elif change == "codec_too_long":
        raw["components"][0]["codec"] = "x" * 81
    elif change == "ogg_type":
        raw["components"][0]["media_type"] = "audio/mp4"
    elif change == "cover":
        raw["cover_path"] = None
    else:
        raw["components"][-1]["key"] = "source-subtitles/000001.srt"
    save(case)
    before = case.map_path.read_bytes()
    with pytest.raises(ERRORS):
        prepare(case)
    assert not case.output.exists() and case.map_path.read_bytes() == before


def test_duplicate_json_fields_are_not_silently_last_wins(tmp_path):
    case = fixture(tmp_path)
    encoded = case.map_path.read_bytes()
    case.map_path.write_bytes(b'{"version":1,' + encoded[1:])
    with pytest.raises(relocation.AudiobookImportError):
        relocation.read_audiobook_relocation_map(case.map_path)


@pytest.mark.parametrize(
    "relative",
    [
        "../outside.ogg",
        "/absolute.ogg",
        "C:/outside.ogg",
        "folder/../10.ogg",
        "folder\\10.ogg",
        "folder//10.ogg",
        "recordings/10.ogg:stream",
        ".env",
        ".ENV.s3",
        ".dev.vars.local",
        "recordings/10.ogg ",
        "//host/share/a.ogg",
    ],
)
def test_unsafe_component_paths_never_reach_resolver(tmp_path, monkeypatch, relative):
    case = fixture(tmp_path)
    case.raw["components"][0]["path"] = relative
    save(case)
    real_input_path = relocation.input_path

    def resolve(root, name):
        assert name == case.map_path.name
        return real_input_path(root, name)

    monkeypatch.setattr(relocation, "input_path", resolve)
    with pytest.raises(ERRORS):
        prepare(case)
    assert not case.output.exists()


@pytest.mark.parametrize(
    "component_index", [0, 2, 5], ids=["audio", "original", "empty-generated"]
)
@pytest.mark.parametrize("change", ["digest", "size", "missing", "hardlink"])
def test_every_original_and_default_must_match_exact_receipt(
    tmp_path, component_index, change
):
    case = fixture(tmp_path)
    component = case.raw["components"][component_index]
    path = case.root / component["path"]
    if change == "digest":
        component["sha256"] = "b" * 64
    elif change == "size":
        component["size_bytes"] += 1
    elif change == "missing":
        path.unlink()
    else:
        os.link(path, tmp_path / "linked-copy")
    save(case)
    with pytest.raises(relocation.AudiobookImportError):
        relocation.audiobook_relocation_inputs(case.root, case.map_path)
    with pytest.raises(relocation.AudiobookImportError):
        prepare(case)
    assert not case.output.exists()


def symlink(link, target, *, directory=False):
    try:
        link.symlink_to(target, target_is_directory=directory)
    except OSError:
        pytest.skip("host does not permit creating symlinks")


@pytest.mark.parametrize(
    "where", ["component", "root", "ancestor", "map", "map_parent", "output_parent"]
)
def test_symlinks_are_not_followed(tmp_path, where):
    case = fixture(tmp_path)
    if where == "component":
        source = case.root / case.raw["components"][0]["path"]
        target = tmp_path / "original.ogg"
        source.rename(target)
        symlink(source, target)
    elif where == "root":
        linked = tmp_path / "linked-root"
        symlink(linked, case.root, directory=True)
        case.root = linked
    elif where == "ancestor":
        linked = tmp_path / "linked-ancestor"
        symlink(linked, tmp_path, directory=True)
        case.root = linked / "retained"
    elif where == "map":
        target = tmp_path / "map-link.json"
        symlink(target, case.map_path)
        case.map_path = target
    elif where == "map_parent":
        linked = tmp_path / "linked-map-parent"
        symlink(linked, tmp_path, directory=True)
        case.map_path = linked / case.map_path.name
    else:
        linked = tmp_path / "linked-output-parent"
        symlink(linked, tmp_path, directory=True)
        case.output = linked / "candidate"
    with pytest.raises(relocation.AudiobookImportError):
        prepare(case)
    assert not (tmp_path / "candidate").exists()


def test_hardlinked_map_is_rejected(tmp_path):
    case = fixture(tmp_path)
    os.link(case.map_path, tmp_path / "second-map.json")
    with pytest.raises(relocation.AudiobookImportError):
        relocation.read_audiobook_relocation_map(case.map_path)


@pytest.mark.parametrize("where", ["root", "map_parent", "output_parent"])
def test_parent_traversal_is_not_resolved_away(tmp_path, where):
    case = fixture(tmp_path)
    (tmp_path / "middle").mkdir()
    traversed = tmp_path / "middle" / ".."
    if where == "root":
        case.root = traversed / "retained"
    elif where == "map_parent":
        case.map_path = traversed / "reviewed.json"
    else:
        case.output = traversed / "candidate"
    with pytest.raises(relocation.AudiobookImportError):
        prepare(case)
    assert not (tmp_path / "candidate").exists()


@pytest.mark.parametrize(
    "target,change",
    [
        ("map", "bytes"),
        ("map", "stat"),
        ("audio", "bytes"),
        ("audio", "stat"),
        ("original", "replace"),
        ("generated", "bytes"),
    ],
)
def test_rechecks_map_and_all_inputs_after_preparation_and_cleans_only_output(
    tmp_path, monkeypatch, target, change
):
    case = fixture(tmp_path)
    chosen = {
        "map": case.map_path,
        "audio": case.root / "recordings/10.ogg",
        "original": case.root / "original/10.srt",
        "generated": case.root / "derived/10.srt",
    }[target]
    real_open = Path.open

    @contextmanager
    def altered(path, *args, **kwargs):
        with real_open(path, *args, **kwargs) as stream:
            yield stream
        if path == case.output / "resources.json":
            if change == "stat":
                before = chosen.stat()
                os.utime(
                    chosen, ns=(before.st_atime_ns, before.st_mtime_ns + 1_000_000_000)
                )
            elif change == "replace":
                replacement = tmp_path / "same-bytes-new-file"
                replacement.write_bytes(chosen.read_bytes())
                os.replace(replacement, chosen)
            elif target == "map":
                case.raw["author"] = "Changed after preparation"
                save(case)
            else:
                chosen.write_bytes(b"changed retained bytes")

    monkeypatch.setattr(Path, "open", altered)
    with pytest.raises(relocation.AudiobookImportError, match="source_changed"):
        prepare(case)
    assert not case.output.exists()
    assert case.root.is_dir() and case.map_path.exists() and chosen.exists()


@pytest.mark.parametrize("target", ["reviewed.json", "recordings/10.ogg"])
def test_stable_stat_controls_are_checked_during_each_read(
    tmp_path, monkeypatch, target
):
    case = fixture(tmp_path)
    chosen = case.map_path if target == case.map_path.name else case.root / target
    real_open = relocation._open_source
    altered = False

    @contextmanager
    def mutate(root, relative):
        with real_open(root, relative) as (stream, info):

            def read(size):
                nonlocal altered
                value = stream.read(size)
                if relative == target and not altered:
                    altered = True
                    os.utime(
                        chosen, ns=(info.st_atime_ns, info.st_mtime_ns + 1_000_000_000)
                    )
                return value

            yield SimpleNamespace(read=read), info

    monkeypatch.setattr(relocation, "_open_source", mutate)
    with pytest.raises(relocation.AudiobookImportError, match="source_changed"):
        prepare(case)
    assert altered and not case.output.exists()


@pytest.mark.parametrize("changes_during_read", [False, True])
def test_path_and_descriptor_ctime_semantics_are_compared_separately(
    tmp_path, monkeypatch, changes_during_read
):
    case = fixture(tmp_path)
    component = case.raw["components"][0]
    real_fstat = os.fstat
    calls = 0

    def descriptor_stat(descriptor):
        nonlocal calls
        calls += 1
        info = real_fstat(descriptor)
        fields = {
            name: getattr(info, name) for name in dir(info) if name.startswith("st_")
        }
        # Windows can return creation time from lstat but change time from fstat.
        # Neither an API difference nor real descriptor drift may go unnoticed.
        fields["st_ctime_ns"] += 100 + (calls if changes_during_read else 0)
        return SimpleNamespace(**fields)

    with monkeypatch.context() as patch:
        patch.setattr(os, "fstat", descriptor_stat)
        if changes_during_read:
            with pytest.raises(relocation.AudiobookImportError, match="source_changed"):
                relocation._file_receipt(
                    case.root,
                    component["path"],
                    component["size_bytes"],
                    component["sha256"],
                )
        else:
            receipt, _ = relocation._file_receipt(
                case.root,
                component["path"],
                component["size_bytes"],
                component["sha256"],
            )
            assert receipt == {
                "size_bytes": component["size_bytes"],
                "sha256": component["sha256"],
            }
    assert calls == 2


@pytest.mark.parametrize("kind", ["directory", "file"])
def test_existing_output_is_untouched(tmp_path, kind):
    case = fixture(tmp_path)
    if kind == "directory":
        case.output.mkdir()
        marker = case.output / "unrelated"
    else:
        marker = case.output
    marker.write_bytes(b"keep existing")
    before = snapshot(case)
    with pytest.raises(FileExistsError):
        prepare(case)
    assert marker.read_bytes() == b"keep existing" and before == snapshot(case)


def test_write_failure_removes_only_new_output(tmp_path, monkeypatch):
    case = fixture(tmp_path)
    before = snapshot(case)
    real_open = Path.open

    def fail_write(path, *args, **kwargs):
        if path == case.output / "resources.json":
            raise OSError("injected candidate write failure")
        return real_open(path, *args, **kwargs)

    monkeypatch.setattr(Path, "open", fail_write)
    with pytest.raises(OSError, match="injected"):
        prepare(case)
    assert not case.output.exists() and before == snapshot(case)


def test_generated_bytes_do_not_inflate_original_accepted_size(tmp_path):
    case = fixture(tmp_path)
    generated = case.raw["components"][-1]
    body = b"a nonempty approved generated override"
    (case.root / generated["path"]).write_bytes(body)
    generated.update(size_bytes=len(body), sha256=sha(body))
    save(case)
    manifest = load(case, prepare(case))
    assert manifest.accepted_size_bytes == sum(
        c["size_bytes"]
        for c in case.raw["components"]
        if c["kind"] != "generated_subtitle"
    )


def model(raw):
    return relocation.RetainedAudiobookRelocationMap.model_validate_json(
        canonical_json_bytes(raw)
    )


def test_operator_fingerprint_is_pure_versioned_and_excludes_derived_controls(
    tmp_path, monkeypatch
):
    case = fixture(tmp_path)
    retained = model(case.raw)
    expected = sha(
        canonical_json_bytes(
            {
                "recipe": "retained-audiobook-v1",
                "book_id": BOOK,
                "tracks": [
                    {
                        "index": 0,
                        "media_path": "media/000000.ogg",
                        "start_time": 0.0,
                        "end_time": 3.0,
                        "original_subtitle_path": ORIGINAL,
                    },
                    {
                        "index": 1,
                        "media_path": "media/000000.ogg",
                        "start_time": 3.0,
                        "end_time": 3.0,
                        "original_subtitle_path": ORIGINAL,
                    },
                    {
                        "index": 2,
                        "media_path": "media/000000.ogg",
                        "start_time": 12.0,
                        "end_time": 15.0,
                        "original_subtitle_path": ORIGINAL,
                    },
                    {
                        "index": 3,
                        "media_path": "media/000001.wav",
                        "start_time": 0.0,
                        "end_time": None,
                        "original_subtitle_path": None,
                    },
                ],
                "components": [
                    {
                        "key": c["key"],
                        "sha256": c["sha256"],
                        "size_bytes": c["size_bytes"],
                    }
                    for c in sorted(case.raw["components"], key=lambda c: c["key"])
                    if c["kind"] != "generated_subtitle"
                ],
            }
        )
    )
    changed = deepcopy(case.raw)
    changed.update(
        title="Other title",
        author="Other author",
        narrator=None,
        description=None,
        source_revision="b" * 64,
    )
    changed["components"][-1].update(size_bytes=23, sha256="c" * 64)
    changed["components"][0]["path"] = "moved/recording.ogg"
    changed["components"].reverse()
    for track in changed["tracks"][:3]:
        track.update(
            title="Presentation change",
            subtitle_revision="e" * 64,
            subtitle_language="en-US",
        )
    changed_model = model(changed)

    def forbidden(*args, **kwargs):
        raise AssertionError("pure identity helper performed I/O")

    monkeypatch.setattr(relocation, "_source", forbidden)
    assert relocation.retained_audiobook_fingerprint(retained) == expected
    assert relocation.retained_audiobook_fingerprint(changed_model) == expected
    changed["components"] = [
        c for c in changed["components"] if c["kind"] != "generated_subtitle"
    ]
    for track in changed["tracks"][:3]:
        track.update(subtitle_path=ORIGINAL, subtitle_status="has_original")
    assert relocation.retained_audiobook_fingerprint(model(changed)) == expected


@pytest.mark.parametrize(
    "change", ["book", "order", "clip", "digest", "size", "key", "original_binding"]
)
def test_operator_fingerprint_binds_original_identity(tmp_path, change):
    case = fixture(tmp_path)
    original = relocation.retained_audiobook_fingerprint(model(case.raw))
    changed = deepcopy(case.raw)
    if change == "book":
        changed["book_id"] = "different-edition"
    elif change == "order":
        changed["tracks"][0], changed["tracks"][3] = (
            changed["tracks"][3],
            changed["tracks"][0],
        )
        changed["tracks"][0]["index"], changed["tracks"][3]["index"] = 0, 3
    elif change == "clip":
        changed["tracks"][0]["end_time"] = 2.0
    elif change in {"digest", "size"}:
        changed["components"][0].update(
            {"sha256": "b" * 64} if change == "digest" else {"size_bytes": 25}
        )
    elif change == "key":
        changed["components"][0]["key"] = "media/000002.ogg"
        for track in changed["tracks"][:3]:
            track["media_path"] = "media/000002.ogg"
    else:
        changed["tracks"][1]["original_subtitle_path"] = None
    assert relocation.retained_audiobook_fingerprint(model(changed)) != original


@pytest.mark.parametrize(
    "change",
    [
        "author",
        "title",
        "codec",
        "audio_file",
        "subtitle_revision",
        "subtitle_language",
        "subtitle_status",
        "derived_bytes",
    ],
)
def test_build_fingerprint_binds_full_retained_manifest_for_same_uploaded_revision(
    tmp_path, change
):
    case = fixture(tmp_path, revision="a" * 64)
    first = model(case.raw)
    changed = deepcopy(case.raw)
    if change in {"author", "title"}:
        changed[change] = "Changed presentation"
    elif change == "codec":
        changed["components"][0]["codec"] = "other-observed-codec"
    elif change == "derived_bytes":
        changed["components"][-1]["sha256"] = "c" * 64
    else:
        changed["tracks"][0][change] = {
            "audio_file": "old-name.ogg",
            "subtitle_revision": "c" * 64,
            "subtitle_language": "en-US",
            "subtitle_status": "has_original",
        }[change]
    second = model(changed)
    assert (
        relocation._manifest(first).fingerprint
        == relocation._manifest(second).fingerprint
        == "a" * 64
    )
    assert (
        relocation._manifest(first).build_fingerprint
        != relocation._manifest(second).build_fingerprint
    )


def test_zero_end_and_generated_only_transcript_are_retained(tmp_path):
    case = fixture(tmp_path)
    case.raw["tracks"][1].update(
        start_time=0.0, end_time=0.0, original_subtitle_path=None
    )
    case.entries[1]["detail_json"].update(start_time=0, end_time=0)
    save(case)
    track = load(case, prepare(case)).tracks[1]
    assert (track.start_time, track.end_time) == (0.0, 0.0)
    assert track.original_subtitle_path is None and track.subtitle_path == GENERATED


@pytest.mark.parametrize("kind", ["tracks", "audio", "components"])
def test_existing_schema_count_limits_apply_without_body_io(tmp_path, kind):
    case = fixture(tmp_path)
    if kind == "tracks":
        case.raw["tracks"] = [case.raw["tracks"][0]] * 4097
    elif kind == "components":
        case.raw["components"] = [case.raw["components"][0]] * (2048 + 2 * 4096 + 3)
    else:
        case.raw["components"] = [
            {
                **case.raw["components"][0],
                "key": f"media/{index:06}.ogg",
                "path": f"recordings/{index}.ogg",
            }
            for index in range(2049)
        ]
    save(case)
    with pytest.raises(ValidationError):
        relocation.read_audiobook_relocation_map(case.map_path)
