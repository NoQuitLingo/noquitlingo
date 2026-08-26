# Mobile Podcast Media3 Background Autoplay Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Make Android podcast autoplay continue across episode boundaries while the app is backgrounded by moving continuation to Media3 native queue/append and repairing progress through native ledger replay.

**Architecture:** Media3 is the Android normal-playback autoplay authority. JS seeds and tops up native queue, but background episode boundaries do not call `playEpisode()` or rebuild the player. Native service records episode-scoped start/progress/completion facts, and JS reconciles those facts when status/foreground events arrive.

**Tech Stack:** Expo React Native, Expo Modules API, Kotlin, AndroidX Media3 ExoPlayer/MediaSessionService, Zustand podcast store, Vitest.

**Repository constraints:** Do not create a git worktree. Do not commit unless the user explicitly asks. Do not use subagents for implementation unless the user explicitly asks.

---

## Task 1: Add Media3 Queue Diagnostics Tests

**Files:**
- Modify: `apps/mobile/src/services/AudioService.test.ts`
- Modify: `apps/mobile/src/services/AudioService.ts`

**Step 1: Write failing tests**

Add tests that start Android Media3 playback with a normal autoplay source whose playback plan has fewer than 3 native items. Assert a warning is emitted with:

- `episodeId`
- `contextMode`
- `sourceType`
- `planItemCount`
- `nativeQueueLength`
- `nativeQueueEpisodeIds`

Also add a no-warning test for `single_fallback` so true single playback is not noisy.

**Step 2: Run red test**

Run: `pnpm --filter @lumoralingo/mobile test -- src/services/AudioService.test.ts -t "Media3 autoplay queue"`

Expected: FAIL because the warning does not exist or lacks fields.

**Step 3: Implement minimal diagnostics**

Add a private helper in `AudioService.ts`, called after queue repair has run and before `startMedia3PodcastPlayback()`:

```ts
private warnIfMedia3AutoplayQueueUnderSeeded(
  episode: PodcastEpisode,
  playbackPlan: PodcastPlaybackPlan,
  nativeQueue?: PodcastPlaybackQueueItem[],
) {
  if (playbackPlan.sourceType === "single_fallback") return;
  const nativeQueueLength = nativeQueue?.length ?? 0;
  if (nativeQueueLength >= 3) return;
  console.warn("[AudioService] Media3 autoplay queue under-seeded", {
    episodeId: episode.id,
    contextMode: this.playbackContext.mode,
    sourceType: playbackPlan.sourceType,
    planItemCount: playbackPlan.items.length,
    nativeQueueLength,
    nativeQueueEpisodeIds: nativeQueue?.map((item) => item.episode.id) ?? [],
  });
}
```

Diagnostics are not the fix. This helper must run after Task 1.5 attempts to seed/repair the native queue.

**Step 4: Run green test**

Run: `pnpm --filter @lumoralingo/mobile test -- src/services/AudioService.test.ts -t "Media3 autoplay queue"`

Expected: PASS.

---

## Task 1.5: Repair Media3 Queue Seeding

**Files:**
- Modify: `apps/mobile/src/services/AudioService.test.ts`
- Modify: `apps/mobile/src/services/AudioService.ts`
- Modify if needed: `apps/mobile/src/services/podcastPlaybackPlan.ts`
- Test if needed: `apps/mobile/src/services/podcastPlaybackPlan.test.ts`

**Step 1: Write failing queue repair tests**

Add tests that cover normal autoplay sources with enough available upcoming episodes:

- Playlist context with current + at least 3 items produces `nativeQueueLength >= 3`.
- Channel/current-list context with current + at least 3 items produces `nativeQueueLength >= 3`.
- Direct normal playback without explicit queue uses `podcastApi.session.getCurrentList(limit)` and seeds current + upcoming when the current item is present.
- If current-list lacks the current item but `getCurrentListNext`/cursor fallback can return successors, queue repair merges current + successors before Media3 start.
- If the source truly has fewer than 3 remaining items, it logs a reason such as `source_exhausted` but does not fabricate fake items.

