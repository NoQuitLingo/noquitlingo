from dataclasses import replace
import hashlib
import json
import pickle
from zipfile import ZIP_DEFLATED, ZipFile

import pytest

from app.services.content.audiobook import audiobook_import as importer
from app.services.content.audiobook.delivery_manifest import AudiobookDeliveryManifest
from app.services.content_providers.epub.artifact_codec import canonical_json_bytes
from app.services.content.upload import audiobook_validation as validator
from tests.test_audiobook_upload_validation_unit import _pcm_wav_bytes
from tests.test_comic_import import image_bytes


def audiobook_input(tmp_path, kind="folder"):
    inputs = tmp_path / "inputs"
    inputs.mkdir()
    payloads = {
        "1.wav": _pcm_wav_bytes(sample_count=1600),
        "2.wav": _pcm_wav_bytes(sample_count=3200),
        "1.srt": b"1\n00:00:00,000 --> 00:00:00,050\nAn imported sentence.\n",
        "cover.png": image_bytes(),
        "metadata.json": b'{"title":"Shared package","author":"Author","ignored":"private input metadata"}',
    }
    if kind == "file":
        payloads = {"1.wav": payloads["1.wav"]}
    for name, data in payloads.items():
        (inputs / name).write_bytes(data)
    if kind == "zip":
        archive = tmp_path / "package.zip"
        with ZipFile(archive, "w", compression=ZIP_DEFLATED) as output:
            for name, data in reversed(list(payloads.items())):
                output.writestr("Wrapper/" + name, data)
        files = [
            validator.AudiobookPackageFile(
                archive.name, str(archive), archive.stat().st_size
            )
        ]
    else:
        files = [
            validator.AudiobookPackageFile(name, str(inputs / name), len(data))
            for name, data in payloads.items()
        ]
    return files, payloads


def validate_input(tmp_path, kind="folder"):
    files, payloads = audiobook_input(tmp_path, kind)
    work = tmp_path / "work"
    work.mkdir()
    result = validator.validate_audiobook_package(
        files,
        input_kind=kind,
        original_name="A package",
        work_dir=str(work),
        max_bytes=32 * 1024 * 1024,
    )
    assert result.ok
    return work, result.package, payloads


def retained_empty_candidate(work, summary):
    """Synthetic retained package, NOT a fresh upload accepted by the validator.

    Reuse only its generated recording bytes. Mint separate reviewed evidence
    after replacing the sidecar; never pretend the old accepted hash still holds.
    """
    manifest = importer.load_audiobook_import_candidate(work, summary)
    raw = manifest.model_dump(mode="json")
    for component in raw["components"]:
        if component["kind"] == "subtitle":
            (work / component["key"]).write_bytes(b"")
            raw["accepted_size_bytes"] -= component["size_bytes"]
            component["size_bytes"] = 0
            component["sha256"] = hashlib.sha256(b"").hexdigest()
    identity = hashlib.sha256(
        canonical_json_bytes(
            {"fixture": "retained-empty-v1", "components": raw["components"]}
        )
    ).hexdigest()
    assert identity != summary.fingerprint
    raw["fingerprint"] = identity
    raw["build_fingerprint"] = importer.audiobook_import_build_fingerprint(identity)
    manifest = AudiobookDeliveryManifest.model_validate_json(canonical_json_bytes(raw))
    encoded = canonical_json_bytes(manifest.model_dump(mode="json"))
    (work / importer.AUDIOBOOK_MANIFEST_NAME).write_bytes(encoded)
    return replace(
        summary,
        fingerprint=identity,
        manifest_sha256=hashlib.sha256(encoded).hexdigest(),
        manifest_size=len(encoded),
    )


@pytest.mark.parametrize("kind", ["file", "folder", "zip"])
def test_candidate_binds_validator_receipts_without_reprobing_or_copying_per_chapter(
    tmp_path, monkeypatch, kind
):
    work, package, payloads = validate_input(tmp_path, kind)

    def forbidden(*args, **kwargs):
        raise AssertionError("completed validation was repeated")

    monkeypatch.setattr(validator, "_inspect_audio", forbidden)
    summary = importer.build_audiobook_import_candidate(
        work, book_id="stable-id", package=package
    )
    assert len(pickle.dumps(summary)) < 1024
    manifest = importer.load_audiobook_import_candidate(work, summary)
    assert manifest.fingerprint == package.fingerprint
    assert manifest.physical_audio_count == package.physical_audio_count
    assert manifest.accepted_size_bytes == sum(map(len, payloads.values()))
    for component in manifest.components:
        raw = (work / component.key).read_bytes()
        assert component.sha256 == hashlib.sha256(raw).hexdigest()
        assert component.size_bytes == len(raw)
    assert (
        len(
            [
                component
                for component in manifest.components
                if component.kind == "audio"
            ]
        )
        == package.physical_audio_count
    )
    if kind != "file":
        assert (work / "source-metadata/metadata.json").read_bytes() == payloads[
            "metadata.json"
        ]
        assert manifest.tracks[0].subtitle_path == "source-subtitles/000001.srt"
    assert str(tmp_path) not in (work / importer.AUDIOBOOK_MANIFEST_NAME).read_text(
        encoding="utf-8"
    )
    assert "private input metadata" not in (
        work / importer.AUDIOBOOK_MANIFEST_NAME
    ).read_text(encoding="utf-8")
    assert (
        importer.build_audiobook_import_candidate(
            work, book_id="stable-id", package=package
        )
        == summary
    )


