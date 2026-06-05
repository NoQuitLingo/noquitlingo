# Mobile Podcast Native Progress Snapshot Design

Date: 2026-06-05

## Problem

Android Media3 playback can continue while React Native JS is suspended. During that period F12/network tooling will not show progress requests, and JS cannot reliably send backend heartbeats or completion requests. The current Media3 native ledger records playback as an event stream. This improved background autoplay, but long background playback can still make progress reconciliation fragile:

- `progress_checkpoint` and diagnostic events can outnumber completion events.
- The native ledger is bounded, so old events can be evicted before JS returns.
- A completed episode's `item_completed` fact is more important than ordinary progress, but it currently competes with ordinary events in the same queue.
- JS may foreground after Media3 has advanced multiple episodes, while the JS store still points at an older episode.

The target issue is not that JS fails to request while backgrounded. That is expected. The issue is that the facts needed to repair backend state must survive until JS can sync them.

## Goals

- Keep backend networking in JS. Native must not know auth tokens, retry policy, API schemas, or dereferenceable backend/account data. Native persists only a required opaque JS-provided `syncScopeId` token so JS can avoid syncing or applying playback facts under the wrong account scope.
- Make native the short-term authority for Android Media3 playback facts while JS is backgrounded.
- Persist episode-scoped progress/completion facts instead of relying only on an event queue.
- Preserve completion as a sticky fact that cannot be overwritten by later partial progress.
- Let JS pull pending native facts on foreground/status/checkpoint and sync them through strict typed podcast APIs.
- Acknowledge native facts only after JS successfully applies the required backend sync.
- Gate every Media3 live path by scope, not only snapshot sync: status handling, ledger replay, checkpoint, unload/session sync, local store updates, and queue transition handling must verify that playback `syncScopeId` matches the current active JS scope before mutating UI/store or writing backend state.
- Keep the native event ledger available only for debugging/diagnostics; it must not be part of completion/progress repair.

## Non-Goals

- Do not implement native-to-backend HTTP requests.
- Do not move session-v2 active-time accounting into native.
- Do not redesign backend podcast progress tables beyond the minimal version/conditional-write metadata needed for safe podcast progress conflict handling.
- Do not change iOS or Expo audio behavior.
- Do not add user-facing settings or controls.

## Current Context

The existing Android Media3 module already records useful facts in native:

- `item_completed` on automatic Media3 transitions and playlist end.
- `progress_checkpoint` every 30 seconds while playing.
- `media_item_transition`, `item_started`, and diagnostics.

JS currently pulls native ledger events through `getPlaybackLedgerEventsSince(0)`, processes them by episode id, and calls `ackPlaybackLedgerEvents(maxSeq)` after successful processing. The new implementation should stop using ledger replay for backend progress/completion repair. Ledger events remain diagnostic only; durable progress must use the native snapshot store.

Backend progress authority remains `podcast_episode_progress`, where `position_seconds` is the saved resume position and `is_finished` is independent and sticky. `/api/podcast/episode/{id}/position/sync` currently rejects updates whose client timestamp is older than the existing `last_synced_at` before applying sticky completion merge. The implementation should replace that route contract with typed completion-sync/progress-repair endpoints so `is_finished=true` can still sticky-merge when the position timestamp is stale. Position conflict handling must move to an explicit typed preflight plus atomic conditional repair contract so old Android pending progress cannot overwrite newer server/device progress merely because JS reconciled later. The current ORM has no `progress_version`; this design requires a real integer version column rather than timestamp precision plus float position comparisons.

Hard rollout gates:

1. Backend stale completion merge must ship before JS acks native completion facts.
2. Typed `/position`, `/position/completion-sync`, and `/position/progress-repair` responses with applied/equivalent/conflict proof must ship before JS acks native facts from backend responses.
3. Scope gating and account-switch freeze/stop policy must ship before any native fact can mutate store/UI, write backend state, or be acknowledged from a backend result.
4. Native completion snapshot persistence may ship before progress CAS as native-only durability, but JS must not enable completion backend reconciliation until gates 1-3 are met.
5. JS must not enable native progress repair writes until backend atomic CAS/conditional repair is implemented and tested.

## Recommended Design

Use a native `PodcastProgressSnapshotStore` beside the current ledger. It stores pending progress and completion facts per `(syncScopeId, episodeId)` for Media3 playback. Completion and latest progress are independently durable and independently acknowledged. JS pulls these facts and syncs only facts that match the currently active opaque account/backend scope token.

Native responsibilities:

- Observe Media3 playback state and transitions.
- Accept `syncScopeId` in the native playback request and store it in current native-run state.
- Upsert one progress fact per `(syncScopeId, episodeId)`.
- Upsert one completion fact per `(syncScopeId, episodeId)` when Media3 emits an explicit completion event.
- Include `syncScopeId` in emitted playback status payloads and ledger event payloads.
- Keep progress and completion pending independently until JS acknowledges each fact.
- Persist `nativeRunId`, `sourceGeneration`, and a persisted monotonic `snapshotSeq` for snapshot/fact ordering and ack.
- Persist playback rate when Media3 knows it.
- Expose module-level methods for JS to read snapshots and ack individual facts even when there is no active JS `Media3AudioSession` handle.

JS responsibilities:

- Pull pending facts when app returns foreground, when Media3 status arrives, on checkpoint, and before unload where possible.
- Compare each fact's `syncScopeId` and active playback `syncScopeId` to the current JS-generated account/backend scope token.
- Maintain a synchronous in-memory `activeNativePodcastSyncScopeId` cache. Status/control paths must not await AsyncStorage or async account scope lookup for scope validation.
- Update `activeNativePodcastSyncScopeId` during app platform initialization, after account activation/switch, and before starting Media3 playback. If the active native scope is unknown/null, treat every Media3 live path as unsafe for store/backend mutation until the cache is populated.
- On scope mismatch, do not mutate podcast store/UI, do not replay ledger into backend writes, do not start/end sessions, do not checkpoint/unload-sync, and do not ack mismatched facts. Only reading native pending facts for diagnostics/reconciliation decisions is allowed.
- Gate control commands by scope as well: `pause`, `resume`, `seek`, `setPlaybackRate`, `appendQueue`, `playNextFromQueueIfAvailable`, and any command that can create native facts or mutate UI/backend state must verify playback scope matches `activeNativePodcastSyncScopeId` before executing.
- On account/backend switch while old Media3 playback continues, stop the old scoped playback after flushing release progress, then refresh `activeNativePodcastSyncScopeId`. Do not support cross-account background playback continuity.
- Sync progress facts through `/position/progress-repair` for progress repair by default. Do not use native facts to count background study time in the first rollout.
- Sync completion facts with `is_finished: true` and `duration_seconds` through new typed JS API helpers.
- Start/end session-v2 only when JS owns enough context for session accounting.
- Ack native facts only after the backend response confirms the intended progress/completion state was applied or is already equivalent.