**Step 2: Run red tests**

Run: `pnpm --filter @lumoralingo/mobile test -- src/services/AudioService.test.ts src/services/podcastPlaybackPlan.test.ts -t "Media3 queue"`

Expected: FAIL for any missing repair path.

**Step 3: Implement queue repair before Media3 start**

Add a helper that runs after `buildPodcastPlaybackPlan()` and before `buildMedia3NativeQueueFromPlan()`:

```ts
private async repairMedia3AutoplayPlaybackPlan(
  plan: PodcastPlaybackPlan,
  episode: PodcastEpisode,
  currentUri: string,
  resolveEpisodeUri: (episode: PodcastEpisode) => Promise<string | null>,
): Promise<PodcastPlaybackPlan> {
  if (plan.sourceType === "single_fallback") return plan;
  if (plan.items.length >= 3) return plan;
  // Try current-list/cursor fallback and merge current + successors by episode id.
  // Preserve source exhaustion as an explicit diagnostic reason.
}
```

Keep this minimal and source-aware: do not invent queue items; only merge real episodes with resolvable URIs.

**Step 4: Run green tests**

Run: `pnpm --filter @lumoralingo/mobile test -- src/services/AudioService.test.ts src/services/podcastPlaybackPlan.test.ts -t "Media3 queue"`

Expected: PASS and tests show Media3 starts with current + successors when available.

---

## Task 2: Add Native appendQueue Bridge

**Files:**
- Modify: `apps/mobile/src/features/podcast/media3Audio.ts`
- Modify: `apps/mobile/src/services/podcastPlaybackBackend.ts`
- Modify: `apps/mobile/modules/lumora-media3-audio/android/src/main/java/expo/modules/lumoramedia3audio/LumoraMedia3AudioModule.kt`
- Test: `apps/mobile/src/services/podcastPlaybackBackend.test.ts`

**Step 1: Write failing bridge tests**

Add a test that `Media3PodcastBackend` exposes an `appendQueue` capability/handle method and forwards episode IDs/URIs to the native module without restarting playback.

Also add a test that when native append returns `{ appended: false, reason: "service_missing" }`, the backend returns that result rather than pretending append succeeded.

**Step 2: Run red test**

Run: `pnpm --filter @lumoralingo/mobile test -- src/services/podcastPlaybackBackend.test.ts -t "append"`

Expected: FAIL because the handle has no append method.

**Step 3: Update TypeScript bridge**

Add result type in `media3Audio.ts`:

```ts
export type Media3AppendQueueResult = {
  appended: boolean;
  mediaItemCount?: number;
  reason?: "service_missing" | "player_missing" | "empty" | "error";
};
```

Add to `Media3AudioSession`:

```ts
appendQueue: (items: Media3AudioQueueItem[]) => Promise<Media3AppendQueueResult>;
```

Add native module binding:

```ts
appendQueue: (items: Media3AudioQueueItem[]) => Promise<Media3AppendQueueResult> | Media3AppendQueueResult;
```

Export wrapper function or include the method on the session returned by `startMedia3Audio()`.

Add to `PodcastPlaybackHandle`:

```ts
appendQueue?: (items: PodcastPlaybackQueueItem[]) => Promise<Media3AppendQueueResult>;
```

Map `PodcastPlaybackQueueItem[]` into native queue items using `buildMedia3PodcastMetadata()`.

**Step 4: Update Kotlin module**

Add `AsyncFunction("appendQueue") { rawQueue: List<Any> -> ... }` or equivalent Expo Modules typed list parsing using the existing `parseQueue()` helper. It must return a result object and must not silently no-op.

In bridge/service:

```kt
fun appendQueue(items: List<Media3AudioQueueItem>): Map<String, Any?> {
  val service = currentService ?: return mapOf("appended" to false, "reason" to "service_missing")
  return service.appendQueue(items)
}

internal fun appendQueue(items: List<Media3AudioQueueItem>): Map<String, Any?> {
  val activePlayer = player ?: return mapOf("appended" to false, "reason" to "player_missing")
  if (items.isEmpty()) return mapOf("appended" to false, "reason" to "empty")
  // Execute on the service/player handler, not an arbitrary Expo module thread.
  val wasEndedAndPlaying =
    activePlayer.playbackState == Player.STATE_ENDED && activePlayer.playWhenReady
  val firstAppendedIndex = activePlayer.mediaItemCount
  activePlayer.addMediaItems(items.map { buildMediaItem(it) })
  recordPlaybackLedgerEvent("queue_appended", activePlayer, mapOf("mediaIds" to items.map { it.episodeId ?: it.uri }))
  if (wasEndedAndPlaying) {
    activePlayer.seekTo(firstAppendedIndex, items.first().startPositionMs ?: 0L)
    activePlayer.prepare()
    activePlayer.play()
  }
  return mapOf("appended" to true, "mediaItemCount" to activePlayer.mediaItemCount)
}
```

Use the service `mainHandler` or player looper to ensure the player mutation runs on the same thread as the player.

**Step 5: Run green test**

Run: `pnpm --filter @lumoralingo/mobile test -- src/services/podcastPlaybackBackend.test.ts -t "append"`

Expected: PASS.

---

## Task 3: Make Media3 Continuation Append Instead Of Rebuild

**Files:**
- Modify: `apps/mobile/src/services/AudioService.test.ts`
- Modify: `apps/mobile/src/services/AudioService.ts`

**Step 1: Write failing tests**

Add a test for active Media3 playback where `playNextFromQueueIfAvailable()` sees a next episode not already in `media3NativeQueueEpisodeIds`. Assert it calls `playbackHandle.appendQueue()` and does not call `playEpisode()`/`unload()`.

Add a test for current-list-next fallback returning an episode and appending it to Media3 instead of rebuilding.

Add a test where append returns `{ appended: false, reason: "service_missing" }`; assert JS logs the failure and does not push the episode id into `media3NativeQueueEpisodeIds`.

**Step 2: Run red test**

Run: `pnpm --filter @lumoralingo/mobile test -- src/services/AudioService.test.ts -t "append"`

Expected: FAIL because fallback still calls `playEpisode()`.

**Step 3: Implement Media3 append continuation**

Add a helper:

```ts
private async appendNextEpisodeToMedia3Queue(nextEpisode: PodcastEpisode) {
  if (!this.playbackHandle?.appendQueue) return false;
  const downloadState = useDownloadStore.getState();
  const scopeId = this.currentPlaybackScopeId ?? (await getActiveMobilePersistenceScope()).scopeId;
  const uri = await this.resolveQueuedPodcastPlaybackUri(nextEpisode, downloadState, scopeId);
  if (!uri) return false;
  const result = await this.playbackHandle.appendQueue([{ episode: nextEpisode, uri }]);
  if (!result.appended) return false;
  if (!this.media3NativeQueueEpisodeIds.includes(nextEpisode.id)) {
    this.media3NativeQueueEpisodeIds.push(nextEpisode.id);
  }
  return true;
}
```

Change `playNextFromQueueIfAvailable()`:

- If Media3 session is active and next episode exists, append and return.
- If append fails, log a warning, do not update queue ids, and do not unload/rebuild while app is backgrounded.
- Keep Expo/non-Media3 behavior using `playEpisode()`.

**Step 4: Run green test**

Run: `pnpm --filter @lumoralingo/mobile test -- src/services/AudioService.test.ts -t "append"`

Expected: PASS.

---

## Task 4: Stabilize Media3 Service Lifecycle And Diagnostics

**Files:**
- Modify: `apps/mobile/modules/lumora-media3-audio/android/src/main/java/expo/modules/lumoramedia3audio/LumoraMedia3AudioModule.kt`

**Step 1: Add diagnostics before refactor**

Add callbacks/ledger records for:

- `onPlayWhenReadyChanged`
- `onPlaybackSuppressionReasonChanged`
- `onPositionDiscontinuity`
- existing `onPlayerError` payload enrichment

**Step 2: Audit request-dependent media source factory**

