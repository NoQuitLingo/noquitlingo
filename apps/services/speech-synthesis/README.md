# Speech Synthesis Workers

This directory contains independently deployable implementations of the
LumoraLingo speech-synthesis worker protocol. Worker runtimes must not import
application routers or business services, and model/CUDA dependencies must not
enter the root backend environment.

## Fake worker

The fake worker is the dependency-light protocol reference used by automated
tests and local backend development. It produces a deterministic WAV tone; it
is not a product voice.

Run it from the repository root:

```powershell
$env:SPEECH_SYNTHESIS_WORKER_API_KEY = "dev-worker-key"
uv run uvicorn fake_worker.app:app `
  --app-dir apps/services/speech-synthesis `
  --host 127.0.0.1 `
  --port 8020
```

Point the main backend at it:

```env
SPEECH_SYNTHESIS_PROVIDER=worker
SPEECH_SYNTHESIS_WORKER_URL=http://127.0.0.1:8020
SPEECH_SYNTHESIS_WORKER_API_KEY=dev-worker-key
SPEECH_SYNTHESIS_EXPECTED_ENGINE_ID=fake
```

Then call `POST /api/speech-synthesis` on the authenticated main backend.

The fake worker supports:

- `GET /readyz` with protocol, engine, model, and capability metadata;
- `POST /v1/synthesize` using the multipart `request` and optional
  `reference_audio` parts;
- optional Bearer authentication;
- bounded execution capacity with `429` and `Retry-After`;
- stable pre-stream JSON errors;
- chunked WAV output.

CosyVoice 3, IndexTTS-2.5, and Qwen3-TTS workers will live in separate sibling
runtime directories and must call the shared
`tests/helpers/speech_synthesis_worker_conformance.py` harness from their test
fixture, in addition to the common auth, capacity, timeout, cancellation, and
version-mismatch cases.
