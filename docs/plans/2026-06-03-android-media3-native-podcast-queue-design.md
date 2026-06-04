# Android Media3 Native Podcast Queue Design

## Context

Android preview builds are currently installed with:

```bash
pnpm --filter @lumoralingo/mobile exec eas build -p android --profile preview --local
```

That profile builds a non-dev APK, so `__DEV__` is `false`. The current Android Media3 podcast backend is gated by `ENABLE_ANDROID_MEDIA3_PODCAST_BACKEND = IS_REACT_NATIVE_DEV`, which means preview and production builds fall back to the `expo-audio` single-track `AudioPlayer` path.

This creates two related background playback failures:

- Podcast audio can continue while the phone is locked because Android native playback is active.
- Auto-advance does not reliably happen while locked because the next-episode decision is still JS-driven.
- Progress/session sync can accumulate or resume in a burst when the app unlocks because JS timers and network calls do not have the same background guarantees as the native media service.

The existing product direction is defined by `docs/plans/2026-06-03-podcast-playlists-current-playback-list-design.md`: saved playlists are user collections, and the current podcast playback list is player-owned source context. This design does not change that product model. It adds a native Android playback queue underneath it.

The existing Android Media3 foundation is defined by `docs/plans/2026-05-04-android-media3-podcast-player-live-cc-design.md` and `docs/plans/2026-05-04-media3-remote-playback-cache-design.md`. This design extends that foundation from single-source playback to source-context queue playback.

## Decision

Introduce a mobile `PodcastPlaybackBackend` boundary inside `AudioService`. `ExpoAudioPodcastBackend` remains the default backend for iOS, non-Android platforms, and Android fallback playback. `Media3PodcastBackend` uses `LumoraMedia3Audio` as the Android podcast playback backend for preview and production once the queue path is implemented and gated.

The native `LumoraMedia3AudioPlaybackService` will own the active ExoPlayer instance, MediaSession, playback cache, PCM tap, and native playback queue when the Media3 backend is selected.

JS remains the product and session orchestration layer. It resolves playback source context, constructs a bounded native queue seed, starts server session tracking, displays UI, and sends Live CC PCM to the backend while the JS runtime is active. Native Android owns continuous media playback and auto-advance while the device is locked.

The Android native queue is not a user-visible playlist. It is an implementation detail derived from the current playback source context.

Do not fork `expo-audio` for this work. The fork would widen the maintenance surface across all mobile audio use cases while still not solving podcast-specific source context, native queue, cache, and Media3 PCM generation semantics. Keep `expo-audio` as the general audio backend and keep `LumoraMedia3Audio` scoped to Android podcast capabilities that `expo-audio` does not provide.

## Goals

- Hide platform playback differences behind one mobile podcast playback backend contract.
- Auto-play the next podcast episode while the Android device is locked.
- Avoid waiting for JS to wake up before transitioning from one queued episode to the next.
- Preserve the current product semantics for channel, playlist, and single playback source context.
- Keep current-list UI and source context owned by the existing backend/client contracts.
- Preserve Android Live CC's decoded PCM tap path.
- Preserve Media3 remote playback cache behavior for remote podcast media.
- Reduce unlock-time API bursts by making native playback state queryable and by coalescing JS sync after resume.
- Keep iOS and non-Android paths on `expo-audio` for v1.
- Keep user-facing controls, store state, session tracking, and Live CC UI consistent across both backend implementations.

## Non-Goals

- Rebuild iOS playback in this phase.
- Move podcast source-context resolution fully into native Android.
- Let native Android call authenticated JSON APIs for current-list/next resolution in v1.
- Run Live CC reliably in the background while the WebSocket sender remains JS-owned.
- Replace podcast downloads or unify explicit downloads with Media3 playback cache.
- Add user-facing `Play Next`, reorder, or editable current-list behavior.
- Change Intensive Listening playback.
- Fork or vendor `expo-audio`.
- Let backend implementations independently own podcast product logic, user playlists, current-list semantics, or authenticated JSON API calls.

