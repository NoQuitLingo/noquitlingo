# ruff: noqa: E402
"""Diagnose realtime caption provider event semantics with local audio.

This script intentionally mirrors the mobile Live CC input format:
PCM16 little-endian, 16 kHz, mono audio streamed in realtime-sized frames.

It logs raw Xfyun RTASR upstream payloads plus the app-level delta that the
current backend adapter would emit for each payload.
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import json
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from websockets.asyncio.client import connect as connect_websocket

from app.api.routers.content_interfaces import realtime_captions as captions


DEFAULT_AUDIO = Path(
    r"C:\content\nce-content-download-test\podcasts\22879_AEE Is This English Vocabulary Telling.mp3"
)
DEFAULT_OUTPUT = Path(r"C:\Users\Example\AppData\Local\Temp\opencode")
DEFAULT_BACKEND_WS_URL = (
    "ws://127.0.0.1:8000/api/realtime-captions/ws?provider=xfyun_rtasr"
)


def _json_default(value: Any) -> str:
    return str(value)


def _write_jsonl(path: Path, payload: dict[str, Any]) -> None:
    with path.open("a", encoding="utf-8") as handle:
        handle.write(json.dumps(payload, ensure_ascii=False, default=_json_default))
        handle.write("\n")


def extract_pcm(audio_path: Path, *, start: float, duration: float) -> bytes:
    if not audio_path.exists():
        raise FileNotFoundError(f"Audio file not found: {audio_path}")

    command = [
        "ffmpeg",
        "-hide_banner",
        "-loglevel",
        "error",
        "-ss",
        str(start),
        "-t",
        str(duration),
        "-i",
        str(audio_path),
        "-ac",
        "1",
        "-ar",
        "16000",
        "-f",
        "s16le",
        "-acodec",
        "pcm_s16le",
        "pipe:1",
    ]
    result = subprocess.run(command, check=True, capture_output=True)
    return result.stdout


def summarize_xfyun_payload(payload: dict[str, Any]) -> dict[str, Any]:
    data = payload.get("data") if isinstance(payload.get("data"), dict) else {}
    cn = data.get("cn") if isinstance(data.get("cn"), dict) else {}
    st = cn.get("st") if isinstance(cn.get("st"), dict) else {}
    return {
        "msg_type": payload.get("msg_type"),
        "res_type": payload.get("res_type"),
        "action": payload.get("action"),
        "code": payload.get("code"),
        "sid": payload.get("sid"),
        "data_seg_id": data.get("seg_id"),
        "data_ls": data.get("ls"),
        "st_type": st.get("type"),
        "st_bg": st.get("bg"),
        "st_ed": st.get("ed"),
        "st_pgs": st.get("pgs"),
        "st_rg": st.get("rg"),
    }


async def diagnose_xfyun_upstream(
    pcm: bytes,
    *,
    output_path: Path,
    receive_timeout: float,
) -> None:
    if not captions.has_xfyun_rtasr_credentials():
        raise RuntimeError(
            "Xfyun RTASR credentials are missing in the loaded backend settings."
        )

    output_path.parent.mkdir(parents=True, exist_ok=True)
    if output_path.exists():
        output_path.unlink()

    upstream_url = captions.build_xfyun_rtasr_ws_url()
    connect_options = captions.build_xfyun_rtasr_connect_options()
    session_state: dict[str, str | None] = {"id": None}
    session_ready = asyncio.Event()
    previous_by_segment: dict[int, str] = {}
    started_at = time.monotonic()

    def log(kind: str, payload: dict[str, Any]) -> None:
        _write_jsonl(
            output_path,
            {
                "t": round(time.monotonic() - started_at, 3),
                "kind": kind,
                **payload,
            },
        )

    print(
        "connecting to xfyun upstream",
        json.dumps(
            {
                "ws_url_host": upstream_url.split("?", 1)[0],
                "pcm_bytes": len(pcm),
                "output": str(output_path),
            },
            ensure_ascii=False,
        ),
    )

    async with connect_websocket(upstream_url, **connect_options) as upstream_ws:
        async def receive() -> None:
            async for message in upstream_ws:
                if isinstance(message, bytes):
                    log("raw_bytes", {"byte_length": len(message)})
                    continue

                raw = str(message)
                try:
                    payload = json.loads(raw)
                except json.JSONDecodeError:
                    log("raw_text", {"text": raw})
                    continue
                if not isinstance(payload, dict):
                    log("raw_json", {"payload": payload})
                    continue

                session_id = captions.extract_xfyun_rtasr_session_id(payload)
                if session_id:
                    session_state["id"] = session_id
                    session_ready.set()

                text = captions.extract_xfyun_rtasr_text(payload)
                delta, done = captions.extract_xfyun_rtasr_delta(
                    payload, previous_by_segment
                )
                error = captions.extract_xfyun_rtasr_error(payload)

                log(
                    "xfyun_payload",
                    {
                        "summary": summarize_xfyun_payload(payload),
                        "text": text,
                        "backend_delta": delta,
                        "backend_done": done,
                        "backend_previous_by_segment": dict(previous_by_segment),
                        "backend_error": error,
                        "raw": payload,
                    },
                )

                if delta:
                    print(
                        json.dumps(
                            {
                                "t": round(time.monotonic() - started_at, 3),
                                "seg_id": summarize_xfyun_payload(payload).get(
                                    "data_seg_id"
                                ),
                                "ls": summarize_xfyun_payload(payload).get("data_ls"),
                                "pgs": summarize_xfyun_payload(payload).get("st_pgs"),
                                "rg": summarize_xfyun_payload(payload).get("st_rg"),
                                "text": text,
                                "backend_delta": delta,
                                "done": done,
                            },
                            ensure_ascii=False,
                        )
                    )
                if error or done:
                    return

        receive_task = asyncio.create_task(receive())
        sender = captions.XfyunRtasrPcmFrameSender(upstream_ws)
        await sender.append(pcm)
        await sender.flush_final()
        try:
            await asyncio.wait_for(session_ready.wait(), timeout=1.0)
        except asyncio.TimeoutError:
            pass
        await upstream_ws.send(captions.build_xfyun_rtasr_end_message(session_state["id"]))

        try:
            await asyncio.wait_for(receive_task, timeout=receive_timeout)
        except asyncio.TimeoutError:
            receive_task.cancel()
            log("timeout", {"receive_timeout": receive_timeout})


async def diagnose_backend_route(
    pcm: bytes,
    *,
    ws_url: str,
    output_path: Path,
    receive_timeout: float,
) -> None:
    output_path.parent.mkdir(parents=True, exist_ok=True)
    if output_path.exists():
        output_path.unlink()

    started_at = time.monotonic()

    def log(kind: str, payload: dict[str, Any]) -> None:
        _write_jsonl(
            output_path,
            {
                "t": round(time.monotonic() - started_at, 3),
                "kind": kind,
                **payload,
            },
        )

    print(
        "connecting to backend route",
        json.dumps(
            {"ws_url": ws_url, "pcm_bytes": len(pcm), "output": str(output_path)},
            ensure_ascii=False,
        ),
    )

    async with connect_websocket(ws_url, max_size=None) as ws:
        async def receive() -> None:
            async for message in ws:
                if isinstance(message, bytes):
                    log("backend_bytes", {"byte_length": len(message)})
                    continue
                raw = str(message)
                try:
                    payload = json.loads(raw)
                except json.JSONDecodeError:
                    log("backend_text", {"text": raw})
                    continue
                if not isinstance(payload, dict):
                    log("backend_json", {"payload": payload})
                    continue
                log("backend_event", {"payload": payload})
                if payload.get("type") == "transcription.delta":
                    print(
                        json.dumps(
                            {
                                "t": round(time.monotonic() - started_at, 3),
                                "delta": payload.get("delta"),
                            },
                            ensure_ascii=False,
                        )
                    )
                if payload.get("type") in {"transcription.done", "error"}:
                    return

        receive_task = asyncio.create_task(receive())
        await ws.send(json.dumps({"type": "session.update"}))
        await ws.send(json.dumps({"type": "input_audio_buffer.commit", "final": False}))
        frame_size = captions.XFYUN_RTASR_FRAME_SIZE
        for offset in range(0, len(pcm), frame_size):
            chunk = pcm[offset : offset + frame_size]
            await ws.send(
                json.dumps(
                    {
                        "type": "input_audio_buffer.append",
                        "audio": base64.b64encode(chunk).decode("ascii"),
                    }
                )
            )
            await asyncio.sleep(captions.XFYUN_RTASR_FRAME_INTERVAL_SECONDS)
        await ws.send(json.dumps({"type": "input_audio_buffer.commit", "final": True}))

        try:
            await asyncio.wait_for(receive_task, timeout=receive_timeout)
        except asyncio.TimeoutError:
            receive_task.cancel()
            log("timeout", {"receive_timeout": receive_timeout})


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--audio", type=Path, default=DEFAULT_AUDIO)
    parser.add_argument("--start", type=float, default=300.0)
    parser.add_argument("--duration", type=float, default=20.0)
    parser.add_argument("--receive-timeout", type=float, default=15.0)
    parser.add_argument(
        "--mode",
        choices=("upstream", "backend"),
        default="upstream",
    )
    parser.add_argument("--backend-ws-url", default=DEFAULT_BACKEND_WS_URL)
    parser.add_argument(
        "--output",
        type=Path,
        default=DEFAULT_OUTPUT / "xfyun_realtime_caption_diagnostic.jsonl",
    )
    return parser.parse_args(argv)


async def main(argv: list[str]) -> None:
    args = parse_args(argv)
    pcm = extract_pcm(args.audio, start=args.start, duration=args.duration)
    print(
        "prepared pcm",
        json.dumps(
            {
                "audio": str(args.audio),
                "start": args.start,
                "duration": args.duration,
                "pcm_bytes": len(pcm),
                "pcm_seconds": round(len(pcm) / 2 / 16000, 3),
            },
            ensure_ascii=False,
        ),
    )
    if args.mode == "backend":
        await diagnose_backend_route(
            pcm,
            ws_url=args.backend_ws_url,
            output_path=args.output,
            receive_timeout=args.receive_timeout,
        )
    else:
        await diagnose_xfyun_upstream(
            pcm,
            output_path=args.output,
            receive_timeout=args.receive_timeout,
        )


if __name__ == "__main__":
    asyncio.run(main(sys.argv[1:]))
