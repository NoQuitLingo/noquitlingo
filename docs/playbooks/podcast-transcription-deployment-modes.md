---
name: Podcast Transcription Deployment Modes
description: Configure podcast transcription for all-local installs, production-to-local workers, split backend/worker deployments, and official cloud providers.
---

# Podcast Transcription Deployment Modes

> **When to use**: Configure or troubleshoot Podcast mobile upload transcription, remote workers, private-network tunneling, all-local deployments, or official cloud transcription providers.

## Mental Model

Server-managed podcast transcription has two roles:

- **Main backend**: owns users, podcast permissions, mobile upload, staged artifact URLs, queue state, and transcript persistence.
- **Executor**: runs ASR on the main backend, a separate authenticated worker, or Alibaba Cloud. The backend normalizes the result to `TranscriptionResult`.

On the main backend, assign `podcast_transcription` to **one**
[speech recognition profile](environment-configuration.md#speech-recognition-profiles).
The examples below use the arbitrary profile name `FILES`. If another profile
already owns the feature, edit that profile or remove the feature from it
before adding `FILES`. A key, installed engine or staging URL alone does not
enable server jobs. Existing transcripts remain readable without a route.

The chosen route stays with the job through queueing and execution. Neither
a submission failure nor a restart selects another provider. Worker requests,
Desktop-local jobs and Audiobook transcription do not inherit the Podcast
profile's key. Inbound worker requests cannot delegate. The Desktop local
runtime may send a downloaded file to an explicit loopback `/api/transcribe`
endpoint without a key, but never to another host. Configure an authenticated
server worker profile for remote jobs. The backend connects to that worker
directly, without ambient HTTP proxies.

Hosted metering verifies decoded duration with PyAV for owned uploads and
byte-verified worker inputs. Hosted Fun-ASR publisher URLs use the separate
contract below. The main backend does not need a local inference extra for
either path.

Mobile never contacts a worker directly or holds provider keys. The authenticated
[shared response](api-client.md#backend-capabilities) advertises `features.podcast_transcription` with independent
`mobile_input` and `desktop_executor`; it does not approve provider spending.

- `PODCAST_MOBILE_TRANSCRIPTION_INPUT=publisher_url` (default) sends a JSON job
  request, not audio. It requires an Aliyun `fun-asr` file route; Mobile
  never falls back to uploading.
- `mobile_upload` explicitly allows the downloaded file to be sent via
  `POST /api/podcast/episode/{episode_id}/mobile-transcription-job`.
- `disabled` leaves existing transcripts readable but does not offer new
  Mobile jobs.
- Connected-only Windows can start a publisher job when `state=available` and
  either `mobile_input=publisher_url` or `desktop_executor=server`. The Mobile
  route works even with the default `desktop_local` setting. Both offers use
  the same episode ID request. The Windows package never uploads audio for
  transcription.
- Connected Desktop builds with a local backend use
  `PODCAST_CONNECTED_DESKTOP_TRANSCRIPTION_EXECUTOR`: `desktop_local` (default)
  runs locally; `server` uses the publisher URL route. Neither setting affects
  Desktop Local-Only.

`USAGE_ENFORCEMENT` controls how the chosen job is admitted and metered, not
which input Mobile sends or whether Desktop uses its own ASR.

## On-device podcast transcription

The [desktop app](../../apps/desktop/README.md#private-podcast-transcription) offers signed-in accounts a separate **On this device** choice for podcasts. This is not the Python `desktop_local` executor or a server profile. Cloud stays the default, and device, model and hardware choices are not synced. The device path requires an admitted account, respects explicit policy locks and does not need an available server executor.
[Desktop dev](../../apps/desktop/README.md#on-device-podcast-transcription-in-desktop-dev)
can use the same provider with a staged engine and an HTTP(S) loopback renderer.
Windows x64 supports all five models. macOS and glibc Linux (arm64/x64) support
Cohere Nano and Full in both dev and packaged builds. Apple silicon can use
Metal; Linux supports discrete Vulkan GPUs. CPU works without a GPU.
Local-Only retains its existing executor.

- Settings offers only models supported by the staged runtime. The forced aligner is a dependency, not a separate choice. Existing Nano and Full preferences retain their meanings. Only an explicit download fetches files. [The catalog](../../apps/desktop/src/main/podcastTranscription/models.ts) pins every required file by URL, revision, byte length and SHA-256. See [model notices](../../apps/desktop/src/main/podcastTranscription/MODEL-NOTICES.txt).
- **Download** checks each required file in Desktop’s `userData/podcast-models` first. It then looks for the same bytes in the local Hugging Face Hub cache (`HF_HUB_CACHE`, legacy `HUGGINGFACE_HUB_CACHE`, or `hub` under `HF_HOME`, which defaults to `$XDG_CACHE_HOME/huggingface` or `~/.cache/huggingface`). Only the catalog repository’s blobs and same-name snapshot files are candidates. Desktop verifies the size and SHA-256 of each staged copy before publishing it. Removal never modifies the Hub cache. Only missing or invalid files require a network transfer; transcription itself works offline with a complete model and downloaded episode.
- Cohere Transcribe 2.0 Nano and Full supply native **word** times. Faster Whisper large-v3 uses Systran's CTranslate2 checkpoint on CPU (beam 5, 128 mel bins). Silero v6.2 filters speech, not words. The native adapter projects cross-attention DTW jumps back through the retained audio regions.
- Fun-ASR-Nano-2512 uses the full decoder's text and the same Nano model's exported CTC encoder/head, with its original BPE tokenizer. The 60 ms emissions are not estimates of full word duration. Only Qwen3-ASR 1.7B downloads the Qwen3-ForcedAligner-0.6B-hf BF16 checkpoint. Both timing paths use CPU. Qwen chooses the highest-scoring ordered path through the model’s 80 ms classes. An endpoint needs at least 0.1% probability; a missing valid path fails rather than interpolating.
- Only use an engine when its entire file set verifies. Download, cancellation and removal apply to the model and its dependencies. Keep any file another installed model still needs. Changing models never replaces a saved transcript until the user requests retranscription.
- A disposable Electron utility process decodes the indexed local file with the bundled Rust library (16 kHz mono; at most two hours of decoded audio) and runs the selected native adapters. Unsupported codecs and invalid timing fail without switching models or contacting a transcription service. Auto may retry once on CPU after an accelerator failure. On Linux, select the first unambiguous discrete GPU or CPU rather than letting the engine choose an integrated Vulkan device: an i915 reset can return corrupt text without reporting a failure. Other platforms use the engine's Auto selection. A missing or failed pinned GPU needs an explicit new choice.
- No device audio or transcript is submitted to the server. Normal account, library and playback-position traffic is separate. Private playback disables shared study evidence, Clip uploads and contextual lookups. Live CC and Mobile are unchanged.
- Electron saves a complete, versioned result in Local Data (`generated-results`) for the backend, account, episode and audio SHA-256. A matching result takes precedence over shared transcripts regardless of provider choice. Different audio, including changed ads, cannot reuse its timestamps. Cancelling an attempt or removing a model does not erase a saved result. Downloads reuses the Intensive Listening control on the row and swipe rail. Click its spinner to cancel a device job. Right-click the completed book or press and hold it for transcript actions. Removal needs confirmation and leaves the audio intact. A saved private result can still be removed after switching back to Cloud.

## Key Environment Variables

| Variable                                           | Meaning                                                                                                                                                          |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TRANSCRIPTION_LOCAL_ENGINE`                       | Local ASR engine for the process that actually transcribes. Use `faster_whisper`, `sensevoice`, `qwen3_asr`, `cohere_transcribe`, or `cohere_transcribe_2_nano`. |
| `TRANSCRIPTION_COHERE_BATCH_SIZE`                  | `cohere_transcribe` processor-row micro-batch size, `1..8`; default `1`. It does not change file/job concurrency or the engine chunk size.                       |
| `TRANSCRIPTION_ALIGNED_KEEP_MODELS_LOADED`         | Opt-in GPU model reuse for aligned ASR; default `false`. Keeps the selected engine's models loaded between jobs.                                                 |
| `TRANSCRIPTION_ALIGNED_MODEL_IDLE_TIMEOUT_SECONDS` | Positive idle timeout for retained models; default `600` (10 minutes). Applies only when keep-loaded mode is enabled.                                            |
| `TRANSCRIPTION_FFMPEG_PATH`                        | Optional explicit FFmpeg executable. Aligned ASR requires it for bounded canonical chunks; faster-whisper uses it to recover malformed compressed audio.         |
| `HF_TOKEN`                                         | Worker-only Hugging Face token required by `cohere_transcribe` after accepting the official gated repository terms.                                              |
| `HF_HOME`                                          | Optional standard Hugging Face cache root.                                                                                                                       |
| `ASR_FILES_PROVIDER`                               | `local` for the installed engine, `worker` for authenticated delegation, or `aliyun` for file ASR.                                                               |
| `ASR_FILES_FEATURES`                               | Set to `podcast_transcription` to select this profile for full episodes.                                                                                         |
| `ASR_FILES_ENDPOINT`                               | Worker base URL ending in `/api/transcribe`. Use HTTPS; HTTP is restricted to private or loopback destinations.                                                  |
| `ASR_FILES_API_KEY`                                | Matching workspace key for `aliyun`, or an accepted worker key for `worker`. Not used for `local`.                                                               |
| `ASR_FILES_WORKSPACE_HOST`                         | Alibaba Cloud Model Studio workspace hostname, without a scheme, port or path.                                                                                   |
| `ASR_FILES_FILE_HOST`                              | Optional same-region recording host override for Alibaba submission and polling only.                                                                            |
| `ASR_FILES_FILE_MODEL`                             | Alibaba recording model. Currently `fun-asr` (default).                                                                                                          |
| `TRANSCRIPTION_SERVICE_API_KEYS`                   | Accepted API keys for a process acting as a worker at `/api/transcribe`.                                                                                         |
| `TRANSCRIPTION_STAGING_PUBLIC_BASE_URL`            | Base URL that a remote ASR executor can use to fetch staged mobile-upload audio from the main backend; local ASR uses the staged file path.                      |
| `TRANSCRIPTION_MOBILE_UPLOAD_MAX_BYTES`            | Max mobile upload size. Current intended default is `536870912` (512 MiB).                                                                                       |

For `mobile_upload` with a remote worker/provider,
`TRANSCRIPTION_STAGING_PUBLIC_BASE_URL` must be set explicitly and be reachable
by that executor, not necessarily by Mobile. Use public HTTPS for Alibaba Cloud;
do not use a loopback base for a non-loopback worker. A local executor consumes
the owned staged file directly. Capability discovery checks the configured
address without testing DNS or network reachability.

## Aligned GPU Worker Profile

Prefer Mode C for `qwen3_asr` and `cohere_transcribe` so CUDA/Transformers stay
outside the ordinary main backend and Desktop sidecar. The existing authenticated
`/api/transcribe` protocol is sufficient; do not create a model-specific worker
API.

```env
TRANSCRIPTION_SERVICE_API_KEYS='<shared-worker-api-key>'
TRANSCRIPTION_LOCAL_ENGINE=qwen3_asr
# Use cohere_transcribe only after accepting its official model terms:
# HF_TOKEN=<worker-only-token>
# TRANSCRIPTION_COHERE_BATCH_SIZE=8
TRANSCRIPTION_FFMPEG_PATH=
HF_HOME=
TRANSCRIPTION_MAX_CONCURRENT_JOBS=1
TRANSCRIPTION_MAX_QUEUED_JOBS=2
```

Worker invariants:

- Run one application process per GPU. Do not start multiple Uvicorn workers.
- CUDA and FFmpeg are mandatory. There is no CPU or alternate-model fallback.
- The engine selects BF16 only with native hardware support and FP16 otherwise. Operators do not
  configure dtype, device, chunk length, quantization, or model revision. Cohere alone exposes a
  bounded `1..8` processor-row micro-batch; Qwen and file/job batching remain fixed.
- Input is streamed into non-overlapping, mono 16 kHz chunks no longer than 240
  seconds. By default, recognition completes and unloads before the Qwen aligner
  loads. Opt-in keep-loaded mode retains both models on the GPU instead.
- The uv lock defines `local-asr-aligned` and the SenseVoice extras as
  mutually exclusive. Install them in separate worker environments.
- Pre-download the pinned official snapshots through normal Hugging Face tools,
  then run a short authenticated request. `is_available()` does not load weights
  and therefore cannot prove model access, cache integrity, or free VRAM.

Cohere is the preferred production option when its official gated terms and
worker-only token are acceptable: on the frozen 13.01-hour corpus it was more
accurate (2.72% vs 3.54% pseudo-reference WER), approximately four times faster
at batch 1, and used less peak VRAM than Qwen. Qwen remains the ungated option.
A measured native-BF16 corpus run peaked at 6.7 GB for Qwen and 4.6 GB for Cohere,
so a 24 GB GPU is comfortably sufficient and 48 GB adds no batch-1 benefit. Do
not infer support for a different host from capacity alone; require a short real
request and resource check for its exact GPU, driver, CUDA, and dtype path.

For Cohere tuning, keep `TRANSCRIPTION_MAX_CONCURRENT_JOBS=1` and change only
`TRANSCRIPTION_COHERE_BATCH_SIZE`, then restart the worker. `1` is the safest
portable value, `2` or `4` trades less speed for lower peak memory, and `8` is the
maximum and the recommended value on the validated RTX 2080 Ti 22 GB host. On a
real 240-second multipart job, batch 8 reduced recognition from 10.68 s to 4.68 s
and total engine time from 48.09 s to 41.29 s, while increasing peak reserved
PyTorch memory from 4,142 MiB to 4,842 MiB. Full text, all 73 segments, and every
timestamp were byte-for-byte identical. Across ten episode-tail chunks, generation
was 3.35 times faster with identical text. Model loading dominates a short cold
job, so longer episodes benefit more. If a different host OOMs or fails its smoke
request, reduce `8` to `4`, `2`, or `1`; do not compensate by increasing concurrent
jobs.

### Opt In to Cohere Transcribe 2 Nano

On the process that runs ASR, install the separate, locked worker runtime:

```bash
uv sync --locked --extra local-asr-cohere-nano
```

Set the following in that worker's `.env` and restart it:

```env
TRANSCRIPTION_LOCAL_ENGINE=cohere_transcribe_2_nano
```

Prefer a separate CUDA worker (Mode C). This selects Nano for local batch
transcription in that process; it does not change hosted-provider routing, add a
client setting, or enable Live CC. Do not add the GPU extra to an ordinary main
backend or packaged Desktop sidecar using a remote worker. The other engine
values and default selection are unchanged. Reinstall the corresponding extra
and restart with the previous value to switch back.

Nano uses the public pinned `CohereLabs/cohere-transcribe-2.0-nano` snapshot, so
no `HF_TOKEN` is required. For an offline worker, pre-cache the entire snapshot
under `HF_HOME`, including both files in `alignment_tokenizer/`, before setting
`HF_HUB_OFFLINE=1`. The engine rejects an incompatible alignment tokenizer.

Nano needs CUDA, FFmpeg, one worker process per GPU, and one concurrent job.
The Transformers 5.27.0/TorchAudio extra is mutually exclusive with the other
local ASR extras. Nano supplies English word times natively and projects them
to the existing `TranscriptionResult` segments without Qwen.
`TRANSCRIPTION_COHERE_BATCH_SIZE` does not apply to Nano.

Run an actual known-speech, multi-row first request from a fresh process on the
intended GPU, then a warm request. On FP16 the first real row runs alone before
batching the rest to avoid a known blank first-call result. All-zero chunks may
be skipped, but a blank result for a nonzero chunk or incomplete native timing
fails the request rather than publishing a partial transcript. A whole audio
file without any transcribed speech fails. Native BF16 needs qualification on
the chosen worker; `is_available()` alone does not check the weights or inference.

### Reuse Models Between Episodes

On a worker with enough free VRAM, opt in to keeping the configured engine's models ready:

```env
TRANSCRIPTION_ALIGNED_KEEP_MODELS_LOADED=true
# Optional: already defaults to 10 minutes.
TRANSCRIPTION_ALIGNED_MODEL_IDLE_TIMEOUT_SECONDS=600
TRANSCRIPTION_MAX_CONCURRENT_JOBS=1
```

Set these on the process that actually runs ASR, then restart it. Cohere and Qwen
retain their recognizer and Qwen forced aligner together; Nano retains only its
recognizer. Subsequent episodes reuse the loaded instances and generation
warm-up state. Models remain loaded while a job is active or queued, including
audio preparation. Once both the queue and inference are idle, a background
check releases the models after the configured timeout (checked at most every
30 seconds). Failures discard cached models, and application shutdown closes
the engine after content jobs have drained.

This does not change batching, chunking, or job concurrency. When there is a
separate aligner, both models now occupy VRAM together, so sequential-mode
measurements do not qualify this mode. Validate two real episodes and GPU
memory on the actual worker. If it OOMs, disable keep-loaded mode rather than
increasing concurrency. There is no automatic CPU or alternate-model fallback.

Backend logs distinguish `Aligned ASR model loaded` from `Aligned ASR model reused`
for each component (`recognizer`, and `aligner` where applicable). For two
successful jobs within the idle window, expect one load and one reuse of each.
Automatic cleanup logs `Aligned ASR models unloaded` with `reason=idle` and the
measured `idle_seconds`.

## Mode A: All-Local Single Backend

Use this when a real user runs NoQuitLingo on their own computer, exposes it to their phone through a tunnel, and the same backend process also runs ASR.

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

ASR_FILES_PROVIDER=local
ASR_FILES_FEATURES=podcast_transcription

PODCAST_MOBILE_TRANSCRIPTION_INPUT=mobile_upload
# Optional in this mode; the local executor consumes the staged file directly.
TRANSCRIPTION_STAGING_PUBLIC_BASE_URL=
TRANSCRIPTION_MOBILE_UPLOAD_MAX_BYTES=536870912
```

Mobile app API base URL:

```text
https://<user-tunnel-domain>
```

The backend still stages the upload as a bounded artifact, but the all-local background job receives its owned `file_path` directly. This avoids a self-HTTP hop, prevents the upstream-audio SSRF guard from rejecting a loopback artifact URL, and removes tunnel/TLS/proxy behavior from local ASR.

Install the corresponding runtime and prepare its weights before use. Do not configure an `ENDPOINT` or `API_KEY` on a `local` profile.

## Mode B: Production Main Backend Calls Local Worker

Use this for testing production orchestration while ASR runs on a developer machine exposed through a tunnel.

```text
Mobile/Web -> production backend
production backend -> local worker tunnel -> local ASR
local worker -> staged artifact URL on production backend
```

Production main backend `.env`:

```env
ASR_FILES_PROVIDER=worker
ASR_FILES_ENDPOINT=https://worker-tunnel.example.com/api/transcribe
ASR_FILES_API_KEY='<worker-api-key>'
ASR_FILES_FEATURES=podcast_transcription

PODCAST_MOBILE_TRANSCRIPTION_INPUT=mobile_upload
TRANSCRIPTION_STAGING_PUBLIC_BASE_URL=https://artifacts.example.com
TRANSCRIPTION_MOBILE_UPLOAD_MAX_BYTES=536870912
```

Local worker `.env`:

```env
TRANSCRIPTION_SERVICE_API_KEYS='<worker-api-key>'

TRANSCRIPTION_LOCAL_ENGINE=faster_whisper
FASTER_WHISPER_MODEL=distil-large-v3
FASTER_WHISPER_DEVICE=auto
FASTER_WHISPER_COMPUTE_TYPE=float16
# Optional when ffmpeg is not on PATH.
TRANSCRIPTION_FFMPEG_PATH=
```

Use different domains for the worker tunnel and production artifacts. If
`TRANSCRIPTION_STAGING_PUBLIC_BASE_URL` points to the worker tunnel, the worker
will try to fetch the file from itself. Test with authorized audio only.

## Mode C: Main Backend and Worker Are Separate Self-Hosted Services

Use this when the main backend runs on one machine and ASR runs on another LAN/GPU/server machine.

```text
Mobile/Web -> main backend
main backend -> worker URL
worker -> main backend staged artifact URL
```

Main backend `.env`:

```env
ASR_FILES_PROVIDER=worker
ASR_FILES_ENDPOINT=https://worker.example.com/api/transcribe
ASR_FILES_API_KEY='<shared-worker-api-key>'
ASR_FILES_FEATURES=podcast_transcription

PODCAST_MOBILE_TRANSCRIPTION_INPUT=mobile_upload
TRANSCRIPTION_STAGING_PUBLIC_BASE_URL=https://app.example.com
TRANSCRIPTION_MOBILE_UPLOAD_MAX_BYTES=536870912
```

Worker `.env` (no Podcast profile needed to serve incoming worker jobs):

```env
TRANSCRIPTION_SERVICE_API_KEYS='<shared-worker-api-key>'

TRANSCRIPTION_LOCAL_ENGINE=faster_whisper
FASTER_WHISPER_MODEL=distil-large-v3
FASTER_WHISPER_DEVICE=auto
FASTER_WHISPER_COMPUTE_TYPE=float16
# Optional when ffmpeg is not on PATH.
TRANSCRIPTION_FFMPEG_PATH=
```

Choose URLs by reachability:

- Same LAN: prefer HTTPS. For isolated tests a private IP is permitted, for example `ASR_FILES_ENDPOINT=http://192.168.1.50:8000/api/transcribe`. HTTP does not protect worker keys or audio.
- Different networks: expose both services with tunnels or public reverse proxies.
- Worker inside Docker: use hostnames reachable from the worker container, not only from the host OS.

## Mode D: Official Cloud Provider

Use this when the main backend delegates directly to a supported provider adapter such as Aliyun/DashScope.

```text
Mobile or connected-only Windows -> main backend (episode ID; no file)
main backend -> official provider (stored publisher URL)
official provider -> publisher's public audio
```

Main backend `.env`:

```env
ASR_FILES_PROVIDER=aliyun
ASR_FILES_WORKSPACE_HOST=example-workspace.ap-southeast-1.maas.aliyuncs.com
ASR_FILES_API_KEY='<workspace-key>'
ASR_FILES_FEATURES=podcast_transcription
# Optional when the account requires the separate Singapore recording host:
# ASR_FILES_FILE_HOST=dashscope-intl.aliyuncs.com

PODCAST_MOBILE_TRANSCRIPTION_INPUT=publisher_url
```

The default `fun-asr` model submits and polls on the workspace host. Set
`ASR_FILES_FILE_HOST` only for a confirmed recording destination in the same
region: `dashscope-intl.aliyuncs.com` for Singapore or `dashscope.aliyuncs.com`
for Beijing. The override changes no WSS or Clip route. On installed Self-host,
edit `shared/.env` and [recreate the App](environment-configuration.md#self-host-quoting-and-reload-semantics).

With hosted usage enforcement, the [usage catalog](../../config/usage/README.md)
must authorize the provider account, protocol, model and exact submission URL
(`https://<file-host>/api/v1/services/audio/asr/transcription`). Reconcile
outstanding attempts before changing workspaces or accounts. Recovery needs the
original binding to poll an existing task; a mismatch leaves an unresolved hold,
not a new submission. Use a new account reference when changing provider accounts;
do not edit historical attempts.

If provider submission fails with `InvalidApiKey`, check that the key belongs
to the configured workspace and region. The capability selects transport; job
admission still determines whether an attempt can start.

### Fun-ASR for public publisher episodes

With `publisher_url`, Mobile and connected-only Windows post an authenticated
job for the episode ID. The server checks episode access and resolves the stored
enclosure. With `USAGE_ENFORCEMENT=self_hosted` the operator's configured Aliyun
account funds the job. With `on` the hosted publisher quota and billing contract
apply.
Publisher jobs never accept a supplied URL or switch to a file upload.

The job validates the stored enclosure as public HTTPS. Operator-funded jobs
submit that URL without reading any audio. For hosted usage admission, a
publisher-provided duration is preferred; playback-reported timing is not
used. Older rows have no RSS-only duration until a feed refresh yields one.
When RSS lacks a duration, the App can
estimate MP3 length with at most four bounded Range reads (128 KiB total) in a
15-second probe. It never reads an ignored Range body, downloads the full
episode, or stages a copy. If duration remains unknown, the job stops before
submission; the episode ID and reason go to operations logs, not the notice.

When usage enforcement is `on`, this path requires a `publisher_url_transcription` /
`fun_asr_publisher_duration_v1` profile. Use `approved` for verified pricing or
`fixed_estimate` for internal pricing under `publisher_transcription`. The duration estimate
checks episode and per-user audio allowance; it is **not** a hard maximum for
publisher bytes. Fun-ASR fetches the original URL independently. The request
has one file and selects one track with `channel_id: [0]`. The platform hold uses
the [documented 12-hour input limit](https://help.aliyun.com/en/model-studio/asr-model/)
and [per-track API contract](https://help.aliyun.com/en/model-studio/fun-asr-recorded-speech-recognition-http-api)
at the selected rate, not the RSS estimate or product limit. By default
this is also the user hold. The optional [publisher allowance](../../config/usage/README.md#optional-policy-controls)
can instead reserve estimated user cost and use a separate weekly counter. It
never changes platform funding or allows an upload against the publisher counter.
Settlement and recovery use `usage.duration` for money and
`properties.original_duration_in_milliseconds` for quota. A product estimate
overrun debits the actual length and cost; exceeding the platform hold still pauses
the profile. No receipt means no guessed settlement or replacement submission
while the task may still be running. Reconcile promptly; Alibaba's result link
expires after 24 hours.

Confirm the actual account, work limits, internal prices, FX, budgets, privacy
and consent before enabling hosted paid calls. An internal estimate is not a
verified vendor charge or maximum. Keep both verification flags false for it.

The staging URL is not needed for publisher jobs. To transcribe the exact
downloaded variant instead (for example, when publisher ads vary), deliberately
set `PODCAST_MOBILE_TRANSCRIPTION_INPUT=mobile_upload` and a
`TRANSCRIPTION_STAGING_PUBLIC_BASE_URL` reachable by Aliyun. An unavailable
publisher job never triggers that transfer on its own.

## Configuration Decision Table

| Situation                               | `ASR_FILES_PROVIDER` | Mobile input    | `TRANSCRIPTION_STAGING_PUBLIC_BASE_URL`                |
| --------------------------------------- | -------------------- | --------------- | ------------------------------------------------------ |
| Single backend with installed engine    | `local`              | `mobile_upload` | Not required; the engine reads the staged file         |
| Separate worker or tunnel               | `worker`             | `mobile_upload` | App base URL reachable from the worker                 |
| Alibaba Cloud, public enclosure         | `aliyun`             | `publisher_url` | Not required                                           |
| Alibaba Cloud, exact downloaded variant | `aliyun`             | `mobile_upload` | Public HTTPS App base URL reachable from Alibaba Cloud |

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

# Qwen3 ASR or Cohere Transcribe plus Qwen3 Forced Aligner
uv sync --extra local-asr-aligned

# Cohere Transcribe 2 Nano with native word times
uv sync --locked --extra local-asr-cohere-nano
```

Probe the configured worker from the main backend host/container. Use the
matching profile name and provide the variables privately to the shell; do
not source the entire operator file. Send no audio. Keep shell tracing off.

```bash
printf 'Authorization: Bearer %s\n' "$ASR_FILES_API_KEY" |
  curl --header @- -X POST "$ASR_FILES_ENDPOINT/jobs"
```

Expected response when auth is accepted but no audio is sent:

```json
{
  "detail": "Missing input. Provide file (multipart), audio_url, or local_file_path"
}
```

From the worker, test a temporary, authorized fixture with a `GET` to the
generated artifact URL. Expect `200` while the file is available and `404`
after cleanup. Keep the bearer URL out of logs, history and process arguments.

## Troubleshooting

### Windows/Python 3.13 fails building `editdistance`

- `editdistance==0.8.1` publishes Windows wheels through CPython 3.12, not CPython 3.13, so uv falls back to a native source build that can fail with MSVC syntax errors.
- For a faster-whisper worker, install only `uv sync --extra local-asr-faster-whisper`.
- For SenseVoice/FunASR, use `uv sync --extra local-asr-sensevoice` on a Python version supported by the upstream `editdistance` wheel, or use a remote faster-whisper worker.

### Worker returns `Invalid API Key`

- Confirm `ASR_FILES_API_KEY` on the main backend exactly matches one entry in the worker's `TRANSCRIPTION_SERVICE_API_KEYS`. The inbound key list does not select a Podcast provider.
- Use comma-separated worker keys, for example `TRANSCRIPTION_SERVICE_API_KEYS='<first-worker-key>,<second-worker-key>'`. Neither placeholder is a real credential.

### Worker job fails with `transcription_runtime_unavailable`

- The worker accepted the request, but its configured local ASR engine is not available in that worker process.
- Desktop clients show this as a missing local transcription runtime instead of a generic audio failure.
- Run the local ASR verification command on the worker host/container.
- Install the engine-specific worker extra (`local-asr-faster-whisper`, `local-asr-sensevoice`, `local-asr-aligned`, or `local-asr-cohere-nano`), or configure a reachable remote transcription worker.
- For aligned ASR, verify CUDA, FFmpeg, one-process deployment, and the CUDA PyTorch build. On Windows, the aligned and Nano extras resolve CUDA 13.0 wheels instead of PyPI's CPU-only wheels. For `cohere_transcribe`, also verify accepted repository access and a worker-only `HF_TOKEN`.
- Restart the worker after installing `faster-whisper`, `funasr`, GPU libraries, or model dependencies.

### Desktop/worker requires FFmpeg audio repair

Structured error codes are `ffmpeg_required_for_playback_repair` and `ffmpeg_required_for_audio_recovery`.

- `ffmpeg_required_for_playback_repair` means the Desktop loopback runtime had no system FFmpeg, and its full PyAV preflight found decoder errors or more than 0.5 seconds between the declared and decoded durations. It fails before local or remote ASR runs so a misaligned transcript is not saved.
- `ffmpeg_required_for_audio_recovery` is the faster-whisper safeguard for malformed compressed audio that PyAV cannot completely decode outside the persistent Desktop repair path.
- Install FFmpeg on the machine that owns the local audio and executes the Desktop loopback transcription job. That runtime repairs the playback asset before delegating to a configured remote ASR worker, so installing FFmpeg only on the remote worker is insufficient for persistent Desktop playback repair.
- Windows: `winget install --id Gyan.FFmpeg -e`; Ubuntu/Debian: `sudo apt install ffmpeg`; macOS: `brew install ffmpeg`.
- Restart the worker/Desktop so its environment sees the updated `PATH`, or set `TRANSCRIPTION_FFMPEG_PATH` explicitly, then retry transcription.
- Healthy compressed audio remains supported without a system FFmpeg. The PyAV preflight streams decoded frames without retaining the full media in memory.
- A successful Desktop repair returns `playback_audio_repair`, switches the scoped local playback record to `<source-stem>.noquitlingo-repaired.mp3`, retains the original for rollback, migrates saved progress by the duration ratio, and clears any stale manual subtitle offset.

### Worker fails with TLS or certificate errors while fetching artifacts

- The main backend successfully queued the worker job, but the worker cannot fetch `TRANSCRIPTION_STAGING_PUBLIC_BASE_URL`.
- Test the exact staging base from the worker machine with `curl` or `httpx`.
- Check hostname, TLS trust and routing from the executor's network. Cloud file ASR requires a public HTTPS base; do not turn off certificate validation.

### Mobile upload returns `413 Request Entity Too Large`

- Raise nginx or reverse-proxy body limits before the request reaches FastAPI.
- The deployed nginx config should allow mobile transcription uploads with `client_max_body_size 600M` and a long `client_body_timeout`.

### A replacement job failed but the previous transcript still plays

A failed replacement does not replace the published revision or its timed
segments. Check the latest job status separately from transcript availability.
For an uncertain submission, reconcile the original job before requesting
another transcription.

## Security Notes

- Clients never receive the Podcast profile's credentials or worker-only `HF_TOKEN`.
- Staged artifact URLs are bearer-style temporary URLs. They are intentionally unauthenticated so remote workers/providers can fetch them.
- Artifact tokens must not be logged. The worker client logs the input kind, not the URL.
- Use a private random key for each worker connection. Clear placeholder keys on existing deployments; leave `TRANSCRIPTION_SERVICE_API_KEYS` blank when not serving worker requests.
