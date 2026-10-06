---
name: Voice Integrations
description: Product voice boundaries, provider isolation, and streaming protocol contracts.
---

# Voice Integrations

Use this playbook when changing product speech synthesis, realtime voice,
captioning, or an external voice-provider integration.

Prefer raw `httpx` or WebSocket APIs when the upstream protocol permits it. This
keeps timeouts, streaming, error mapping, and dependency size under product
control. Use an official SDK only when the protocol cannot be implemented
reliably without it.

## Boundary Map

| Capability            | Product boundary                         | Owner                                                  |
| --------------------- | ---------------------------------------- | ------------------------------------------------------ |
| Complete-text TTS     | `POST /api/speech-synthesis`             | `app/services/voice/speech_synthesis/`                 |
| Realtime conversation | `WS /api/voice/conversation/ws`          | `app/services/voice/realtime_conversation/`            |
| Incremental TTS       | `WS /api/voice/synthesis/interactive/ws` | `app/services/voice/speech_synthesis/interactive/`     |
| Realtime captions     | `WS /api/voice/captions/ws`              | `app/services/voice/realtime_caption/`                 |
| Provider experiments  | Voice Lab only                           | `app/services/voice/voice_lab.py` and provider routers |

Product clients call only authenticated LumoraLingo boundaries. They never
choose an upstream endpoint, submit a provider key, or consume provider-private
events. Provider selection is explicit on the backend and never silently falls
back.

## Product Speech Synthesis

The public route is authenticated `POST /api/speech-synthesis`. Do not restore
`GET /api/tts` or the removed `POST /api/voice-lab/tts`. Ordinary Voice Lab TTS
checks also use the product route; only clearly labelled provider experiments
may keep separate experimental routes.

Within `app/services/voice/speech_synthesis/`:

- `service.py` owns semantic validation, capability checks, and orchestration.
- `registry.py` registers an explicit adapter allowlist; there is no dynamic
  plugin discovery.
- `providers/` isolates Edge, Deepgram, remote-worker, and disabled behavior.
- `worker_protocol.py` defines LumoraLingo's V1 worker contract.
- the API router maps HTTP and streams the adapter response without buffering it.

Stable rules:

- `SPEECH_SYNTHESIS_PROVIDER` is `disabled`, `edge`, `deepgram`, or `worker`.
  When omitted, backend, standard Desktop sidecar, and Self-host use `edge`,
  which needs network access but no API key.
- There is no `auto` provider and no fallback after a provider failure. Web must
  not fall back to browser `SpeechSynthesis`.
- Interactive text is limited to 2,000 characters by default. Keep service,
  worker, generated API, client settings, and tests aligned when changing it.
- Preserve the adapter's real `Content-Type` and `X-Accel-Buffering: no`; never
  collect the entire stream merely to calculate its length.
- Unsupported voice modes, controls, and formats return
  `unsupported_capability`; they are not ignored.
- Reference voice exists in the service/worker contract, but the initial product
  HTTP route does not accept reference audio.
- Clients request `output_format=auto` and play according to response
  `Content-Type`; remote workers may expose WAV only.
- Each Web/Mobile playback owner holds a `TtsPlaybackSession`. Replay and
  unmount cancel the download, reject obsolete generations, and dispose blob
  URLs, players, and Mobile temporary files.
- Deepgram and worker adapters share lifecycle-owned `httpx.AsyncClient`
  instances and close them during FastAPI shutdown.

```env
# Optional override; the default is edge.
# SPEECH_SYNTHESIS_PROVIDER=deepgram
SPEECH_SYNTHESIS_MAX_TEXT_CHARS=2000
SPEECH_SYNTHESIS_REQUEST_TIMEOUT_SECONDS=120
SPEECH_SYNTHESIS_DEFAULT_VOICE_ID=

# provider=deepgram only
DEEPGRAM_API_KEY=

# provider=worker only; all three must match the worker
SPEECH_SYNTHESIS_WORKER_URL=http://127.0.0.1:8021
SPEECH_SYNTHESIS_WORKER_API_KEY=
SPEECH_SYNTHESIS_EXPECTED_ENGINE_ID=cosyvoice3
```

The Edge default voice is `en-US-AndrewMultilingualNeural`.

## Realtime Conversation

The authenticated, origin-checked product route is
`/api/voice/conversation/ws`. The provider-neutral core depends only on
`send_audio`, `finish_input`, `interrupt`, a normalized event stream, and
`close`. Gemini SDK commands and events stay inside
`app/services/voice/realtime_conversation/gemini.py`.

Protocol V1:

- Input is headerless PCM16 little-endian, 16 kHz, mono binary frames. Output is
  the same format at 24 kHz.
- Control events carry explicit `session_id`, `turn_id`, `response_id`, and
  `transcript_id` values.
