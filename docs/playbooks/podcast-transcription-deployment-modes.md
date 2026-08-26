---
name: Podcast Transcription Deployment Modes
description: Configure podcast transcription for all-local installs, production-to-local workers, split backend/worker deployments, and official cloud providers.
---

# Podcast Transcription Deployment Modes

> **When to use**: 配置或排查 Podcast mobile upload transcription、remote worker、内网穿透、本地一体化部署或官方云转写 provider 时。

## Mental Model

Podcast transcription has two roles:

- **Main backend**: owns users, podcast permissions, mobile upload, staged artifact URLs, queue state, and transcript persistence.
- **Transcription worker**: runs ASR (`faster-whisper`, SenseVoice, or a cloud provider adapter) and returns `TranscriptionResult`.

The mobile app never talks to a worker directly and never holds transcription provider keys. It only calls the main backend:

```text
POST /api/podcast/episode/{episode_id}/mobile-transcription-job
```

The main backend then either runs ASR locally or delegates to a worker/provider.

## Key Environment Variables

| Variable                                | Meaning                                                                                                                                                  |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TRANSCRIPTION_LOCAL_ENGINE`            | Local ASR engine for the process that actually transcribes. Use `faster_whisper` or `sensevoice`.                                                        |
| `TRANSCRIPTION_FFMPEG_PATH`             | Optional explicit system FFmpeg executable used by faster-whisper workers to recover malformed compressed audio; otherwise resolve `ffmpeg` from `PATH`. |
| `TRANSCRIPTION_REMOTE_URL`              | When set on the main backend, delegate ASR to a self-hosted worker base URL, usually ending in `/api/transcribe`.                                        |
| `TRANSCRIPTION_REMOTE_API_KEY`          | Secret used by the main backend when calling the self-hosted worker. Must match one of the worker's `TRANSCRIPTION_SERVICE_API_KEYS`.                    |
| `TRANSCRIPTION_REMOTE_PROVIDER`         | When set, use a built-in provider adapter such as `aliyun_official` instead of a self-hosted worker URL.                                                 |
| `TRANSCRIPTION_REMOTE_MODEL`            | Optional provider-specific model name.                                                                                                                   |
| `TRANSCRIPTION_SERVICE_API_KEYS`        | Accepted API keys for a process acting as a worker at `/api/transcribe`.                                                                                 |
| `TRANSCRIPTION_STAGING_PUBLIC_BASE_URL` | Base URL that the ASR executor can use to fetch staged mobile-upload audio from the main backend.                                                        |
| `TRANSCRIPTION_MOBILE_UPLOAD_MAX_BYTES` | Max mobile upload size. Current intended default is `536870912` (512 MiB).                                                                               |

Critical rule: `TRANSCRIPTION_STAGING_PUBLIC_BASE_URL` must be reachable by whoever executes ASR, not necessarily by the mobile app.

Default rule: when no remote transcription worker/provider is configured, mobile upload transcription defaults to `http://127.0.0.1:8000` for local single-backend ASR. When `TRANSCRIPTION_REMOTE_URL` or a non-local provider such as `aliyun_official` is configured, `TRANSCRIPTION_STAGING_PUBLIC_BASE_URL` must be set explicitly.

## Mode A: All-Local Single Backend

Use this when a real user runs LumoraLingo on their own computer, exposes it to their phone through a tunnel, and the same backend process also runs ASR.

```text
Mobile App -> user's tunnel URL -> user's local backend -> local ASR
```

Main backend `.env`:

```env
TRANSCRIPTION_LOCAL_ENGINE=faster_whisper
FASTER_WHISPER_MODEL=distil-large-v3
FASTER_WHISPER_DEVICE=auto
FASTER_WHISPER_COMPUTE_TYPE=float16
# Optional when ffmpeg is not on PATH.
TRANSCRIPTION_FFMPEG_PATH=

TRANSCRIPTION_REMOTE_URL=
TRANSCRIPTION_REMOTE_PROVIDER=
TRANSCRIPTION_REMOTE_API_KEY=

# Optional in this mode; this is the built-in default when unset.
TRANSCRIPTION_STAGING_PUBLIC_BASE_URL=http://127.0.0.1:8000
TRANSCRIPTION_MOBILE_UPLOAD_MAX_BYTES=536870912
```