Before moving player creation, inspect `buildMediaSourceFactory(serviceContext, request)`. If the media source factory depends on request-specific cache/auth/header details, use an idempotent `ensurePlayerSession(request)` rather than a request-independent `onCreate()` player. Preserve request-level behavior.

**Step 3: Refactor service-owned player/session**

Move ExoPlayer and MediaSession construction into `onCreate()` only if the factory audit proves it is request-independent. Otherwise use idempotent `ensurePlayerSession(request)` called from `onCreate()` and `startPlayback()`.

`startPlayback(request)` should:

- Ensure player/session exists.
- Set playback parameters.
- Build request queue or a single-item queue with the current request episode id.
- Call `setMediaItems(mediaItems, 0, request.startPositionMs)`.
- Call `prepare()`.
- Set `playWhenReady` or `play()` according to `request.isPlaying`.

Important single-item fallback change: the fallback queue item must use the current request episode id if available, not `null`, so status and ledger always have `mediaId`.

**Step 4: Explicitly disable per-item pause**

Where supported by the project’s Media3 version, configure:

```kt
ExoPlayer.Builder(...)
  .setPauseAtEndOfMediaItems(false)
```

If this method is unavailable in the installed Media3 version, skip it and note that type/build verification covers availability.

**Step 5: Verify compile through TypeScript and native gates**

Run: `pnpm --filter @lumoralingo/mobile typecheck`

Expected: TS passes.

Then run the native Android build gate if the environment supports it. This repo currently has no committed `apps/mobile/android` Gradle project, so use the managed Expo build path:

Run: `pnpm --filter @lumoralingo/mobile android`

Expected: native module compiles and the dev client/app launches. If no Android device/build environment is available, record native compile as unverified and do not claim native build success.

Device acceptance for this task:

- Playback start shows a media notification/foreground media service path.
- `adb shell dumpsys media_session` shows the Lumora session while app is backgrounded.
- `adb shell dumpsys activity services com.lumoralingo.practice` shows the playback service while app is backgrounded.

---

## Task 5: Add item_started/item_completed Native Ledger

**Files:**
- Modify: `apps/mobile/src/features/podcast/media3Audio.ts`
- Modify: `apps/mobile/modules/lumora-media3-audio/android/src/main/java/expo/modules/lumoramedia3audio/LumoraMedia3AudioModule.kt`
- Modify: `apps/mobile/src/services/AudioService.test.ts`
- Modify: `apps/mobile/src/services/AudioService.ts`

**Step 1: Write failing JS ledger replay tests**

Add tests for `reconcileMedia3PlaybackLedgerOnce()` where native events include:

- `item_completed` for episode 42 while store current episode is stale or already episode 43.
- `progress_checkpoint` for episode 43.
- duplicate `item_completed` events with the same native seq/generation identity.

Assert JS marks episode 42 completed, syncs/endV2 when a matching active session exists or records local completion, de-duplicates repeated completed events, and only acks after processing.

**Step 2: Run red tests**

Run: `pnpm --filter @lumoralingo/mobile test -- src/services/AudioService.test.ts -t "ledger"`

Expected: FAIL because `item_completed` is not processed.

**Step 3: Add native ledger events**

In Kotlin:

- On auto transition in `onPositionDiscontinuity`, record `item_completed` using `oldPosition.mediaItem?.mediaId` and `oldPosition.positionMs`.
- On `onMediaItemTransition`, record `item_started` for the new media item.
- On `STATE_ENDED`, record `item_completed` for the current media item with reason `playlist_ended`.

Each completion event must include enough idempotency context in addition to the existing ledger `nativeSeq`:

```ts
{
  type: "item_completed",
  currentMediaId: string,
  currentIndex: number,
  nativeRunId: string,
  sourceGeneration: number,
  atElapsedRealtimeMs: number,
  positionMs: number,
  durationMs: number,
  reason: "auto_transition" | "playlist_ended"
}
```

**Step 4: Add JS event types and replay**

Extend `Media3PlaybackLedgerEvent` type if needed. In JS ledger reconciliation:

- Process `item_completed` events by parsed `currentMediaId` or payload media id.
- Repair completion/progress for that episode even when it is not `usePodcastStore.currentEpisode`.
- De-duplicate completion handling by native sequence/generation/run identity so foreground replay or failed ack does not double-write completion/session data.
- Keep existing transition replay.
- Ack max seq only after processing succeeds.

**Step 5: Run green tests**

Run: `pnpm --filter @lumoralingo/mobile test -- src/services/AudioService.test.ts -t "ledger"`

Expected: PASS.

---

## Task 6: Prefer Native mediaId In Media3 Status Logic

**Files:**
- Modify: `apps/mobile/src/services/AudioService.test.ts`
- Modify: `apps/mobile/src/services/AudioService.ts`

**Step 1: Write failing tests**

Add a test where store current episode is 42 but native status reports `mediaId: "43"` near end or ended. Assert finish/progress logic uses 43 and does not incorrectly finish 42.

**Step 2: Run red test**

Run: `pnpm --filter @lumoralingo/mobile test -- src/services/AudioService.test.ts -t "native mediaId"`

Expected: FAIL because status code still leans on store ID in some paths.

**Step 3: Implement effective episode ID**

In `onMedia3PlaybackStatusUpdate()`, derive:

```ts
const nativeEpisodeId = this.getMedia3StatusEpisodeId(status);
const storeEpisodeId = usePodcastStore.getState().currentEpisode?.id;
const effectiveEpisodeId = nativeEpisodeId ?? storeEpisodeId;
```

Use `effectiveEpisodeId` for successor checks and finish decisions. Keep transition reconciliation before finish logic so store catches up when possible.

**Step 4: Run green test**

Run: `pnpm --filter @lumoralingo/mobile test -- src/services/AudioService.test.ts -t "native mediaId"`

Expected: PASS.

---

## Task 7: Verification

**Files:**
- All modified files.

**Step 1: Run focused mobile tests**

Run: `pnpm --filter @lumoralingo/mobile test -- src/services/AudioService.test.ts src/services/podcastPlaybackBackend.test.ts src/features/podcast/media3AudioChunking.test.ts`

Expected: PASS.

**Step 2: Run typecheck**

Run: `pnpm --filter @lumoralingo/mobile typecheck`

Expected: PASS.

**Step 3: Inspect diff**

Run: `git diff -- apps/mobile/src/services/AudioService.ts apps/mobile/src/services/AudioService.test.ts apps/mobile/src/services/podcastPlaybackBackend.ts apps/mobile/src/features/podcast/media3Audio.ts apps/mobile/modules/lumora-media3-audio/android/src/main/java/expo/modules/lumoramedia3audio/LumoraMedia3AudioModule.kt docs/plans/2026-06-05-mobile-podcast-media3-background-autoplay-design.md docs/plans/2026-06-05-mobile-podcast-media3-background-autoplay-implementation.md docs/investigations/mobile-podcast-media3-background-autoplay-handoff.md`

Expected: Only intended files changed.

**Step 4: Device verification when available**

Run non-destructive commands only:

```powershell
adb devices -l
adb logcat -c
adb logcat | rg "AudioService|LumoraMedia3Audio|queue_seeded|queue_appended|media_item_transition|item_started|item_completed|playback_state|progress_checkpoint|onPlayWhenReadyChanged|onPlaybackSuppressionReasonChanged|start-v2|ingest-v2|end-v2|syncPosition"
adb shell dumpsys media_session
adb shell dumpsys activity services com.lumoralingo.practice
adb shell run-as com.lumoralingo.practice cat shared_prefs/lumora_media3_playback_ledger.xml
```

Expected during background playback:

- `nativeQueueLength >= 3` for autoplay sources, preferably current + 10.
- Native `queue_seeded.mediaItemCount > 1`.
- `media_item_transition` and `item_completed` fire at episode boundaries.
- Service/session remain visible while playback continues.
- Returning to app replays/acks ledger without stale completed-episode progress.
