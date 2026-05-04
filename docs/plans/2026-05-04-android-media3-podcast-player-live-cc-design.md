# Android Media3 Podcast Player And Live CC Design

## Context

Mobile Podcast `Live CC` needs realtime captions during ordinary podcast playback. The realtime-caption upstream currently receives JSON `input_audio_buffer.append` messages whose `audio` field contains base64 encoded `PCM16 little-endian / 16 kHz / mono` chunks over the existing `/api/realtime-captions/ws` proxy.

The current Android workaround uses a local Expo module (`apps/mobile/modules/lumora-live-pcm`) that opens the playable audio URI with `MediaExtractor + MediaCodec`, decodes PCM, and mirrors the normal `expo-audio` podcast player's pause/resume/seek/rate state. This works best for downloaded/local files. Remote URLs remain fragile because the player and caption decoder open and buffer the same source independently.

`expo-audio` Android sampling is not suitable for ASR because it is Visualizer-backed waveform data rather than decoded PCM. Third-party microphone/PCM playback modules also do not solve the core problem because they cannot tap the current podcast player's decoded audio.

This design replaces the Android normal podcast playback stack, not just the caption sampler. The success criteria are stable playback parity and stable realtime PCM capture from the same media pipeline.

## Decision

Android normal podcast playback will move to a first-party Expo module backed by Media3/ExoPlayer. The Android player becomes the source of truth for podcast playback state, media timeline, cache reads, and realtime-caption PCM.

The Android player lifecycle will be owned by a `MediaSessionService`-backed native service. The Expo module is a controller, bridge, and event emitter; it must not be the long-lived owner of `ExoPlayer`. Playback should survive Activity/React context recreation when Android background playback semantics require it.

`Live CC` will tap decoded PCM from the same Media3 playback pipeline that produces user playback audio. During Live CC, audio offload, tunneling, passthrough, or direct output paths that bypass decoded PCM are disabled. V1 may disable podcast audio offload globally until the player is stable.

The production Android playback switch is gated by a Phase 0 technical spike proving stable PCM + media timestamp capture across local/remote sources, pause/resume, seek, playback rate changes, source changes, buffering, and format resets.

The existing JS realtime-caption WebSocket controller remains the v1 transport boundary. Native emits already-resampled PCM16 base64 chunks to JS, and JS sends the existing upstream JSON append/commit protocol. Android v1 Live CC is only guaranteed while the podcast screen/app JS runtime is active; background playback can continue without background Live CC.

The current `lumora-live-pcm` side decoder remains as a feature-flag fallback until Media3 playback and Media3 Live CC have reached parity.

## Goals

- Use a single Android playback pipeline for user audio and Live CC input.
- Remove remote-source drift caused by separate player and caption decoders.
- Keep UI-level podcast playback APIs stable through `AudioService`.
- Preserve existing iOS behavior initially while leaving room for a matching AVFoundation implementation later.
- Support remote, cached, and downloaded podcast audio through one Android Media3 stack.
- Preserve Android background playback, media notification, lock-screen controls, media buttons, and audio focus behavior when switching playback stacks.
- Keep Live CC output ephemeral; do not persist it as canonical transcript segments.
- Keep feature-flag fallback to the existing Android path until parity is proven.

## Non-Goals

- Rebuild iOS playback in the first Android-focused phase.
- Replace Intensive Listening transcript-backed playback.
- Play podcast audio as PCM through a JS-managed queue.
- Use Android `AudioPlaybackCapture` as the primary solution.
- Depend on `expo-audio` Android sampling for ASR.
- Merge every existing offline-download behavior into Media3 cache in the first migration step.
- Run Live CC reliably in the background while the v1 ASR WebSocket sender remains in JS.
- Add native ASR WebSocket sending in the first Media3 migration.

## Architecture

```text
AudioService
  -> Media3PodcastBackend (Android)
       -> LumoraPodcastPlayer Expo module
            -> controller + event bridge
            -> binds/commands LumoraPodcastPlaybackService

LumoraPodcastPlaybackService : MediaSessionService
  -> owns ExoPlayer
  -> owns MediaSession + media notification + media button handling
  -> owns CacheDataSource / SimpleCache singleton
  -> owns custom AudioSink / PCM tap ring buffer
  -> owns native downmix/resample/chunk/base64 worker

AudioService
  -> ExpoAudioPodcastBackend (iOS/non-Android first)
       -> current expo-audio path
       -> future AVFoundation native player/tap
```