## Architecture

```text
Podcast player UI / mini player / Live CC controller
  -> AudioService orchestration
       -> resolves source context, media URI, queue seed, session tracking
       -> selects PodcastPlaybackBackend
            -> ExpoAudioPodcastBackend
                 -> expo-audio AudioPlayer
                 -> iOS AVPlayer audio samples for Live CC
                 -> Android fallback playback without Android Live CC
            -> Media3PodcastBackend
                 -> LumoraMedia3Audio.startQueue(...)
                      -> LumoraMedia3AudioPlaybackService
                           -> ExoPlayer playlist / MediaItems
                           -> MediaSession + notification controls
                           -> SimpleCache for remote playback
                           -> PCM tap for Live CC while enabled
                           -> status and transition events back to JS

JS foreground or unlock resume
  -> reads selected backend status snapshot
  -> updates Zustand/UI
  -> commits coalesced session/progress snapshots
  -> extends native queue if needed
```

The native service must remain the long-lived owner of ExoPlayer. The Expo module is a controller and event bridge. If the Activity or React context is recreated, JS should reconnect to the existing service and hydrate state instead of creating a second player.

`AudioService` remains the owner of product behavior: current episode state, source context, v2 session lifecycle, progress sync, local position persistence, route-visible UI state, and fallback decisions. Backend implementations own only playback transport and capability-specific events.

## PodcastPlaybackBackend Contract

The backend contract should be internal to Mobile and small enough to keep `AudioService` as the orchestration layer.

```ts
type PodcastPlaybackBackendId = "expo-audio" | "media3";

type PodcastPlaybackBackendCapabilities = {
  backgroundPlayback: boolean;
  liveCaptionInput: "audio-sample" | "pcm16-chunk" | null;
  lockScreenAutoNext: boolean;
  lockScreenMetadata: boolean;
  nativeQueue: boolean;
  playbackCache: boolean;
};

type PodcastQueueItem = {
  episode: PodcastEpisode;
  uri: string;
  cacheKey?: string;
  localAudioUri?: string | null;
};

type PodcastPlaybackLoadRequest = {
  episode: PodcastEpisode;
  uri: string;
  localAudioUri?: string | null;
  startPositionSeconds: number;
  playbackRate: number;
  shouldPlay: boolean;
  context: PodcastPlaybackContext;
  queueSeed?: PodcastQueueItem[];
};

type PodcastPlaybackStatus = {
  backendId: PodcastPlaybackBackendId;
  activeEpisodeId: number;
  completedEpisodeId?: number;
  currentTime: number;
  didJustFinish: boolean;
  duration: number;
  error?: string;
  isBuffering: boolean;
  isLoaded: boolean;
  playing: boolean;
  queueIndex?: number;
  sourceGeneration?: number;
};

type PodcastPlaybackBackend = {
  readonly id: PodcastPlaybackBackendId;
  readonly capabilities: PodcastPlaybackBackendCapabilities;

  load(request: PodcastPlaybackLoadRequest): Promise<boolean>;
  pause(): void | Promise<void>;
  resume(): void | Promise<void>;
  seek(seconds: number): void | Promise<void>;
  setPlaybackRate(rate: number): void | Promise<void>;
  startLiveCaptionInput(
    listener: (input: MobileLiveCaptionAudioInput) => void,
  ): Promise<MobileLiveCaptionSampleSubscription | null>;
  getStatus(): PodcastPlaybackStatus | null;
  unload(): Promise<void>;
};
```

Rules:

- Backends emit normalized status only; `AudioService` maps status into `usePodcastStore`.
- Backends do not start/end/ingest v2 sessions. `AudioService` owns session order, `seq`, and sync coalescing.
- Backends do not call `/api/podcast/current-list`, `/current-list/next`, or authenticated JSON APIs. JS resolves queue seed and extension data.
- Backends must not log token-bearing media URIs.
- Only one backend may be loaded at a time. Selecting Media3 must unload/release the active `expo-audio` player first, and fallback to `expo-audio` must stop the Media3 service first.

