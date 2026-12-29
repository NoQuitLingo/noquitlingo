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
| Lookup pronunciation  | Synced client/server selection           | Web `WordInspector` / Mobile `DictionaryModal`         |
| Complete-text TTS     | `POST /api/speech-synthesis`             | `app/services/voice/speech_synthesis/`                 |
| Realtime conversation | `WS /api/voice/conversation/ws`          | `app/services/voice/realtime_conversation/`            |
| Incremental TTS       | `WS /api/voice/synthesis/interactive/ws` | `app/services/voice/speech_synthesis/interactive/`     |
| Realtime captions     | `WS /api/voice/captions/ws`              | `app/services/voice/realtime_caption/`                 |
| Provider experiments  | Voice Lab only                           | `app/services/voice/voice_lab.py` and provider routers |

For backend-generated speech, product clients call only authenticated
NoQuitLingo boundaries. They never choose an upstream endpoint, submit a provider
key, or consume provider-private events. Backend provider selection is explicit
and never silently falls back.

Word/collocation lookup pronunciation has three account-synced preferences:
`lookupPronunciationSource=client|server` (default `client`),
`lookupPronunciationServerProvider=default|edge|deepgram|kitten|worker` (default
`default`), and `lookupPronunciationClientVoice` (default `eleanor`, one of the
10 Kitten TTS 2 Nano English voice IDs). They affect lookup pronunciation,
including auto-pronounce, only. Client mode uses local Nano ONNX inference on
Mobile, Web and Desktop, with the shared English frontend and matching voice
pack. Mobile uses native ORT; Web/Desktop use WASM. Speech assets are pinned,
integrity-checked and prepared automatically after the admitted app shell and
local preferences are ready, on any connection while the app is open. Preparation
is app/device-wide, survives route changes, reuses verified files, and exposes
one compact, indented download subrow below the voice row in Learning Settings.
Use the existing neutral secondary text/icon styling, not colored status accents
or the height/weight of a normal Settings item. The complete Nano asset set is
one item, not four file rows. Icon-only Download/Retry actions (with accessible labels) and aggregate
progress stay inline in that item; do not add visible action text. Downloaded
status is passive information,
not a button. Do not attach a status accessory to the voice picker or open a
preparation dialog, bottom sheet or completion pop-up. It never gates
startup or loads inference sessions just to download files. A failed attempt
stays recoverable rather than restarting on every word lookup; foregrounding or
reconnecting can retry once, and reopening checks actual files again. There is no guarantee of transfer continuation while the OS
suspends or terminates the app. Client pronunciation observes readiness: automatic
pronunciation skips incomplete setup, and explicit preparation/retry never queues
an utterance to play later. A visible prose reader with automatic Offline Nano
pronunciation enabled can use an idle turn after its position is ready to warm
the engine from already-verified assets. Web and Desktop prepare the full engine
in a worker. Mobile starts only the native acoustic session, between scrolls;
the synchronous English-table build stays on demand. Make at most one speculative
attempt per app run. A word or collocation tapped during warm-up joins that work;
a failed warm-up leaves playback free to retry. Never download models, synthesize
dummy audio, claim the player, or gate dictionary opening on warm-up. Other
screens stay playback-lazy; load the tiny G2P sessions only on a dictionary miss.
Input text/audio never goes to a speech provider. There is no platform/device-
speech fallback. Keep the heavy engine lazy; Settings uses only light catalog
and preparation imports. Server mode uses
the authenticated synthesis API with an optional safe provider ID; the
legacy/unset `default` omits the override. Settings load the
shared `features.speech_synthesis` metadata, show only enabled
and locally configured providers, and display the actual backend default instead
of a separate default option. Resolving that display does not write backend
metadata into synced preferences. Preserve explicit unavailable selections and
ask the user to choose a valid provider; never silently replace them.
When Desktop has a linked dictionary bridge, automatic server pronunciation
waits for a remote hit and a confirmed miss from every enabled device source.
A pending, unavailable, or matching device source is not permission to send
speech text. This does not gate Nano or the explicit pronunciation button on
surfaces that already allow it.
Changing the active source/provider/client voice retires the current
utterance/generation. Neither mode falls back to the other. Nano's phonemizer,
voice styles and vocabulary must match TTS 2 Nano; the old Kitten SDK's 0.8
model names are not interchangeable. Cache the complete English path before
claiming arbitrary unseen words work offline. Preserve local-only lookup
policy rather than silently invoking a system or remote platform voice.
Replay, lookup replacement, close, unmount, and Mobile backgrounding retire the
owned utterance and ignore stale callbacks. Do not switch sentence/paragraph
playback, dictionary recordings, or Voice Lab to client speech as part of this
lookup-only path. `expo-speech-recognition` is ASR, not the removed device TTS
dependency. Native ORT registration and compatibility patches must be maintained
inputs (config plugin/package patch), not only edits to ignored native projects.

### Nano implementation and native setup

- Shared frontend/synthesis: `packages/shared/src/speech/nano/`. Asset provenance,
  licenses, pinned sources and regeneration commands are in its
  [asset README](../../packages/shared/src/speech/nano/assets/README.md).
- The light shared `speech/nano/preparation` controller owns one observable,
  device-local preparation job; `speech/nano/integrity` verifies public data
  without importing NLP/ORT. Startup, Settings and manual retries share the
  same in-flight preparation promise.
  Completion means files are available, not that neural sessions are loaded.
- Mobile: `src/services/NanoPreparationHost.tsx` starts optional work after the
  admitted ready shell/local settings, only in active client mode. It never
  holds the splash, route or player. `src/services/NanoSpeechService.ts` lazily
  loads native ORT and owns verified private model files. The pronunciation hook
  owns the short-audio lease; native dictation retires that lease before microphone capture.
- Web/Desktop: `src/services/NanoPreparationHost.tsx` observes hydrated settings,
  admitted auth, visibility and reconnect. `src/services/nanoSpeech.worker.ts`
  separates preparation RPC/progress from inference and owns public model/WASM
  caches off the UI thread. Normal app-shell JS remains PWA-precache owned.
  If browser cache storage fails, verified bytes may serve only the live worker;
  show session-only readiness instead of promising a saved/offline package.
  The client playback session resumes Web Audio in the initiating gesture, before
  asynchronous inference. Stop cancels
  the request and only its own source; it must not close the shared context.
  Do not relax Electron sandbox, CSP or Node integration for pronunciation.
- `apps/mobile/plugins/with-nano-speech.js` adds a guarded ORT Android package
  registration on clean Expo prebuilds. `patches/onnxruntime-react-native@1.24.3.patch`
  preserves Gradle 9 compatibility, pins the matching Android core version,
  adds 16 KiB JSI link alignment, and retains the existing iOS debug-reload
  workaround. That debug-only workaround intentionally retains old JSI Env
  objects: restart the development app after repeated full JS reloads rather
  than treating it as a production memory-management strategy. Release Env
  cleanup is unchanged. Link flags are not proof of packaged-device alignment.
- Dependency/plugin/patch changes need a native prebuild/rebuild; an OTA JS
  update alone does not apply them. Keep `expo-speech-recognition`; only the
  device TTS package `expo-speech` is removed.