- `input.end` commits manual input; `response.interrupt` interrupts output.
- Response terminals are `completed|cancelled|interrupted|failed`; transcript
  terminals are `final|discarded`.
- Natural barge-in uses continuous microphone upload and provider automatic VAD.
  An explicit interrupt immediately stops local playback, invalidates the
  backend generation, and suppresses late input/output during the bounded reset
  window. No response audio may follow `response.done`.
- One serialized writer owns all JSON and binary output.
- The backend resolves the fixed `gemini-conversation-default` profile. Clients
  cannot provide a provider, model, endpoint, or key.

```env
GEMINI_API_KEY=<secret>
GEMINI_VOICE_MODEL_NAME=gemini-3.1-flash-live-preview
GEMINI_AUDIO_UNDERSTANDING_MODEL_NAME=gemini-3.7-flash
GEMINI_CONVERSATION_VOICE_NAME=Puck
```

The Gemini adapter uses `google-genai` 2.x Live API with automatic VAD,
`START_OF_ACTIVITY_INTERRUPTS`, and sliding-window compression. SDK version,
model, and VAD setup remain adapter-private and must not change the LumoraLingo
wire protocol. Interactions API is for discrete requests, not the persistent
duplex WebSocket. Diagnostic WebM transcription remains on the asynchronous
`generateContent` compatibility path until it emits a documented Interactions
audio format; future Interactions calls default to `store=false`.

Web, Desktop, and Mobile use V1 directly. Do not restore `/ws/voice`, Base64
recording-container transport, or token-bootstrap routes. Mobile Voice Practice
uses `expo-audio` to upload 16 kHz PCM continuously and plays 24 kHz PCM as
short WAV segments. The pinned native patches preserve iOS voice-chat mode and
Android communication routing; an attached Bluetooth, hearing-aid, USB, or
wired communication device takes precedence over the speaker fallback.

The pinned Expo iOS stream patch rejects a zero-rate or zero-channel hardware
input format before installing either recording tap. AVFAudio raises an
Objective-C exception for those formats, which Swift `throws` cannot catch.
A simulator host without a microphone must show recoverable capture feedback,
close its actual provider session, and remain usable—not crash or claim that
capture started. Preserve that guard when refreshing the pinned native patch.

`RealtimeVoiceAudioSession` is an explicit Voice Lab-only RNAA experiment. It
must not leak into the product protocol or silently replace `/voice`. When
upgrading RNAA or Expo Audio, confirm the patches enter the native build, then
retest continuous capture, playback, natural interruption, stop/restart during
output, speaker routing, and Bluetooth HFP on real devices. Device-specific
evidence belongs in local acceptance records, not this playbook.

`/voice` is learner-facing Voice Practice; `/voice-lab` is an internal diagnostic
tool. Keep those entries distinct. Voice Lab may compare providers, but its
cards must not bypass the product TTS/conversation protocols or claim native
audio support when they provide only authenticated echo diagnostics.

Voice learning time is owned by `VoiceSession`. When a heartbeat commits
`total_active_seconds`, or an end request commits final duration, call the shared
`invalidate_statistics` helper. Counts-only or empty heartbeats do not invalidate
aggregates. Client mutations also retire account-scoped statistics snapshots;
cached snapshots are never write authority.

## Interactive Speech Synthesis

Incremental text has its own `InteractiveSpeechSynthesisModule`; do not merge it
with complete-text TTS or microphone conversation.

- Clients connect to the authenticated, origin-checked
  `/api/voice/synthesis/interactive/ws`.
- `GET /api/voice/synthesis/interactive/profiles` returns safe profiles only—no
  keys, endpoints, workspaces, or arbitrary provider settings.
- A session permits one active utterance. `text.append` adds text and `text.end`
  commits it.
- Output is headerless PCM16 little-endian, 24 kHz, mono.
- Interrupt invalidates the generation before attempting upstream cancellation;
  late provider audio cannot cross `utterance.done`.
- Qwen uses a disposable upstream stream per utterance. Deepgram Flux reuses a
  connection only after a confirmed clean idle terminal.
- There is no provider fallback, client option passthrough, global connection
  pool, or runtime capability negotiation.

The capability is disabled by default. Enable an explicit provider allowlist and
pin the product client to one default profile. Profile selection is Voice
Lab-only.

```env
INTERACTIVE_TTS_ENABLED_PROVIDERS=qwen_tts_realtime
INTERACTIVE_TTS_DEFAULT_PROFILE_ID=qwen-realtime-default
INTERACTIVE_TTS_PROFILE_SELECTION_ENABLED=false

DASHSCOPE_API_KEY=<secret>
QWEN_TTS_REALTIME_REGION=china
QWEN_TTS_REALTIME_MODEL=qwen3-tts-flash-realtime
QWEN_TTS_REALTIME_VOICE=Cherry

DEEPGRAM_API_KEY=<secret>
DEEPGRAM_FLUX_TTS_MODEL=flux-haley-en
```

