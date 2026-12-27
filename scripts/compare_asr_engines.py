import argparse
import json
import logging
import os
import subprocess
import sys
import time
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Callable

# Add project root to path
sys.path.append(str(Path(__file__).parent.parent))

from app.config import settings
from app.services.transcription.aliyun_bailian import AliyunBailianTranscriptionEngine
from app.services.transcription.schemas import (
    AudioInput,
    TranscriptionResult,
    TranscriptionSegment,
)
from app.services.transcription.sensevoice import SenseVoiceEngine


logger = logging.getLogger("compare_asr_engines")

ENGINE_IDS = {
    "fun-asr",
    "aliyun",
    "faster-whisper-large-v3",
    "faster-whisper-distil-large-v3",
    "faster-whisper-large-v2",
    "faster-whisper-distil-large-v2",
}

ENGINE_SPECS = {
    "fun-asr": {"label": "fun-asr-nano", "slug": "01_fun_asr_nano"},
    "aliyun": {"label": "aliyun-official", "slug": "02_aliyun_official"},
    "faster-whisper-large-v3": {
        "label": "faster-whisper-large-v3",
        "slug": "03_faster_whisper_large_v3",
    },
    "faster-whisper-distil-large-v3": {
        "label": "faster-whisper-distil-large-v3",
        "slug": "04_faster_whisper_distil_large_v3",
    },
    "faster-whisper-large-v2": {
        "label": "faster-whisper-large-v2",
        "slug": "05_faster_whisper_large_v2",
    },
    "faster-whisper-distil-large-v2": {
        "label": "faster-whisper-distil-large-v2",
        "slug": "06_faster_whisper_distil_large_v2",
    },
}


@dataclass
class RunOutput:
    engine: str
    status: str
    elapsed_seconds: float
    language: str | None
    duration: float
    segment_count: int
    error: str | None = None


def format_segments(segments: list[TranscriptionSegment]) -> list[str]:
    return [
        f"[{seg.start_time:.2f}s -> {seg.end_time:.2f}s]  {seg.text.strip()}"
        for seg in segments
        if (seg.text or "").strip()
    ]


