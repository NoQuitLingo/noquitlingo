"""Small, reproducible live benchmark for a V1 speech-synthesis worker."""

from __future__ import annotations

import argparse
import asyncio
from dataclasses import asdict, dataclass
from datetime import date
from io import BytesIO
import json
from pathlib import Path
import re
import statistics
import time
import wave

import httpx

REPOSITORY_ROOT = Path(__file__).resolve().parents[3]
SAFE_ARTIFACT_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,127}\Z")


@dataclass(frozen=True)
class Measurement:
    case_id: str
    repetition: int
    text_chars: int
    time_to_first_audio_ms: float
    total_latency_ms: float
    audio_duration_seconds: float
    real_time_factor: float
    audio_bytes: int
    sample_rate_hz: int


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--url", required=True)
    parser.add_argument("--api-key", default="")
    parser.add_argument(
        "--output-dir",
        type=Path,
        help=(
            "Output directory; defaults to the repository-local ignored "
            ".local/benchmarks/runs/speech-synthesis tree"
        ),
    )
    parser.add_argument(
        "--corpus",
        type=Path,
        default=Path(__file__).with_name("benchmark_corpus.json"),
    )
    parser.add_argument("--repetitions", type=int, default=2)
    parser.add_argument("--readiness-timeout-seconds", type=float, default=900)
    parser.add_argument(
        "--worker-started-monotonic",
        type=float,
        help="Optional host monotonic timestamp captured immediately before startup",
    )
    parser.add_argument(
        "--environment-note",
        help="Optional factual hardware/runtime note stored with the report",
    )
    return parser.parse_args()


def environment_metadata(note: str | None) -> dict[str, str | None]:
    normalized = note.strip() if note else ""
    return {"note": normalized or None}


def default_output_directory(engine_id: str, *, run_date: date | None = None) -> Path:
    """Return the ignored repository-local directory for one benchmark run."""

    safe_engine_id = validate_engine_id(engine_id)
    active_date = run_date or date.today()
    return (
        REPOSITORY_ROOT
        / ".local"
        / "benchmarks"
        / "runs"
        / "speech-synthesis"
        / active_date.isoformat()
        / safe_engine_id
    )


def validate_engine_id(engine_id: str) -> str:
    return validate_artifact_id(engine_id, label="engine id")


def validate_case_id(case_id: str) -> str:
    return validate_artifact_id(case_id, label="case id")


def validate_artifact_id(value: str, *, label: str) -> str:
    if SAFE_ARTIFACT_ID.fullmatch(value) is None:
        raise ValueError(f"Unsafe benchmark {label}: {value!r}")
    return value


async def wait_until_ready(
    client: httpx.AsyncClient, timeout_seconds: float
) -> tuple[dict[str, object], float]:
    started = time.perf_counter()
    deadline = started + timeout_seconds
    last_status = "not reachable"
    while time.perf_counter() < deadline:
        try:
            response = await client.get("/readyz")
            last_status = f"HTTP {response.status_code}: {response.text[:200]}"
            if response.status_code == 200:
                return response.json(), time.perf_counter() - started
        except httpx.RequestError as exc:
            last_status = type(exc).__name__
        await asyncio.sleep(2)
    raise TimeoutError(f"Worker did not become ready: {last_status}")


async def synthesize(
    client: httpx.AsyncClient,
    case: dict[str, str],
) -> tuple[bytes, float, float]:
    request_json = json.dumps(
        {
            "text": case["text"],
            "language": case["language"],
            "voice": {"mode": "default"},
            "controls": {},
            "output_format": "wav",
        },
        ensure_ascii=False,
    )
    started = time.perf_counter()
    first_audio_at: float | None = None
    chunks: list[bytes] = []
    async with client.stream(
        "POST",
        "/v1/synthesize",
        files={"request": (None, request_json, "application/json")},
    ) as response:
        if response.status_code != 200:
            body = await response.aread()
            raise RuntimeError(
                f"Synthesis failed with HTTP {response.status_code}: "
                f"{body.decode(errors='replace')}"
            )
        async for chunk in response.aiter_bytes():
            if not chunk:
                continue
            if first_audio_at is None:
                first_audio_at = time.perf_counter()
            chunks.append(chunk)
    finished = time.perf_counter()
    if first_audio_at is None:
        raise RuntimeError("Worker returned an empty audio stream")
    return b"".join(chunks), first_audio_at - started, finished - started