Account/backend switch state machine for first rollout:

1. Increment an `accountRuntimeGeneration` / `nativeSyncGeneration` counter, enter `switchingScope`, and freeze Media3 controls, status-driven store mutations, checkpoint/unload writes, session start/end, ledger replay writes, and native fact backend sync.
2. Retain the old `activeNativePodcastSyncScopeId` and old `media3PlaybackSyncScopeId` in memory long enough to write a release progress fact for the old playback scope.
3. Wait for any in-flight native fact reconciliation to drain or mark it cancelled by generation. In-flight tasks must recheck generation before each backend write and before each native ack.
4. Await `remove()` / native stop, or an explicit `flushReleaseProgressSnapshot()` plus stop, so release persistence is observable before auth/backend runtime changes.
5. Apply account/backend activation and refresh auth runtime.
6. Resolve and set the new synchronous `activeNativePodcastSyncScopeId` cache.
7. Exit `switchingScope`; only facts and live events matching the new active scope may mutate UI/store or write backend state.
8. Old-scope pending facts remain in native storage for later matching-scope reconciliation or explicit cleanup; they must not be synced under the new account/backend.

Async reconciliation generation rules:

- Each reconciliation run captures `activeNativePodcastSyncScopeId`, `accountRuntimeGeneration`, API base URL identity, and auth account identity before reading facts.
- Before every backend preflight, backend write, session write, local store mutation, and native ack, re-read the synchronous generation/scope cache and abort the fact if any captured identity changed.
- If generation changes after a backend write but before native ack, do not ack from the stale run. Queue a fresh reconciliation under the new generation; it can prove equivalence before acking.
- Account switch should not rely on promises being instantly cancellable. Generation checks are the safety boundary; cancellation/drain is best effort for latency.
- Backend helper calls used by reconciliation must not cache base URL/token independently from the captured runtime identity without a generation check.
- First rollout chooses account isolation over guaranteed old-scope final sync. Do not block account/backend switching on sending old-scope release/completion facts to the old backend. Those facts remain pending locally and may sync only when the matching old scope becomes active again. If the account/backend is removed or never reactivated, losing those pending old-scope facts is an accepted first-rollout tradeoff unless product requirements change.

## Native Snapshot Shape

`syncScopeId` must be an opaque random token generated and owned by JS, not the raw mobile persistence `scopeId` and not a deterministic hash of account/backend data. The existing mobile persistence scope string includes account and backend origin data, so it must not be persisted directly in native storage.

```ts
// Stored in AsyncStorage as a mapping from raw mobile scope id to UUID.
syncScopeId = await getOrCreateNativePodcastSyncScopeToken(rawMobileScopeId);
```

The token should be a random UUID or equivalent high-entropy value. It is only an equality key. Native must not parse it. This avoids storing raw backend URLs, raw account ids, or deterministic hashes that can be correlated by enumerating known origins/accounts. Mobile implementation must use a React Native safe secure RNG such as `expo-crypto` / `Crypto.randomUUID` when available; it must not fall back to `Math.random()` for `syncScopeId` generation. If the dependency is missing, add it explicitly before implementing token generation.

Token creation must be race-safe. `getOrCreateNativePodcastSyncScopeToken(rawMobileScopeId)` should use a JS single-flight per raw scope id, read before write, and re-read after write so concurrent playback starts cannot permanently create two different native scope tokens for the same raw mobile scope. Media3 podcast playback must not start until the canonical token has been resolved. Do not send speculative/loser tokens to native. If an interrupted race produces facts under a non-canonical token, JS must not sync them under the active scope; purge the invalid-token facts explicitly rather than aliasing them.

Removed-account/backend cleanup policy for first rollout:

- Do not alias an old opaque token to a new scope.
- When an account/backend is removed, keep the token mapping if native still has pending facts for that token, or explicitly purge that token's native facts as part of removal if product accepts losing those old-scope playback facts.
- If there are no pending native facts for the token, the mapping can be deleted with the account/backend profile.
- A later cleanup can add TTL-based pruning, but cleanup must never sync old facts into a different active scope.

Expose pending facts to JS as plain serializable maps. A native record may contain both a progress fact and a completion fact for the same episode; they are acknowledged independently:

```ts
type NativePodcastProgressFactReason =
  | "playing_checkpoint"
  | "pause"
  | "seek"
  | "release";

type NativePodcastCompletionFactReason =
  | "auto_transition"
  | "item_completed"
  | "playlist_ended";

type NativePodcastProgressFact = {
  fact: "progress";
  syncScopeId: string;
  episodeId: number;
  reason: NativePodcastProgressFactReason;
  isPlaying: boolean;
  replayRunId?: string;
  startedFromFinished?: boolean;
  positionSeconds: number;
  durationSeconds?: number;
  updatedAtMs: number;
  nativeRunId: string;
  snapshotSeq: number;
  playbackRate?: number;
  sourceGeneration: number;
};

type NativePodcastCompletionFact = {
  fact: "completion";
  syncScopeId: string;
  episodeId: number;
  reason: NativePodcastCompletionFactReason;
  isPlaying: false;
  completedAtMs: number;
  updatedAtMs: number;
  completedPositionSeconds: number;
  completedDurationSeconds?: number;
  nativeRunId: string;
  snapshotSeq: number;
  playbackRate?: number;
  sourceGeneration: number;
};

type NativePodcastProgressSnapshot = {
  syncScopeId: string;
  episodeId: number;
  progress?: NativePodcastProgressFact;
  completion?: NativePodcastCompletionFact;
};
```

Native may store additional fields internally, but JS should not need them for normal sync. `syncScopeId` is opaque to native. `progress.positionSeconds` / `progress.durationSeconds` represent latest resume progress and may move backward during replay. `completion.completedPositionSeconds` / `completion.completedDurationSeconds` represent the explicit completion fact and must be preserved even if later replay/seek progress changes latest progress. `updatedAtMs` and `completedAtMs` are diagnostic/local ordering fields; JS should not use them as backend conflict timestamps.

## Native Update Rules

Playback start:

- JS gets or creates the current random opaque `syncScopeId` token for the active raw mobile persistence scope and passes it in `startMedia3Audio` options for podcast playback.
- JS must await canonical token resolution before calling native `start`. Starting native playback with a speculative token is forbidden.
- Native stores `syncScopeId` in current-run state, creates a `nativeRunId` for the Media3 run, and uses the persisted `snapshotSeq` counter for all snapshot writes.
- Starting a new run must not delete pending facts from older runs or other scopes. Only ack/retention policy may remove them.
- Native must skip snapshot writes unless `syncScopeId` is present and the MediaItem media id parses to a valid podcast episode id. This keeps Media3 PCM tap / Live CC helper sessions from creating podcast progress snapshots.

