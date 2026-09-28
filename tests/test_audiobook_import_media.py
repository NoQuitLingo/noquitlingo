"""Real generated audio fixtures; no user recordings or provider requests."""

from functools import partial
import shutil
import subprocess

import pytest

from app.services.content.audiobook.audiobook_import import (
    build_audiobook_import_candidate,
    load_audiobook_import_candidate,
)
from app.services.content.upload.audiobook_validation import (
    AudiobookPackageFile,
    validate_audiobook_package,
)
from app.services.core.process_isolation import run_in_fresh_process


def generated_audio(tmp_path, format_name):
    ffmpeg = shutil.which("ffmpeg")
    if ffmpeg is None:
        pytest.skip("Real encoded-media qualification needs ffmpeg")
    source = tmp_path / f"fixture.{format_name}"
    args = [
        ffmpeg,
        "-nostdin",
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "anullsrc=r=16000:cl=mono",
    ]
    if format_name == "m4b":
        metadata = tmp_path / "chapters.txt"
        metadata.write_text(
            ";FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=500\ntitle=First\n"
            "[CHAPTER]\nTIMEBASE=1/1000\nSTART=500\nEND=1000\ntitle=Second\n",
            encoding="utf-8",
        )
        args.extend(
            [
                "-f",
                "ffmetadata",
                "-i",
                str(metadata),
                "-map_metadata",
                "1",
                "-map_chapters",
                "1",
            ]
        )
    args.extend(
        [
            "-t",
            "1",
            "-c:a",
            "libmp3lame" if format_name == "mp3" else "aac",
            "-b:a",
            "32k",
            str(source),
        ]
    )
    subprocess.run(
        args,
        check=True,
        timeout=30,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    return source


@pytest.mark.asyncio
@pytest.mark.parametrize("format_name", ["mp3", "m4a", "m4b"])
async def test_actual_encoded_audio_and_chapters_keep_one_original_recording(
    tmp_path, format_name
):
    source = generated_audio(tmp_path, format_name)
    work = tmp_path / "work"
    work.mkdir()
    result = await run_in_fresh_process(
        partial(
            validate_audiobook_package,
            input_kind="file",
            original_name="Fixture recording",
            work_dir=str(work),
            max_bytes=32 * 1024 * 1024,
        ),
        [AudiobookPackageFile(source.name, str(source), source.stat().st_size)],
        timeout_seconds=60,
        max_rss_bytes=1024 * 1024 * 1024,
    )
    assert result.ok
    summary = build_audiobook_import_candidate(
        work, book_id="stable", package=result.package
    )
    manifest = load_audiobook_import_candidate(work, summary)
    assert manifest.physical_audio_count == 1
    assert len(manifest.tracks) == (2 if format_name == "m4b" else 1)
    assert len({track.media_path for track in manifest.tracks}) == 1
    media = manifest.components[0]
    assert media.kind == "audio" and media.duration > 0
    assert media.codec == ("mp3" if format_name == "mp3" else "aac_lc")
    assert (work / media.key).read_bytes() == source.read_bytes()
    assert len(list((work / "media").iterdir())) == 1
    if format_name == "m4b":
        assert [track.title for track in manifest.tracks] == ["First", "Second"]
        assert [track.start_time for track in manifest.tracks] == [0.0, 0.5]
