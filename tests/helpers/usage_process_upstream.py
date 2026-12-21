"""Loopback-only fake vendor process for hosted-usage acceptance.

It implements wire protocols, not application adapters. Counters record actual
network submissions; no vendor SDK or application setting is imported here.
"""

from __future__ import annotations

import asyncio
import base64
from collections import Counter
import io
import json
import wave

from fastapi import FastAPI, Request, WebSocket
from fastapi.responses import JSONResponse, Response, StreamingResponse
from starlette.websockets import WebSocketDisconnect


def _check_clip_wav(data: bytes) -> None:
    with wave.open(io.BytesIO(data), "rb") as wav:
        assert (wav.getnchannels(), wav.getsampwidth(), wav.getframerate()) == (
            1,
            2,
            16000,
        )
        assert wav.readframes(wav.getnframes()) == b"\x01\x00\xfe\xff" * 120_000


def make_upstream(port: int) -> FastAPI:
    app = FastAPI()
    counts = Counter()
    modes = {}
    text_release = asyncio.Event()
    text_release.set()
    jobs = {}
    audio = io.BytesIO()
    with wave.open(audio, "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(16000)
        wav.writeframes(b"\0\0" * 16000)
    wav_bytes = audio.getvalue()

    @app.get("/__test/state")
    async def state():
        return {"calls": dict(counts), "modes": modes}

    @app.post("/__test/control")
    async def control(request: Request):
        payload = await request.json()
        modes.update(payload)
        if "text_ai" in payload:
            if payload["text_ai"] == "hold":
                text_release.clear()
            else:
                text_release.set()
        return {"ok": True}

    # The transport changes only the TCP destination; Host still identifies the
    # logical HTTPS target. Count before validation so a rejected send is visible.
    @app.post("/api/v1/services/aigc/multimodal-generation/generation")
    async def aliyun_clip(request: Request):
        counts["aliyun_clip"] += 1
        assert request.headers["host"] == "usage-fixture.cn-beijing.maas.aliyuncs.com"
        assert request.headers["authorization"] == "Bearer synthetic-main"
        assert request.headers["x-dashscope-sse"] == "enable"
        body = await request.json()
        assert body["model"] == "fun-asr-flash-2026-06-15"
        audio = body["input"]["messages"][0]["content"][0]["input_audio"]["data"]
        prefix, encoded = audio.split(",", 1)
        assert prefix == "data:audio/wav;base64"
        _check_clip_wav(base64.b64decode(encoded, validate=True))
        return Response(
            'data: {"output":{"text":"Clip from Alibaba."}}\n\n',
            media_type="text/event-stream",
        )

    @app.post("/v1/listen")
    async def deepgram_clip(request: Request):
        counts["deepgram_clip"] += 1
        assert request.headers["host"] == "api.deepgram.com"
        assert request.headers["authorization"] == "Token synthetic-short"
        assert request.headers["content-type"] == "audio/wav"
        assert dict(request.query_params) == {"model": "nova-3", "smart_format": "true"}
        _check_clip_wav(await request.body())
        if modes.get("deepgram_clip") == "malformed":
            return {"results": {"channels": []}}
        alternative = {
            "transcript": "Clip from Deepgram.",
            "words": [
                {"word": "clip", "start": 0, "end": 0.375},
                {"word": "from", "start": 0.5, "end": 0.75},
                {"word": "deepgram", "start": 14.25, "end": 15},
            ],
        }
        return {"results": {"channels": [{"alternatives": [alternative]}]}}

    @app.post("/api/v1/services/audio/asr/transcription")
    async def submit_file(request: Request):
        regional = request.headers["host"] == "dashscope.aliyuncs.com"
        if not regional:
            assert (
                request.headers["host"] == "usage-fixture.cn-beijing.maas.aliyuncs.com"
            )
        counts["aliyun_file" if regional else "workspace_file"] += 1
        assert request.headers["authorization"] == "Bearer synthetic-main"
        assert request.headers["x-dashscope-async"] == "enable"
        assert await request.json() == {
            "model": "fun-asr",
            "input": {"file_urls": ["https://usage-media.invalid/audio.wav"]},
            "parameters": {"channel_id": [0]} if regional else {},
        }
        if modes.get("workspace_file") == "disconnect" and not regional:
            return JSONResponse(
                {"output": {"task_id": "lost-file"}},
                headers={"X-Fixture-Disconnect": "1"},
            )
        return {"output": {"task_id": "fixture-file" if regional else "workspace-file"}}

    @app.get("/api/v1/tasks/{task_id}")
    async def poll_file(request: Request, task_id: str):
        host, counter = {
            "fixture-file": ("dashscope.aliyuncs.com", "aliyun_poll"),
            "workspace-file": (
                "usage-fixture.cn-beijing.maas.aliyuncs.com",
                "workspace_poll",
            ),
        }[task_id]
        counts[counter] += 1
        assert request.headers["host"] == host
        assert request.headers["authorization"] == "Bearer synthetic-main"
        return {
            "output": {
                "task_id": task_id,
                "task_status": "SUCCEEDED",
                "results": [
                    {
                        "subtask_status": "SUCCEEDED",
                        "transcription_url": "https://usage-fixture.oss-cn-beijing.aliyuncs.com/result",
                    }
                ],
            },
            **({"usage": {"duration": 1}} if task_id == "fixture-file" else {}),
        }

    @app.get("/result")
    async def file_result(request: Request):
        counts["aliyun_result"] += 1
        assert request.headers["host"] == "usage-fixture.oss-cn-beijing.aliyuncs.com"
        assert "authorization" not in request.headers
        sentence = {"begin_time": 0, "end_time": 1000, "text": "Hello from a file."}
        if modes.get("workspace_file") == "malformed":
            sentence = {"begin_time": 800, "end_time": 100, "text": "Bad replacement."}
        return {
            "properties": {"original_duration_in_milliseconds": 1000},
            "transcripts": [{"sentences": [sentence]}],
        }

    @app.api_route("/{path:path}", methods=["GET", "POST"])
    async def http(request: Request, path: str):
        if path.endswith("chat/completions"):
            counts["text_ai"] += 1
            body = await request.json()
            if modes.get("text_ai") == "delay":
                await asyncio.sleep(0.8)
            if modes.get("text_ai") == "hold":
                await text_release.wait()
            if modes.get("text_ai") == "fail":
                return JSONResponse({"error": {"message": "synthetic failure"}}, 503)
            usage = {
                "prompt_tokens": 100,
                "prompt_cache_hit_tokens": 80,
                "prompt_cache_miss_tokens": 20,
                "completion_tokens": 10,
            }
            base = {"id": "fake-completion", "model": "fake-text", "created": 1}
            if body.get("stream"):

                async def events():
                    yield (
                        "data: "
                        + json.dumps(
                            {
                                **base,
                                "object": "chat.completion.chunk",
                                "choices": [
                                    {
                                        "index": 0,
                                        "delta": {
                                            "content": "A synthetic explanation."
                                        },
                                        "finish_reason": None,
                                    }
                                ],
                            }
                        )
                        + "\n\n"
                    )
                    yield (
                        "data: "
                        + json.dumps(
                            {
                                **base,
                                "object": "chat.completion.chunk",
                                "choices": [
                                    {"index": 0, "delta": {}, "finish_reason": "stop"}
                                ],
                            }
                        )
                        + "\n\n"
                    )
                    if modes.get("text_ai") != "lost_receipt":
                        yield (
                            "data: "
                            + json.dumps(
                                {
                                    **base,
                                    "object": "chat.completion.chunk",
                                    "choices": [],
                                    "usage": usage,
                                }
                            )
                            + "\n\n"
                        )
                    yield "data: [DONE]\n\n"

                return StreamingResponse(events(), media_type="text/event-stream")
            return {
                **base,
                "object": "chat.completion",
                "choices": [
                    {
                        "index": 0,
                        "message": {
                            "role": "assistant",
                            "content": "A synthetic explanation.",
                        },
                        "finish_reason": "stop",
                    }
                ],
                "usage": usage,
            }
        if path.endswith("audio.wav"):
            counts["source_audio"] += 1
            return Response(wav_bytes, media_type="audio/wav")
        if path.endswith("readyz"):
            return {
                "status": "ready",
                "protocol_version": 1,
                "engine_id": "fake-speech",
                "engine_version": "1",
                "model_id": "fake-speech",
                "model_revision": "1",
                "capabilities": {
                    "voice_modes": ["default", "preset"],
                    "controls": [],
                    "output_formats": ["mp3"],
                    "streams_audio": True,
                },
            }
        if path.endswith("v1/synthesize"):
            counts["paid_speech"] += 1
            if modes.get("paid_speech") == "fail":
                return JSONResponse({"error": "provider_unavailable"}, 503)
            return Response(b"synthetic-mp3", media_type="audio/mpeg")
        if path.endswith("api/transcribe/jobs") and request.method == "POST":
            counts["audio_transcription"] += 1
            assert request.headers["authorization"] == "Bearer synthetic-worker"
            async with request.form() as form:
                assert await form["file"].read() == wav_bytes
            key = f"asr-{counts['audio_transcription']}"
            jobs[key] = modes.get("audio_transcription", "completed")
            return {"job_id": key}
        if path.startswith("api/transcribe/jobs/"):
            counts["asr_polls"] += 1
            assert request.headers["authorization"] == "Bearer synthetic-worker"
            key = path.rsplit("/", 1)[-1]
            mode = jobs.get(key, "completed")
            if mode == "lost" and not modes.get("recover"):
                return JSONResponse({"error": "synthetic lost response"}, 503)
            if mode == "fail":
                return {"status": "failed", "error": "synthetic failure"}
            return {
                "status": "completed",
                "result": {
                    "segments": [
                        {
                            "start_time": 0,
                            "end_time": 1,
                            "text": "Hello from a fake worker.",
                        }
                    ],
                    "language": "en",
                    "duration": 9999,
                    "full_text": "Hello from a fake worker.",
                },
            }
        if path.endswith("api/v2/ocr/jobs") and request.method == "POST":
            counts["ocr"] += 1
            return {"data": {"jobId": f"ocr-{counts['ocr']}"}}
        if path.startswith("api/v2/ocr/jobs/"):
            return {
                "data": {
                    "state": "failed" if modes.get("ocr") == "fail" else "done",
                    "resultUrl": {"jsonUrl": f"http://127.0.0.1:{port}/ocr-result"},
                }
            }
        if path == "ocr-result":
            return Response(
                json.dumps(
                    {
                        "prunedResult": {
                            "parsing_res_list": [
                                {
                                    "block_label": "text",
                                    "block_content": "Hello from OCR.",
                                    "block_bbox": [1, 1, 60, 30],
                                }
                            ]
                        }
                    }
                )
                + "\n",
                media_type="application/jsonl",
            )
        counts["unexpected"] += 1
        return JSONResponse({"error": "unknown synthetic endpoint", "path": path}, 404)

    @app.websocket("/{path:path}")
    async def websocket(socket: WebSocket, path: str):
        await socket.accept()
        if "BidiGenerateContent" in path:
            feature = "realtime_conversation"
        elif path.endswith("speak"):
            feature = "interactive_speech"
        elif path == "caption":
            feature = "realtime_captions"
        else:
            assert path == "api-ws/v1/inference"
            feature, key = {
                "usage-fixture.cn-beijing.maas.aliyuncs.com": (
                    "main_stream",
                    "synthetic-main",
                ),
                "second-fixture.ap-southeast-1.maas.aliyuncs.com": (
                    "second_stream",
                    "synthetic-second",
                ),
            }[socket.headers["x-fixture-workspace"]]
            assert socket.headers["authorization"] == f"Bearer {key}"
        counts[feature] += 1
        if feature == "interactive_speech":
            await socket.send_json({"type": "Connected"})
        if modes.get(feature) == "fail":
            await socket.close(code=1011)
            return
        pcm_size = 0
        try:
            async for raw in (
                _messages(socket)
                if path == "api-ws/v1/inference"
                else socket.iter_text()
            ):
                if isinstance(raw, bytes):
                    counts[feature + "_bytes"] += len(raw)
                    pcm_size += len(raw)
                    continue
                payload = json.loads(raw)
                if feature == "realtime_conversation":
                    if "setup" in payload:
                        await socket.send_json({"setupComplete": {}})
                    elif "realtime_input" in payload:
                        value = payload["realtime_input"]
                        if value.get("audioStreamEnd"):
                            await socket.send_json(
                                {
                                    "usageMetadata": {
                                        "promptTokensDetails": [
                                            {"modality": "TEXT", "tokenCount": 10},
                                            {"modality": "AUDIO", "tokenCount": 20},
                                        ],
                                        "responseTokensDetails": [
                                            {"modality": "AUDIO", "tokenCount": 30}
                                        ],
                                        "thoughtsTokenCount": 0,
                                    },
                                    "serverContent": {
                                        "outputTranscription": {"text": "Hello."},
                                        "modelTurn": {
                                            "parts": [
                                                {
                                                    "inlineData": {
                                                        "mimeType": "audio/pcm;rate=24000",
                                                        "data": base64.b64encode(
                                                            b"\0\0" * 240
                                                        ).decode(),
                                                    }
                                                }
                                            ]
                                        },
                                        "turnComplete": True,
                                    },
                                }
                            )
                elif feature == "interactive_speech":
                    if payload.get("type") == "Flush":
                        await socket.send_bytes(b"\0\0" * 240)
                        await socket.send_json({"type": "Flushed"})
                        await socket.send_json({"type": "SpeechMetadata"})
                    elif payload.get("type") == "Close":
                        return
                elif feature == "realtime_captions":
                    if payload.get(
                        "type"
                    ) == "input_audio_buffer.commit" and payload.get("final"):
                        await socket.send_json(
                            {
                                "type": "transcription.done",
                                "text": "Hello from captions.",
                            }
                        )
                else:
                    header = payload.get("header", {})
                    task = header.get("task_id")
                    if header.get("action") == "run-task":
                        assert payload["payload"]["model"] == "fun-asr-realtime"
                        await socket.send_json(
                            {"header": {"event": "task-started", "task_id": task}}
                        )
                    elif header.get("action") == "finish-task":
                        assert pcm_size in {3200, 15 * 32000}
                        text = (
                            "Hello from the synthetic alignment test. "
                            "This sentence has reliable timing anchors."
                        )
                        await socket.send_json(
                            {
                                "header": {
                                    "event": "result-generated",
                                    "task_id": task,
                                },
                                "payload": {
                                    "output": {
                                        "sentence": {
                                            "text": text,
                                            "sentence_end": True,
                                            "words": [
                                                {
                                                    "text": word,
                                                    "begin_time": i * 250,
                                                    "end_time": (i + 1) * 250,
                                                }
                                                for i, word in enumerate(
                                                    text.replace(".", "").split()
                                                )
                                            ],
                                        }
                                    }
                                },
                            }
                        )
                        await socket.send_json(
                            {"header": {"event": "task-finished", "task_id": task}}
                        )
        except (WebSocketDisconnect, RuntimeError):
            pass

    return app


async def _messages(socket):
    while True:
        message = await socket.receive()
        if message["type"] == "websocket.disconnect":
            return
        yield message.get("bytes") or message.get("text")