## Backend Capability Matrix

| Backend | Platforms | Live CC input | Native queue | Lock-screen auto-next | Playback cache | Role |
| --- | --- | --- | --- | --- | --- | --- |
| `ExpoAudioPodcastBackend` | iOS, non-Android, Android fallback | iOS/non-Android `audioSampleUpdate`; Android fallback `null` | No for v1 | No | No | Safe general playback and fallback |
| `Media3PodcastBackend` | Android only | `PCM16 / 16 kHz / mono` chunks from Media3 PCM tap | Yes | Yes | Yes for remote playback | Android podcast advanced backend |

Important platform detail: SDK 55/56 `expo-audio` documents `AudioSample.channels[].frames` as PCM, but Android implements `audioSampleUpdate` with `android.media.audiofx.Visualizer` waveform capture. That is acceptable for visualization but not for Android Live CC. iOS implements samples through an `AVPlayer` audio tap and remains suitable for the existing JS mix/resample/PCM16 path.

## Backend Selection And Fallback

Selection should be explicit and capability-driven.

```ts
function selectPodcastPlaybackBackend(request: PodcastPlaybackLoadRequest) {
  if (
    Platform.OS === "android" &&
    isMedia3AudioAvailable() &&
    useSettingsStore.getState().androidMedia3PodcastPlaybackEnabled
  ) {
    return media3PodcastBackend;
  }

  return expoAudioPodcastBackend;
}
```

Fallback rules:

- If Media3 is unavailable, use `ExpoAudioPodcastBackend`.
- If Media3 load/start fails before audible playback, stop Media3 and retry the same episode with `ExpoAudioPodcastBackend`.
- If Media3 queue append fails, keep the already-seeded native queue running.
- If `ExpoAudioPodcastBackend` is used on Android, keep normal playback available but report `liveCaptionInput: null`; do not enable Android Live CC through Visualizer-backed Expo samples.
- UI availability must read backend capabilities. The Live CC button should remain available on iOS/non-Android when `audioSampleUpdate` is supported, available on Android only when Media3 PCM input is active, and otherwise show the existing unavailable reason.

## Backend Responsibilities

### ExpoAudioPodcastBackend

Responsibilities:

- Preserve the current `expo-audio` single-player behavior for iOS and fallback playback.
- Keep `setActiveForLockScreen` / `updateLockScreenMetadata` behavior for the active episode.
- Emit normalized playback status from `playbackStatusUpdate`.
- Use `audioSampleUpdate` for Live CC only on platforms where the sample path is real playback audio, not Android Visualizer waveform.
- Keep JS-driven next-episode resolution through `AudioService` and `/api/podcast/current-list/next`.

Non-responsibilities:

- No Android Live CC through `Visualizer` samples.
- No native queue or locked-screen auto-next guarantee in v1.
- No Media3 playback cache.

### Media3PodcastBackend

Responsibilities:

- Own Android podcast playback through `LumoraMedia3AudioPlaybackService`.
- Load a bounded source-context queue seed into native ExoPlayer.
- Emit active item/status/transition events with episode identity and queue index.
- Keep MediaSession metadata aligned with the active queue item without waiting for JS.
- Emit Live CC chunks as `PCM16 little-endian`, `16 kHz`, mono, with `mediaStartTime`, `mediaEndTime`, `sourceGeneration`, and `tapGeneration`.
- Use Media3 `SimpleCache` for remote playback cache and bypass it for explicit downloaded local files.
- Provide a reconnectable status snapshot after Activity/React context recreation.

Non-responsibilities:

- No user playlist or current-list business logic in native code.
- No native authenticated JSON API calls in v1.
- No promise that Live CC keeps running while JS/WebSocket transport is backgrounded.

## User Experience Contract Across Backends