Status and ledger propagation:

- Native playback status payloads must include the current-run `syncScopeId`.
- Native ledger events must include the current-run `syncScopeId`.
- JS `Media3PcmPlaybackStatus` and `Media3PlaybackLedgerEvent` types must require `syncScopeId` for podcast playback.
- Scope gating must use the payload `syncScopeId`. `AudioService.media3PlaybackSyncScopeId` is only a local bookkeeping value and must not be used as a fallback proof for status/ledger events.
- If a podcast status or ledger event lacks `syncScopeId`, JS must treat the event as unsafe for store/backend/session mutation. It may log the event for diagnostics only.

Progress checkpoint, pause, seek, and release:

- Parse `episodeId` from the current MediaItem media id.
- Upsert only the pending `progress` fact.
- Classify the progress fact with `reason` and `isPlaying`.
- Store the latest non-negative position.
- Store duration if Media3 knows it.
- Store playback rate if Media3 knows it.
- Increment `snapshotSeq` and `updatedAtMs`.
- Do not create, clear, or overwrite the pending `completion` fact.
- Persist ordinary progress promptly. SharedPreferences `apply()` is acceptable for ordinary checkpoint churn.

Seek/release timing:

- Do not write a seek progress fact directly from `seekTo()` before Media3 reports the new position.
- Write seek progress from `onPositionDiscontinuity` using `newPosition` when the discontinuity reason represents a user/app seek.
- Write release progress before `releasePlayback()` clears `player`, `mediaSession`, `sourceGeneration`, `nativeRunId`, or current-run `syncScopeId`.
- Release progress should use the last known player position/duration and reason `release`.
- Native `stop`/`remove` should be awaitable from JS and should not resolve until release progress has been written or a write failure has been logged.

Item completed:

- Parse `episodeId` from the completed MediaItem.
- Upsert only the pending `completion` fact.
- Preserve the native completion reason. Android Media3 automatic queue advancement currently records `auto_transition`; this reason must be represented directly or mapped explicitly before writing the completion fact.
- Set `completedAtMs` if absent.
- Set `completedPositionSeconds` to the best completion position.
- Set `completedDurationSeconds` to the best known duration.
- Also update the pending `progress` fact to the completion values unless native has a better latest progress value.
- If duration is known and larger than position, position may be normalized up to duration for completion sync.
- Increment `snapshotSeq` and `updatedAtMs`.
- Persist completion synchronously enough to survive immediate process death. With SharedPreferences, completion writes should use `commit()` rather than only `apply()`.

Native persistence/threading constraints:

- Keep the snapshot store payload bounded and small: one latest progress fact and one completion fact per `(syncScopeId, episodeId)`, plus minimal ack/diagnostic metadata.
- All snapshot store read/modify/write operations must be serialized through one synchronized block or one single-thread executor; avoid concurrent JSON read/modify/write races between Media3 callbacks and JS module calls.
- Ordinary progress checkpoint writes may use `apply()` and should not block the playback callback path.
- Completion and release writes need observable durability. Prefer a small critical section with `SharedPreferences.commit()` only for completion/release facts, or dispatch to a dedicated single-thread IO executor and make native transition/stop completion wait for that write result when required.
- Do not perform unbounded JSON work on the main thread. If SharedPreferences JSON is used, enforce a hard cap before serialization and test the worst-case payload size.
- Completion `commit()` failure must leave the in-memory fact pending for the current process when possible and must log enough context for diagnosis.

Seek/replay after completion:

- If user explicitly seeks or restarts a completed episode, native may update position.
- JS should mark a new playback run as replay when it starts from a finished episode. Pass `startedFromFinished: true` and a fresh `replayRunId` to native at Media3 start or when an explicit replay action occurs.
- Native should copy `startedFromFinished` / `replayRunId` into progress facts for that replay run, including `playing_checkpoint` facts.
- Native updates only the pending `progress` fact. It must not alter any pending `completion` fact.
- If the completion fact has already been acknowledged and removed, replay progress can still be synced through `/position/progress-repair` as ordinary progress. Backend `is_finished` remains sticky and must not be cleared.
- Finished backend sync uses completion fact fields. Replay/resume repair uses progress fact fields.
- Replay-after-completion is a special progress branch. It may legitimately move `position_seconds` backward while preserving `is_finished=true` when all are true: server preflight reports `is_finished=true`, or the matching completion fact was acked in the same reconciliation loop and a follow-up/preflight proof confirmed backend finished state; the progress fact is newer than the completion fact (`progress.snapshotSeq > completion.snapshotSeq` when both are present); and the progress fact has `startedFromFinished=true` / matching `replayRunId`. With this marker, `playing_checkpoint` facts from a replay run are valid replay progress rather than stale checkpoint churn.
- Do not rely on a non-durable remembered acked completion seq after app restart. After completion fact is acked and removed, backend preflight `is_finished=true` is the durable proof that replay rollback may preserve finished state.
- Define resume comparison thresholds in code, not ad hoc at call sites. Initial recommended constants: `RESUME_EQUIVALENCE_EPSILON_SECONDS = 2`, `MATERIAL_PROGRESS_DELTA_SECONDS = 5`, and `COMPLETION_NEAR_END_EPSILON_SECONDS = PODCAST_END_EPSILON_SECONDS` (currently 3 seconds). A progress fact is equivalent if its position differs by at most the resume epsilon; it is materially newer/ahead only if it advances beyond the material delta or repairs an empty/near-zero server position.
- Normal server-ahead skip rules do not apply to this replay branch. Instead, use conditional repair with an expected server completed state so replay resume can move from near-end to the user's replay position without clearing completion.
- If those replay conditions are not met, a progress fact behind server position is treated as stale and should be skipped/acked when server state is equivalent/newer.
- This matches backend semantics: `is_finished` is sticky, while `position_seconds` may move backward for replay.

Eviction:

- Pending completion facts should not be evicted by ordinary progress.
- If a hard cap is needed, evict oldest progress-only facts first and never evict a pending completion fact solely because ordinary progress grew.
- The active queue is small, so a per-scope/per-episode map should normally stay well below any cap.
- Mismatched-scope facts may remain pending until that scope becomes active again or a future explicit cleanup path removes stale scope data.
- Removed-account or removed-backend facts should remain pending in the first rollout rather than risk wrong-scope sync. A later explicit cleanup command can prune stale scope tokens after product policy is defined.

## Native Module API

Add methods to the Media3 native module wrapper:

