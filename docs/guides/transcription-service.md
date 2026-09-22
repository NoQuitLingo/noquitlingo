# Transcription Service Guide

LumoraLingo can run transcription locally or send work to a dedicated GPU worker. The client uses the remote-worker APIs when the main runtime should avoid local ASR resource use.

## Server Setup

Install the extra for the engine that will run on the worker:

```powershell
# faster-whisper (recommended on Windows/Python 3.13)
uv sync --extra local-asr-faster-whisper

# SenseVoice/FunASR
uv sync --extra local-asr-sensevoice

# Qwen3 ASR or Cohere Transcribe plus Qwen3 Forced Aligner
uv sync --extra local-asr-aligned
```

The legacy `local-asr` extra installs faster-whisper and SenseVoice. Use it only
when both are needed; FunASR currently pulls `editdistance==0.8.1`, which has no
Windows CPython 3.13 wheel and may fail during a native source build.
`local-asr-aligned` intentionally conflicts with `local-asr-sensevoice` and the
legacy `local-asr` extra because they require incompatible Transformers lines.
Use a separate worker environment for aligned ASR.

Configure one or more worker API keys and an optional local engine:

```env
TRANSCRIPTION_SERVICE_API_KEYS=worker-client-key-1,worker-client-key-2
TRANSCRIPTION_LOCAL_ENGINE=faster_whisper
FASTER_WHISPER_MODEL=large-v3
FASTER_WHISPER_DEVICE=auto
FASTER_WHISPER_COMPUTE_TYPE=default
FASTER_WHISPER_BEAM_SIZE=5
FASTER_WHISPER_VAD_FILTER=true
```

Start the worker with the normal development or deployment command. GPU-backed faster-whisper requires CUDA libraries compatible with the installed `ctranslate2` build.

## Aligned CUDA Engines

The aligned runtime supports two explicit worker values:

```env
# Balanced default
TRANSCRIPTION_LOCAL_ENGINE=qwen3_asr

# Accuracy-first, gated Hugging Face repository
# TRANSCRIPTION_LOCAL_ENGINE=cohere_transcribe
# HF_TOKEN=<worker-only read token after accepting the model terms>

TRANSCRIPTION_MAX_CONCURRENT_JOBS=1
TRANSCRIPTION_MAX_QUEUED_JOBS=2
TRANSCRIPTION_FFMPEG_PATH=
# Optional standard Hugging Face cache location override.
HF_HOME=
```

The aligned extra resolves the pinned CUDA 13.0 PyTorch wheel on Windows instead
of PyPI's CPU-only Windows wheel. Linux uses the locked PyTorch CUDA dependency
set. After syncing, verify that `torch.cuda.is_available()` is true. The module
deliberately has no device, dtype, batch, chunk, quantization, or model-revision
settings:

- CUDA is required; it never falls back to CPU.
- BF16 is selected only when the GPU reports native support; emulated BF16 is ignored and otherwise FP16 is selected.
- FFmpeg decodes the input once into non-overlapping mono 16 kHz chunks of at
  most 240 seconds.
- Recognition runs at batch 1. The recognizer is unloaded before the pinned
  Qwen3 Forced Aligner is loaded at batch 1.
- One application process and `TRANSCRIPTION_MAX_CONCURRENT_JOBS=1` are required
  per GPU. Multiple Uvicorn workers can each allocate a model and exhaust VRAM.

The pinned repositories are `Qwen/Qwen3-ASR-1.7B-hf`,
`CohereLabs/cohere-transcribe-03-2026`, and
`Qwen/Qwen3-ForcedAligner-0.6B-hf`. Do not substitute a benchmark mirror for the
official gated Cohere repository. Standard Hugging Face cache controls such as
`HF_HOME` are supported; no product-specific model cache is created.

Qwen and Cohere code paths are implemented, but a target GPU is not considered
supported until a short request, one full 240-second chunk, and the intended
Podcast corpus pass with the pinned official snapshots. In particular, do not
claim RTX 2080 Ti 22 GB support for Cohere until its FP16 gate passes.

Cohere is configured for English because it has no automatic language detection
and performs best with one preselected language. Its model card also warns that
silence can hallucinate speech; the first release does not add a separate VAD
or silently switch models. Validate that behavior against the intended Podcast
corpus before rollout.

Check the worker without downloading or loading model weights:

```bash
uv run python -c "from app.services.transcription import get_default_engine; e=get_default_engine(); print(e.name, e.is_available())"
```

`True` confirms imports, CUDA, FFmpeg, and (for Cohere) `HF_TOKEN`; model access,
cache integrity, and VRAM are confirmed only by an authenticated short
transcription smoke test.

## Client Setup

Clients do not need the `local-asr` extra. Configure the remote transcription endpoint and one of the worker API keys in the application Settings under **Transcription Service**.

Use the full API endpoint, for example `https://transcription.example.com/api/transcribe`. For job-based transcription behind proxy timeout limits, use the asynchronous endpoints below.

## API Authentication

All worker requests require an `x-api-key` header whose value is included in `TRANSCRIPTION_SERVICE_API_KEYS`.

## Legacy Synchronous API

`POST /api/transcribe` accepts multipart form data with either a `file` upload or an `audio_url` field for worker-side download. It returns a `TranscriptionResult`:

```json
{
  "full_text": "Hello world.",
  "duration": 1.5,
  "language": "en",
  "segments": [
    {
      "start_time": 0.0,
      "end_time": 1.5,
      "text": "Hello world."
    }
  ]
}
```

## Asynchronous Job API

`POST /api/transcribe/jobs` accepts the same multipart body and returns:

```json
{
  "job_id": "c2f9d3f9f7a84134b56a6d2bd2c41f40",
  "status": "pending"
}
```

Poll `GET /api/transcribe/jobs/{job_id}` with the same API key. A completed response returns `status: "completed"` plus the `TranscriptionResult` in `result`; a failed response returns `status: "failed"` plus an `error` message and, when the failure is classifiable, an `error_code`. `transcription_runtime_unavailable` means the worker's configured local ASR engine is not installed or cannot start. For aligned ASR this also covers missing CUDA/FFmpeg, Cohere authorization, model-load failure, and OOM. Install the matching engine-specific extra or configure a reachable worker, then restart the runtime. `transcription_failed` means recognition, alignment, or final result validation failed; no partial transcript is published.

## Related Playbooks

- [Podcast transcription deployment modes](../playbooks/podcast-transcription-deployment-modes.md)
- [Podcast system runtime](../playbooks/podcast-system-runtime.md)
