from __future__ import annotations

import io
import json
import wave
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile

from app.services.content.upload.audiobook_validation import (
    AudiobookPackageFile,
    validate_audiobook_package,
)


def _pcm_wav_bytes(*, sample_count: int = 1600) -> bytes:
    payload = io.BytesIO()
    with wave.open(payload, "wb") as output:
        output.setnchannels(1)
        output.setsampwidth(2)
        output.setframerate(16_000)
        output.writeframes(b"\x00\x00" * sample_count)
    return payload.getvalue()


def _validate(
    tmp_path: Path,
    files: list[tuple[str, Path]],
    *,
    input_kind: str,
    name: str,
):
    work = tmp_path / f"work-{len(list(tmp_path.glob('work-*')))}"
    work.mkdir()
    result = validate_audiobook_package(
        [
            AudiobookPackageFile(
                relative_path=relative_path,
                physical_path=str(path),
                size_bytes=path.stat().st_size,
            )
            for relative_path, path in files
        ],
        input_kind=input_kind,
        original_name=name,
        work_dir=str(work),
        max_bytes=16 * 1024 * 1024,
    )
    return result, work


def test_direct_pcm_wav_builds_bounded_managed_manifest(tmp_path: Path):
    source = tmp_path / "fixture.wav"
    source.write_bytes(_pcm_wav_bytes())

    result, work = _validate(
        tmp_path,
        [(source.name, source)],
        input_kind="file",
        name=source.name,
    )

    assert result.ok
    assert result.package is not None
    assert result.package.title == "fixture"
    assert result.package.track_count == 1
    manifest = json.loads((work / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["kind"] == "managed_audiobook"
    assert manifest["tracks"] == [
        {
            "index": 0,
            "title": "fixture",
            "media_path": "media/000001.wav",
            "media_type": "audio/wav",
            "codec": "pcm_s16le",
            "start_time": 0.0,
            "end_time": None,
            "subtitle_path": None,
        }
    ]
    assert (work / "media" / "000001.wav").read_bytes() == source.read_bytes()


def test_folder_and_differently_compressed_zip_converge(tmp_path: Path):
    source_root = tmp_path / "Fixture Book"
    source_root.mkdir()
    for name in ("1.wav", "10.wav", "2.wav"):
        (source_root / name).write_bytes(_pcm_wav_bytes(sample_count=800))
    (source_root / "metadata.json").write_text(
        json.dumps({"title": "Canonical Fixture"}), encoding="utf-8"
    )

    folder_files = [
        (path.relative_to(tmp_path).as_posix(), path)
        for path in sorted(source_root.iterdir())
    ]
    folder_result, folder_work = _validate(
        tmp_path,
        folder_files,
        input_kind="folder",
        name=source_root.name,
    )

    fingerprints = []
    for index, compression in enumerate((ZIP_STORED, ZIP_DEFLATED)):
        archive = tmp_path / f"fixture-{index}.zip"
        with ZipFile(archive, "w", compression=compression) as output:
            for path in reversed(sorted(source_root.iterdir())):
                output.write(path, f"Wrapper/{path.name}")
            output.writestr("Wrapper/.DS_Store", b"ignored")
        result, _work = _validate(
            tmp_path,
            [(archive.name, archive)],
            input_kind="zip",
            name=archive.name,
        )
        assert result.ok
        assert result.package is not None
        fingerprints.append(result.package.fingerprint)

    assert folder_result.ok
    assert folder_result.package is not None
    assert fingerprints == [
        folder_result.package.fingerprint,
        folder_result.package.fingerprint,
    ]
    manifest = json.loads((folder_work / "manifest.json").read_text(encoding="utf-8"))
    assert [track["title"] for track in manifest["tracks"]] == ["1", "2", "10"]


def test_package_sanitizes_metadata_and_maps_one_subtitle(tmp_path: Path):
    source_root = tmp_path / "source"
    source_root.mkdir()
    audio = source_root / "track.wav"
    audio.write_bytes(_pcm_wav_bytes())
    subtitle = source_root / "track.srt"
    subtitle.write_text(
        "1\n00:00:00,000 --> 00:00:00,050\nFixture\n",
        encoding="utf-8",
    )
    metadata = source_root / "metadata.json"
    metadata.write_text(
        json.dumps(
            {
                "title": "Safe title",
                "author": "Fixture author",
                "canonical_id": "must-not-pass",
                "audio_url": "https://invalid.example/private",
            }
        ),
        encoding="utf-8",
    )

    result, work = _validate(
        tmp_path,
        [(path.name, path) for path in (audio, subtitle, metadata)],
        input_kind="folder",
        name="source",
    )

    assert result.ok
    manifest_text = (work / "manifest.json").read_text(encoding="utf-8")
    manifest = json.loads(manifest_text)
    assert manifest["title"] == "Safe title"
    assert manifest["author"] == "Fixture author"
    assert manifest["tracks"][0]["subtitle_path"] == "source-subtitles/000001.srt"
    assert "canonical_id" not in manifest_text
    assert "invalid.example" not in manifest_text


def test_zip_traversal_and_unsupported_audio_fail_closed(tmp_path: Path):
    traversal = tmp_path / "traversal.zip"
    with ZipFile(traversal, "w") as output:
        output.writestr("../escape.wav", _pcm_wav_bytes())
    traversal_result, _work = _validate(
        tmp_path,
        [(traversal.name, traversal)],
        input_kind="zip",
        name=traversal.name,
    )
    assert traversal_result.error_code == "content_upload.unsafe_archive"

    unsupported = tmp_path / "unsupported.zip"
    with ZipFile(unsupported, "w") as output:
        output.writestr("valid.wav", _pcm_wav_bytes())
        output.writestr("unsupported.ogg", b"OggS")
    unsupported_result, _work = _validate(
        tmp_path,
        [(unsupported.name, unsupported)],
        input_kind="zip",
        name=unsupported.name,
    )
    assert unsupported_result.error_code == "content_upload.unsupported_audio_format"
