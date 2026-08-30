import json
from pathlib import Path
import subprocess

import numpy as np
import pytest
import soundfile as sf

from app.services.learning import podcast_review_asset_service as asset_service


def test_asset_service_has_no_episode_download_or_server_side_cut_path():
    assert not hasattr(asset_service, "_download_source_audio")
    assert not hasattr(asset_service, "prepare_clip_assets")
    assert not hasattr(asset_service, "_extract_wav")


@pytest.mark.skipif(
    asset_service._resolve_ffmpeg_executable() is None,
    reason="FFmpeg is required for canonical Podcast Clip encoding",
)
def test_uploaded_clip_is_normalized_to_mono_32khz_aac_m4a(tmp_path: Path):
    source = tmp_path / "client-cut.wav"
    canonical = tmp_path / "canonical.m4a"
    sample_rate = 44_100
    timeline = np.arange(sample_rate * 2, dtype=np.float32) / sample_rate
    tone = np.sin(2 * np.pi * 440 * timeline).astype(np.float32)
    sf.write(source, np.column_stack([tone, tone]), sample_rate)

    duration = asset_service._normalize_uploaded_m4a(source, canonical)

    ffmpeg = asset_service._resolve_ffmpeg_executable()
    assert ffmpeg is not None
    ffprobe = asset_service._resolve_ffprobe_executable(ffmpeg)
    assert ffprobe is not None
    completed = subprocess.run(
        [
            ffprobe,
            "-v",
            "error",
            "-select_streams",
            "a:0",
            "-show_entries",
            "stream=codec_name,sample_rate,channels",
            "-of",
            "json",
            str(canonical),
        ],
        check=True,
        capture_output=True,
        text=True,
    )
    stream = json.loads(completed.stdout)["streams"][0]
    assert stream == {"codec_name": "aac", "sample_rate": "32000", "channels": 1}
    assert duration == pytest.approx(2.0, abs=0.08)
    assert canonical.read_bytes()[4:8] == b"ftyp"


@pytest.mark.asyncio
async def test_upload_hash_is_verified_before_database_or_media_work():
    with pytest.raises(asset_service.PodcastClipAssetError) as raised:
        await asset_service.save_uploaded_clip_asset(
            clip_id=1,
            user_id="u1",
            data=b"client-cut-audio",
            declared_source_sha256="0" * 64,
        )

    assert raised.value.code == "upload_hash_mismatch"