def wav_metadata(data: bytes) -> tuple[float, int]:
    with wave.open(BytesIO(data), "rb") as wav_file:
        sample_rate = wav_file.getframerate()
        duration = wav_file.getnframes() / sample_rate
        if wav_file.getnchannels() != 1 or wav_file.getsampwidth() != 2:
            raise ValueError("Benchmark expects mono 16-bit PCM WAV")
    return duration, sample_rate


async def run(args: argparse.Namespace) -> None:
    cases: list[dict[str, str]] = json.loads(args.corpus.read_text(encoding="utf-8"))
    validated_cases = [(case, validate_case_id(case["id"])) for case in cases]
    headers = {"Authorization": f"Bearer {args.api_key}"} if args.api_key else {}
    timeout = httpx.Timeout(connect=10, read=900, write=30, pool=10)
    async with httpx.AsyncClient(
        base_url=args.url.rstrip("/"), headers=headers, timeout=timeout
    ) as client:
        readiness, readiness_wait = await wait_until_ready(
            client, args.readiness_timeout_seconds
        )
        engine_id = validate_engine_id(str(readiness["engine_id"]))
        output_dir = args.output_dir or default_output_directory(engine_id)
        output_dir.mkdir(parents=True, exist_ok=True)
        cold_start_seconds = (
            round(time.monotonic() - args.worker_started_monotonic, 3)
            if args.worker_started_monotonic is not None
            else None
        )
        measurements: list[Measurement] = []
        for case, case_id in validated_cases:
            for repetition in range(1, args.repetitions + 1):
                audio, ttfa, total = await synthesize(client, case)
                duration, sample_rate = wav_metadata(audio)
                output_path = output_dir / (f"{engine_id}-{case_id}-{repetition}.wav")
                output_path.write_bytes(audio)
                measurements.append(
                    Measurement(
                        case_id=case_id,
                        repetition=repetition,
                        text_chars=len(case["text"]),
                        time_to_first_audio_ms=round(ttfa * 1000, 1),
                        total_latency_ms=round(total * 1000, 1),
                        audio_duration_seconds=round(duration, 3),
                        real_time_factor=round(total / duration, 3),
                        audio_bytes=len(audio),
                        sample_rate_hz=sample_rate,
                    )
                )

    summary = {
        "engine_id": readiness["engine_id"],
        "engine_version": readiness["engine_version"],
        "model_id": readiness["model_id"],
        "model_revision": readiness["model_revision"],
        "capabilities": readiness["capabilities"],
        "readiness_wait_seconds": round(readiness_wait, 3),
        "cold_start_seconds": cold_start_seconds,
        "environment": environment_metadata(args.environment_note),
        "measurements": [asdict(item) for item in measurements],
        "aggregate": {
            "median_ttfa_ms": round(
                statistics.median(m.time_to_first_audio_ms for m in measurements), 1
            ),
            "median_total_latency_ms": round(
                statistics.median(m.total_latency_ms for m in measurements), 1
            ),
            "median_rtf": round(
                statistics.median(m.real_time_factor for m in measurements), 3
            ),
        },
    }
    output = output_dir / f"{engine_id}-benchmark.json"
    output.write_text(
        json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    print(output)
    print(json.dumps(summary["aggregate"], indent=2))


if __name__ == "__main__":
    asyncio.run(run(parse_args()))
