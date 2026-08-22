# Mobile Realtime Audio RNAA Spike Plan

**Status:** Android output, capture, and duplex feasibility passed on one physical device; iOS unverified
**Scope:** Mobile Voice Lab only; no Protocol V1 or learner-facing behavior change
**Decision:** Android feasibility is a Go for continued evaluation, not production adoption. Keep Expo/WAV as the default until the remaining hardware gates pass.

## Goal

Replace the realtime temporary-WAV playback path with an in-memory PCM audio session while preserving:

- provider-neutral Protocol V1;
- existing WebSocket authentication and lifecycle;
- canonical PCM16 mono formats;
- response/utterance IDs and stale-frame suppression;
- separate Interactive TTS, Conversation, Captions, and request-TTS product modules; and
- the current working implementation until its replacement passes Android and iOS hardware gates.

This plan does not build a general-purpose audio platform. It introduces one small product seam and uses Voice Lab to collect evidence.

## Product behavior

| Use case              | Realtime audio mode          | Initial migration order        |
| --------------------- | ---------------------------- | ------------------------------ |
| Interactive TTS       | Output only                  | First                          |
| Realtime Captions     | Capture only                 | After output proof             |
| Realtime Conversation | Full duplex                  | After output and capture proof |
| Request TTS           | Complete file/URL playback   | Unchanged                      |
| Podcast/Audiobook     | Existing media player/Media3 | Unchanged                      |

## Stable architecture

```text
Voice UI
  ├── Protocol V1 client
  │     ├── WebSocket/auth
  │     ├── provider-neutral events
  │     └── canonical binary PCM
  │
  └── RealtimeVoiceAudioSession
        ├── microphone capture
        ├── in-memory PCM playback
        ├── immediate local clear
        └── deterministic close
                 │
                 ├── RNAA adapter (spike candidate)
                 └── narrow native adapter (only if RNAA fails)
```

The UI and Protocol clients must not import RNAA, Expo Audio, AVAudioEngine, Oboe, or WebRTC types.

## Small Mobile interface

The initial interface supports only the lifecycle needed by current voice clients:

```ts
export type RealtimeVoiceAudioMode = "output" | "capture" | "duplex";

export interface RealtimeVoiceAudioCallbacks {
  onInputPcm?: (pcm16: ArrayBuffer) => void;
  onPlaybackChange?: (playing: boolean) => void;
  onError?: (error: Error) => void;
}

export interface RealtimeVoiceAudioSession {
  prepare(): Promise<void>;
  startCapture(): Promise<void>;
  enqueueOutput(pcm16: ArrayBuffer): void;
  finishOutput(): void;
  clearOutput(): void;
  close(): Promise<void>;
}
```

Format is negotiated once by construction, not repeated on every frame:

- capture output: PCM16 LE, 16 kHz, mono;
- playback input: PCM16 LE, 24 kHz, mono.

The implementation may maintain private session generations to reject callbacks after close, but those details do not become part of the product interface.

## Data paths

### Interactive TTS

```text
Protocol V1 24 kHz PCM16
  → RNAA AudioBufferQueueSourceNode
  → native audio output
```

No WAV header, temporary file, or AudioPlaylist is involved in the spike path.

### Conversation capture

```text
hardware microphone
  → RNAA recorder
  → normalize/downmix/resample when required
  → 16 kHz mono PCM16
  → existing RealtimeConversationClient
```

The first spike may perform conversion outside the realtime callback using existing pure helpers. Conversion moves further native only if device measurements show a real problem.

### Interruption

```text
user or Protocol interruption
  → clear the local PCM queue immediately
  → suppress stale response audio through the existing client
  → send the existing provider-neutral interrupt control message
```

Local silence never waits for provider acknowledgement.

## Implementation milestones

### Milestone 1 — Product seam

1. Add the small interface and a deterministic fake.
2. Test ordering, local clear, idempotent close, and stale callback rejection.
3. Keep current Protocol clients and routes unchanged.

### Milestone 2 — RNAA output-only Voice Lab spike

1. Pin `react-native-audio-api` in the Mobile package.
2. Implement direct PCM16-to-RNAA queued playback behind the interface.
3. Add an explicit Voice Lab selector/control for the experimental player.
4. Keep Expo/WAV as the default and learner-facing implementation.
5. Require a native Android rebuild before testing.

### Milestone 3 — RNAA capture-only spike

1. Add raw microphone callbacks.
2. Normalize to canonical 16 kHz mono PCM16.
3. Verify permission, foreground lifecycle, and repeated start/stop.

### Milestone 4 — Full-duplex hardware spike

Validate one audio session performing capture and playback together:

- Android communication mode/input preset and speaker/Bluetooth routing;
- iOS `playAndRecord`, `voiceChat`, and explicit voice processing;
- local queue clear during assistant output;
- echo leakage and double-talk;
- route changes, interruptions, background teardown, and repeated sessions.

### Milestone 5 — Backend decision

Choose RNAA only if both platforms pass and production does not require a long-lived core fork. If RNAA fails because of fundamental AEC, route, queue-clear, or lifecycle limitations, implement the same small interface with a narrow native backend.

### Milestone 6 — Product migration and cleanup

After both platforms pass:

1. migrate Interactive TTS;
2. migrate capture-only realtime features where useful;
3. migrate Realtime Conversation;
4. switch `/voice` only after Voice Lab validation;
5. remove realtime temporary-WAV playback;
6. remove the Expo Audio duplex patch only when no migrated realtime path needs it.

