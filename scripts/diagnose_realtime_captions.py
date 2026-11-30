"""Run a redacted end-to-end smoke against the configured caption provider.

The script loads backend settings normally but never prints credentials,
signed URLs, provider payloads, or transcript content. It sends the repository's
short speech fixture as canonical PCM16/16 kHz/mono audio and reports only safe
structural counters.
"""

from __future__ import annotations

import argparse
import asyncio
import array
import json
import sys
import wave
from contextlib import suppress
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from app.services.voice.realtime_caption.configured import (  # noqa: E402
    FUN_ASR_PROVIDER,
    VOXTRAL_PROVIDER,
    XFYUN_PROVIDER,
    realtime_caption_profile_resolver,
)
from app.services.voice.realtime_caption.models import (  # noqa: E402
    CaptionEndOfUtterance,
    CaptionMode,
    CaptionProviderTerminal,
    CaptionTranscriptFinal,
    CaptionTranscriptSnapshot,
)
from app.services.voice.realtime_caption.providers import (  # noqa: E402
    FunAsrRealtimeCaptionAdapter,
    VoxtralRealtimeCaptionAdapter,
    XfyunRealtimeCaptionAdapter,
)
from app.services.voice.shared.errors import VoiceError  # noqa: E402
from app.services.voice.shared.ids import new_caption_session_id, new_trace_id  # noqa: E402
from app.services.voice.shared.profiles import ProviderSessionMetadata  # noqa: E402

DEFAULT_AUDIO = REPO_ROOT / "tests" / "verification" / "reference.wav"
PCM_FRAME_BYTES = 1_280
PCM_FRAME_SECONDS = 0.04


def read_canonical_pcm(path: Path) -> tuple[bytes, float]:
    with wave.open(str(path), "rb") as source:
        channels = source.getnchannels()
        sample_width = source.getsampwidth()
        sample_rate = source.getframerate()
        frame_count = source.getnframes()
        if channels != 1 or sample_width != 2 or sample_rate <= 0:
            raise ValueError("Smoke fixture must be PCM16 little-endian mono audio")
        raw_pcm = source.readframes(frame_count)

    if not raw_pcm or len(raw_pcm) % 2:
        raise ValueError("Smoke fixture contained invalid PCM16 audio")
    samples = array.array("h")
    samples.frombytes(raw_pcm)
    if sys.byteorder != "little":
        samples.byteswap()
    if sample_rate != 16_000:
        source_samples = samples
        target_count = max(1, round(len(source_samples) * 16_000 / sample_rate))
        samples = array.array("h")
        for index in range(target_count):
            source_position = index * sample_rate / 16_000
            left = min(int(source_position), len(source_samples) - 1)
            right = min(left + 1, len(source_samples) - 1)
            fraction = source_position - left
            interpolated = round(
                source_samples[left]
                + (source_samples[right] - source_samples[left]) * fraction
            )
            samples.append(interpolated)
    if sys.byteorder != "little":
        samples.byteswap()
    pcm = samples.tobytes()
    return pcm, len(pcm) / (16_000 * 2)


async def run_smoke(
    audio_path: Path, timeout_seconds: float, *, mode: CaptionMode = "dictation"
) -> dict[str, object]:
    pcm, audio_seconds = read_canonical_pcm(audio_path)
    profile = realtime_caption_profile_resolver.resolve("caption-smoke", mode)
    adapters = {
        VOXTRAL_PROVIDER: VoxtralRealtimeCaptionAdapter(),
        FUN_ASR_PROVIDER: FunAsrRealtimeCaptionAdapter(),
        XFYUN_PROVIDER: XfyunRealtimeCaptionAdapter(),
    }
    adapter = adapters[profile.provider_id]
    metadata = ProviderSessionMetadata(
        session_id=new_caption_session_id(),
        trace_id=new_trace_id(),
        user_id="caption-smoke",
        profile_id=profile.id,
        secret_ref=profile.secret_ref,
    )
    session = await adapter.open(profile.settings, metadata)
    partial_count = 0
    final_count = 0
    endpoint_count = 0
    text_chars = 0
    terminal_seen = False

    async def receive_events() -> None:
        nonlocal partial_count, final_count, endpoint_count, text_chars, terminal_seen
        async for event in session.events():
            if isinstance(event, CaptionTranscriptSnapshot):
                partial_count += 1
                text_chars = max(text_chars, len(event.text.strip()))
            elif isinstance(event, CaptionTranscriptFinal):
                final_count += 1
                text_chars = max(text_chars, len(event.text.strip()))
            elif isinstance(event, CaptionEndOfUtterance):
                endpoint_count += 1
            elif isinstance(event, CaptionProviderTerminal):
                terminal_seen = True
                return

    receiver = asyncio.create_task(receive_events())
    try:
        for offset in range(0, len(pcm), PCM_FRAME_BYTES):
            if receiver.done():
                break
            await session.send_audio(pcm[offset : offset + PCM_FRAME_BYTES])
            await asyncio.sleep(PCM_FRAME_SECONDS)
        if not receiver.done():
            await session.finish_input()
        async with asyncio.timeout(timeout_seconds):
            await receiver
    finally:
        receiver.cancel()
        with suppress(asyncio.CancelledError, Exception):
            await receiver
        await session.close()

    if not terminal_seen:
        raise RuntimeError("Provider ended without a terminal caption event")
    if text_chars <= 0:
        raise RuntimeError("Provider returned no transcript for the speech fixture")
    return {
        "status": "ok",
        "provider": profile.provider_id,
        "audio_seconds": round(audio_seconds, 3),
        "partial_events": partial_count,
        "final_events": final_count,
        "endpoint_events": endpoint_count,
        "transcript_present": True,
        "transcript_chars": text_chars,
        "secrets_exposed": False,
    }


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--audio", type=Path, default=DEFAULT_AUDIO)
    parser.add_argument("--timeout", type=float, default=30.0)
    parser.add_argument(
        "--mode", choices=("dictation", "continuous"), default="dictation"
    )
    return parser.parse_args(argv)


async def async_main(argv: list[str]) -> int:
    args = parse_args(argv)
    try:
        result = await run_smoke(args.audio, args.timeout, mode=args.mode)
    except VoiceError as error:
        result = {
            "status": "error",
            "code": error.code,
            "retryable": error.retryable,
            "secrets_exposed": False,
        }
    except Exception as error:
        result = {
            "status": "error",
            "error_type": type(error).__name__,
            "secrets_exposed": False,
        }
    print(json.dumps(result, ensure_ascii=False, sort_keys=True))
    return 0 if result["status"] == "ok" else 1


if __name__ == "__main__":
    raise SystemExit(asyncio.run(async_main(sys.argv[1:])))