Deepgram `/v2/speak` requires a `flux-*` voice; `aura-*` belongs to `/v1/speak`.
The streaming WebSocket emits raw audio and does not accept batch-only
`container`. Continue reading after `Flushed` until `SpeechMetadata`;
`SpeechInterrupted` is the reusable-connection interrupt terminal. If Flux
ignores an interrupt before the first audio frame, discard that socket.

Default gates use fake providers and protocol tests. Real-provider smoke tests
are opt-in and cover short text, multiple chunks, interrupt, and a second
utterance.

## Synthesis Worker Protocol

Heavy models such as CosyVoice, IndexTTS, and Qwen3-TTS stay out of the main
backend dependencies and standard Desktop sidecar. Each runs in an isolated,
pinned worker:

- `GET /readyz` returns protocol, engine, model, and capabilities.
- `POST /v1/synthesize` accepts multipart JSON `request` plus optional
  `reference_audio`, and streams audio.
- Pre-stream failures use `{ "error": { "code", "message" } }`.
- No capacity returns 429 immediately and includes `Retry-After` when known.
- Non-loopback workers require a bearer key; public exposure also requires TLS
  termination by a trusted proxy or tunnel.

See `apps/services/speech-synthesis/README.md` for implementations and startup.
New workers must use
`tests/helpers/speech_synthesis_worker_conformance.py` and remain independent of
application routers and services. `models.lock.json` pins engine commits, model
revisions, and auxiliary-file checksums; never substitute a moving `main`.

Weights do not belong in Git, repository `.local`, the main backend environment,
or the standard sidecar. Mount prepared model directories read-only and force
Hugging Face/Transformers offline. Startup/readiness must fail when files are
missing; requests never download models. Consumer GPUs run one heavy worker at a
time with concurrency one. Store machine-specific reports and samples under
`.local/benchmarks/runs/speech-synthesis/<date>/`.

## Realtime Captions

`app/services/voice/realtime_caption/` serves Contextual Lookup `dictation` and
Podcast Live CC `continuous` modes.

- `GET /api/voice/captions/capability` returns only `enabled`,
  `mode=streaming`, and `max_seconds`.
- `WS /api/voice/captions/ws` accepts JSON controls and PCM16 little-endian,
  16 kHz, mono binary audio.
- `transcript.partial` is a complete replaceable hypothesis for `segment_id`;
  accept only increasing revisions. `transcript.final` seals a segment and
  `session.completed` is the only successful session terminal.
- Client cleanup must preserve a structured caption error: do not dispatch a
  generic disconnect first and let consumers discard the specific error code.
  Closing during connection startup must also settle the pending connect promise.
  Mobile pause/end retires its connection without treating that cancellation as a
  failure; resume reconnects instead of leaving an upstream session idle.
- `REALTIME_CAPTION_PROVIDER` and
  `REALTIME_CAPTION_ENABLED_PROVIDERS` select an explicit backend profile. The
  default is disabled and there is no fallback.
- Provider protocols stay in adapters. Voxtral may use Base64 JSON upstream,
  Fun-ASR uses the DashScope task protocol, and Xfyun uses signed URLs plus paced
  binary frames; none are product protocols.
- Run the opt-in redacted smoke with
  `uv run python scripts/diagnose_realtime_captions.py`. It may report provider
  ID, event counts, and transcript presence only—not transcripts, secrets,
  signed URLs, or raw provider payloads.

Desktop supplies managed-backend caption settings through
`providerSettings.realtime_caption`. Ordinary clients cannot select providers or
models.

## Provider Notes

| Provider    | Stable integration notes                                                                                                                                              |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ElevenLabs  | Voice Lab uses raw endpoints for TTS, STT, sound generation, and speech-to-speech with `xi-api-key`.                                                                  |
| Deepgram    | Product TTS uses `/v1/speak`; batch STT uses `/v1/listen`; live experiments are proxied WebSockets. `websockets` 15.x uses `additional_headers`, not `extra_headers`. |
| Gemini      | Realtime conversation is normalized by `realtime_conversation/gemini.py`; browser and mobile clients never hold the key.                                              |
| DashScope   | Qwen TTS/STT and Fun-ASR use backend-owned `DASHSCOPE_API_KEY`; select Fun-ASR explicitly for captions.                                                               |
| Xfyun RTASR | Keep app/access credentials on the backend. The adapter signs with HMAC-SHA1, sends 1,280-byte PCM frames every 40 ms, and emits the provider end marker on commit.   |

Diagnostics may log request ID, provider/engine/model identifiers, declared
capabilities, input length, queue delay, first-byte/total latency, byte count,
cancellation, and normalized errors. Never log learner text, transcripts,
reference audio, secrets, credentialed URLs, raw provider payloads, or local
paths.