Mobile app API base URL:

```text
https://<user-tunnel-domain>
```

Why `http://127.0.0.1:8000` for staging: the background job runs inside the same backend process and can fetch its own artifact endpoint locally. This avoids hairpinning through the tunnel and avoids tunnel TLS/proxy quirks.

If the backend runs in Docker and cannot reach itself on `127.0.0.1:8000`, use the in-container reachable address for the app service, for example `http://app:8000` or the container's published LAN address.

Do not set `TRANSCRIPTION_REMOTE_URL` to the same backend tunnel in this mode. That works only by making the backend call itself as a remote worker, which adds avoidable network hops and makes failures harder to diagnose.

## Mode B: Production Main Backend Calls Local Worker

Use this for testing production orchestration while ASR runs on a developer machine exposed through a tunnel.

```text
Mobile/Web -> production backend
production backend -> local worker tunnel -> local ASR
local worker -> staged artifact URL on production backend
```

Production main backend `.env`:

```env
TRANSCRIPTION_REMOTE_URL=https://<local-worker-tunnel-domain>/api/transcribe
TRANSCRIPTION_REMOTE_API_KEY=<worker-api-key>
TRANSCRIPTION_REMOTE_PROVIDER=

TRANSCRIPTION_STAGING_PUBLIC_BASE_URL=https://<production-artifact-domain>
TRANSCRIPTION_MOBILE_UPLOAD_MAX_BYTES=536870912
```

Local worker `.env`:

```env
TRANSCRIPTION_SERVICE_API_KEYS=<worker-api-key>

TRANSCRIPTION_LOCAL_ENGINE=faster_whisper
FASTER_WHISPER_MODEL=distil-large-v3
FASTER_WHISPER_DEVICE=auto
FASTER_WHISPER_COMPUTE_TYPE=float16
# Optional when ffmpeg is not on PATH.
TRANSCRIPTION_FFMPEG_PATH=
```

If the production public domain is temporarily pointed at the local tunnel, do not use that same domain for `TRANSCRIPTION_STAGING_PUBLIC_BASE_URL`. The local worker would fetch itself instead of production. Use another production-reachable domain or IP for the staged artifact URL.

Concrete example from the production-to-local-worker test:

```env
TRANSCRIPTION_REMOTE_URL=https://worker.example.com/api/transcribe
TRANSCRIPTION_STAGING_PUBLIC_BASE_URL=http://203.0.113.10
```

The documentation-only IP illustrates a case where the local worker could fetch `http://203.0.113.10/api/podcast/transcription-artifacts/...`, while `https://staging.example.com/...` failed during TLS handshake from the worker machine.

## Mode C: Main Backend and Worker Are Separate Self-Hosted Services

Use this when the main backend runs on one machine and ASR runs on another LAN/GPU/server machine.

```text
Mobile/Web -> main backend
main backend -> worker URL
worker -> main backend staged artifact URL
```

Main backend `.env`:

```env
TRANSCRIPTION_REMOTE_URL=https://<worker-domain-or-lan-ip>/api/transcribe
TRANSCRIPTION_REMOTE_API_KEY=<shared-worker-api-key>
TRANSCRIPTION_REMOTE_PROVIDER=

TRANSCRIPTION_STAGING_PUBLIC_BASE_URL=https://<main-backend-domain-or-lan-ip>
TRANSCRIPTION_MOBILE_UPLOAD_MAX_BYTES=536870912
```

Worker `.env`:

```env
TRANSCRIPTION_SERVICE_API_KEYS=<shared-worker-api-key>

TRANSCRIPTION_LOCAL_ENGINE=faster_whisper
FASTER_WHISPER_MODEL=distil-large-v3
FASTER_WHISPER_DEVICE=auto
FASTER_WHISPER_COMPUTE_TYPE=float16
# Optional when ffmpeg is not on PATH.
TRANSCRIPTION_FFMPEG_PATH=
```