```ts
type NativePodcastProgressAck = {
  syncScopeId: string;
  episodeId: number;
  fact: "progress" | "completion";
  snapshotSeq: number;
};

type NativePodcastProgressAckResult = NativePodcastProgressAck & {
  status: "acked" | "already_absent" | "kept_newer" | "failed";
  currentSnapshotSeq?: number;
  error?: string;
};

getPendingMedia3PodcastProgressSnapshots(): Promise<NativePodcastProgressSnapshot[]>;
ackMedia3PodcastProgressSnapshots(
  acks: NativePodcastProgressAck[],
): Promise<NativePodcastProgressAckResult[]>;
```

The Media3 playback session wrapper should also change `remove()` from fire-and-forget to `remove(): Promise<void>`. Its native `stop` path must resolve only after release progress has been persisted or the persistence failure has been logged. JS should await `remove()` during unload/account switch, then run a final best-effort fact reconciliation.

These APIs should be module-level exports from `apps/mobile/src/features/podcast/media3Audio.ts`, not only methods on an active `Media3AudioSession`. The session object may delegate to them for convenience, but backend snapshot reconciliation must still work after JS state is rebuilt or when no current session handle exists.

No-handle recovery scope:

- First rollout guarantees backend progress/completion repair without an active JS `Media3AudioSession` handle.
- First rollout does not guarantee visible player UI/control reattachment after JS rebuild. Current status listeners and controls are established through `startMedia3Audio`.
- If product scope requires foreground UI recovery for an already-running native Media3 service, add a separate module-level `getCurrentMedia3PlaybackStatus()` and/or attach/reconnect API. Do not overload progress snapshots as player-control state.

Ack semantics:

- Ack removes only the matching fact (`progress` or `completion`) for `(syncScopeId, episodeId)` when that fact's current `snapshotSeq <= ack.snapshotSeq`.
- Acking completion must not remove a pending progress fact for the same episode.
- Acking progress must not remove a pending completion fact for the same episode.
- If native has a newer fact for that episode, keep the newer fact pending.
- Acking one episode must not remove another episode's pending state.
- Acking one scope must not remove another scope's pending state for the same episode id.
- Ack API returns one result per requested fact so JS can distinguish removed facts from already-absent facts, newer facts retained because `snapshotSeq` advanced, and storage failures that need retry/logging.

## JS Sync Flow

Add a Media3 snapshot reconciliation path in `AudioService`:

```ts
async reconcileMedia3NativeProgressSnapshots(reason) {
  if (this.media3SnapshotReconciliationInFlight) {
    this.media3SnapshotReconciliationQueued = true;
    return this.media3SnapshotReconciliationInFlight;
  }

  const runIdentity = this.captureNativeSyncIdentity();
  const snapshots = await getPendingMedia3PodcastProgressSnapshots();
  if (!this.isNativeSyncIdentityCurrent(runIdentity)) return;

  for (const fact of orderFactsForSync(snapshots, runIdentity.scopeId)) {
    if (!this.isNativeSyncIdentityCurrent(runIdentity)) break;
    const result = await syncFactToBackend(fact, runIdentity);
    if (!this.isNativeSyncIdentityCurrent(runIdentity)) break;
    if (result.applied || result.equivalent) {
      ack.push({
        syncScopeId: fact.syncScopeId,
        episodeId: fact.episodeId,
        fact: fact.fact,
        snapshotSeq: fact.snapshotSeq,
      });
    }
  }

  if (!this.isNativeSyncIdentityCurrent(runIdentity)) return;
  await ackMedia3PodcastProgressSnapshots(ack);
}
```

The actual implementation should mirror the existing ledger reconciliation single-flight pattern: hold one `media3SnapshotReconciliationInFlight` promise, coalesce additional triggers into one queued rerun, and only ack facts from the native read that produced the current ack batch.

Trigger points:

- Before handling any Media3 status that could mutate store/UI/session/backend state, perform synchronous scope validation. If playback scope does not match the active JS scope, skip live status handling except for reading pending native facts.
- Do not await backend snapshot reconciliation on every 500ms native status update. Status handling should do fast scope validation and update safe visible playback state only for matching scope; backend repair should be debounced/fire-and-forget through the single-flight reconciler.
- Await snapshot reconciliation before a status-driven episode transition only when ordering is required to avoid applying a stale transition or losing a completion fact. Ordinary position/buffering status updates must not block on network.
- On AppState transition to `active`; register this once from `AudioService.init()` and guard against duplicate subscriptions on singleton reuse.
- On AppState transition to `inactive` or `background` as a best-effort flush.
- On explicit `audioService.checkpoint()`.
- Before `unload()` removes Media3 playback, regardless of whether JS still has a valid session token.
- After native `stop/remove` completes, run one final best-effort snapshot reconciliation because release progress may be written during native stop.
- On network-online transition if the implementation adds a network-status dependency (`@react-native-community/netinfo` or `expo-network`) with tests/mocks. Otherwise, treat online retry as a post-first-rollout enhancement and rely on AppState/auth/account/checkpoint triggers in the first rollout.
- After auth runtime initialization and after account activation/switch completes.

Retry ownership:

- `AudioService.init()` owns AppState/checkpoint/unload reconciliation registration.
- Mobile auth/account runtime owns auth/account retry triggers. `apps/mobile/src/lib/platform-init.ts` or the account activation path should explicitly call an exported `audioService.reconcileMedia3NativeProgressSnapshots("auth-runtime" | "account-activated")` after auth runtime is initialized and after active account/backend scope changes are applied.
- If the project later introduces a shared account/auth event bus, this call can move behind that event bus, but ownership must remain explicit; do not rely on incidental status events for auth/account retries.

Ordering:

- Sync completion facts before progress facts.
- For the same episode, sync only the latest progress fact and the latest completion fact.
- If multiple facts are already collapsed by native, sort by `updatedAtMs` / `completedAtMs` or `snapshotSeq` for deterministic logs.
- Skip and do not ack facts whose `syncScopeId` does not match the active JS scope.

Backend mapping:

- Completion fact for the active session episode: call `session/end-v2` only when `sessionId/sessionToken/sessionEpisodeId` still match the fact episode. Use `completedPositionSeconds` and a resolved numeric `duration_seconds` derived from `completedDurationSeconds`, player state, preflight state, episode metadata, or `0` if unknown.
- Completion fact for any other episode, or for an episode whose JS session is missing/stale: call `POST /episode/{episodeId}/position/completion-sync` with completion position, completion duration, timestamp, device metadata, and fact playback rate when available.
- If active-session `end-v2` returns `accepted: false`, fails, or cannot be verified as applying `is_finished`, call `POST /episode/{episodeId}/position/completion-sync` and do not ack until that typed sync confirms finished state.
- Progress facts should default to `POST /episode/{episodeId}/position/progress-repair` for resume repair, including `playing_checkpoint`, `pause`, `seek`, and `release` reasons.
- Do not call `session/ingest-v2` for `seek`, `pause`, or `release` progress facts. Backend v2 session accounting can derive active time from elapsed time and position gain, so non-playing repair facts must not be ingested as listening activity.
- First rollout should not attempt to count long Android background playback as study time. If later product requirements need that, only `reason: "playing_checkpoint"` progress facts with `isPlaying: true` and a current matching session may use `session/ingest-v2` under a separate study-time design.
- Progress fact for non-active episode: call `POST /episode/{episodeId}/position/progress-repair` only if it is materially newer than local/known progress or is needed for visible resume repair.