- The dev-only `/debug/kitten-tts` screen now accepts arbitrary English with the
  production Nano engine, the same inline preparation row, ten voices and
  last-WAV sharing. It is not the old fixed-input Pico/Mini comparison and has
  no device-speech button.

Public Nano artifacts use their pinned Hugging Face URLs first. A failed download
or integrity check retries once through `https://hf-mirror.com`, keeping the same
repository path, revision, byte count, SHA-256 and canonical cache identity. This
source retry stays inside preparation: no prompt, notification or intermediate
failed state, and the existing recovery UI appears only if both sources fail.
Clean native partial files between attempts. Do not mirror cancelled requests,
bundled frontend/WASM URLs or cache-write failures. This is public-file download
redundancy, not a fallback between speech providers.

Preparation failure and Retry stay inline in the Learning Settings download
item. The saved-ready checkmark must not represent browser session-only bytes;
give those a distinct temporary-state icon and status. Keep already
verified files and replace only missing/corrupt files; interrupted partial files
can restart, so do not promise byte-range resume. An automatic lookup must not
restart a failed download or report the failure on every selected word. Explicit
preparation/retry actions never queue a term for later speech; readiness changes
must not restart an auto-pronounce effect. Cached-file loss invalidates readiness
and returns to the same recovery surface. Download state is not account-synced.
The app may finish an in-flight transfer best-effort while inactive, but does not
install an OS background scheduler or promise completion after termination.

The additive client-voice key uses the existing opaque JSON preference schema;
there is no new generated API shape or SQL migration. Deploy the backend key
allowlist alongside clients when enabling account sync. Runtime listening,
first-use/offline behavior, cancellation, audio coexistence and release builds
still need owner qualification; static checks alone do not prove those paths.

## Product Speech Synthesis

The public route is authenticated `POST /api/speech-synthesis`. Do not restore
`GET /api/tts` or the removed `POST /api/voice-lab/tts`. Ordinary Voice Lab TTS
checks also use the product route; only clearly labelled provider experiments
may keep separate experimental routes.

Within `app/services/voice/speech_synthesis/`:

- `service.py` owns semantic validation, capability checks, and orchestration.
- `registry.py` registers an explicit adapter allowlist; there is no dynamic
  plugin discovery.
- `providers/` isolates Edge, Deepgram, hosted Kitten, remote-worker, and disabled behavior.
- `worker_protocol.py` defines NoQuitLingo's V1 worker contract.
- the API router maps HTTP and streams the adapter response without buffering it.

Stable rules:

- `SPEECH_SYNTHESIS_PROVIDER` is `disabled`, `edge`, `deepgram`, `kitten`, or
  `worker`. When omitted, backend, standard Desktop sidecar, and Self-host use
  `edge`, which needs network access but no API key.
- Lookup requests may select only a safe `provider` ID (`edge`, `deepgram`,
  `kitten`, or `worker`), never an endpoint or credential. The configured default provider is
  always included in the allowlist. Additional choices require the operator allowlist
  `SPEECH_SYNTHESIS_ENABLED_PROVIDERS` (comma-separated or JSON; empty by default).
  A disabled backend cannot be bypassed by an override. Unavailable/unconfigured
  choices fail explicitly; credentials and worker configuration remain local to
  the server. The speech capability exposes only safe provider IDs
  and the configured default. It filters missing Deepgram or Kitten credentials
  and invalid worker configuration, and returns no choices when globally disabled. This is
  configuration discovery, not a live upstream availability/readiness probe.
  Provider-specific default-voice overrides apply only to the configured default
  provider, not to another selected engine.
- There is no `auto` provider and no fallback after a provider failure.
  Backend-generated TTS must not fall back to browser `SpeechSynthesis`; the
  explicit lookup pronunciation source selection above is not a fallback.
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
- Deepgram, Kitten, and worker adapters reuse lifecycle-owned `httpx.AsyncClient`
  instances and close them during FastAPI shutdown.