The Android player still plays normal podcast media files (`mp3`, `m4a`, `aac`, remote URLs, local files). PCM is copied as a side channel for ASR. User playback remains normal ExoPlayer audio output, not `AudioTrack` playback of JS-supplied PCM.

The service owns long-lived playback. The Expo module exposes command methods, event subscriptions, and status queries. If React Native reloads or the Activity is recreated, the module should reconnect to the service and rehydrate JS-visible state from the service instead of creating a second player.

Feature-flag fallback must ensure only one Android media player/session is active at a time. Switching between `expo-audio` and Media3 must unload/release the inactive backend to avoid duplicate notifications, duplicate lock-screen sessions, or controls targeting the wrong player.

## Native Android Components

Create an Android-first Expo module, tentatively named `LumoraPodcastPlayer`, and a native playback service, tentatively named `LumoraPodcastPlaybackService`.

Service responsibilities:

- Own the `ExoPlayer` instance, `MediaSession`, cache singleton, and PCM tap worker.
- Expose foreground-service media playback through `MediaSessionService`.
- Register the Android service with `foregroundServiceType="mediaPlayback"`.
- Handle media notification, lock-screen/media button controls, headset unplug/noisy events, audio focus, interruptions, route changes, and service teardown.
- Keep playback state queryable after Activity/React context recreation.

Expo module responsibilities:

- Bind to or command the service.
- Expose TypeScript playback and Live CC APIs.
- Normalize native events to the `AudioService` backend interface.
- Avoid owning the long-lived player lifecycle.
- Provide Android-only implementation plus safe no-op/unavailable behavior on unsupported platforms.

Manifest/config-plugin responsibilities:

- Register the Media3 playback service and required foreground-service/media permissions.
- Preserve development cleartext behavior only where existing mobile config allows it.
- Avoid two active Android media session services for the same podcast playback path.
- Keep `expo-audio` available for iOS and fallback paths until Android Media3 parity is proven.

## Native Module Contract

Core playback API:

```ts
type PodcastPlayerSource = {
  uri: string;
  episodeId?: number;
  sourceKey?: string;
  cacheKey?: string;
  headers?: Record<string, string>;
  title?: string;
  artist?: string;
  artworkUrl?: string | null;
};

type PodcastPlayerLoadOptions = {
  startPositionSeconds?: number;
  playbackRate?: number;
  shouldPlay?: boolean;
};

load(source: PodcastPlayerSource, options?: PodcastPlayerLoadOptions): Promise<void>;
play(): void;
pause(): void;
seekTo(seconds: number): Promise<void>;
setPlaybackRate(rate: number): void;
unload(): Promise<void>;
getStatus(): Promise<PodcastPlayerStatus>;
```

Playback status event:

```ts
type PodcastPlayerStatus = {
  sourceGeneration: number;
  sourceKey?: string;

  currentTime: number;
  duration: number | null;
  bufferedTime?: number;
  bufferedPercentage?: number;

  playWhenReady: boolean;
  playbackState: "idle" | "buffering" | "ready" | "ended";
  playing: boolean;
  isBuffering: boolean;
  isLoaded: boolean;
  didJustFinish: boolean;
  playbackRate: number;

  error?: {
    code: string;
    message: string;
  };

  eventMonotonicTimeMs: number;
};
```

The expanded status is required because `playing` and `isBuffering` alone do not describe Media3's state machine well enough for `AudioService` session tracking, initial playback confirmation, seek handling, finish detection, and Live CC generation management.

Live CC tap API:

```ts
type LiveCaptionTapOptions = {
  chunkDurationMs?: number; // default: 200ms
  outputSampleRate?: 16000;
  maxLeadMs?: number; // default: 750ms
};

startLiveCaptionTap(options?: LiveCaptionTapOptions): Promise<void>;
stopLiveCaptionTap(): Promise<void>;
```