- Play, pause, resume, seek, rate, current episode, progress bar, buffering state, and close/unload must behave the same from UI code.
- Current List remains a player-owned source-context surface. Backend selection must not change the `Current List` UI semantics.
- Fallback may reduce capabilities, but it must not block playback. For example, Android fallback may disable Live CC and locked-screen auto-next while still playing the selected episode.
- Session/progress data must stay authoritative through `podcast_episode_progress` and v2 listening snapshots regardless of backend.
- Completion must still be explicit from native completion, native track transition, or active-playing near-end fallback. Paused/error near-end must not mark finished.

## Migration Shape

1. Extract the `PodcastPlaybackBackend` interface and implement `ExpoAudioPodcastBackend` as a behavior-preserving move from the current `AudioService` `expo-audio` branch.
2. Move existing single-source `startMedia3Audio(...)` behavior behind `Media3PodcastBackend`.
3. Move Android Live CC to `Media3PodcastBackend.startLiveCaptionInput` and remove the transitional "expo playback paused while Media3 side tap plays" path after Media3 playback is stable.
4. Seed `LumoraMedia3Audio` with a bounded source-context queue at `start(...)` time so Media3 can auto-advance while JS is backgrounded. Separate append/snapshot APIs remain future work for low-watermark extension.
5. Change `AudioService` status handling so both backend implementations feed one normalized status path rather than separate `onPlaybackStatusUpdate` and `onMedia3PlaybackStatusUpdate` branches.
6. Add single-flight/coalesced session sync before preview rollout so unlock resume cannot send hundreds of `position/sync` requests.

## Native Queue Model

Add a queue-oriented API beside the existing single-source API.

```ts
type Media3QueueItem = {
  episodeId: number;
  uri: string;
  cacheKey?: string;
  title?: string;
  artist?: string;
  artworkUrl?: string | null;
  durationSeconds?: number;
  sourceType?: "channel" | "playlist" | "single";
  sourceId?: string;
};

type Media3QueueContext = {
  sourceType: "channel" | "playlist" | "single";
  sourceId?: string;
  sourceName?: string;
  orderMode?: "ordered" | "shuffle";
  generation: number;
};

type Media3StartQueueOptions = {
  items: Media3QueueItem[];
  startIndex: number;
  startPositionSeconds?: number;
  playbackRate?: number;
  isPlaying?: boolean;
  emitPcm?: boolean;
  context: Media3QueueContext;
};
```

Native responsibilities:

- Build ExoPlayer `MediaItem`s for each queue item.
- Set the active item to `startIndex` and seek to `startPositionSeconds`.
- Let ExoPlayer naturally transition to the next media item when one ends.
- Emit `onTrackChanged` when the active media item changes.
- Emit `onPlaybackStatus` with active `episodeId`, queue index, duration, position, playing state, and source generation.
- Keep media notification and lock-screen metadata aligned with the active queue item.
- Keep PCM tap source/tap generations aligned with active item transitions.

JS responsibilities:

- Resolve local/downloaded/proxy media URI for each seeded item before calling native.
- Provide an initial bounded queue seed from source context.
- Persist/update backend playback context through existing podcast session APIs.
- Start and end v2 listening sessions per active episode.
- Extend the native queue before the service reaches the end of its seeded items when possible in a later append/snapshot phase.
- Reconcile native status after app foreground/resume.

## Queue Seed Rules

The native queue seed should be bounded and source-context based.

- Playlist playback can seed the current playlist items from the tapped item forward, capped if needed.
- Channel playback can seed the loaded feed page plus known upcoming items, then extend later from backend current-list resolution.
- Current-list row selection should seed from the current-list response when available.
- Single-episode playback should seed exactly one item unless a source context is later recovered.
- Downloaded local files should use the scoped local URI and bypass remote playback cache.
- Remote/proxy URIs should use stable cache keys when available, not token-bearing URLs as long-term identity.

Implemented v1 seeds a conservative native queue window of the current item plus three upcoming items. This is enough to verify locked-screen continuation without materializing large channel catalogs; larger windows and dynamic extension are future work.

