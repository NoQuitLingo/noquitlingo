"""Prepare one bounded played PCM window, without fetching or persisting media."""

import math
from pathlib import Path
import shutil
import subprocess

from app.services.core.process_isolation import (
    FreshProcessLimitError,
    run_in_fresh_process,
)
from app.services.voice.shared.errors import VoiceError


def resolve_tempo_tool(configured_path: str) -> str | None:
    configured = configured_path.strip().strip('"')
    if configured and Path(configured).is_file():
        return configured
    return shutil.which("ffmpeg")


def _restore_tempo(pcm: bytes, tempo: float, ffmpeg: str) -> bytes:
    # atempo accepts >= 0.5 per filter; 3x playback needs two inverse stages.
    factors: list[float] = []
    while tempo < 0.5:
        factors.append(0.5)
        tempo /= 0.5
    factors.append(tempo)
    result = subprocess.run(
        [
            ffmpeg,
            "-nostdin",
            "-hide_banner",
            "-loglevel",
            "error",
            "-threads",
            "1",
            "-f",
            "s16le",
            "-ar",
            "16000",
            "-ac",
            "1",
            "-i",
            "pipe:0",
            "-af",
            ",".join(f"atempo={value:.10f}" for value in factors),
            "-t",
            "16",
            "-threads",
            "1",
            "-f",
            "s16le",
            "-ar",
            "16000",
            "-ac",
            "1",
            "pipe:1",
        ],
        input=pcm,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        timeout=12,
        check=True,
    )
    return result.stdout


async def prepare_recent_audio(
    pcm: bytes, *, media_duration: float, capture_stage: str, ffmpeg: str | None
) -> bytes:
    # Metadata was validated at the request boundary. Native pre-speed samples
    # must remain byte-identical, even if the episode was playing at 1.5x.
    duration = len(pcm) / 32_000
    if capture_stage == "pre_speed" or math.isclose(
        duration, media_duration, abs_tol=0.02
    ):
        return pcm
    if not ffmpeg:
        raise VoiceError("provider_unavailable")
    try:
        result = await run_in_fresh_process(
            _restore_tempo,
            pcm,
            duration / media_duration,
            ffmpeg,
            timeout_seconds=15,
            max_rss_bytes=512 * 1024 * 1024,
        )
    except (
        FreshProcessLimitError,
        subprocess.SubprocessError,
        OSError,
        RuntimeError,
    ) as exc:
        raise VoiceError("provider_output_invalid") from exc
    if len(result) % 2 or abs(len(result) / 32_000 - media_duration) > 0.35:
        raise VoiceError("provider_output_invalid")
    return result