PCM chunk event:

```ts
type LiveCaptionPcmChunk = {
  sourceGeneration: number;
  tapGeneration: number;
  seq: number;

  audio: string; // base64 PCM16 LE
  mediaStartTime: number;
  mediaEndTime: number;

  sampleRate: 16000;
  channels: 1;
  encoding: "pcm16le";

  estimatedAudibleAtMonotonicMs?: number;
  queueLeadMs?: number;
};
```

Discontinuity event:

```ts
type LiveCaptionTapDiscontinuity = {
  sourceGeneration: number;
  tapGeneration: number;
  reason:
    | "seek"
    | "source-change"
    | "rate-change"
    | "buffering-reset"
    | "format-change"
    | "tap-restart"
    | "overflow";
  mediaTime: number;
};
```

Any source change, seek, format reset, tap restart, queue overflow, or non-continuous rate/timeline reset creates a new `tapGeneration`. JS must drop stale chunks and stale ASR deltas from old generations. Unless the discontinuity is explicitly known to be continuous, JS should restart the realtime ASR session or at least commit/clear the current partial before accepting new-generation audio.

The native module should emit already-resampled `PCM16 / 16 kHz / mono` chunks. JS should not receive large Float32 arrays for Android Media3 Live CC. The existing JS controller needs a union input path so legacy `AudioSample` frames and Media3 pre-encoded PCM chunks can coexist during migration.

## PCM Tap Strategy

Phase 0 must validate the tap before production playback migration. The spike should use Media3 playback with local and remote sources, a custom audio sink path, and a fake ASR receiver to prove that emitted chunks are continuous, timestamped, and not duplicated.

Preferred implementation is a custom `DefaultRenderersFactory.buildAudioSink()` that wraps `DefaultAudioSink` with a narrow `AudioSink`/`ForwardingAudioSink` layer. The wrapper can observe `handleBuffer(buffer, presentationTimeUs, encodedAccessUnitCount)` and forward to the delegate sink. An `AudioProcessor` or `TeeAudioProcessor` can be used only if Phase 0 proves it provides enough timestamp semantics for media timeline alignment.

Do not copy the whole `ByteBuffer` on every `handleBuffer()` entry. `AudioSink.handleBuffer()` can partially consume a buffer and advance its position. If the downstream sink does not fully consume the buffer, the same buffer can be passed again. Copying the full remaining buffer before delegation risks duplicate ASR audio.

The wrapper should copy only the bytes actually consumed by the delegate in this call:

```kotlin
override fun handleBuffer(
  buffer: ByteBuffer,
  presentationTimeUs: Long,
  encodedAccessUnitCount: Int,
): Boolean {
  val startPos = buffer.position()
  val duplicate = buffer.duplicate()

  val fullyHandled = delegate.handleBuffer(buffer, presentationTimeUs, encodedAccessUnitCount)

  val endPos = buffer.position()
  if (endPos > startPos) {
    duplicate.position(startPos)
    duplicate.limit(endPos)
    copyConsumedRangeToRingBuffer(
      duplicate.slice(),
      startPos,
      endPos,
      presentationTimeUs,
    )
  }

  return fullyHandled
}
```

Timestamp mapping rules:

- Treat `presentationTimeUs` as the timestamp for the buffer's media start, then derive consumed range start/end from consumed byte offset, sample rate, channel count, and bytes per frame.
- Phase 0 must verify whether repeated partial consumption of the same buffer receives the original timestamp or an adjusted timestamp.
- If the timestamp is not adjusted by Media3 for partial consumption, native code must track the buffer-relative consumed offset and derive `mediaStartTime` / `mediaEndTime` itself.
- Seek/source/format/tap resets must clear old buffered PCM and increment `tapGeneration`.

Tap placement should favor ASR quality over exact post-processing fidelity:

- Feed ASR original decoded PCM where possible.
- Follow user playback speed through pacing and media timestamps.
- Do not require ASR input to include ExoPlayer time-stretch/pitch-correction output unless future testing proves it improves captions.

Audio output constraints:

- Disable offload for podcast playback in v1, or at minimum while Live CC is active.
- Disable tunneling and passthrough/direct output paths that bypass decoded PCM when Live CC is active.
- Require a PCM path for the tap. If PCM cannot be observed, Live CC should become unavailable for that source rather than emitting misleading captions.

Threading rule:

```text
Audio render callback:
  copy consumed PCM bytes and timestamp metadata into a bounded native ring buffer only

Worker thread:
  downmix
  resample to 16 kHz
  chunk
  base64 encode
  pace against playback clock
  emit JS events
```

Do not do WebSocket I/O, JS bridge work, base64 encoding, or heavy resampling directly on the audio render thread.

Pacing rule:

- The tap observes PCM before users hear it because AudioTrack and ExoPlayer have buffering ahead of audible playback.
- The worker should send ASR audio according to player playback clock, not as fast as decode produces PCM.
- Initial target: allow ASR input to lead audible media position by roughly `250-750ms`.
- If queue lead exceeds `maxLeadMs`, pause ASR emission while keeping bounded buffered audio.
- If chunks lag too far behind playback or the ring buffer overflows, emit an `overflow` discontinuity, increment `tapGeneration`, clear old PCM, and restart/clear ASR state in JS.

## Backpressure And Live CC Lifecycle

The native ring buffer and JS event bridge must be bounded.

Initial policy:

- Default chunk size: `200ms` of `PCM16 / 16 kHz / mono`.
- Native ring buffer: enough for short buffering jitter, for example `5-10s`, with explicit overflow counters.
- JS should ignore chunks whose `sourceGeneration` or `tapGeneration` is stale.
- If the WebSocket is not open yet, do not accumulate unbounded chunks for JS.
- If the app leaves the podcast screen, stop Live CC and close the ASR session; playback may continue through the service.
- If the app backgrounds while WebSocket sending remains JS-owned, stop Live CC in v1 rather than promising background captions.

Pause, seek, and source-change rules:

- Pause stops ASR emission. The tap may keep running internally only if it does not emit audio while paused.
- Resume restarts pacing from the current playback clock.
- Seek clears buffered PCM, emits a discontinuity, increments `tapGeneration`, commits/clears ASR partial state in JS, and resumes after the new position is stable.
- Source change increments `sourceGeneration`, clears all tap state, and drops old ASR deltas.

## Caching And Downloads

For remote podcast playback, the Android module should use Media3 cache primitives (`SimpleCache`, `CacheDataSource`) rather than a localhost HTTP proxy in the long-term design.

Initial cache rules:

- Remote playback reads through `CacheDataSource` and naturally writes playback cache.
- `SimpleCache` must be a singleton for its directory. Only one instance may use a given cache directory at a time.
- The cache directory must be dedicated to Media3 playback cache because `SimpleCache` manages and can delete files in its directory.
- Use a `DatabaseProvider` for the cache index.
- Use an explicit bounded evictor, initially LRU.
- Suggested v1 directory: `<app cache>/media3/podcast-playback-cache`.
- Suggested v1 limit: configurable, default in the `512MB-2GB` range based on device/storage policy.
- Downloaded episodes may still pass local file URIs from the existing download system.
- Existing podcast download UX and download badge remain owned by current stores until a separate cache/download unification plan is written.

Cache key rules:

- Prefer stable episode identity plus content version/etag where available.
- Do not use volatile auth query params as the only cache identity.
- Include active account/backend scope in the cache namespace or key when the same episode id or URL could exist across different accounts/backends.
- If only URL identity is available, canonicalize it carefully and avoid stripping parameters that change content.

Longer-term unification can merge playback cache, temp Live CC cache, and explicit offline downloads, but that is a separate migration.

## AudioService Adapter Boundary

`AudioService` should hide platform playback differences from `apps/mobile/app/podcast/player.tsx`.

Proposed internal split:

```text
AudioService
  -> PodcastAudioBackend interface
       playEpisode(...)
       pause()
       resume()
       seek(...)
       setRate(...)
       unload()
       getStatus()
       startLiveCaptionSampleStream(...)

  -> ExpoAudioPodcastBackend for iOS/non-Android and Android fallback first
  -> Media3PodcastBackend for Android feature-flag rollout
```

The UI should keep using existing high-level calls where feasible:

```ts
audioService.playEpisode(...);
audioService.pause();
audioService.resume();
audioService.seek(...);
audioService.setRate(...);
audioService.startLiveCaptionSampleStream(...);
```

Android `startLiveCaptionSampleStream` will subscribe to `LumoraPodcastPlayer` PCM chunk events when Media3 Live CC is enabled. Before full parity, the feature flag can fall back to the existing `lumora-live-pcm` side decoder. The fallback path must unload or disable Media3 playback first if it would otherwise create duplicate active playback state.

Adapter behavior that must remain stable:

- `usePodcastStore` playback state, buffering state, position, duration, and playback rate.
- v2 podcast session tracking heartbeat and final `end` semantics.
- Local scoped podcast position persistence.
- Downloaded-file preference over remote URL where the current scoped download exists.
- Lock-screen metadata parity.
- Resume rebuild behavior after stale/native playback failures.
- No-history route and podcast screen Live CC UI behavior.

## JS Realtime Caption Boundary

V1 keeps WebSocket sending in JS to reuse the existing `MobileLiveCaptionController` and `/api/realtime-captions/ws` proxy. Native emits PCM chunks; JS converts those events into upstream JSON messages.

Required controller changes:

- Accept legacy Float32 sample events and Media3 pre-encoded PCM16 base64 chunk events during migration.
- Bypass JS mix/resample/PCM conversion for Media3 chunks because native already emits `PCM16 / 16 kHz / mono`.
- Drop chunks and ASR deltas from stale `sourceGeneration` or `tapGeneration`.
- Commit/clear/restart ASR state on discontinuity unless explicitly marked continuous.
- Stop Live CC when podcast screen unmounts, source changes, or app background semantics make JS WebSocket delivery unreliable.

Native WebSocket sending remains a later option. Do not combine native player migration, PCM tap, cache migration, and native ASR WebSocket migration in the same phase.

## iOS Compatibility

The TypeScript contract should be cross-platform even though implementation is staged.

Short term:

- iOS continues using the current `expo-audio` playback and sampling path.
- Android uses `LumoraPodcastPlaybackService` + `LumoraPodcastPlayer` behind a feature flag.

Long term:

- Implement the same module contract on iOS using AVFoundation.
- Candidate iOS primitives include `AVPlayer`, `AVAudioEngine`, audio node taps, or an AVFoundation playback graph that exposes PCM buffers and timeline information.

This keeps the product/API architecture compatible while acknowledging that Android Media3 and iOS AVFoundation do not share native implementation code.

## Migration Plan

### Phase 0: PCM tap feasibility spike

Implement a native-only or minimal-module spike before switching production playback.

Scope:

- Load and play local `mp3`, `m4a`, and `aac` fixtures.
- Load and play representative remote podcast URLs.
- Build Media3 with a custom audio sink wrapper.
- Capture PCM + `presentationTimeUs`.
- Resample/downmix to `PCM16 / 16 kHz / mono`.
- Emit chunk metadata to a fake receiver or JS test harness.
- Verify pause/resume/seek/rate/source changes and offload-disabled behavior.

Acceptance criteria:

- Local and remote playback remain audible and stable.
- Captured chunks are `PCM16 / 16 kHz / mono`.
- Chunk `mediaStartTime` / `mediaEndTime` are monotonic per `tapGeneration`.
- Seek/source/format reset increments generation and clears old chunks.
- No duplicate chunks from partial buffer consumption.
- Render-thread work is bounded to copy-only behavior.
- ASR fake receiver sees continuous chunks without obvious gaps or duplicates.

Validated Phase 0 findings from the Android dev-client spike:

- A temporary Expo module (`LumoraMedia3PcmSpike`) can play podcast audio through Media3 and emit realtime-caption PCM from the playback pipeline.
- The old `expo-audio` player must be paused while the spike player is active, then restored to the latest Media3 position when CC stops; double playback causes invalid verification.
- `AudioSink.handleBuffer()` receives timestamps with Media3 `outputStreamOffsetUs` applied. The tap must subtract the current output stream offset before emitting `mediaStartTime` / `mediaEndTime`; otherwise a position near `6s` can appear as `1000006s` and fill the progress bar.
- Copy only the byte range actually consumed by the delegate sink after each `handleBuffer()` call. Do not copy the full remaining buffer before delegation.
- Keep render-thread work to copy + enqueue. Downmix/resample/base64 work belongs on the tap worker.
- Native should aggregate PCM into about `100ms` chunks (`1600` frames at `16 kHz`) before emitting to JS. High-frequency tiny chunks overload the bridge/WS path, delay ASR, and make the CC cancel button feel stuck.
- Clear queued and pending PCM whenever `sourceGeneration` or `tapGeneration` changes, including flush, format reset, seek, and source changes.
- `transcription.done` from realtime ASR means one caption segment completed, not that Live CC should stop. The controller must keep the session alive until the user explicitly disables CC.
- AndroidX Media3 unstable API usage in Kotlin should use `androidx.annotation.OptIn(markerClass = [UnstableApi::class])`, not Kotlin `@OptIn(UnstableApi::class)`.

Remaining Phase 0 measurements before Phase 1:

- Run the fixture matrix across local `mp3` / `m4a` / `aac` and representative remote podcast URLs.
- Record drift thresholds for local and remote playback after subtracting `outputStreamOffsetUs`.
- Measure render callback copy time and bridge event rate on at least one low-end Android device.

### Phase 1: MediaSessionService playback parity

Create the Android playback service and Expo module controller for playback only.

Scope:

- Implement `load/play/pause/seek/setPlaybackRate/unload/getStatus`.
- Emit playback status and error events.
- Keep Live CC tap disabled in production path.
- Own playback through `MediaSessionService`, not the module object.
- Implement media notification, lock-screen controls, media buttons, audio focus, noisy/headset unplug handling, background playback, and service teardown.
- Reconnect JS/module state after Activity or React context recreation.

Acceptance criteria:

- Ordinary playback, seek, pause/resume, rate, progress sync, lock-screen controls, media notification, and background behavior match or exceed the current Android path.
- Existing podcast session tracking behavior remains unchanged.
- Only one active podcast media session exists during Media3 playback.

Phase 1 first implementation slice:

- The Phase 0 spike now registers `LumoraMedia3PcmSpikePlaybackService : MediaSessionService` in the Android manifest.
- `ExoPlayer`, `MediaSession`, player listener, and PCM tap ownership moved from the Expo module object into the service.
- The Expo module now acts as a controller/bridge for `start`, `pause`, `resume`, `seek`, `setPlaybackRate`, `getStats`, and `stop`.
- The service is currently used only by the Android dev Live CC spike path; normal Podcast playback still stays on `expo-audio` until full parity is implemented.
- The service starts as a foreground service only when the requested spike playback is playing; paused startup uses ordinary service start to avoid foreground-service timeout risk.
- Verified compile target: `./gradlew.bat :lumora-media3-pcm-spike:compileDebugKotlin`.

Phase 1 second implementation slice:

- Android dev normal Podcast playback now first attempts the Media3 service path before falling back to `expo-audio`.
- Native playback status events (`currentTime`, `duration`, `playing`, `isBuffering`, `didJustFinish`) drive the existing mobile progress, local position saving, heartbeat ingest, and finish handling.
- The Media3 service can start with PCM emission disabled for ordinary playback, then enable only the PCM tap when Live CC starts.
- When Media3 already owns playback, Live CC subscribes to the existing service tap instead of starting a second player or pausing/restoring `expo-audio`.
- `expo-audio` remains the fallback for iOS and for Android if the Media3 module is unavailable or fails to start.

Phase 1 latency follow-up:

- Manual testing showed ordinary playback and Live CC controls are functional, but realtime captions can lag heard audio by roughly 1-3 seconds.
- Local Voxtral realtime measurement with a 2.4s reference WAV produced final transcription around 3.1-3.4s; first delta events were empty, so most visible text latency comes from ASR/model finalization rather than the mobile PCM transport alone.
- Android Media3 normal playback now prefers the existing side-decoder PCM stream for Live CC with a small fixed ASR lookahead (`1.2s`) so captions are fed slightly ahead of audible playback to compensate model latency.
- If the side decoder is unavailable, Live CC falls back to the Media3 sink tap.
- Media3 sink tap chunks no longer write playback progress; progress authority remains native playback status events.
- Follow-up manual testing still showed captions lagging by 1-2 sentences, so the Android side decoder now emits native `PCM16 / 16kHz / mono` base64 chunks directly instead of sending large `Double` frame arrays over the JS bridge for JS-side resampling. This keeps the lookahead path from building a bridge/JS backlog.
- The ASR lookahead was increased to `4.0s` after manual testing confirmed the side-decoder path was active but captions still felt slightly late; retune this constant downward if captions become visibly early.

### Phase 2: CacheDataSource / SimpleCache

Add Media3 playback cache for remote sources.

Scope:

- Create a dedicated `SimpleCache` singleton with `DatabaseProvider` and bounded LRU evictor.
- Route remote sources through `CacheDataSource`.
- Keep explicit downloaded-file playback supported through local file/content URIs.
- Define stable cache key/account scope behavior.

Acceptance criteria:

- Remote playback uses cache without breaking seek or refresh.
- Downloaded/local episodes continue to play from existing local paths.
- Cache eviction is bounded and does not touch explicit download files.

### Phase 3: Feature-flag Android playback rollout

Switch Android normal podcast playback to Media3 behind a feature flag.

Scope:

- Implement `Media3PodcastBackend` under `AudioService`.
- Keep iOS and Android fallback on `ExpoAudioPodcastBackend`.
- Add remote flag/local debug toggle as appropriate.
- Ensure switching back cleans up Media3 service/player/session and vice versa.

Acceptance criteria:

- Internal Android users can play normal podcasts through Media3.
- Rollback to `expo-audio` path is available without app reinstall.
- No duplicate notifications, duplicate sessions, or duplicate session tracking.

### Phase 4: Live CC tap beta

Enable Android Live CC from the Media3 playback pipeline behind a feature flag.

Scope:

- Start/stop player pipeline tap from `AudioService.startLiveCaptionSampleStream`.
- Emit native `PCM16 / 16 kHz / mono` chunks with source/tap generations.
- Update JS controller to send pre-encoded PCM chunks without JS resampling.
- Implement discontinuity handling and ASR restart/clear behavior.
- Keep old side decoder fallback available for comparison.

Acceptance criteria:

- Remote and downloaded episodes produce captions aligned with audible playback.
- Pause/resume/seek/rate/source changes do not leak stale audio or stale captions.
- Bridge throughput does not cause audio stutter or unbounded memory growth.

### Phase 5: Retire old Android side decoder

Delete `apps/mobile/modules/lumora-live-pcm` only after Media3 playback and Live CC reach parity.

Scope:

- Remove side-decoder dependency and imports.
- Remove fallback-specific tests.
- Keep tests proving Android no longer uses Visualizer-backed sampling or side-decoder PCM.

Acceptance criteria:

- Android Live CC only uses the Media3 player pipeline.
- Remote/local/downloaded playback and captions remain stable across supported devices.

### Phase 6: Plan iOS native parity

Write a separate AVFoundation design after Android behavior stabilizes.

## Testing And Verification

Automated JS/TypeScript tests:

- Unit-test Android adapter selection in `AudioService`.
- Unit-test feature-flag fallback cleanup to prevent duplicate active backends.
- Unit-test Live CC controller support for legacy Float32 samples and Media3 pre-encoded PCM chunks.
- Unit-test stale `sourceGeneration` / `tapGeneration` chunks and deltas are dropped.
- Unit-test native module TypeScript wrapper event normalization.
- Add tests that Android no longer starts `lumora-live-pcm` once Media3 tap is enabled.

Native build and instrumentation tests:

- Compile Debug and Release Android builds with R8/ProGuard enabled where applicable.
- Test PCM conversion/downmix/resample with synthetic fixtures.
- Test `AudioSink` partial-buffer consumption does not duplicate bytes.
- Test seek/source/format reset generation behavior.
- Test status rehydration after Activity/React context recreation.
- Test cache singleton creation/release and cache eviction boundaries.

PCM correctness verification:

- Captured PCM duration aligns with media timeline.
- Chunk sequence has no duplicates or gaps within one generation.
- `mediaStartTime` / `mediaEndTime` are monotonic per generation.
- 1x local-file drift stays within an acceptable threshold after Phase 0 measurement.
- Remote-with-cache drift stays within an acceptable threshold after Phase 0 measurement.
- Rate changes have a documented generation/timestamp policy.

Thread/performance verification:

- Measure render callback copy time p95/p99.
- Track ring buffer occupancy and overflow count.
- Track JS event throughput and queue depth.
- Confirm no audible underruns/stutters when Live CC is enabled.
- Confirm base64 bridge event volume is acceptable at default chunk size.

Manual verification:

1. Play a remote podcast on Android.
2. Pause/resume repeatedly.
3. Seek forward and backward.
4. Change playback rate across `0.75x`, `1x`, `1.5x`, and `2x`.
5. Background the app and return.
6. Verify lock-screen controls, media notification, headset controls, and noisy/headset unplug behavior.
7. Enable Live CC and confirm captions follow audible playback without remote drift.
8. Repeat with a downloaded/local episode.
9. Repeat after Activity/React context recreation.
10. Verify iOS still uses existing playback path.

Failure verification:

- Remote `404`, `403`, timeout, and redirect behavior.
- Expired URL/header refresh behavior.
- Cache write failure and low-storage behavior.
- ASR WebSocket unavailable, slow, or backpressured behavior.
- `stopLiveCaptionTap()` prevents any further chunk emission.
- Seek/source change prevents old ASR deltas from entering UI.

Native verification:

- Confirm audio offload/tunneling/passthrough does not bypass the PCM tap in Live CC mode.
- Confirm PCM chunk timestamps are monotonic per generation.
- Confirm seek/rate/source changes reset chunk generation or clear stale buffers according to policy.
- Confirm render-thread work is bounded to copy-only behavior.
- Confirm ASR chunks remain `PCM16 / 16 kHz / mono`.

## Risks

- Media3 audio sink customization relies on `@UnstableApi` classes and requires Media3 version pinning.
- `AudioSink` partial consumption and timestamp semantics may vary enough to require iteration.
- Lock-screen controls, background playback, media notification, media buttons, audio focus, route changes, headset disconnects, and interruptions must be recreated outside `expo-audio` on Android.
- Media3 cache may overlap with existing podcast download storage until a unification plan is written.
- Cache identity can leak or collide across accounts/backends if cache keys are not scoped carefully.
- PCM tap placement may require iteration to balance ASR quality, timestamp accuracy, and playback processing behavior.
- Native event volume can overwhelm JS if chunks are too small or emitted too frequently.
- JS-owned WebSocket means background Live CC should not be promised in v1.
- Feature-flag fallback can create duplicate sessions if backend cleanup is not strict.

## Resolved Open Questions

Should the first Media3 playback phase include Android lock-screen controls?

Yes. Lock-screen controls, media notification, background playback, media buttons, and audio focus are required before switching Android normal podcast playback to Media3. Otherwise the playback migration creates a user-visible regression.

What cache size and eviction policy should Media3 playback cache use?

Use a dedicated playback cache with an LRU evictor. Start with a configurable default in the `512MB-2GB` range, keep it separate from explicit downloads, and revisit after observing real storage usage.

Should Android Live CC WebSocket sending remain in JS?

Yes for v1. Native should emit PCM16 chunks and JS should keep using the existing realtime-caption WebSocket controller. Native ASR WebSocket sending is a later optimization after player, cache, and tap behavior are stable.

Should playback cache and explicit downloads eventually share one physical storage backend?

Maybe long term, but not in this migration. Keep explicit downloads in the current scoped download store and use Media3 cache only for playback cache until a separate storage-unification plan exists.

## Remaining Open Questions

- What exact Media3 version should be pinned for the native module?
- What measured drift thresholds should Phase 0 enforce for local and remote sources after real-device testing?
- Should rate changes always restart `tapGeneration`, or can some rate changes be marked continuous after spike validation?
- What remote config or local debug flag should gate Android Media3 rollout?
- Which Android device/API matrix is required before deleting the old side decoder?
