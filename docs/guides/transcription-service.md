# Transcription Service Guide

LumoraLingo can run transcription locally or send work to a dedicated GPU worker. The client uses the remote-worker APIs when the main runtime should avoid local ASR resource use.

## Server Setup

Install the extra for the engine that will run on the worker:

```powershell
# faster-whisper (recommended on Windows/Python 3.13)
uv sync --extra local-asr-faster-whisper

# SenseVoice/FunASR
uv sync --extra local-asr-sensevoice
```

The legacy `local-asr` extra installs both engines. Use it only when both are
needed; FunASR currently pulls `editdistance==0.8.1`, which has no Windows
CPython 3.13 wheel and may fail during a native source build.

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

Poll `GET /api/transcribe/jobs/{job_id}` with the same API key. A completed response returns `status: "completed"` plus the `TranscriptionResult` in `result`; a failed response returns `status: "failed"` plus an `error` message and, when the failure is classifiable, an `error_code`. `transcription_runtime_unavailable` means the worker's configured local ASR engine is not installed or cannot start; install the matching engine-specific extra on that worker or configure a reachable remote worker, then restart the runtime.

## Related Playbooks

- [Podcast transcription deployment modes](../playbooks/podcast-transcription-deployment-modes.md)
- [Podcast system runtime](../playbooks/podcast-system-runtime.md)