Duration precision:

- Native facts use floating-point seconds for position and duration.
- Native facts may omit duration when Media3 does not know it yet, but API requests/responses must use required `duration_seconds: number`; use `0` to represent unknown duration at the API boundary.
- Before calling completion sync or progress repair, JS should derive the best known duration from the native fact, active player state, backend preflight state, or episode metadata. Do not drop a completion fact solely because native omitted duration.
- Sync and conditional repair requests must use `duration_seconds: number`; remove the old `duration?: int` request field from the mobile/backend contract.
- Position and duration should both stay float seconds at the API boundary. Backend may round only when updating `PodcastEpisode.duration_seconds` if that ORM column remains integer.

Timestamp policy:

- Completion facts and progress facts use different conflict rules.
- For completion facts through `POST /position/completion-sync`, JS may use sync attempt time for the request timestamp, but backend must sticky-merge completion even if the timestamp is stale.
- For progress facts, do not blindly use JS sync attempt time as proof that the native position is newer. An old pending Android progress fact can otherwise move resume position backward after another device already advanced the episode.
- Progress fact sync must first read current `/episode/{episodeId}/position`, compare server `position_seconds` / `is_finished` / known duration against the native progress fact, and decide whether the fact is needed.
- If progress repair is needed, write through `POST /position/progress-repair`. The request must be conditional on the preflight state and must use `progress_update_policy: "repair_if_unchanged"`. The server must reject/return conflict if progress changed after preflight.
- If server progress is already ahead/equivalent and the fact is not an allowed replay-after-completion rollback, skip/ack the native progress fact as no longer needed rather than writing.
- Do not rely on the later reconciliation `Date.now()` as the progress conflict timestamp. Progress repair safety comes from the preflight/CAS predicate, not from client wall-clock time.
- `GET /episode/{episodeId}/position` must return a typed preflight response with enough server state for CAS, for example:

```ts
type PodcastPositionPreflightResponse = {
  exists: boolean;
  position_seconds: number;
  duration_seconds: number;
  is_finished: boolean;
  last_synced_at?: string | null;
  server_timestamp: number;
  progress_version: number | null;
};
```

- Conditional progress repair must be atomic on the backend, in one DB transaction. The update should compare `progress_version` plus expected position/finished state from preflight before writing. JS-only preflight comparison is not sufficient.
- If the CAS precondition fails, backend returns a typed conflict response containing current server state; JS re-evaluates whether the fact is obsolete or should remain pending.
- `progress_version` contract:
- Add an Alembic migration for `podcast_episode_progress.progress_version INTEGER NOT NULL DEFAULT 1` and backfill local/dev rows to `1`.
- Newly inserted rows from any write path start at `1`; every accepted update that mutates `position_seconds`, `duration_seconds`, `is_finished`, `last_mode`, `last_synced_at`, `device_id`, `device_type`, or `playback_rate` increments it exactly once in the same transaction.
- Every code path that writes `podcast_episode_progress` must go through one version-aware service helper or explicitly increment the version: completion sync, progress repair, web/mobile ordinary progress sync, `session/ingest-v2`, `session/end-v2`, any session-start resume anchor that writes progress, admin/import scripts, and tests/factories that persist progress rows.
- The same version-aware writer/helper must preserve existing side effects. In particular, when `is_finished` transitions from false to true, it must invalidate the user's content/podcast continue cache (`cache_service.bump_version("content", user_id)` or the project's centralized equivalent) after a successful commit. If the write is equivalent or already finished, do not emit redundant cache bumps unless existing behavior requires it.
- Preflight response returns `exists: false` and `progress_version: null` when no row exists. It must not overload synthetic `position_seconds: 0` as an absent-row proof.
- Conditional repair request must include an `expected` object with either `{ exists: true, progress_version, position_seconds, is_finished }` or `{ exists: false }`. The backend update/insert predicate must include the expected condition.
- No-row conditional repair must be an atomic insert-if-absent under the unique `(user_id, episode_id)` constraint. If another writer creates the row between preflight and repair, return typed `conflict` with current server state instead of overwriting or treating the native fact as applied.
- All progress writers must be version-aware before native progress repair CAS is enabled.
- `GET /episode/{episodeId}/position`, `POST /episode/{episodeId}/position/completion-sync`, and `POST /episode/{episodeId}/position/progress-repair` must declare strict backend `response_model`s and regenerate shared OpenAPI types; untyped `unknown` responses are not allowed.
- Completion sync and progress repair must return typed ack-safe outcome fields. Required shape:

```ts
type PodcastPositionState = {
  exists: boolean;
  position_seconds: number;
  duration_seconds: number;
  is_finished: boolean;
  last_synced_at?: string | null;
  progress_version: number | null;
  server_timestamp: number;
};

type PodcastPositionSyncOutcome =
  | "applied"
  | "equivalent"
  | "conflict"
  | "ignored";

type PodcastCompletionSyncRequest = {
  sync_kind: "completion";
  is_finished: true;
  position_seconds: number;
  duration_seconds: number;
  timestamp: number;
  device_id: string;
  device_type?: string;
  playback_rate?: number;
};

type PodcastProgressRepairExpectedState =
  | {
      exists: true;
      progress_version: number;
      position_seconds: number;
      is_finished: boolean;
    }
  | {
      exists: false;
    };

type PodcastProgressRepairRequest = {
  sync_kind: "progress_repair";
  position_seconds: number;
  duration_seconds: number;
  device_id: string;
  device_type?: string;
  playback_rate?: number;
  progress_update_policy: "repair_if_unchanged";
  expected: PodcastProgressRepairExpectedState;
};

type PositionSyncResponse = {
  success: boolean;
  outcome: PodcastPositionSyncOutcome;
  applied: boolean;
  equivalent: boolean;
  conflict: boolean;
  state: PodcastPositionState;
  message?: string | null;
  progress_percent?: number | null;
};
```