- `kitten` sends English text to the [hosted KittenML speech endpoint](https://docs.kittenml.com/tts/generate-speech) with the
  fixed `kitten-tts-2-nano` model and defaults to `eleanor_en`. It streams MP3
  (`auto`) or WAV and follows only same-origin GET continuations; it never
  retries the synthesis POST. Keep `KITTEN_TTS_API_KEY` on the backend.
- With `USAGE_ENFORCEMENT=on`, Kitten also requires an admitted `paid_speech`
  profile matching `kitten`, `https://api.kittenml.com/v1/audio/speech`,
  `speech_synthesis`, `kitten-tts-2-nano`, and the provider account reference.
  Use the existing `tts_unicode_v1` contract with a `billable_characters` meter.
  Configure verified pricing and limits before enablement; no rate is built in.

```env
# Optional override; the default is edge.
# SPEECH_SYNTHESIS_PROVIDER=deepgram
# Optional additional providers users may explicitly choose for lookup speech.
# SPEECH_SYNTHESIS_ENABLED_PROVIDERS=edge,deepgram,kitten,worker
SPEECH_SYNTHESIS_MAX_TEXT_CHARS=2000
SPEECH_SYNTHESIS_REQUEST_TIMEOUT_SECONDS=120
SPEECH_SYNTHESIS_DEFAULT_VOICE_ID=

# Required for the corresponding hosted provider, even when not the default.
DEEPGRAM_API_KEY=
KITTEN_TTS_API_KEY=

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
GEMINI_VOICE_MODEL_NAME=gemini-4-live
GEMINI_AUDIO_UNDERSTANDING_MODEL_NAME=gemini-3.7-flash
GEMINI_CONVERSATION_VOICE_NAME=Puck
```

The default model is [`gemini-4-live`](https://aistudio.google.com/docs/models/gemini-4-live)
on the Developer API `v1beta` endpoint. The backend locks `google-genai` 3.9.0:
Live uses WebSockets and needs the explicit `v1beta` setting rather than the SDK's
default `v1`. HTTP requests use the SDK's default HTTPX2 transport.
Omitting `thinking_config` keeps fast mode and the `turnComplete` lifecycle; see [Google's Live migration guide](https://aistudio.google.com/docs/live-api/thinking#upgrading-from-31).
Explicit backend `GEMINI_VOICE_MODEL_NAME` pins still take precedence. Paid hosted
use requires an active tariff for the exact configured model.

The Gemini adapter still uses automatic VAD,
`START_OF_ACTIVITY_INTERRUPTS`, and sliding-window compression. SDK version,
model, and VAD setup remain adapter-private and must not change the NoQuitLingo
wire protocol. Interactions API is for discrete requests, not the persistent
duplex WebSocket. Diagnostic WebM transcription uses the public asynchronous
`generateContent` API, which accepts the browser's recording format. Keep
`store=false` for any future Interactions requests.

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
must not leak into the product protocol or silently replace Mobile's `/voice`.
When upgrading RNAA or Expo Audio, confirm the patches enter the native build, then
retest continuous capture, playback, natural interruption, stop/restart during
output, speaker routing, and Bluetooth HFP on real devices. Device-specific
evidence belongs in local acceptance records, not this playbook.

Mobile's `/voice` is realtime Voice Practice. Voice Lab is separate and
diagnostic-only (`/voice-lab` on Mobile, `/debug/voice-lab` on Web/Desktop).
Voice Lab may compare providers, but its cards must not bypass the product
TTS/conversation protocols or claim native audio support when they provide only
authenticated echo diagnostics.

Performance still counts historical `VoiceSession.total_active_seconds` from
the retired Web/Desktop practice screen. Preserve those rows and their account
deletion coverage. The shared saved voice history storage still serves Mobile
conversation transcripts; previously saved practice cards remain stored.

## Live Assistant Beta (protocol v2)

Live Assistant is opt-in on self-hosted deployments. [Configure the allowlist and keys](environment-configuration.md#live-assistant-beta-v2)
first. The server filters `LIVE_ASSISTANT_ENABLED_MODELS` by provider configuration
and account access. An empty model list hides the Beta controls and prevents
live calls. The loopback Lab fixture still permits provider-free checks. Hosted usage enforcement
and Desktop Local-Only do not admit Assistant sessions.

**Live Assistant** floats over signed-in learning pages on Mobile, Web and
connected Electron. Use HTTPS (WSS) for remote backends. Local loopback and
private-network development servers can also use HTTP. The gateway forwards
WebSocket upgrades for `/api/assistant/v2/ws`; authentication and Origin checks
still apply.
Enable **Beta features → Live Assistant** in Settings. Activation, tool
selection and debug text chat belong to the current account and server on
this device. Activation and chat default off. **Show floating mic button**
controls shortcut visibility; hiding it ends any active floating conversation.
The account’s synced choice is `liveAssistantModel`. When multiple models are
offered, choose one before connecting. The same picker shows model names for
one or more options, independently of the floating shortcut. A sole model can
be used without saving a preference only after the account has confirmed no
choice. An unresolved or unavailable saved choice leaves the picker unselected;
never silently pick another model.

On all three clients, opening the shortcut alone does not start a call.
**Talk** connects with the microphone; **Connect without mic** is available
only with debug text chat. Minimize to keep the conversation and microphone
state while stopping camera sharing. On Web and Electron, Escape closes chat
or folds the focused controls. Logout, runtime retirement or backgrounding ends
the conversation and withdraws its results.

The standalone Lab requires a development build and a local or private-network
backend. Open it at `/assistant-lab` on Mobile
and **Voice Lab → Assistant Lab** (`/debug/assistant-lab`) on Web and Electron.
If Beta settings are hidden, the Lab can still run provider-free checks but
cannot direct the user to a model picker. A live call still requires a resolved model.

Start `uv run python scripts/serve_assistant_fixture.py --port 18084` and sign in
to that local server. For Web or Connected Desktop, select it at sign-in or
point Vite's `VITE_API_TARGET` at it and select the renderer origin. With a
separate fixture origin, allow the renderer origin for fixture WebSockets
(`WS_ALLOWED_ORIGINS`, falling back to `CORS_ALLOWED_ORIGINS`). A separate
browser SPA also needs HTTP CORS. Desktop sends both authenticated fixture
POSTs through its existing native `/api/` route. Local-Only does not use this fixture.

**Browse podcast episodes** lists transcribed episodes with HTTPS audio by title and show. Start with Recently played, or choose Saved episodes or a followed show and browse its pages. Only opening a title fetches the player bundle; browsing never starts playback or transcription. The Lab mounts its own player and transcript; it does not take over the app’s normal player.

The floating panel and Lab use `features.live_assistant` from the
[shared capability response](api-client.md#backend-capabilities). Each model
has a public ID, name and provider; delegated model settings remain private.
The `surface` selects fixed paths: `api` uses `/api/assistant/v2/ws`, while
`fixture` uses `/_fixture/assistant/v2/live` on a local backend only. Only
the fixture uses Lab renewal; it rejects product queries and sockets.
Discovery does not contact providers. Every `session.start`, including a
reattachment, must pair the exact `model_id` with its `provider` and `permission`:

| Provider      | Service                               | Session permission                  |
| ------------- | ------------------------------------- | ----------------------------------- |
| `gemini`      | Gemini 4 Live or Gemini Live Duplex 1 | `allow_google_live_for_session`     |
| `openai`      | OpenAI Realtime                       | `allow_openai_realtime_for_session` |
| `openai_live` | GPT-Live with Responses delegation    | `allow_openai_live_for_session`     |

The socket checks the allowlist, model selection and grant before sending
selected context or tool results. The two OpenAI services share a backend key,
not consent. A missing or mismatched choice cannot start a call. Changing
Settings cannot redirect an active session; there is no provider fallback.
A failed discovery read or an expired hint must not disconnect an authorized
call. Recheck the exact model and surface for new work. A successful response
withdrawing the active choice, an opt-out or account retirement ends the call.

On iPhone and Android, connecting **with mic** checks microphone permission before
connecting. On Web and connected Electron it checks permission after the
session is ready. Capture starts only with permission and a ready session.
Automatic reconnection leaves both sensors off. The standalone Lab offers
**Share camera with …** as a separate action for a connected provider with
[negotiated camera input](#optional-camera-input).
Floating calls also offer **Share camera** when available. Navigation, opening
chat or presenting a blocking dialog stops sharing. The conversation can
continue; resuming it does not grant camera access again. When chat is closed,
only the caption subscribes to message changes. Fresh reply captions appear
even while sharing; silence, tool rows and image receipts are not messages.
Closing chat must not replay a previous caption, including later deltas for
that message ID.

For floating calls, choose **Assistant tools** in Beta settings. Changes apply
to the next connection. The standalone Lab has a separate selection:
expand **tools selected** before connecting to choose from 12 client actions
and eight server reads. Search by name, identifier, description, or execution
owner. **Select all** and **Select none** apply to the full catalog. The picker
stays searchable and read-only during a session. The floating panel negotiates
the selected capabilities at connection time. Their availability follows the
focused page, visible material, and confirmed results. Reattachment keeps the
same capability set. **Select none** sends an empty tool catalog and no learning
snapshot. `read_context` controls sharing of the page, text, and selection.
Historical data and longer source passages are read on demand by their tools.

For provider-free QA, open the standalone Lab, stay disconnected, and expand
**Try a tool without connecting**. Each of the 20 tools displays its prerequisites.
**Open a result** uses a passage or report from a preceding check. Inspect the
result beside the action or expand the full receipt in **Conversation**. Server
reads use authenticated `POST /api/assistant/v2/query` or the fixture’s
`POST /api/_fixture/assistant/v2/query`. Running a tool here
uses local client dispatch or the authenticated query with no device capture.
`save_word` writes to Study Basket. Reopen Study Log or read the authenticated
Study Basket API to verify persistence.

In an explicitly authorized live session, ask to open a saved passage. **Conversation** shows **You · Microphone** and
the input transcript when available. The provider’s audio replies, streamed
text and tool calls appear in the same history. Audio-only turns have a label,
not a stored recording. Tap `find_highlight` or `open_destination`
to expand its **Input** (arguments) and **Output** (result, including failures).
Server tools are shown the same way but never executed by the client. Cross-check against the Lab’s player, displayed sentence, dictionary, vocabulary, or dated report, not the receipt alone. With the camera off, history uses the main area. Sharing the camera fills
that area with the live preview; the same scrollable history floats over its lower
edge on a translucent panel. Stopping the camera restores full-height history.
Back and the connection status are at the top. On iPhone and Android the
bottom bar has independent speakerphone, microphone, camera and hang-up controls.
GPT-Live’s output mute stays beside the message input. Call audio normally
uses the earpiece or selected headset.
Tap Speaker to use the loudspeaker; tap again to return to normal routing.
Its highlight follows the actual output, not microphone permission. After a
reconnect or capture failure, tap **Turn on microphone** to resume capture.
On other clients the first button is still the microphone. Audio and camera controls are disabled while
connecting or reconnecting. Hang-up can cancel
either wait or end a connected call. The larger preview does not change the JPEG
or send cadence. History follows new turns at the bottom. When reading
older content, **Jump to latest** floats over the history without resizing it.
Swiping against the bottom, or opening a receipt that still fits, does not show
the button. Returning to the end resumes following. An unexpected disconnect
stops both sensors but leaves the answers and tool receipts on the page until the next
conversation or exit. A tool without a result
is marked unconfirmed, not replayed. Ending the conversation clears its trace and admitted destinations. Leaving or backgrounding the Lab releases the mounted lesson; neither action undoes a saved word.

Mobile Gemini requests [40 ms microphone packets](https://aistudio.google.com/docs/live-api/best-practices#streaming-guidelines)
(640 mono PCM16 samples at 16 kHz, 1,280 bytes). This is audio duration, not
an exact callback interval. Android shortens the blocking `AudioRecord` read
without shrinking recorder capacity. iOS uses a Voice I/O sink and drains its
preallocated buffer on the call queue, converting to PCM before packetization.
Other providers and older native clients keep their existing capture path.
Web and Electron use the same Web Audio worklet with 40 ms buffers and
resampling to 16 kHz when needed. Do not hold audio for the camera or split
already-delayed 100 ms callbacks.

On iOS, `MobileLabAudio.ios.ts` uses the local `NoQuitLingoAssistantAudio` module.
Speaker routing belongs to the call, not the microphone. Preparation activates
the route without starting an engine. The first reply or microphone request
starts I/O. During capture, one voice-processing engine handles both the input
and the assistant's PCM player. Show the mic as on only after the first
processed frame. Never send raw mic input if Voice I/O stops or is bypassed.
A failed capture leaves the call open for mic retry and, when supported,
typing if output is available. Revoking microphone permission still ends the conversation.
Interrupt and drain reports count played buffers, not scheduled bytes.
During processed loudspeaker capture, `CallPlayback` suspends automatic mic
gain only while its player is running. It restores gain on drain, interruption,
or route change only if it previously disabled it. Voice I/O stays enabled.
`PlaybackEcho` uses confirmed slices as a short, on-device reference for
residual echo. It compares spectral peaks at a common delay and checks for
independent speech, including changes in energy across frequency bands.
For 40 ms packets it includes 20 ms of preceding mic samples for analysis
only. Echo suppression still requires a match in the new packet.
Only matched echo is replaced with equal-duration silence. Never mute the mic
for the whole reply. Drop the reference when leaving speaker capture or
restarting the graph.

For OpenAI Realtime, Android reports speakerphone only when the running
capture stream confirms the loudspeaker; iOS also requires voice processing.
The controller sends `input.route` before the first mic packet of each capture
and before the next packet after a change. It does not switch hardware or grant
capture. The backend accepts this boolean only for mobile Realtime sessions
with audio enabled. It requests `far_field` noise reduction on speakerphone
and clears it on route loss or return to the earpiece or a headset. Route and
tool updates share the ordered acknowledgement queue. A replacement starts
at the default; the next user mic start reports the route again. Do not infer
the route from the button press or the `mobile` platform.

To diagnose extra replies, count speech starts, distinct input commits,
response requests, tool continuations and playback items separately. OpenAI
Realtime requests a reply on commit, not transcription. Replaying one of the
last 64 committed item IDs on that provider connection does not request another
reply, even after transcription finishes. A blank microphone row means speech
was detected without visible words; it does not prove silence or echo.
A digital interruption mixed after capture tests the provider, not the phone’s
ability to pick up a human speaking over its loudspeaker.

Android uses the patched `expo-audio` capture stream and communication route.
Discard microphone buffers more than 600 ms behind the fastest observed delivery
and limit bursts to 600 ms of audio. Never queue stale input for replay after a
stall or mute. Turn-based playback uses the Expo playlist. For `continuous`
playback the Android `NoQuitLingoAssistantAudio` module feeds one streaming
`AudioTrack` with 24 kHz mono PCM16; older clients fall back to WAVs. Native
output uses voice-communication attributes, not an independent route selector.
With Speaker off, prefer a connected Bluetooth **call** device (SCO or BLE
headset), not a media-only A2DP sink. Prefer its matching recorder input
when unambiguous. Confirm `AudioRecord.routedDevice` after the switch, not
just the selected output. Speaker overrides automatic headset selection.
The startup/recovery lead adapts to packet lateness (320–540 ms). A deadline
releases short tails without a turn-end marker. Omit idle digital silence,
shorten excess silence when behind and preserve delayed speech in order.
The 30-second memory ceiling (1.44 MB mono PCM) is not a startup delay.
At the ceiling trim only unsubmitted excess, silence first. Mute, disconnect
and hang-up still cancel playback.
Changes to either native path require a new native build, not just a Metro
reload. Verify speaker routing and echo on a physical phone: a single greeting
followed by silence must yield one reply, and speaking over that reply must
still interrupt it.

The fixture allows one session per user and four per process, including calls
still opening. Live sessions expire after ten minutes **without conversation
activity**, not ten minutes after connecting. For full-duplex sessions, captions,
tool requests and supported typed input count; continuous PCM alone does not. Raw microphone
or camera samples alone do not renew the session. If Gemini omits an optional
token breakdown, the live fixture keeps the reply and skips the incomplete
usage receipt. Hosted metering is unchanged.

The standalone Lab binds its actual HTML or Expo player through
`packages/shared/src/assistant/lesson.ts`. The floating panel reads the Current
Activity Context through `packages/shared/src/assistant/activity.ts` and
executes client actions through `activityAssistant.ts`. Both use the v2 tool
contract and receipt journal. A client action reports success after its owning
reader, player, or Study Basket confirms the effect. The separate scripted
socket uses synthetic records.

- The server selects each model’s session profile in
  `app/services/assistant/configured.py`. On every `session.ready`, including
  reattachment, `packages/shared/src/assistant/mediaCapabilities.ts` combines
  that profile with the selected transport, device capabilities and provider
  behavior. Both the floating panel and Lab use it. Keep model IDs out of
  previews and audio callbacks. Continuous playback alone does **not** imply
  that audio packets arrive during silence.
- Android offers an optional `.ima` variant alongside each normal Assistant
  WebSocket subprotocol. Only an explicit server selection **and** a
  `continuous` profile change binary audio. Older peers and turn-based
  profiles keep raw PCM. Text, authentication, Lab scope and provider wires
  are unchanged. Each IMA ADPCM packet starts with a step index (0–88) and
  two little-endian PCM16 samples. Decode the remaining high-nibble-first
  codes starting from sample two. Tag 254 carries raw PCM, tag 255 a
  little-endian uint16 count of digital-zero samples. No codec history spans
  packets. Mic limits charge expanded 16 kHz PCM, not compressed payload size.
  On GPT-Live only, Android can send tag 255 for a whole mic block of at least
  40 ms with absolute peak ≤32 and RMS ≤8 PCM counts. This replaces very low
  noise with equal-duration silence. It does not skip packets, suppress speech
  during playback or change the local speech detector's input.
- Author wire models in `app/models/assistant/`. The API type generator also
  exports this WebSocket contract, builds a standalone runtime validator and
  derives public model-to-provider bindings from `app/assistant_config.py`. These
  bindings validate the recipient, not the operator's enabled list.
  Run `pnpm turbo gen:types` and check with `node scripts/generate-api-types.mjs --check`.
- The backend catalog selects trusted playbooks, limits, and execution owners.
  Highlight queries read the learner’s synced Reading Review entries, saved
  notes with quotes, and version-matching PDF highlights. Chapter and transcript
  reads can continue with a cursor
  bound to the source and version. `word_activity` reads the same account vocabulary
  history as the browser extension. Recent lookups follow `/api/vocabulary/logs`,
  and the ranking sums existing `lookup_count` values by word. The lookup log
  merges rapid repeats in the same source context. `due_review_words` reads
  eligible review targets, and `podcast_history` reads the learner’s recorded
  playback progress and completion.
  Opening a passage requires its source, revision, sentence, and visible location
  to agree. Recorded-time results use the inclusive dates and IANA timezone.
- `GET /_fixture/assistant-provider` returns `{"provider":"scripted"}` for the
  fixture's default receiver. This identifies the scripted path, not the separate
  opt-in live route. The fixture does not mount the product V2 API. Reattachment
  is bound to the originating mode.
- Routine sign-in renewal is **not** a reconnect. The live Lab uses authenticated
  `POST /api/_fixture/assistant/v2/renew` with the current `session.start` event ID.
  Only a later expiry for the same account, security version and attached socket
  can renew access and the credentials for subsequent learning reads. Never put
  credentials in assistant messages. Renewal keeps existing sensor choices and
  does not reset the conversation inactivity clock. Expired access is terminal.
- After a retryable **client** transport drop, all three providers allow
  12 seconds to reattach to the same in-memory session, pinned models and
  journal. A matching live Lab resume can arrive while the old reader is still
  forwarding a camera frame or audio. Allow up to five seconds for that reader
  to detach, never evict a connected owner, and keep both sensors off on resume.
  A terminal close must retire the conversation before announcing the failure
  so an immediate new Connect is not refused as busy. Reconcile committed
  receipts, not commands. After journal loss, show an unknown outcome for
  unconfirmed work. This is not **provider** recovery.
- OpenAI Realtime (`openai`) uses a backend WebSocket. Keep client PCM16 mono at 16 kHz in and
  24 kHz out; the adapter resamples input to 24 kHz. Interrupt by speaking or
  selecting **Interrupt**, including after generation while audio is queued.
  `playback.item` and `playback.report` associate the actual played duration
  with an opaque ID. Only the adapter maps that ID to an upstream item and
  truncates unheard audio. Never count received bytes as heard.
- An idle, attached OpenAI Realtime session can replace its upstream connection once
  after a transient drop or session expiry. This is not memory restoration:
  reapply the same profile, current tools and fresh permitted context only.
  Keep capture off. On a drop during input, a response, playback or uncertain
  tool execution, end the call rather than replaying anything. Verify
  interruption, receipt reconciliation and provider selection on each client
  before rollout; a provider-only probe cannot qualify device behavior.
- Check `recorded_study_time` against the **independently loaded report** opened by `open_destination`:
  both inclusive dates, IANA zone and recorded seconds must match the server
  receipt. Stop must withdraw the assistant-supplied period. For account isolation,
  distinguish switching servers with the same login from switching two distinct
  authenticated learners on one server. Hold a read during the switch and check
  both the old result channel and the new learner's screen.
- The live lab accepts microphone audio and optional camera images in one conversation. iOS plays 24 kHz mono PCM directly. Android turn-based sessions target 600 ms WAV segments. OpenAI Realtime starts with the first segment; Gemini 4 Live waits for 1,200 ms of audio. End-of-speech releases shorter replies. Mobile full-duplex playback targets 320 ms of startup audio (adaptive on Android) and drains short tails on gaps. Web and connected Electron schedule continuous PCM with up to 80 ms of startup lead. Both clients discard excessive backlog rather than replay stale speech. Earlier acoustic results are not proof of audio in the current lab. V1 keeps its existing playback defaults. To qualify audible
  output, use paced synthetic frames and a physical normal/reverse acoustic pair;
  do not substitute one large WAV, combine passing clips from different runs, or
  infer audibility from PCM counts. An OS permission-withdrawal check requires an
  actual grant change; track termination and backgrounding are separate checks.

### Gemini Live Duplex 1

`gemini-live-duplex-1` uses [Live Interactions over WebSocket](https://aistudio.google.com/docs/live-api/duplex#websocket-keepalive),
not the Gemini 4 Live turn-based protocol. Both share the Google grant. The
model offer and ready profile set `supports_text: false`: only offer Connect
with mic, keep transcripts, output mute and mic retry, and reject `input.text`.
Missing `supports_text` means typing is available. A muted mic sends no device
samples; the adapter supplies 16 kHz silence in 100 ms packets. Muting does
not stop duration billing. Hang up to end the interaction.

The profile uses `full_duplex`, `native` tools, `continuous` playback and
`camera_mode: continuous`. No microphone or camera is opened on reattachment.
After an explicit camera grant, check that an unchanged scene is sampled even
in silence and that stopping releases capture. Test overlapping captions by
speaking during a reply. Do not interrupt playback on local speech or wait for
turn terminals. A visual observation never authorizes an action.

The backend maintains page state and updates the permitted functions. Duplex
cannot accept mid-call text context: it must request `read_context` to inspect
the current selection. Actions require the same confirmed receipts as other
models. Only a provider drain notice allows a new connection to the **same**
interaction, after rechecking access. An unexpected drop does not start a new
interaction. Usage snapshots are cumulative; check final usage separately.

### GPT-Live (`openai_live`)

The server advertises `full_duplex`, `delegated` and `continuous` in
`session.ready.profile`. [GPT-Live](https://developers.openai.com/api/docs/guides/live)
handles simultaneous speech. Typed messages go directly to the
[Responses delegate](https://developers.openai.com/api/docs/guides/live-delegation).
Typed and spoken requests use the same negotiated subset of the 20 tools,
execution owners and receipts. A delegate answer is not evidence that GPT-Live
spoke it.
Use assistant `transcript.delta` captions for spoken output. Each speaker’s
`utterance_id` groups overlapping captions by session time. There is no per-turn
`response.done` or `speech.done` to wait for or synthesize.

For client acceptance, verify that both sides can speak at once and muting
output silences only local playback. Do not send `response.interrupt` or
`playback.report`: mute does not cancel work or truncate an upstream item.
Only the Responses delegate receives [camera images](https://developers.openai.com/api/docs/guides/live-delegation#add-images-and-visual-context).
A dropped upstream ends the conversation even when idle; do not replace it or replay work.
Check client reattachment separately, with the microphone remaining off.

With the microphone off the adapter paces the stream with silent PCM. Neither
that nor local mute pauses duration billing; hang up when finished. Count
Live duration separately from **each** Responses request, including sequential
calls to finish a tool exchange. On graceful close, `session.closed` confirms
finalization; its `usage.seconds` becomes `duration_ms`. Missing usage is
unknown, not zero. Do not sum cumulative snapshots or infer duration from PCM.

A cellular stall can release several seconds of 16 kHz microphone PCM at once.
GPT-Live socket admission starts with 96 KiB of credit, refills at 96 KiB/s
and banks at most 384 KiB. This is not a playback buffer. The adapter still
sends one 40 ms frame at a time. After a burst, a real-time pacer alone cannot
drain accumulated delay. Shorten runs of **digital zero** at the end of the
unsubmitted queue in 80 ms steps, retaining at least 240 ms of that pause.
This never speeds up the provider clock. Compare `queued_ms` across subsequent
turns and `silence_catchup_ms` to see the effect. Count emergency trimming
separately: if the queue still exceeds two seconds, keep the newest 600 ms
intact, shorten very quiet stretches in the older audio first,
then shed the oldest excess to leave at least 600 ms of headroom. Compare
`dropped_ms` with `quiet_dropped_ms` to see how much could not be recovered
by shortening quiet stretches. A client close handshake must not keep the
provider pacing or delay its final usage request.

For local GPT-Live dropout diagnosis, set `LIVE_ASSISTANT_DIAGNOSTICS=true`
in the backend `.env` and restart. The default is off; global `DEBUG` is not
required. Filter backend stdout for `assistant.live.`, `assistant.socket.closed`
and `assistant.provider_stream_ended`. Each `assistant.live.activity` covers
the last two seconds (also a final partial window). Compare `mic` (16 kHz
received), `upstream_mic` (24 kHz microphone samples actually written, excluding
silence padding), `provider_audio` and `client_audio` (completed socket writes).
Compare `mic_wire_bytes` and `output_wire_bytes` with the PCM byte totals to
measure payload reduction, not TLS/network throughput. Zero peak means digital
silence, not necessarily a stalled stream. Nonzero PCM
is not proof of speech; compare user and assistant caption counts. A completed
socket write does not establish device playback. Compare packet totals with
the phone before attributing losses to the player. For `client_write` failures,
check `client_write_ms` and `local_ping_timeout`: true means the server sent a
keepalive timeout close; missing or null is inconclusive. A generic 1006 alone
does not establish which end interrupted delivery. For camera questions,
`camera_written` counts a successful image item write. At `response_started`,
`camera_writes` counts writes since the previous response start and
`camera_age_ms` measures time since the latest write. Neither these timings
nor total `input_tokens` at completion prove image recognition. Never log media, transcript
text, identifiers, provider payloads or peer-supplied close reasons. Disable
the flag and restart when finished.

### Authorized synthetic provider check

Only with explicit approval to make **billable** calls, run one provider at a
time, for example:

```bash
uv run python scripts/diagnose_live_assistant.py --model gpt-live-1.2 --send-synthetic
```

Use `--model gpt-live-1.1` to check GPT-Live 1.1 on the same WebSocket path,
`--model gpt-realtime-2.1-mini` or `--model gpt-realtime-2.1` for Realtime,
or `--model gemini-4-live` for Gemini 4 Live. The
probe replaces `set_speed` with `read_context`, submits synthetic text and
returns three random words only in the single matching tool result. It requires
both the phrase in subsequent assistant captions and audio after the result.
For GPT-Live, all-zero PCM does not count. `calls` counts tool requests, not
Responses submissions. The diagnostic includes `backend_input_tokens` and
`backend_output_tokens` when reported.

GPT-Live stops as soon as it observes both signals, without using backend
text or inventing a turn terminal. It allows up to 50 seconds for the exchange
and a separate 20 seconds for close, even after timeout. Require `closed`,
`finalized` and a reported `duration_ms`; a local socket close alone or backend
token usage is not a Live usage receipt.

This checks the adapter, not product authorization, all 20 tools, audible
playback, client behavior or cost reconciliation. Check catalog clearing
(`tools=[]`) separately; a successful send alone does not prove the provider
applied it. Keep only the redacted summary, never transcripts, tool data,
provider handles, credentials, raw audio or SDK frames.

For voice-only Duplex, supply `--model gemini-live-duplex-1 --send-synthetic`
and `--synthetic-speech-wav prompt.wav` with a synthetic 16 kHz mono PCM16 WAV
(up to 15 seconds and 512 KiB) saying “Call read context now, then say only
the three words from the returned sentence in order.” Never supply learner
audio. The probe declares `read_context` at startup instead of sending a text
request. Check for a single tool call, the result in assistant captions,
non-silent output and reported duration. It does not test camera recognition.

Gemini 4 Live-only `--resume` requires a _post-tool idle checkpoint_ and recall of the
prior tool result after rotation. A real transport close **before the first turn**
can qualify renewal and fresh work on the replacement connection, but not retained
memory. After a tool result, if no fresh idle checkpoint arrives, stop on
transport loss; do not reuse a pre-tool handle, replay the tool or put its
result in the recall prompt. Report recall as **unverified**, not failed.

### Optional camera input

Camera sharing starts **off**. Clients with a capture runtime advertise
`camera_version: 2` for live calls. The server returns limits in `session.ready`
only when the selected model's session profile supports camera input. The
profile's `supports_camera` and the limits are capabilities, not permission.
After an explicit Share gesture, device permission and preview readiness,
`camera.start` must match the **connected** provider:

| Provider      | Camera permission                               | Destination                                                                                                   |
| ------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `gemini`      | `share_camera_with_google_for_session`          | Gemini Live                                                                                                   |
| `openai`      | `share_camera_with_openai_realtime_for_session` | [Realtime](https://developers.openai.com/api/docs/guides/realtime-conversations) user item with `input_image` |
| `openai_live` | `share_camera_with_openai_live_for_session`     | GPT-Live's vision-capable Responses delegate via `response.item.create`, never the voice frontend             |

Images are untrusted observations, not instructions. A frame alone never starts a
response. For GPT-Live a typed request, a spoken delegation or a valid tool
continuation runs the backend. The voice model does not receive the JPEG on this
WebSocket. After the first successful image write since the previous delegated
response started, send it one quiet `session.thinking.append` availability hint.
Further snapshots replace the view for visual questions without another hint
until the next `response.created`. Do not send `response.create` for a photo.
The voice model should delegate any request that depends on visual information,
including follow-ups and corrections, regardless of wording. Use the newest
available snapshot and distinguish a missing view from unreadable details.
Check the delegate's answer and what the voice model actually says separately.
Sharing does not affect tool selection.
Stopping prevents future sends but cannot recall already submitted images from
the active conversation. Reattachment and upstream replacement revoke the grant;
both require a fresh Share gesture.

Choose the intended receiver explicitly; the scripted identity endpoint does not identify a live provider. The Mobile lab needs a rebuilt dev client with `expo-camera` (a JS
reload does not install native modules). For Android, prebuild in an isolated staging directory with
`NOQUITLINGO_LINKED_DICTIONARIES_ACCEPTANCE=1`; check that the **built APK**
identifies as `com.noquitlingo.practice.linkeddev` before installing. An
existing normal native project does not change package ID merely because
Metro uses the acceptance flag. Leave the normal app and its grants alone.
Do not approve any system prompt on the user's behalf.

For a controlled Mobile check, open the [two-card camera target](../examples/assistant-v2/camera-target.html)
**as a local file on a separate screen**. Select either card; F11 hides the
browser chrome. The target has no scripts, external assets,
or device access. Use the mobile development route `/assistant-lab` or the floating mobile call.
Both send frames to the selected real provider; this is **not** a local-only frame test.

1. For independent, local-only camera acceptance, use a separate authorized QA client
   on the authenticated scripted socket (`/_fixture/assistant/v2/ws`) with
   `camera_version: 1` and the Gemini grant. Its `camera status`
   command reports zero frames before sharing, increasing counts while sharing, and a
   stable count after stopping. That receiver does not store images or call a model provider.
   If this manual check has not been performed, do not mark it passed.
2. After the independent check and explicit real-provider opt-in, connect to the
   intended provider **without mic** in Assistant Lab. Handle any permission/trust
   prompts yourself. Point at the synthetic card and choose **Share camera with …**,
   checking the provider name. The preview and **Stop sharing camera**
   control must remain visible. With the mic off, sharing should send just one frame.
   Turn the mic on. Ask which card is visible; then silently re-aim
   at the other card and ask again. Score the **first** answer, not a corrected follow-up.
   Repeat while interrupting a reply. Only the user operates the sensors.
3. Stop either input without ending the conversation. Check leaving, backgrounding,
   disconnecting, ending the conversation, and withdrawing permission separately.
   Reattachment must not restart a sensor. A sent frame cannot be recalled.

Web and Electron wait for a new video frame on each request, including in
the Lab. A `requestVideoFrameCallback` can still present buffered
video: accept only a finite `captureTime` after the request and no later than
the callback. Missing timestamps or a one-second timeout stop sharing rather
than falling back to a cached preview or a paint timestamp. This check does not
establish the physical exposure start. In the floating **Gemini 4 Live** call, an
eligible provider speech edge starts the request immediately. The initial
Share, cooldown and later samples still use the shared scheduler.

Android Assistant calls (floating and Lab) use the optional
`apps/mobile/modules/assistant-camera` preview across models. On iOS it is
used for floating Gemini calls and the standalone Gemini Live Duplex 1 Lab.
After a request, it waits for
a newer rear-camera frame rather than reading a cached preview or taking a
full photo. For floating Gemini 4 Live calls, when the upload slot is already
free, this native preview starts the opening request on the provider speech
event, before waiting for a UI timer.
Only provider-driven previews may opt in: a local speech edge must never start
image work on a microphone callback. Share, cooldowns and later samples still
use the scheduler. Android compares CameraX timestamps with elapsed realtime on
`REALTIME` cameras. It leaves the analysis output attached while sharing and
closes unrequested buffers without reading pixels or timestamps. On Android 13+
with full-range JFIF YUV and a compatible portrait crop, the requested frame is
rotated directly into the JPEG encoder's NV21 layout. Other layouts, color spaces
and oversized results use the bitmap encoder on the **same** exposure. Keep the
viewport crop exact: a one-row inset needs chroma interpolation, not rounding.
For clockwise ARM64 frames with compatible interleaved VU planes, the optional
`assistant_camera` library transposes eight-pixel tiles. Missing libraries or
unsupported layouts use the portable Kotlin packer. Compare the packed NV21
bytes on the same exposure when qualifying changes: the Android JPEG encoder
can produce different bytes across invocations with identical input.
Only successful Android encodes use an asynchronous main-looper message to avoid
waiting behind display synchronization. Still check request identity, visibility,
permission and deadline on main before resolving.

iOS attaches the frame delegate only on demand. It compares the sample timestamp
with the request and callback times on the same capture clock. When the sample
reports EXIF exposure time, also reject frames that arrived too soon for that
exposure to have fit since the request. Continue waiting under the original
deadline. This rules out known overlaps, not all possible overlap: presentation
time is not a verified exposure-start timestamp. Neither implementation writes a
file, opens an audio input or returns a frame after the one-second request deadline.

Older clients, Android cameras without a comparable clock and other iOS
sessions use the processed Expo photo path. Never switch paths after a failed
or revoked capture. Expo Android can report an open camera before the still
output is usable. Only an initial `ERR_IMAGE_CAPTURE_FAILED` can retry once
on that same view at the next scheduled slot, with fresh permission and
foreground checks. Resize oversized stills from the same exposure to fit
both negotiated limits. Both paths retain the
visible preview and system camera/microphone indicators. A JS reload alone
cannot install or update the native view.

Camera revision 2 always requires Share, permission and preview readiness.
Gemini Live Duplex 1 sends one JPEG on Share and then up to one per second,
even during silence, with one outstanding upload and no thumbnail comparison.
The other models use speech sampling (the default): one JPEG on Share; one fresh view at the first eligible slot on speech onset
(including barge-in); then changed views only, at most **one upload per second**
across triggers ([Gemini Live video](https://aistudio.google.com/docs/live-api/capabilities#send-video)).
On every client, OpenAI Realtime and Gemini 4 Live use provider speech events
for camera sampling and conversation history. Realtime supplies explicit speech
edges; its Interrupt button is not speech. Gemini uses
[`voiceActivity`](https://aistudio.google.com/api-reference/live#VoiceActivity)
start/end and interruption of a current reply, not an unmatched late terminal.
Both send microphone audio continuously while capture is on. Local volume
neither starts a turn nor pauses playback. A speech
onset requires audio sent within the last 900 ms; loss of input ends sampling.

GPT-Live uses local onset alone on every platform; neither its continuous output
nor its captions open a camera turn. Once speech ends, the client stops sampling:
no timer checks the silent scene, and assistant playback alone is not an image
trigger. A fresh share during speech also satisfies the opening request. There is
no motion sensor.

Android GPT-Live with negotiated `.ima` uses arriving audio (including silence,
even with local playback muted) to protect the mic from large camera uploads.
After a one-second gap, hold new samples and uploads until packets span a
second without another such gap. Recheck before sending; never buffer a photo
for later. A question that already ended does not trigger a catch-up image.
For 15 seconds after a gap, try a 320 px edge on large frames and use it only
when smaller. If audio is still stalled at the seven-second receipt deadline,
keep the same upload pending for up to seven more seconds, without resending.
An actual socket disconnect still ends sharing. Do not infer stalls this way
for turn-based models or other streams that can go quiet by design.

In speech mode the client compares a 16 × 12 thumbnail against the last **accepted** frame.
On Android's native path and the Web/Electron canvas path, only a mandatory
speech opening defers making that thumbnail until immediately after enqueue.
Generation is still synchronous:
keep the comparison pixels, not the JPEG or a callback, pending receipt. A
sampling failure there stops sharing but cannot retract the already sent frame.
Share and all change-detection probes still sample before send. The standalone
wire validator preserves Unicode code-point lengths; its build-time helper
avoids per-character JS loops for long strings without high surrogates (such
as base64). Never skip validation to improve image latency.
A receipt releases the one outstanding upload. If a slot is busy, take the _current_
view when eligible, not the picture that triggered the request. Discard work for an
ended turn or retired grant. A very short question can end before a slot opens;
never hold back the microphone to wait for a picture. Live calls use camera
revision 2 (at most one frame per second). Only the scripted Gemini fixture
accepts revision 1 (one frame per two seconds). Both revisions limit JPEGs to
640 px and 96 KiB; the backend validates and strips metadata before forwarding.

An accepted receipt confirms the backend completed a provider write, **not**
which frame informed that reply. A client can observe speech END and the first
assistant text and audio after that receipt even when the answer refers to the
previous scene.

The collapsed **Camera** rows in Conversation count actual sends, not preview
refreshes, skipped comparisons or tokens. They show elapsed time since Connect and
the gap since the preceding send. Expand for individual timestamps and receipts:
**Forwarded to …** confirms submission, not recognition; **Rate limited** is not a forwarded
frame. Each caption gives the **outgoing JPEG's** width × height in pixels and its
reduced aspect ratio, including after preview eviction. Android requests 640 × 480
(4:3, or 3:4 rotated); Web/Electron downscale the actual camera aspect ratio
to a maximum 640 px edge, without upscaling. The 16 × 12 comparison is **never**
sent or shown as the history image. By default one JPEG pixel maps to one physical
display pixel if the image fits; otherwise the preview scales down. **Fit to
width** can magnify it but cannot add detail. The server cleans and re-encodes the JPEG at quality 65
without resizing it, so the preview is not a byte-for-byte copy of provider input.

For the Android `expo-camera` 57.0.6 fallback, use processed `takePictureAsync` with
quality 0.6, `exif: false` and `skipProcessing: false`. Its JPEG encoder uses
quality 60. `PictureRef.savePictureAsync` on that version truncates 0.6 to zero
_before_ scaling, which can visibly degrade both the preview and the upload.

Only the four latest sent previews are kept in memory while sharing. Stopping
camera sharing or losing the connection clears previews. The conversation inspector
never saves a recording or an image history. For cost qualification compare provider-reported image/video input
tokens per minute under the same timed two-card scenario; missing usage is unknown,
not zero. The fixture suppresses logging.

This is not a hosted release path. Do not enable it by changing V1, consent,
pricing or usage enforcement.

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

`app/services/voice/realtime_caption/` serves Web and Mobile Contextual Lookup
`dictation` and Podcast Live CC `continuous` modes. Standalone dictionary search
and follow-up dictation use native Apple recognition on iOS only; Android/Web
dictation and Live CC
remain on the caption backend. See
[Contextual Lookup](contextual-lookup.md#voice-dictation).

- In the [shared capability response](api-client.md#backend-capabilities),
  `features.captions` describes continuous Live CC, `features.dictation` Web
  dictation and `features.lookup_dictation` the Fun-ASR-only Mobile route.
  Each offer carries its own `max_seconds`. The WebSocket still admits the
  requested mode independently.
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
- Assign `live_cc` and `dictation` independently in the
  [backend profiles](environment-configuration.md#speech-recognition-profiles).
  Both support Alibaba Fun-ASR, loopback Voxtral and iFLYTEK. No assignment
  means no route. The backend limits dictation with `REALTIME_CAPTION_MAX_SECONDS`
  and Live CC with `REALTIME_CAPTION_CONTINUOUS_MAX_SECONDS`. Only cloud
  WebSockets honor `REALTIME_CAPTION_USE_PROXY`.
- Provider protocols stay in adapters. Voxtral may use Base64 JSON upstream,
  Fun-ASR uses the DashScope task protocol, and Xfyun uses signed URLs plus paced
  binary frames; none are product protocols.
- Run the opt-in redacted smoke with
  `uv run python scripts/diagnose_realtime_captions.py --mode dictation` (or
  `--mode continuous` for Live CC). Run this only with authorization to send
  the fixture to the configured upstream; it bypasses product consent and usage
  admission and is not an end-to-end product check. It may report provider
  ID, event counts, and transcript presence only—not transcripts, secrets,
  signed URLs, or raw provider payloads.

Desktop builds profiles for its managed backend from its own provider
settings. Disabled domains must not inherit credentials or assignments from
the launching process or a dotenv file. Ordinary clients cannot select
providers or models.

### Recognition routes and permissions

The same destination and model drive the capability, recipient disclosure,
hosted usage check and actual connection. Discovery neither starts a session
nor checks the learner's grant. Hold the initiating grant across admission,
then recheck it before opening the provider and sending buffered audio.
Revoking and enabling again does not resume the earlier request.

**Podcast subtitles** is one choice covering Live CC and
[played-audio alignment](podcast-system-runtime.md#played-audio-transcript-alignment).
The latter requires an explicit `podcast_alignment` route with ordered word
times and a disclosed Live CC route. The saved choice records each purpose's
terms. Live CC alone does not authorize alignment added later. Dictation has
its own choice. Only qualified Fun-ASR routes can
receive Android lookup audio; iOS native Apple Speech remains independent.
These assignments never configure conversation or speech synthesis.

### Podcast Clip

The [Clip route](environment-configuration.md#podcast-clip-transcription)
uses one HTTPS request for the in-memory WAV after any tempo restoration.
Recheck the initiating Clip grant immediately before sending. Alibaba
Fun-ASR Flash and Deepgram Nova-3 may return timed spans; Alibaba Qwen
ASR Flash is text-only. No retry, WebSocket fallback or hosted spending
is allowed. The saved Clip choice is independent of the selected profile.
Clip follow-up questions require Text AI.

## Provider Notes

| Provider    | Stable integration notes                                                                                                                                              |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ElevenLabs  | Voice Lab uses raw endpoints for TTS, STT, sound generation, and speech-to-speech with `xi-api-key`.                                                                  |
| Deepgram    | Product TTS uses `/v1/speak`; batch STT uses `/v1/listen`; live experiments are proxied WebSockets. `websockets` 15.x uses `additional_headers`, not `extra_headers`. |
| Gemini      | Realtime conversation is normalized by `realtime_conversation/gemini.py`; browser and mobile clients never hold the key.                                              |
| DashScope   | Qwen TTS and Voice Lab keep `DASHSCOPE_API_KEY`. Alibaba recognition uses only the selected `aliyun` profile's workspace key.                                         |
| Xfyun RTASR | Keep app/access credentials on the backend. The adapter signs with HMAC-SHA1, sends 1,280-byte PCM frames every 40 ms, and emits the provider end marker on commit.   |

Diagnostics may log request ID, provider/engine/model identifiers, declared
capabilities, input length, queue delay, first-byte/total latency, byte count,
cancellation, and normalized errors. Never log learner text, transcripts,
reference audio, secrets, credentialed URLs, raw provider payloads, or local
paths.