## Voice Lab verification

Voice Lab is the only initial runtime surface for the RNAA adapter. The tester should be able to compare the current and experimental paths without changing backend profiles or Protocol V1.

### Output-only checks

- first audio is audible;
- an utterance plays continuously without gaps or clicks;
- interrupt becomes silent promptly;
- a second utterance works after interruption;
- long text does not crash or leave stale audio;
- no realtime WAV files are created by the experimental path.

### Full-duplex checks

- microphone input continues while assistant audio plays;
- assistant audio is not materially transcribed as learner speech;
- learner speech during playback remains intelligible and interrupts correctly;
- speaker, wired, and Bluetooth communication routes work;
- backgrounding closes the session;
- repeated sessions do not lose microphone or speaker output.

## Android physical-device result

Validated on 2026-08-21 with a physical realme RMX3478 running Android 16/API 36 and a HUAWEI FreeClip 2 Bluetooth headset:

- the native development client builds and installs with `react-native-audio-api@0.13.3`;
- RNAA PCM output is audible, continuous, and has the expected speed and pitch;
- RNAA microphone capture produces canonical 16 kHz mono PCM and supports a continuous Gemini conversation;
- built-in speaker/microphone duplex no longer feeds material assistant audio back as learner transcripts;
- intentional learner speech during playback interrupts the assistant correctly;
- Expo/WAV and RNAA PCM both complete continuous replies on the built-in route;
- both engines select the connected Bluetooth communication route instead of pinning the built-in speaker;
- stopping an RNAA session during assistant output and immediately starting another session succeeds;
- queue clear, later output, repeated playback, and reconnect work without observed failure; and
- Expo/WAV remains the default comparison and learner-facing implementation.

The spike exposed package-level integration details that are now handled explicitly:

1. RNAA 0.13.3 defaults `AudioBufferQueueSourceNode.start()` to an offset of `-1` while its TypeScript guard rejects negative offsets. The adapter passes `start(0, 0)` and has a regression assertion.
2. The queue consumes one input sample per context frame and does not resample a 24 kHz `AudioBuffer` to a device-preferred 48 kHz context. The adapter creates its output context at the Protocol V1 rate of 24 kHz, preventing doubled speed and pitch, with a regression assertion on context construction.
3. The package's Android build assumes Git Bash is installed on `C:`. A small pinned package patch resolves `bash` from `PATH`, allowing the native build on non-default Windows installations.
4. RNAA's optional FFmpeg and external codec libraries are disabled through its Expo plugin because this spike only uses in-memory PCM. The native build passes without those unused binaries.
5. Duplex Android sessions must use `MODE_IN_COMMUNICATION`, `VOICE_COMMUNICATION` input/output attributes, and speech content type. Otherwise speaker output is recaptured and Gemini automatic VAD interrupts its own response.
6. `defaultToSpeaker` is a fallback, not an unconditional route override. Android 12+ selects an available Bluetooth SCO/BLE, hearing-aid, USB, or wired communication device before the built-in speaker; older Android versions use the SCO fallback path.
7. Android can change the communication device while a fresh Oboe stream is starting after rapid stop/restart. RNAA rebuilds the disconnected stream once when startup returns `ErrorDisconnected` rather than attempting to resume an unusable stream.
8. Expo Audio's Android publication normally resolves its prebuilt AAR. The pinned patch disables that publication path so the patched Android source is actually compiled into the application.

This establishes Android feasibility for output, capture, built-in duplex, Bluetooth communication routing at session start, barge-in, and rapid session restart on the tested hardware. It does not establish iOS behavior, wired routing, every mid-session route transition, other Android vendors, long-duration soak behavior, or production adoption.

## RNAA go/no-go rule

### Go

Use RNAA when:

- direct PCM playback is continuous and interruptible;
- capture and playback coexist reliably;
- Android and iOS voice processing is effective on target hardware;
- route changes and repeated sessions recover correctly;
- required configuration is in a stable release or a small upstreamable adapter; and
- no long-lived RNAA core fork is required.

### No-go

Move to a narrow native backend when:

- reliable AEC cannot be established;
- communication route ownership is unstable;
- queued output cannot be cleared promptly;
- input/output engines cannot form a dependable duplex path;
- route changes leave stale callbacks or dead sessions; or
- production would depend on a permanent RNAA core fork.

## Explicitly deferred

Do not add without measured need:

- playback-credit Protocol extensions;
- server PCM spooling;
- dynamic backend registry or runtime failover;
- a global native audio-session platform;
- WebRTC transport or software AEC;
- podcast/audiobook migration;
- generalized audio graph/effects APIs; or
- laboratory-grade automated acoustic infrastructure.

## Completion gate

The working Expo/WAV path remains available until:

- Android physical-device checks pass;
- iPhone physical-device checks pass;
- output-only, capture-only, and duplex modes pass;
- interruption, background, route, and repeated-session checks pass;
- Mobile tests, typecheck, lint, and native build checks pass; and
- the user confirms the Voice Lab behavior.

Current gate status:

- Android core feasibility: passed on the physical device and headset listed above;
- iPhone physical-device gate: unverified because no test device is currently available;
- broader route/lifecycle matrix: partial; wired audio, arbitrary mid-session route changes, background/interruption behavior, other vendors, and extended soak remain release-qualification work;
- production migration: not approved; `/voice` stays on Expo/WAV and RNAA stays opt-in in `/voice-lab`.