- Native fact ack decisions must use `applied` / `equivalent` / `conflict` and the returned `state`. Do not include or consume the old `conflict_resolved` field.
- Do not send `completedAtMs` or `updatedAtMs` as the backend completion conflict timestamp. Those times may be older than the server's current `last_synced_at`; backend sticky completion must handle that explicitly.
- Backend implementation should also harden stale completion handling: `sync_kind: "completion"` / `is_finished: true` merges the finished flag even if the request timestamp is older than existing `last_synced_at`. The stale timestamp may still prevent ordinary position overwrite, but it must not prevent sticky completion.
- Stale completion merge must be an atomic backend branch in the same transaction:
- Lock or update the `podcast_episode_progress` row for `(user_id, episode_id)`.
- Always set `is_finished = true` when request `is_finished=true`, regardless of stale client timestamp.
- Merge duration as `max(existing_duration, completion_duration)` whenever completion duration is present.
- If existing state was not finished before this request, promote `position_seconds` to `max(existing_position, completion_position)` when completion position is ahead or when existing position is empty/near-zero. This repairs the common background case where the server only has a partial checkpoint.
- If existing state was already finished before this request, preserve the existing resume position by default. Treat a far-from-end finished position as possible replay resume, not as stale partial progress.
- If existing state was already finished but position is empty/near-zero and completion position is near end, promote to completion position.
- Update `last_synced_at` only when the incoming timestamp is newer than current `last_synced_at`; stale completion can still mutate `is_finished`, `duration_seconds`, and possibly `position_seconds` without moving `last_synced_at` backward.
- Increment `progress_version` if any field changed, including sticky `is_finished` or duration/position repair.
- Return `outcome: "applied"` when the stale completion changed state, or `outcome: "equivalent"` when the row already represented finished/equivalent state.
- Add clock-skew tests where device time is behind server time and where `end-v2` writes server time before the required `/position/completion-sync` completion proof.
- Keep native event times in logs for diagnosis.

Failure handling:

- If backend sync fails or returns neither `applied` nor `equivalent`, do not ack that fact unless a follow-up preflight proves the native fact is obsolete.
- Continue attempting later facts when safe, but do not let a failed earlier fact block unrelated episode completions.
- Log concise errors with episode id, native seq, finished flag, and reason.
- If a fact scope does not match the active JS scope, do not treat it as a sync failure; retain it pending and skip ack.

Ack response rules:

- Ack only after the backend response proves the intended state was applied or is already equivalent.
- `session/end-v2` does not currently return `is_finished` or final position, so it is not sufficient as completion ack proof by itself.
- For active completion, either always follow `end-v2` with `GET /episode/{episodeId}/position` and ack only if it returns `is_finished: true`, or call `/position/completion-sync` after `end-v2` and ack only if `PositionSyncResponse.state.is_finished === true` and the response is `applied` or `equivalent`.
- Add explicit TypeScript return types for `podcastApi.syncCompletionPosition` and `podcastApi.repairPositionConditional` so JS can verify `state.is_finished`, `state.position_seconds`, `outcome`, `applied`, `equivalent`, and `conflict` fields.
- Add explicit shared API helpers for native reconciliation instead of ad-hoc `apiGet` / `apiPost` calls in `AudioService`: `podcastApi.getPositionPreflight(episodeId)`, `podcastApi.syncCompletionPosition(...)`, and `podcastApi.repairPositionConditional(...)`.
- `podcastApi.repairPositionConditional(...)` must require the discriminated `expected` object and `progress_update_policy: "repair_if_unchanged"`; JS must not be able to call progress repair without CAS proof.
- For completion `/position/completion-sync`, ack only when the response confirms `is_finished: true` or a follow-up position read confirms it.
- For progress facts, ack when the preflight read shows server state is already equivalent/newer, or when the conditional repair response confirms the repaired position was accepted. If the compare-and-set precondition fails, do not overwrite server progress; re-read server state and ack only if the fact is no longer needed.

Idempotency:

- Backend `is_finished` is sticky, so repeated finished syncs are safe.
- `position_seconds` may move backward for replay. Completion sync must send completion fact fields rather than a stale partial replay value. Progress sync may later send replay/resume `positionSeconds`; backend must preserve `is_finished` while updating resume position when conflict rules allow it.
- Native ack by `(syncScopeId, episodeId, fact, snapshotSeq)` prevents deleting newer local state after an older sync succeeds late.

## Interaction With Event Ledger

The event ledger should remain for diagnostics only. Snapshot reconciliation should run before foreground status/transition handling, and backend progress/completion repair must come from snapshot facts. Ledger events must not mutate store/UI, start/end sessions, or write backend state.

Ledger ack policy:

- Existing ledger ack is global contiguous `ackPlaybackLedgerEvents(maxSeq)`, not per scope. Because ledger is diagnostic-only, JS should copy/log any needed diagnostic summaries from a read batch, then ack the maximum `nativeSeq` from that batch.
- Mismatched-scope ledger events must not drive behavior and must not block ledger cleanup. They can be logged, then included in the diagnostic ack max.
- Ledger `item_completed` and `progress_checkpoint` events are diagnostic duplicates of snapshot facts, not fallback repair inputs.
- Do not change snapshot ack semantics to match ledger ack. Snapshot ack remains per `(syncScopeId, episodeId, fact, snapshotSeq)`.

## Tests

Mobile JS tests:

- Reads snapshots and acks individual facts through module-level Media3 APIs even when no active `Media3AudioSession` object exists.
- Pulls pending native completion facts and syncs finished non-current episodes to backend with `is_finished: true`.
- Skips and does not ack facts whose `syncScopeId` does not match the active opaque native sync scope token.
- Scope mismatch gates every Media3 live path: status update, ledger replay, checkpoint, unload/session sync, local store mutation, queue transition, and next-episode session start.
- Scope mismatch gates direct Media3 control commands: `pause`, `resume`, `seek`, `setPlaybackRate`, `appendQueue`, and `playNextFromQueueIfAvailable` must not execute native commands, create native facts, mutate UI/store, or write backend under the wrong active scope.
- Acks facts only after the backend response proves the intended state was applied or is already equivalent.
- Does not ack failed syncs.
- Does not ack `session/end-v2` responses with `accepted: false`.
- Completion ack does not remove pending progress; progress ack does not remove pending completion.
- Does not let an older fact ack remove a newer native seq.
- Snapshot reconciliation is single-flight and coalesces concurrent foreground/status/checkpoint/unload/online triggers into a queued rerun.
- Reconciles facts before applying foreground status jumps.
- Keeps session-v2 end path for active session completions.
- Active session `end-v2` completion sends resolved numeric `duration_seconds` and never passes undefined native duration.
- Calls typed `syncCompletionPosition` for completion facts whose JS session is missing, stale, or for another episode.
- Active completion is not acked solely from `end-v2`; it requires `/position/completion-sync` response or `GET /position` proof of `is_finished: true`.
- Uses JS sync attempt time only for completion sync requests; progress sync uses a preflight/equivalence guard and must not treat reconciliation time as proof the native position is newer.
- Backend stale timestamp with `is_finished=true` still sticky-merges completion even if position update is rejected as stale.
- Old pending progress fact does not overwrite newer server/device progress; JS preflights current server position and acks/skips stale progress facts that are no longer needed.
- Conditional progress repair sends expected server state and does not update when backend compare-and-set preconditions fail.
- Forwards completion fact playback rate when syncing finished progress.
- Uses completion fact position/duration for finished sync after replay/seek changes progress position.
- Derives API `duration_seconds` from native fact/player/preflight/metadata, or sends `0` for unknown, when native duration is omitted.
- Later replay progress sync uses progress fact position and preserves backend `is_finished=true`.
- Does not send `seek`, `pause`, or `release` progress facts to `session/ingest-v2`.
- Generates `syncScopeId` as a random opaque token and does not pass raw backend URL, raw account id, or deterministic account/backend hash to native snapshot storage.
- Uses secure RNG (`expo-crypto` / `Crypto.randomUUID` or equivalent) for `syncScopeId` and fails closed rather than falling back to `Math.random()`.
- `getOrCreateNativePodcastSyncScopeToken` is single-flight per raw scope id and re-reads after write, avoiding token races.
- Account/backend switch enters a frozen state before auth/backend mutation, flushes release progress under the old scope, awaits old playback stop, refreshes the active scope token, and only then unfreezes new-scope writes.
- In-flight reconciliation aborts backend writes and native ack when `accountRuntimeGeneration` / active scope changes between awaits.
- Diagnostic ledger reconciliation logs/inspects a read batch and acks the batch max `nativeSeq`; mismatched-scope ledger events do not block cleanup and never drive behavior.
- Uses typed `podcastApi.getPositionPreflight` and conditional sync helpers rather than parsing untyped response bodies in `AudioService`.
- Auth runtime initialization and account activation trigger retry reconciliation after prior offline/auth failures.
- If `@react-native-community/netinfo` or `expo-network` is added, NetInfo/network-online transition also triggers retry reconciliation; include explicit test mocks for the dependency.
- Treats no active `Media3AudioSession` as backend reconciliation only; does not assume visible player state was reattached.

Native/Kotlin tests or testable seams:

- Progress checkpoint upserts latest progress fact per episode.
- Pause, seek, and release upsert the latest progress fact.
- Completion upserts a separate completion fact.
- Auto-transition completion records reason `auto_transition` or an explicitly documented mapped equivalent.
- Completion fact stores `completedPositionSeconds` / `completedDurationSeconds` separately from latest progress.
- Later progress does not clear pending completion.
- Later replay/seek progress does not overwrite completion fact position/duration fields.
- Fact writes are skipped when `syncScopeId` is missing or media id is not a parseable podcast episode id.
- Status payloads and ledger events include `syncScopeId`.
- Seek progress fact is written from `onPositionDiscontinuity(newPosition)`, not from `seekTo()` before the new position is known.
- Release progress fact is written before native clears player/session/current-run state.
- Media3 PCM tap / Live CC helper playback without podcast scope creates no snapshots.
- Fact writes include correct `reason` and `isPlaying`.
- Ack removes only matching facts with matching `(syncScopeId, episodeId, fact)` and `snapshotSeq <= ack.snapshotSeq`.
- Ack API returns per-fact results for `acked`, `already_absent`, `kept_newer`, and `failed` cases.
- Acking progress does not remove completion, and acking completion does not remove progress.
- Ack for one scope does not remove the same episode id in another scope.
- `snapshotSeq` remains monotonic across process/module recreation when snapshots persist.
- Completion writes use the stronger persistence path (`commit()` when using SharedPreferences).
- Completion/release durability work is bounded and serialized; ordinary checkpoint churn does not block Media3 callback paths with synchronous commits.
- Completion `commit()` failure is logged and does not falsely ack/drop the completion fact.
- Corrupt SharedPreferences JSON recovers by resetting the snapshot store and logging the failure without crashing playback.
- Corrupt snapshot reset writes bounded diagnostic backup/log metadata and treats lost pending completions as explicit data-loss telemetry.
- Snapshot storage `schemaVersion` mismatch is handled explicitly.
- Hard cap retention evicts progress-only facts before completion facts.
- Completion survives ordinary progress churn.

Backend pytest cases:

- Stale `is_finished=true` request sticky-merges completion instead of returning before merge.
- Completion duration merges with `max(existing_duration, completion_duration)`.
- Stale completion promotes position when existing state is unfinished/empty/behind completion position.
- Stale completion preserves newer replay resume position when existing state is already finished and newer.
- Conditional progress repair succeeds when expected server state matches.
- Conditional progress repair rejects with conflict when `progress_version` / `last_synced_at` / expected position changed after preflight.
- No-row preflight returns `exists: false` and `progress_version: null`; conditional repair insert succeeds only with `expected: { exists: false }` and creates `progress_version = 1`.
- No-row conditional repair returns conflict when another writer creates the progress row between preflight and repair.
- Replay-after-completion conditional rollback updates resume position while preserving `is_finished=true`.
- Typed `/position`, `/position/completion-sync`, and `/position/progress-repair` responses include `state`, `outcome`, `applied`, `equivalent`, `conflict`, and `progress_version` fields needed for ack decisions.
- `progress_version` increments on accepted progress/completion writes across every writer path (completion sync, progress repair, session-v2 writes, web/mobile sync, and factories/imports) and conditional repair rejects stale expected versions.
- Stale completion atomic branch increments `progress_version` when it changes `is_finished`, duration, or position while preserving `last_synced_at` monotonicity.
- Stale completion and conditional repair preserve cache invalidation behavior: finishing an episode bumps the content/continue cache after commit, and equivalent no-op writes do not create unnecessary invalidations.
- Duration wire tests cover native float duration, omitted native duration, required typed `duration_seconds` request/response behavior, and `0` as unknown duration.

Manual device verification:

- Start Android Media3 podcast playback with a multi-episode queue.
- Background the app and let at least two episodes complete.
- Confirm native logs show completion facts.
- Foreground the app.
- Confirm JS sends completion syncs for all completed episodes.
- Confirm backend `/api/podcast/episode/{id}/position` returns `is_finished: true` and near-complete position/duration.
- Repeat after switching active account/backend scope before foregrounding: old-scope playback must not mutate the new account's store/UI, must not replay ledger into backend writes, and must not sync or ack facts under the new scope.
- Repeat with an existing newer ordinary progress row on the backend and with device clock behind server time: completion reconciliation should still mark `is_finished: true` because backend sticky-merges stale `is_finished=true`.
- Repeat with an old pending Android progress fact and newer server/device progress: foreground reconciliation must not move resume backward.
- Replay/seek a completed episode before foreground sync and confirm backend completion uses completed position/duration, not the replay position.
- After completion has synced, replay to 10s and confirm ordinary progress sync updates resume position while backend remains `is_finished: true`.
- Seek while backgrounded and foreground the app; confirm progress repairs without increasing podcast study-time from session-v2 deltas.
- Foreground while offline, then restore network. If a network-status dependency is included, confirm online trigger retries pending facts; otherwise confirm AppState/auth/account/checkpoint triggers retry on the next eligible event.
- If first rollout does not add network-online dependency, explicitly accept that pending facts may wait until the next AppState/auth/account/checkpoint trigger after network recovery.
- Kill/restart the app process soon after a background completion and confirm the finished snapshot is still available for JS reconciliation.

## Rollout Notes

Staged implementation order:

1. Backend contract gate: add typed preflight/sync responses, stale completion sticky merge, real integer `progress_version`, and tests.
2. Native durability gate: add scoped completion/progress snapshot storage, module-level read APIs, secure `syncScopeId` generation, and native-only tests. Do not enable JS backend reconciliation or native ack yet except in isolated tests.
3. Scope gate: add synchronous active scope cache, account-switch freeze/flush/stop state machine, generation checks, and gate all live status/control/session/ledger paths.
4. Completion reconciliation gate: enable completion-only JS backend reconciliation and per-fact native ack after gates 1-3 pass. Do not enable ordinary progress repair writes yet.
5. Progress repair gate: add backend atomic CAS/conditional repair and then enable native progress fact backend writes.
6. Cleanup/polish gate: add optional network-online retry and stale scope token cleanup policy if product wants automatic pruning.

- Keep the native ledger only as diagnostics. Remove/disable ledger-driven backend progress/completion repair as part of the new contract switch.
- The first implementation can store snapshots in the same Android SharedPreferences namespace as the ledger but under a separate key.
- SharedPreferences snapshot storage must include a `schemaVersion`, use synchronized or single-threaded writes, and tolerate corrupt JSON by logging and resetting only the unreadable snapshot store rather than crashing playback.
- Corrupt snapshot JSON reset is an explicit data-loss boundary for pending native facts. Before reset, if the raw value is below a strict size cap, copy it to a timestamped diagnostic backup key or log a redacted hash/length so the failure can be diagnosed. Emit a high-severity native log with schema version, raw length, and parse error class, but never include account/backend raw scope data.
- Completion `commit()` failures must be logged with enough context (`episodeId`, `syncScopeId`, `snapshotSeq`, reason) and the in-memory fact should remain pending for the current process when possible.
- Hard-cap retention must prefer evicting oldest progress-only facts first and must not evict pending completion facts before progress-only facts. Add tests for cap behavior.
- Use SharedPreferences `commit()` for completion writes only; ordinary checkpoint churn can use `apply()` to avoid unnecessary main-thread blocking.
- Add module-level wrapper functions in `media3Audio.ts` first, then let `AudioService` call those directly instead of depending on an active session handle.
- Generate and pass `syncScopeId` from JS at Media3 playback start as a random opaque token mapped from the raw mobile persistence scope in AsyncStorage. Do not pass the existing raw mobile persistence `scopeId`, deterministic account/backend hashes, tokens, full backend URLs, raw account ids, or user-readable secrets to native snapshot storage.
- Implement `getOrCreateNativePodcastSyncScopeToken` with per-scope single-flight, read-before-write, and re-read-after-write semantics.
- Maintain synchronous `activeNativePodcastSyncScopeId` cache and update it from platform initialization, account activation/switch, and playback start. Unknown active scope is unsafe.
- Store `media3PlaybackSyncScopeId` in `AudioService` at playback start and gate all Media3 live status, ledger, checkpoint, unload, local-store, queue-transition, and session paths against the current active native sync scope token before any mutation or backend write.
- Gate Media3 control commands (`pause`, `resume`, `seek`, `setPlaybackRate`, `appendQueue`, `playNext`) by playback scope; account/backend switch stops old scoped playback after release fact flush.
- Add `syncScopeId` to native playback request/current-run state, `Media3PcmPlaybackStatus`, and `Media3PlaybackLedgerEvent` payloads.
- Add explicit `PositionSyncResponse` TypeScript return type to completion sync and progress repair helpers.
- Add explicit TypeScript type for `PodcastPositionPreflightResponse` and update generated/shared API types if backend schemas change.
- Add `podcastApi.getPositionPreflight` and typed conditional repair/sync helper so mobile JS does not parse untyped `unknown` response bodies in `AudioService`.
- Add backend `/position/completion-sync` so stale completion still sticky-merges, and `/position/progress-repair` so ordinary progress repair uses the new typed preflight/CAS conflict contract.
- Add progress preflight/equivalence guard plus backend compare-and-set/conditional repair support before syncing native progress facts so old pending progress cannot overwrite newer server/device progress; JS preflight alone is not sufficient.
- Make native `stop/remove` await release fact persistence, or add/call `flushReleaseProgressSnapshot()` before stop and reconcile once after stop completes.
- Make snapshot persistence opt-in: native writes snapshots only when `syncScopeId` is non-empty and the current media id is a parseable podcast episode id.
- Register AppState reconciliation once from `AudioService.init()` and keep it idempotent.
- Add a snapshot reconciliation single-flight guard with queued rerun semantics, mirroring the existing Media3 ledger reconciliation guard.
- Add retry triggers for auth runtime initialized and account activation/switch completion.
- Add network-online retry only if the rollout explicitly adds `@react-native-community/netinfo` or `expo-network` plus test mocks; otherwise leave it as a follow-up enhancement.
- If SharedPreferences JSON becomes awkward, move only the snapshot store to a small Room/DataStore implementation later. Do not introduce that dependency in the first pass unless native tests prove SharedPreferences is insufficient.
- Do not remove current ledger diagnostics. They are useful for debugging Media3 queue and foreground transition behavior.

## Open Risks

- Native process death can still lose facts emitted after the last persisted snapshot. The store should write every checkpoint/pause/seek/release and use the stronger completion persistence path.
- Session-v2 active-time accounting remains JS-owned, so long background listening may still undercount study-time if JS is suspended for the whole interval. This design prioritizes durable episode progress/completion, not perfect background active-time accounting.
- Mismatched-scope facts can accumulate if a user switches/removes accounts while playback facts are pending. The first rollout should retain them rather than risk wrong-account sync; a later cleanup command can prune stale scopes after product policy is defined.

## Decision

Use native episode-scoped progress snapshots plus JS-owned backend sync. Do not implement native networking.