Choose URLs by reachability:

- Same LAN: prefer LAN IPs to avoid tunnel limits, for example `http://192.168.1.50:8000`.
- Different networks: expose both services with tunnels or public reverse proxies.
- Worker inside Docker: use hostnames reachable from the worker container, not only from the host OS.

## Mode D: Official Cloud Provider

Use this when the main backend delegates directly to a supported provider adapter such as Aliyun/DashScope.

```text
Mobile/Web -> main backend -> official provider
official provider -> staged artifact URL on main backend
```

Main backend `.env`:

```env
TRANSCRIPTION_REMOTE_URL=
TRANSCRIPTION_REMOTE_PROVIDER=aliyun_official
TRANSCRIPTION_REMOTE_API_KEY=<provider-api-key>
TRANSCRIPTION_REMOTE_MODEL=<optional-provider-model>

TRANSCRIPTION_STAGING_PUBLIC_BASE_URL=https://<main-backend-public-domain>
TRANSCRIPTION_MOBILE_UPLOAD_MAX_BYTES=536870912
```

The provider must be able to fetch staged artifact URLs. Use a public HTTPS domain unless the provider explicitly supports HTTP or private networking.

If provider submission fails with `InvalidApiKey`, fix the provider credential first. The main backend may still successfully accept the mobile upload and set the episode to `processing`, but the provider job will fail.

## Configuration Decision Table

| Situation                                            | `TRANSCRIPTION_REMOTE_URL`          | `TRANSCRIPTION_REMOTE_PROVIDER`            | `TRANSCRIPTION_STAGING_PUBLIC_BASE_URL`                              |
| ---------------------------------------------------- | ----------------------------------- | ------------------------------------------ | -------------------------------------------------------------------- |
| User all-local, one backend does everything          | empty                               | empty                                      | URL reachable from the same backend, usually `http://127.0.0.1:8000` |
| Production main backend calls developer local worker | worker tunnel `/api/transcribe`     | empty                                      | production URL/IP reachable from worker                              |
| Main backend and GPU worker are separate machines    | worker LAN/public `/api/transcribe` | empty                                      | main backend LAN/public URL reachable from worker                    |
| Official provider                                    | empty                               | provider id, for example `aliyun_official` | public URL reachable by provider                                     |

## Verification Commands

Check the local ASR environment on the machine that runs transcription:

```bash
uv run python -c "from app.services.transcription import get_default_engine; e=get_default_engine(); print(e.name, e.is_available())"
```

Expected result for `faster_whisper`:

```text
faster-whisper-...
True
```

Install the engine-specific runtime if needed:

```bash
# faster-whisper
uv sync --extra local-asr-faster-whisper

# SenseVoice/FunASR
uv sync --extra local-asr-sensevoice
```

Probe worker authentication from the main backend host/container:

```bash
curl -X POST \
  -H "Authorization: Bearer $TRANSCRIPTION_REMOTE_API_KEY" \
  -H "x-api-key: $TRANSCRIPTION_REMOTE_API_KEY" \
  "$TRANSCRIPTION_REMOTE_URL/jobs"
```

Expected response when auth is accepted but no audio is sent:

```json
{
  "detail": "Missing input. Provide file (multipart), audio_url, or local_file_path"
}
```

Probe staged artifact reachability from the worker host/container:

```bash
curl -I "$TRANSCRIPTION_STAGING_PUBLIC_BASE_URL/api/podcast/transcription-artifacts/<token>"
```

Expected behavior for a valid token is `200`. Expected behavior after cleanup or with a fake token is `404 Artifact not found`.

## Troubleshooting

### Windows/Python 3.13 fails building `editdistance`

- The combined `local-asr` extra installs FunASR even when the worker is configured for faster-whisper.
- `editdistance==0.8.1` publishes Windows wheels through CPython 3.12, not CPython 3.13, so uv falls back to a native source build that can fail with MSVC syntax errors.
- For a faster-whisper worker, install only `uv sync --extra local-asr-faster-whisper`.
- For SenseVoice/FunASR, use `uv sync --extra local-asr-sensevoice` on a Python version supported by the upstream `editdistance` wheel, or use a remote faster-whisper worker.