## Queue Extension

Future native queue extension should emit a low-watermark event when the active index approaches the end of the current native queue.

```ts
type Media3QueueLowWatermarkEvent = {
  activeIndex: number;
  remainingItemCount: number;
  context: Media3QueueContext;
};
```

When JS is active, it can fetch more current-list items or resolve the next page and call `appendQueueItems(items, expectedGeneration)`. If JS is not active, native continues through the items it already has. If the queue is exhausted while locked, playback stops at the end instead of inventing a next episode.

This is intentionally better than the current behavior because normal playlist/channel playback can continue through seeded items without waiting for JS at every track boundary.

## Session And Progress Tracking

Native queue playback changes the timing model. The service can advance tracks without JS immediately running, so JS must reconcile state rather than assuming it handled every transition synchronously.

Rules:

- Native emits `onTrackChanged` for every item transition when JS is connected.
- JS starts a new v2 listening session for the active episode when it observes a transition.
- If JS reconnects after one or more native transitions, it queries native status and starts tracking the current active episode from the reported position.
- JS should commit one coalesced final snapshot for the previous episode if native reports it ended and JS missed the exact end event.
- Heartbeat sync must be single-flight/coalesced so foreground resume does not send hundreds of `position/sync` requests.
- `podcast_episode_progress.position_seconds` remains the saved position authority.
- `is_finished` should only be set from explicit native completion, native track transition, or active-playing near-end fallback. Paused/error near-end still must not mark finished.

The native module should not need access tokens for JSON APIs in v1. It only plays already-resolved media URIs provided by JS.

## Live CC

Live CC remains JS-transported in v1.

- Native owns decoded PCM capture and emits PCM chunks.
- JS sends chunks to `/api/realtime-captions/ws` while the app/player is active.
- Track transition increments `sourceGeneration` and/or `tapGeneration` so stale ASR chunks and deltas are dropped.
- If JS is backgrounded, captions may stop while playback continues.
- Intensive Listening remains transcript-backed and should not use this queue path.

The current PCM contract is preserved: `PCM16 little-endian`, `16 kHz`, mono, 40 ms chunks, with `mediaStartTime` and `mediaEndTime`.

## Lock-Screen And MediaSession Behavior

Native must own lock-screen metadata for the active queue item.

Required behavior:

- Metadata updates on native track transition without waiting for JS.
- Play/pause/seek media buttons target the active native service.
- Headset unplug/noisy events pause playback.
- Audio focus changes are handled in native or through Media3 defaults.
- Only one Android podcast MediaSession is active at a time.
- The old `expo-audio` player must be unloaded before Media3 queue playback starts.

## Feature Flag And Rollout

Replace the current dev-only gate with an explicit Android Media3 rollout flag.

Recommended shape:

```ts
const ENABLE_ANDROID_MEDIA3_PODCAST_BACKEND =
  Platform.OS === "android" &&
  isMedia3AudioAvailable() &&
  useSettingsStore.getState().androidMedia3PodcastPlaybackEnabled;
```

The concrete flag can be a build-time constant, hidden debug setting, or remote/runtime setting. It should not depend on `__DEV__` once the queue path is ready for preview builds.

Rollout phases:

1. Dev-only native queue with tests and manual lock-screen verification.
2. Preview APK opt-in, using the same local EAS preview build command.
3. Preview default-on after lock-screen auto-next and request-storm regression checks pass.
4. Production default-on only after crash/log monitoring and fallback verification.

Fallback rules:

- If `LumoraMedia3Audio` is unavailable, select `ExpoAudioPodcastBackend`.
- If native queue startup fails, fall back to `ExpoAudioPodcastBackend` single-episode playback rather than blocking playback.
- If queue append fails, keep the already-seeded native queue running.

## Error Handling

