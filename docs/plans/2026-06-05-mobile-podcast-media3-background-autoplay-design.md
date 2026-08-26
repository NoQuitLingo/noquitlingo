# Mobile Podcast Media3 Background Autoplay Design

Date: 2026-06-05

## Problem

Android podcast playback can stop at an episode boundary while the app is backgrounded. The next episode starts only after the user returns to the app, and the completed episode can retain stale progress. This points to background continuation still depending on React Native JS fallback (`playNextFromQueueIfAvailable -> playEpisode -> unload -> InteractionManager.runAfterInteractions`) instead of native Media3 queue progression.

## Goals

- Keep normal Android podcast autoplay inside Media3 native playback whenever possible.
- Seed Media3 with a multi-episode queue at playback start.
- Append more native queue items without tearing down the player.
- Make native playback service/session lifecycle stable for background media playback.
- Persist progress and completion facts by `episodeId` in native ledger so foreground reconciliation can repair JS/backend state.
- Avoid relying on stale JS store `currentEpisode` for Media3-driven status decisions.

## Non-Goals

- Do not change iOS/expo-audio playback behavior except where shared tests require compatibility.
- Do not redesign playlist/current-list backend APIs unless diagnostics prove the mobile client cannot seed enough items with existing endpoints.
- Do not add user-facing controls or settings for this behavior.

## Design

### Queue Authority

`AudioService` will treat Media3 as the Android normal-playback autoplay authority. At start, it will build a playback plan using explicit playlist/channel context or current-list data and seed up to the existing lookahead limit (`current + 10`). Under-seeding is not only diagnostic: if an autoplay source has enough known upcoming episodes but the native queue has fewer than 3 items, the client must attempt a current-list/cursor repair before starting Media3. Only sources that truly have fewer remaining episodes may start below that threshold.

If repair still leaves an autoplay source under-seeded, the service will log a hard diagnostic event with `sourceType`, `planItemCount`, `nativeQueueLength`, episode IDs, and a reason such as `source_exhausted`, `current_list_missing_current`, or `uri_resolution_failed`. This log is an acceptance signal, not a substitute for queue repair.

When Media3 is active, `playNextFromQueueIfAvailable()` must not restart playback through `playEpisode()`. If a next episode is available in the known context/current-list response, JS will append it to the active native queue through a new native bridge method instead of unloading the current player. Manual foreground user selection may still call `playEpisode()` because that is an explicit source change rather than background continuation.

### Native Queue Append

Add `appendQueue(items)` to the JS native module interface and Kotlin module. It must return a structured result instead of silently no-oping:

```ts
type AppendQueueResult = {
  appended: boolean;
  mediaItemCount?: number;
  reason?: "service_missing" | "player_missing" | "empty" | "error";
};
```

The Kotlin service will map appended queue items to `MediaItem`s and call `ExoPlayer.addMediaItems(mediaItems)` on the player/service looper via the service handler. The append path must capture `STATE_ENDED`, `playWhenReady`, and the old queue size before mutating the timeline. If an intended-playing queue was exhausted, it seeks to the first newly appended index, then prepares and plays so recovery neither remains stopped nor replays the completed item. JS will update `media3NativeQueueEpisodeIds` only when `appended === true`.

Queue append is a recovery and top-up path. The primary protection remains seeding enough items at startup so episode boundaries do not depend on JS while the app is backgrounded. Append must not become the normal per-boundary continuation path.

### MediaSessionService Lifecycle

Refactor the Media3 service toward a stable service-owned player/session model. Before moving player construction unconditionally to `onCreate()`, audit `buildMediaSourceFactory(serviceContext, request)`: if it depends on request-specific headers/cache/auth configuration, use an idempotent `ensurePlayerSession(request)` instead of a request-independent `onCreate()` player. The outcome must preserve request-level media source behavior.

Lifecycle requirements:

- `onCreate()` attaches the bridge. It creates ExoPlayer/MediaSession once only if the media source factory is request-independent; otherwise `ensurePlayerSession(request)` creates/reuses them before playback while preserving request-level media source behavior.
- `onGetSession()` returns the stable session whenever available.
- Incoming start requests replace the current media items, seek to the requested start position, set playback rate, prepare, and play.
- Explicitly set `setPauseAtEndOfMediaItems(false)` if the available Media3 version supports it.
- Keep existing cache/media source behavior.
- Add diagnostic listeners for player error, `onPlayWhenReadyChanged`, `onIsPlayingChanged`, suppression reason, playback state, media item transition, and position discontinuity.

This should reduce windows where `dumpsys media_session` sees no active session during playback, and makes foreground/media notification behavior easier to validate.

Foreground service/media session behavior is an acceptance criterion. Playback start must produce a visible media notification/foreground media service path quickly enough for Android foreground-service rules, and device verification must show an active service and media session during background playback.

### Native Ledger Authority

The native ledger will record episode-scoped facts with idempotency data (`nativeSeq`, native generation/run id, elapsed realtime, media item index, and episode/media id):

- `item_started`: emitted on media item transition/start with `currentMediaId`, index, position, duration.
- `progress_checkpoint`: existing periodic event, still keyed by `currentMediaId`.
- `item_completed`: emitted on auto transition using `oldPosition.mediaItem.mediaId`/`oldPosition.positionMs`, and on playlist ended using the current item.

JS reconciliation will process ledger events by `episodeId`, not only the currently displayed episode. It will repair completed episodes and progress checkpoints, call backend session end/ingest paths when possible, de-duplicate by native seq/generation data, then acknowledge native ledger events only after local/backend effects complete. This makes foreground return a repair operation rather than the first chance to know what happened.

### Media3 Status Episode Identity

Media3 status handling will prefer native `status.mediaId` over `usePodcastStore.currentEpisode?.id`. Store state can lag native playback while JS is backgrounded, so finish, near-end, successor checks, and progress/session decisions should use:

```ts
const nativeEpisodeId = this.getMedia3StatusEpisodeId(status);
const storeEpisodeId = usePodcastStore.getState().currentEpisode?.id;
const effectiveEpisodeId = nativeEpisodeId ?? storeEpisodeId;
```

The native single-item fallback must also set an episode id, not `null`, so ledger and status remain episode-scoped even without a multi-item queue.

## Testing

Add failing tests before implementation for:

- Media3 queue repair and under-seeding diagnostics when an autoplay source produces too few native items despite having known upcoming episodes.
- Media3 fallback appends native queue items instead of calling `playEpisode()`/`unload()` when continuing in normal playback.
- Native module bridge exposes and calls `appendQueue` with episode IDs.
- Media3 status handling uses native `mediaId` over stale store episode ID.
- Ledger replay repairs `item_completed` and progress by episode ID before acknowledging events.

Run at minimum:

- `pnpm --filter @lumoralingo/mobile test -- src/services/AudioService.test.ts src/services/podcastPlaybackBackend.test.ts src/features/podcast/media3AudioChunking.test.ts`
- `pnpm --filter @lumoralingo/mobile typecheck`
- A native Android build/dev-client compile gate. This repository currently has no committed `apps/mobile/android` Gradle project, so the practical command is the project Expo Android build path, for example `pnpm --filter @lumoralingo/mobile android` on an Android build machine/device, or an equivalent EAS/dev-client build. If that cannot be run in the agent environment, completion must explicitly state that Kotlin/native compile remains unverified.

Device verification remains required because background service/Media3 behavior cannot be fully proven by JS unit tests. Use non-destructive ADB/logcat/dumpsys checks to confirm `nativeQueueLength`, native `queue_seeded.mediaItemCount`, `media_item_transition`, `item_completed`, service presence, and media session presence while the app is backgrounded.

## Risks

- Native service lifecycle refactor touches Android playback startup and could regress basic playback if not tested carefully.
- Ledger replay may double-write completion/session data unless idempotency and ack order are handled strictly.
- If backend current-list data does not contain enough upcoming episodes, client diagnostics will expose the issue but may still need backend/API follow-up.