def write_result_files(
    output_dir: Path,
    slug: str,
    result: TranscriptionResult | None,
    run_output: RunOutput,
) -> None:
    output_dir.mkdir(parents=True, exist_ok=True)

    txt_path = output_dir / f"{slug}.txt"
    json_path = output_dir / f"{slug}.json"

    if result is None:
        txt_path.write_text(
            f"Engine: {run_output.engine}\n"
            f"Status: {run_output.status}\n"
            f"Elapsed: {run_output.elapsed_seconds:.2f}s\n"
            f"Error: {run_output.error or 'unknown error'}\n",
            encoding="utf-8",
        )
        json_path.write_text(
            json.dumps(asdict(run_output), ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        return

    lines = format_segments(result.segments)
    txt_header = [
        f"Engine: {run_output.engine}",
        f"Status: {run_output.status}",
        f"Elapsed: {run_output.elapsed_seconds:.2f}s",
        f"Language: {result.language or 'unknown'}",
        f"Duration: {result.duration:.2f}s",
        f"Segments: {len(result.segments)}",
        "",
    ]
    txt_path.write_text("\n".join(txt_header + lines) + "\n", encoding="utf-8")

    payload = {
        "meta": asdict(run_output),
        "result": result.to_dict(),
        "timeline_lines": lines,
    }
    json_path.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8"
    )


def run_engine(
    label: str,
    runner: Callable[[], TranscriptionResult],
    output_dir: Path,
    slug: str,
) -> RunOutput:
    logger.info("Running %s...", label)
    start = time.perf_counter()
    try:
        result = runner()
        elapsed = time.perf_counter() - start
        run_output = RunOutput(
            engine=label,
            status="ok",
            elapsed_seconds=elapsed,
            language=result.language,
            duration=result.duration,
            segment_count=len(result.segments),
        )
        write_result_files(output_dir, slug, result, run_output)
        logger.info(
            "%s done in %.2fs (%d segments)", label, elapsed, len(result.segments)
        )
        return run_output
    except Exception as exc:
        elapsed = time.perf_counter() - start
        run_output = RunOutput(
            engine=label,
            status="failed",
            elapsed_seconds=elapsed,
            language=None,
            duration=0.0,
            segment_count=0,
            error=str(exc),
        )
        write_result_files(output_dir, slug, None, run_output)
        logger.exception("%s failed after %.2fs", label, elapsed)
        return run_output


def parse_engine_selection(raw: str) -> list[str]:
    value = (raw or "").strip().lower()
    if not value or value == "all":
        return [
            "fun-asr",
            "aliyun",
            "faster-whisper-large-v3",
            "faster-whisper-distil-large-v3",
            "faster-whisper-large-v2",
            "faster-whisper-distil-large-v2",
        ]

    selected = [part.strip() for part in value.split(",") if part.strip()]
    invalid = [name for name in selected if name not in ENGINE_IDS]
    if invalid:
        raise ValueError(
            "Unsupported engine id(s): "
            + ", ".join(invalid)
            + ". Supported: "
            + ", ".join(sorted(ENGINE_IDS))
            + ", all"
        )
    return selected


def transcribe_fun_asr(audio_path: Path, device: str) -> TranscriptionResult:
    # Uses existing repository implementation (SenseVoiceEngine + Fun-ASR model config)
    engine = SenseVoiceEngine(model_size="small", device=device)
    audio = AudioInput.from_file(audio_path)
    return engine.transcribe(audio)


def transcribe_aliyun(
    audio_source: str, api_key: str, model: str
) -> TranscriptionResult:
    engine = AliyunBailianTranscriptionEngine(
        api_key=api_key, model=model, base_url="https://dashscope.aliyuncs.com/api/v1"
    )
    if audio_source.startswith("http://") or audio_source.startswith("https://"):
        audio = AudioInput.from_url(audio_source)
    else:
        audio = AudioInput.from_file(audio_source)
    return engine.transcribe(audio)


def transcribe_faster_whisper(
    audio_path: Path,
    model_name: str,
    device: str,
    compute_type: str,
    beam_size: int,
    vad_filter: bool,
) -> TranscriptionResult:
    from faster_whisper import WhisperModel

    model = WhisperModel(model_name, device=device, compute_type=compute_type)
    raw_segments, info = model.transcribe(
        str(audio_path),
        beam_size=beam_size,
        language=None,
        vad_filter=vad_filter,
        word_timestamps=False,
    )
    language = getattr(info, "language", None)
    segments: list[TranscriptionSegment] = []
    for seg in raw_segments:
        text = (seg.text or "").strip()
        if not text:
            continue
        segments.append(
            TranscriptionSegment(
                start_time=max(0.0, float(seg.start)),
                end_time=max(0.0, float(seg.end)),
                text=text,
                language=language,
            )
        )

    duration = segments[-1].end_time if segments else 0.0
    full_text = " ".join(s.text for s in segments).strip()
    return TranscriptionResult(
        segments=segments,
        full_text=full_text,
        duration=duration,
        language=language,
    )


def run_single_engine(engine_id: str, args: argparse.Namespace) -> RunOutput:
    spec = ENGINE_SPECS[engine_id]
    audio_path = Path(args.audio)
    output_dir = Path(args.output_dir)
    device_name = args.device.split(":")[0]

    if engine_id == "fun-asr":
        return run_engine(
            label=spec["label"],
            runner=lambda: transcribe_fun_asr(audio_path, args.device),
            output_dir=output_dir,
            slug=spec["slug"],
        )

    if engine_id == "aliyun":
        return run_engine(
            label=spec["label"],
            runner=lambda: transcribe_aliyun(
                args.aliyun_audio_url or str(audio_path),
                api_key=os.getenv("BENCHMARK_ALIYUN_API_KEY", "").strip(),
                model=args.aliyun_model,
            ),
            output_dir=output_dir,
            slug=spec["slug"],
        )

    model_name = {
        "faster-whisper-large-v3": "large-v3",
        "faster-whisper-distil-large-v3": "distil-large-v3",
        "faster-whisper-large-v2": "large-v2",
        "faster-whisper-distil-large-v2": "distil-large-v2",
    }[engine_id]
    return run_engine(
        label=spec["label"],
        runner=lambda: transcribe_faster_whisper(
            audio_path=audio_path,
            model_name=model_name,
            device=device_name,
            compute_type=args.compute_type,
            beam_size=args.beam_size,
            vad_filter=args.vad_filter,
        ),
        output_dir=output_dir,
        slug=spec["slug"],
    )


def read_run_output_from_file(output_dir: Path, engine_id: str) -> RunOutput | None:
    spec = ENGINE_SPECS[engine_id]
    json_path = output_dir / f"{spec['slug']}.json"
    if not json_path.exists():
        return None

    payload = json.loads(json_path.read_text(encoding="utf-8"))
    meta = payload.get("meta") if isinstance(payload, dict) else None
    source = meta if isinstance(meta, dict) else payload
    return RunOutput(
        engine=source.get("engine", spec["label"]),
        status=source.get("status", "failed"),
        elapsed_seconds=float(source.get("elapsed_seconds", 0.0) or 0.0),
        language=source.get("language"),
        duration=float(source.get("duration", 0.0) or 0.0),
        segment_count=int(source.get("segment_count", 0) or 0),
        error=source.get("error"),
    )


def run_selected_engines_isolated(
    args: argparse.Namespace,
    selected_engines: list[str],
) -> list[RunOutput]:
    output_dir = Path(args.output_dir)
    runs: list[RunOutput] = []

    for engine_id in selected_engines:
        spec = ENGINE_SPECS[engine_id]
        logger.info("Running %s in isolated process...", spec["label"])
        start = time.perf_counter()
        cmd = [
            sys.executable,
            str(Path(__file__).resolve()),
            "--audio",
            args.audio,
            "--output-dir",
            args.output_dir,
            "--device",
            args.device,
            "--compute-type",
            args.compute_type,
            "--beam-size",
            str(args.beam_size),
            "--aliyun-audio-url",
            args.aliyun_audio_url,
            "--aliyun-model",
            args.aliyun_model,
            "--fun-asr-model",
            args.fun_asr_model,
            "--_single-engine",
            engine_id,
        ]
        if args.vad_filter:
            cmd.append("--vad-filter")

        env = {k: v for k, v in os.environ.items() if not k.upper().startswith("ASR_")}
        env["NOQUITLINGO_ASR_PROCESS_ONLY"] = "1"
        env["TRANSCRIPTION_SERVICE_API_KEYS"] = "[]"
        if engine_id != "aliyun":
            env.pop("BENCHMARK_ALIYUN_API_KEY", None)
        proc = subprocess.run(cmd, env=env, capture_output=True, text=True)
        if proc.stdout:
            print(proc.stdout, end="")
        if proc.stderr:
            print(proc.stderr, file=sys.stderr, end="")

        if proc.returncode != 0:
            elapsed = time.perf_counter() - start
            err_tail = (proc.stderr or "").strip().splitlines()
            err_msg = err_tail[-1] if err_tail else "engine process exited unexpectedly"
            run_output = RunOutput(
                engine=spec["label"],
                status="failed",
                elapsed_seconds=elapsed,
                language=None,
                duration=0.0,
                segment_count=0,
                error=f"process_exit={proc.returncode}: {err_msg}",
            )
            write_result_files(output_dir, spec["slug"], None, run_output)
            runs.append(run_output)
            logger.error(
                "%s failed in isolated mode (exit=%s)",
                spec["label"],
                proc.returncode,
            )
            continue

        from_file = read_run_output_from_file(output_dir, engine_id)
        if from_file is not None:
            runs.append(from_file)
        else:
            elapsed = time.perf_counter() - start
            run_output = RunOutput(
                engine=spec["label"],
                status="failed",
                elapsed_seconds=elapsed,
                language=None,
                duration=0.0,
                segment_count=0,
                error="engine finished but output file missing",
            )
            write_result_files(output_dir, spec["slug"], None, run_output)
            runs.append(run_output)
            logger.error("%s produced no output file", spec["label"])

    return runs


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Compare ASR engines on one audio file and export unified timeline output."
    )
    parser.add_argument(
        "--audio",
        default=r"D:\Music\asr_test\ALLE4302435693_15min.mp3",
        help="Local audio path for Fun-ASR and faster-whisper.",
    )
    parser.add_argument(
        "--output-dir",
        default=r"D:\Music\asr_test\asr_compare_outputs",
        help="Directory to write outputs.",
    )
    parser.add_argument(
        "--device",
        default="cuda:0",
        help="Device for local models (e.g. cuda:0, cpu).",
    )
    parser.add_argument(
        "--compute-type",
        default=settings.FASTER_WHISPER_COMPUTE_TYPE,
        help="faster-whisper compute type (float16/int8/int8_float16).",
    )
    parser.add_argument(
        "--beam-size", type=int, default=settings.FASTER_WHISPER_BEAM_SIZE
    )
    parser.add_argument(
        "--vad-filter",
        action="store_true",
        default=settings.FASTER_WHISPER_VAD_FILTER,
        help="Enable faster-whisper VAD filter.",
    )
    parser.add_argument(
        "--aliyun-audio-url",
        default="",
        help="Public audio URL for Aliyun official API. Required by Aliyun engine.",
    )
    parser.add_argument(
        "--aliyun-model",
        default="fun-asr",
        choices=["fun-asr"],
        help="Uses BENCHMARK_ALIYUN_API_KEY for the Beijing file API only.",
    )
    parser.add_argument(
        "--fun-asr-model",
        default="FunAudioLLM/Fun-ASR-Nano-2512",
        help="Model name injected into SENSEVOICE_MODEL for Fun-ASR run.",
    )
    parser.add_argument(
        "--engines",
        default="all",
        help=(
            "Comma-separated engine ids to run, or 'all'. "
            "Available: fun-asr, aliyun, faster-whisper-large-v3, "
            "faster-whisper-distil-large-v3, faster-whisper-large-v2, "
            "faster-whisper-distil-large-v2"
        ),
    )
    parser.add_argument(
        "--_single-engine",
        default="",
        choices=["", *sorted(ENGINE_IDS)],
        help=argparse.SUPPRESS,
    )
    args = parser.parse_args()

    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
    )

    audio_path = Path(args.audio)
    output_dir = Path(args.output_dir)
    if not audio_path.exists():
        raise FileNotFoundError(f"Audio file not found: {audio_path}")

    # Force Fun-ASR model for SenseVoice engine in this process.
    os.environ["SENSEVOICE_MODEL"] = args.fun_asr_model
    settings.SENSEVOICE_MODEL = args.fun_asr_model

    selected_engines = parse_engine_selection(args.engines)
    if args._single_engine:
        logger.info("Running single engine mode: %s", args._single_engine)
        run = run_single_engine(args._single_engine, args)
        summary_path = output_dir / "summary.single.json"
        summary_path.write_text(
            json.dumps([asdict(run)], ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        logger.info("Single run complete. Summary written to %s", summary_path)
        return 0

    logger.info("Selected engines: %s", ", ".join(selected_engines))
    runs = run_selected_engines_isolated(args, selected_engines)

    summary_path = output_dir / "summary.json"
    summary_path.write_text(
        json.dumps([asdict(r) for r in runs], ensure_ascii=False, indent=2),
        encoding="utf-8",
    )

    logger.info("All runs complete. Summary written to %s", summary_path)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