### Worker returns `Invalid API Key`

- Confirm `TRANSCRIPTION_REMOTE_API_KEY` on the main backend exactly matches one entry in worker `TRANSCRIPTION_SERVICE_API_KEYS`.
- Prefer simple comma-separated keys, for example `TRANSCRIPTION_SERVICE_API_KEYS=sk-worker-1`.
- Do not paste JSON array syntax unless the runtime path is known to parse it the same way.

### Worker job fails with `transcription_runtime_unavailable`

- The worker accepted the request, but its configured local ASR engine is not available in that worker process.
- Desktop clients show this as a missing local transcription runtime instead of a generic audio failure.
- Run the local ASR verification command on the worker host/container.
- Install the engine-specific worker extra (`local-asr-faster-whisper` or `local-asr-sensevoice`), or configure a reachable remote transcription worker.
- Restart the worker after installing `faster-whisper`, `funasr`, GPU libraries, or model dependencies.

### Desktop/worker requires FFmpeg audio repair

Structured error codes are `ffmpeg_required_for_playback_repair` and `ffmpeg_required_for_audio_recovery`.

- `ffmpeg_required_for_playback_repair` means the Desktop loopback runtime had no system FFmpeg, and its full PyAV preflight found decoder errors or more than 0.5 seconds between the declared and decoded durations. It fails before local or remote ASR runs so a misaligned transcript is not saved.
- `ffmpeg_required_for_audio_recovery` is the faster-whisper safeguard for malformed compressed audio that PyAV cannot completely decode outside the persistent Desktop repair path.
- Install FFmpeg on the machine that owns the local audio and executes the Desktop loopback transcription job. That runtime repairs the playback asset before delegating to a configured remote ASR worker, so installing FFmpeg only on the remote worker is insufficient for persistent Desktop playback repair.
- Windows: `winget install --id Gyan.FFmpeg -e`; Ubuntu/Debian: `sudo apt install ffmpeg`; macOS: `brew install ffmpeg`.
- Restart the worker/Desktop so its environment sees the updated `PATH`, or set `TRANSCRIPTION_FFMPEG_PATH` explicitly, then retry transcription.
- Healthy compressed audio remains supported without a system FFmpeg. The PyAV preflight streams decoded frames without retaining the full media in memory.
- A successful Desktop repair returns `playback_audio_repair`, switches the scoped local playback record to `<source-stem>.lumora-repaired.mp3`, retains the original for rollback, migrates saved progress by the duration ratio, and clears any stale manual subtitle offset.

### Worker fails with TLS or certificate errors while fetching artifacts

- The main backend successfully queued the worker job, but the worker cannot fetch `TRANSCRIPTION_STAGING_PUBLIC_BASE_URL`.
- Test the exact staging base from the worker machine with `curl` or `httpx`.
- For private testing, an HTTP IP or LAN URL may be more reliable than a tunnel/HTTPS domain.
- For official providers, prefer a valid public HTTPS domain.

### Mobile upload returns `413 Request Entity Too Large`

- Raise nginx or reverse-proxy body limits before the request reaches FastAPI.
- The deployed nginx config should allow mobile transcription uploads with `client_max_body_size 600M` and a long `client_body_timeout`.

### Episode becomes `failed` but old transcript still exists

- `transcript_status` can be set to `failed` while previous `transcript_segments` remain in the row.
- Check logs around `app.services.content.podcast_transcription_service` and `app.services.transcription.remote` to identify the actual failure point.

## Security Notes

- Mobile clients never receive `TRANSCRIPTION_REMOTE_API_KEY` or provider API keys.
- Staged artifact URLs are bearer-style temporary URLs. They are intentionally unauthenticated so remote workers/providers can fetch them.
- Artifact tokens must not be logged in full. `RemoteTranscriptionEngine` redacts `/transcription-artifacts/{token}` in its logs.
- Do not expose a worker with the default `change-me-to-a-secure-random-key` in any shared network.