- Native player errors emit sanitized probe/status events with source generation and active item identity.
- JS should not log token-bearing playback URIs.
- Cache errors fall back to direct upstream playback where Media3 supports it.
- Queue generation mismatches should reject stale append/seek commands.
- If native status and JS route disagree, native active episode wins for playback state; JS may update route/UI to match.
- If session start fails for a new active episode, playback continues and sync retries should be bounded.

## Testing And Verification

Automated checks:

- Backend selector tests for Android flag on/off, native module unavailable, startup failure fallback, and iOS default selection.
- Backend contract tests that `ExpoAudioPodcastBackend` and `Media3PodcastBackend` normalize status into the same `PodcastPlaybackStatus` shape.
- `AudioService` tests proving store/session/progress behavior does not depend on backend id.
- Native Kotlin tests or compile checks for queue item mapping and service commands.
- `pnpm --filter @lumoralingo/mobile exec vitest run src/services/AudioService.test.ts`
- `pnpm --filter @lumoralingo/mobile exec vitest run src/features/podcast/media3AudioChunking.test.ts`
- `pnpm --filter @lumoralingo/mobile typecheck`
- Existing podcast current-list backend tests for next resolution and source context.

Manual Android checks on preview APK:

- With Media3 flag off, playback still starts through `ExpoAudioPodcastBackend`, Live CC is unavailable on Android, and normal pause/resume/seek/rate controls work.
- With Media3 startup forced to fail or native module unavailable, playback falls back to `ExpoAudioPodcastBackend` instead of leaving the user stuck in buffering.
- Start playlist playback, lock phone, verify next episode starts without unlocking.
- Start channel playback, lock phone, verify seeded next episode starts without unlocking.
- Let a queue item finish while Live CC is off, then unlock and verify UI/session state matches native active episode.
- Let a queue item finish while Live CC is on and foregrounded, verify tap generation resets and captions do not bleed across episodes.
- Verify notification/lock-screen title/artwork update at native transition.
- Verify pause/resume/seek/rate controls from app and lock screen.
- Verify downloaded episode local URI playback bypasses remote playback cache.
- Verify remote episode playback still uses Media3 playback cache.
- Reproduce the previous unlock current-list 503 scenario and verify sync requests are coalesced rather than bursty.

## Risks And Open Decisions

- Backend abstraction can become a leaky wrapper if product/session logic remains duplicated in each implementation; keep that logic in `AudioService`.
- `ExpoAudioPodcastBackend` on Android intentionally lacks Live CC, so rollout copy/availability must avoid implying all Android playback modes support captions.
- Behavior-preserving extraction is risky because current `AudioService` mixes playback transport, session sync, resume probes, metadata, and Live CC. Extract the Expo backend first with tests before adding queue behavior.
- Expo module event delivery after React context recreation may need an explicit `getStatus()`/`getQueueSnapshot()` API for reconciliation.
- Channel queues may be incomplete if the user locks the phone before JS has seeded enough upcoming items.
- Native metadata artwork loading must avoid blocking track transition.
- Server session boundaries become eventual when JS misses exact native transition time.
- Media token lifetime must remain long enough for delayed native Range requests on queued items.
- Existing `LumoraMedia3AudioPlaybackService` manifest currently exports the service; production hardening should review whether that should be `false` unless a MediaSession controller requires otherwise.
- The current custom Media3 API accepts single `start(options)`. Queue support should avoid breaking Live CC tap-only flows.

## Success Criteria

- Mobile UI calls one `AudioService` playback surface while backend selection remains invisible to the user.
- iOS/non-Android playback and Live CC behavior remain on the `expo-audio` path.
- Android fallback playback works without Media3, with Live CC disabled rather than using Visualizer-backed samples.
- Android preview build can auto-play the next queued podcast episode while locked.
- Unlocking after a native transition shows the correct active episode, position, metadata, and playback source context.
- Current-list first open is no longer routinely caught in a resume-time sync storm.
- Android Live CC still receives decoded PCM from the playback pipeline when active.
- Remote playback cache still works for remote podcast media.
- iOS/non-Android behavior is unchanged.