@pytest.mark.parametrize("kind", ["audio", "subtitle", "cover", "metadata"])
def test_only_subtitle_originals_may_be_empty(tmp_path, kind):
    work, package, _ = validate_input(tmp_path)
    summary = importer.build_audiobook_import_candidate(
        work, book_id="retained", package=package
    )
    manifest = importer.load_audiobook_import_candidate(work, summary)
    component = next(value for value in manifest.components if value.kind == kind)
    data = {
        **component.model_dump(),
        "size_bytes": 0,
        "sha256": hashlib.sha256(b"").hexdigest(),
    }
    if kind == "subtitle":
        assert type(component).model_validate(data).size_bytes == 0
    else:
        with pytest.raises(ValueError):
            type(component).model_validate(data)


@pytest.mark.parametrize("data", [b"", b"readable but not a subtitle"])
def test_retained_compatibility_does_not_weaken_fresh_intake(tmp_path, data):
    files, _ = audiobook_input(tmp_path)
    path = tmp_path / "inputs/1.srt"
    path.write_bytes(data)
    files = [
        replace(entry, size_bytes=len(data))
        if entry.relative_path == "1.srt"
        else entry
        for entry in files
    ]
    work = tmp_path / "work"
    work.mkdir()
    result = validator.validate_audiobook_package(
        files,
        input_kind="folder",
        original_name="Invalid fresh package",
        work_dir=str(work),
        max_bytes=32 * 1024 * 1024,
    )
    assert not result.ok
    assert result.package is None
    assert not (work / "manifest.json").exists()


@pytest.mark.parametrize("mutation", ["audio", "subtitle", "metadata"])
def test_input_change_after_inspection_cannot_publish_new_bytes_with_old_facts(
    tmp_path, monkeypatch, mutation
):
    files, _ = audiobook_input(tmp_path)
    work = tmp_path / "work"
    work.mkdir()
    name = {
        "audio": "_inspect_audio",
        "subtitle": "_validate_subtitle",
        "metadata": "_metadata",
    }[mutation]
    original = getattr(validator, name)

    def mutate(entry):
        result = original(entry)
        if entry is not None:
            data = bytearray(entry.physical_path.read_bytes())
            data[-1] ^= 1
            entry.physical_path.write_bytes(data)
        return result

    monkeypatch.setattr(validator, name, mutate)
    result = validator.validate_audiobook_package(
        files,
        input_kind="folder",
        original_name="Package",
        work_dir=str(work),
        max_bytes=32 * 1024 * 1024,
    )
    assert (
        not result.ok
        and result.error_code == "content_upload.invalid_audiobook_package"
    )
    assert not (work / "manifest.json").exists()


@pytest.mark.parametrize(
    "target",
    [
        "validator_manifest",
        "directory",
        "summary",
        "timing",
        "audio_count",
        "component",
        "size",
    ],
)
def test_complete_candidate_identity_and_bounds_are_checked(tmp_path, target):
    work, package, _ = validate_input(tmp_path)
    if target == "validator_manifest":
        path = work / "manifest.json"
        path.write_bytes(path.read_bytes() + b" ")
        with pytest.raises(importer.AudiobookImportError):
            importer.build_audiobook_import_candidate(
                work, book_id="stable", package=package
            )
        return
    summary = importer.build_audiobook_import_candidate(
        work, book_id="stable", package=package
    )
    path = work / importer.AUDIOBOOK_MANIFEST_NAME
    if target == "directory":
        path.write_bytes(path.read_bytes() + b" ")
    elif target == "summary":
        summary = replace(summary, book_id="another")
    else:
        raw = json.loads(path.read_bytes())
        if target == "timing":
            raw["tracks"][0]["end_time"] = 9999
        elif target == "audio_count":
            raw["physical_audio_count"] += 1
        elif target == "component":
            raw["components"][0]["key"] = "../outside"
        else:
            raw["accepted_size_bytes"] += 1
        encoded = json.dumps(raw).encode()
        path.write_bytes(encoded)
        summary = replace(
            summary,
            manifest_sha256=hashlib.sha256(encoded).hexdigest(),
            manifest_size=len(encoded),
        )
    with pytest.raises(importer.AudiobookImportError):
        importer.load_audiobook_import_candidate(work, summary)
