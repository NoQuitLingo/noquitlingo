# Mobile Podcast Android Media3 Automation Playbook

Use this playbook to verify Android podcast playback through the custom `NoQuitLingoMedia3Audio` Media3 module in an already-running Expo dev-client or emulator. It focuses on observable evidence for service/session startup, native queue seeding, current-list lookahead, native playlist transitions, and native ledger behavior.

## Preconditions

- Android emulator or device is already running.
- Metro and backend are already running.
- App package is `com.noquitlingo.practice`.
- Do not capture screenshots during automated agent flows.
- Do not clear app data, reinstall, rebuild, prebuild, or generate native files unless the user explicitly asks.
- Prefer text evidence from ADB, UIAutomator XML, logcat, dumpsys, app `run-as`, and CDP.

## CDP Capture Timing (Important)

Current-list timing depends on the start path. A normal downloaded episode with no explicit queued context starts Media3 with the selected local item first, then builds/repairs and appends upcoming items. Explicit queued contexts, near-completion resumes and other source/backends retain their pre-start preparation. To capture both the initial request and post-start enrichment (e.g., verify `limit` or response structure), **start the CDP capture before tapping play**:

```powershell
# Start CDP capture FIRST, then tap play
pnpm --filter @noquitlingo/mobile debug:mobile:cdp `
  -- --out "$env:TEMP\noquitlingo\rn-cdp-current-list.json" `
  --duration-ms 30000 --network-bodies --body-limit 32768

# (Start CDP capture in a separate terminal, then tap play in the app)
```

The 30-second duration covers playback startup, current-list fetch, and the initial queue-seeded event window. Without pre-starting CDP, the request will already be complete before capture begins.

If you only need queue-seeding and native queue size evidence (not the HTTP request itself), ADB logcat + dumpsys is sufficient and more reliable than CDP.

## Device And Runtime Health

```powershell
adb devices -l
Test-NetConnection -ComputerName 127.0.0.1 -Port 8081
Test-NetConnection -ComputerName 127.0.0.1 -Port 8000
adb shell pidof com.noquitlingo.practice
adb shell ps -A | findstr /C:"com.noquitlingo.practice"
```

Evidence to capture:

- Emulator/device state is `device`.
- Metro `8081` and backend `8000` are reachable.
- App process exists.

## Native Surface Check

```powershell
adb shell dumpsys package com.noquitlingo.practice
```

Evidence to capture:

- `expo.modules.noquitlingomedia3audio.NoQuitLingoMedia3AudioPlaybackService` is declared.
- Service action includes `androidx.media3.session.MediaSessionService`.
- `android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK` is requested and granted.
- `lastUpdateTime` is recent enough when validating freshly rebuilt native code.

## CDP Runtime Check

```powershell
Invoke-RestMethod -Uri "http://127.0.0.1:8081/json/list" | ConvertTo-Json -Depth 8
Invoke-RestMethod -Uri "http://127.0.0.1:8081/json/version"
```

Look for a React Native target with `webSocketDebuggerUrl`. In bridgeless RN, the target may be labeled `React Native Bridgeless [C++ connection]`.

Use CDP to inspect the native module surface:

```js
(() => {
  const m = globalThis.expo?.modules?.NoQuitLingoMedia3Audio;
  return {
    hasModule: !!m,
    isAvailable: m?.isAvailable?.(),
    keys: m ? Object.keys(m).sort() : null,
  };
})();
```

Expected methods for the current Media3 path include `start`, `stop`, `pause`, `resume`, `seekTo`, `setPlaybackRate`, `getStats`, `getPlaybackCacheInfo`, `getPlaybackLedgerEventsSince`, and `ackPlaybackLedgerEvents`.

## Safe UI Start Path

Inspect UI text instead of using screenshots:

```powershell
adb shell uiautomator dump /sdcard/window.xml
adb shell cat /sdcard/window.xml
adb shell rm /sdcard/window.xml
```

Require the dump command's explicit `dumped to:` success before reading its file.
UIAutomator can print `could not get idle state` during active playback yet leave
an older hierarchy on disk. That old file is not current UI evidence. Use native
MediaSession snapshots to verify progressing playback, then pause the owned test
episode before inspecting stable controls; never infer a blank player from a
failed dump.

Typical safe path:

```powershell
adb shell input tap <Podcast Sources card center>
adb shell input tap <first Continue Listening card center>
adb shell input tap <center playback control>
```

Use visible text such as `Podcast Sources`, `CONTINUE LISTENING`, episode title, and playback controls to choose taps. Avoid transcript generation, downloads, delete/remove, or settings-changing controls unless explicitly needed.

## Media3 Playback Evidence

```powershell
adb logcat -d -v time --pid=<APP_PID> | findstr /I "AudioService Starting Media3 podcast playback queue_seeded nativeQueueLength mediaItemCount media_item_transition ExoPlayer MediaSession"
adb shell dumpsys media_session
adb shell cmd media_session list-sessions
adb shell dumpsys activity services com.noquitlingo.practice
adb shell run-as com.noquitlingo.practice ls shared_prefs
adb shell run-as com.noquitlingo.practice cat shared_prefs/noquitlingo_media3_playback_ledger.xml
```

Evidence to capture:

- `[AudioService] Starting Media3 podcast playback`.
- `nativeQueueLength` and `nativeQueueEpisodeIds`.
- Native `queue_seeded` with `mediaItemCount` and `mediaIds`.
- `ExoPlayerImpl Init` and `MediaSessionImpl Init` with AndroidX Media3 version.
- `dumpsys media_session` contains `androidx.media3.session.id.noquitlingo-media3-audio`.
- Media session queue size is greater than 1 for auto-next verification.
- `NoQuitLingoMedia3AudioPlaybackService` is active, foreground, and notification category is `transport`.

## Runtime Interpretation Rules

- Internal Preview/Release builds may be non-debuggable, so `run-as` and CDP are optional capabilities rather than prerequisites. Static `versionCode` or `versionName` values do not prove a native revision; use trusted build provenance plus `lastUpdateTime` or an externally visible revision/fix marker.
- Correlate Android runtime states before assigning cause. MediaSession `STOPPED` can represent natural ExoPlayer `STATE_ENDED`; `mWakefulness=Dozing` can coexist with a physical display state of `OFF`; audio-focus abandonment after stop is an effect unless an earlier competing UID requested focus.
- Before dispatching system media keys, confirm the current `Media button session` belongs to `com.noquitlingo.practice`; dispatch targets the system-selected session when multiple apps expose active sessions.
- Queue-boundary controls are stateful user actions: Next, fast-forward-to-end, and natural completion may persist progress, completion, and the current episode. Prefer disposable content; on a real account disclose the mutation and finish with playback paused.

## Proxy Timeout And Recovery Evidence

- Remote Media3 playback must construct `DefaultHttpDataSource.Factory` with 15-second connect and 45-second read-idle timeouts, then wrap it in the existing `CacheDataSource`/`SimpleCache` path.
- The per-device L1 uses versioned keys derived from the complete authenticated
  session scope (normalized backend including deployment path + account ID) and
  episode ID. Rotating `media_token` values must not create a new namespace.
  JS explicitly binds the native cache owner; start/append requests carry its
  runtime generation so account changes, including A→B→A, reject late work.
  Unbound/unknown identities bypass caching. Legacy unscoped keys are retained
  but never automatically read or assigned; explicit downloads are separate.
- One retriable native failure may emit `player_recovery_scheduled`, `player_recovery_started`, and `player_recovery_completed`. A second failure, a non-retriable failure, or a rebuild exception emits exactly one terminal `playback_failed`.
- Terminal payload evidence includes `category`, `recoverable`, `positionMs`, `mediaId`, `errorCodeName`, and `sourceGeneration`. Network timeout/unavailable/HTTP failures are retryable; decoder and permanent source failures are not.
- Notification/lock-screen Play after a recoverable terminal failure must rebuild from the native terminal snapshot even if React Native JS is suspended. The rebuild must reuse the live `MediaSession`; if synchronous player setup fails, restore the previous player/session binding so lock-screen controls remain attached. Non-recoverable decoder or permanent-source failures must reject Play instead of starting another rebuild. In-app Retry additionally refreshes the proxy token and preserves the terminal notice until a playing status confirms success.
- A terminal proxy retry must not emit the old “retrying direct audio” path. Search logs for both recovery events and any accidental direct fallback:

```powershell
adb logcat -d -v time --pid=<APP_PID> | findstr /I "player_recovery playback_failed player_manual_retry Initial proxy playback direct audio cache_enabled"
```

- Changes to the timeout factory, terminal snapshot, or lock-screen rebuild are native changes and require a new preview APK; EAS Update alone is insufficient.

Native unit gate after an Android prebuild:

```powershell
cd apps/mobile/android
.\gradlew.bat :noquitlingo-media3-audio:testDebugUnitTest --no-daemon
```

## Current-List And Lookahead

The normal Media3 path requests current-list with current plus up to 10 lookahead items. The actual native queue can be shorter if the selected episode is near the tail of the returned current-list window.

Eligible downloaded starts initially seed only the selected local item; inspect a subsequent `queue_appended` on the same player/session before judging lookahead readiness. Bootstrap shares the existing lookahead lane with status ticks and completion, preserves queued resume positions, and must not restart the current item. Queue discovery finishes before listening-session source publication so an initial `single` context cannot overwrite a discoverable channel/playlist. Auth, ownership, generation and context retirement discard stale work. Fetch/append failure must leave selected audio intact. Explicit queued contexts and resumes within the completion window retain pre-seeding. Backgrounding before asynchronous enrichment completes still leaves a short one-item native window; do not claim immediate multi-item screen-off readiness from the first start event.

If `podcastApi` is reachable from the runtime, use CDP to query the same window:

```js
(() => {
  const api = globalThis.__r(<podcast_api_module_id>).podcastApi;
  globalThis.__currentListDiag = { pending: true };

  Promise.resolve(api.session.getCurrentList(11))
    .then((list) => {
      const items = list.items?.length
        ? list.items
        : [list.current_episode, ...(list.upcoming || [])];
      globalThis.__currentListDiag = {
        ok: true,
        source_type: list.source_type,
        source_id: list.source_id,
        source_name: list.source_name,
        itemCount: items.length,
        ids: items.map((item) => item?.episode?.id),
      };
    })
    .catch((error) => {
      globalThis.__currentListDiag = { ok: false, error: String(error) };
    });

  return { started: true };
})()
```

Interpretation rule:

- If `getCurrentList(11)` returns `[A, B, C, current, next1, next2]`, the native queue should be `[current, next1, next2]`, not all 6 items.
- A queue shorter than 11 is expected when the selected item is near the tail of the current-list response.
- A short queue is stale-code evidence only if the current item has more than 10 later items available but the native queue still seeds fewer.

### System Previous/Next Availability

Android derives Previous/Next from the native Media3 timeline, not from the
in-app Current List. A list with later episodes can therefore still lose Next
when its initial native queue window runs out. `AudioService` replenishes that
window while playing or paused, once fewer than two successors remain. It appends
to the live player; it must not wait for completion, restart playback, or mark
an episode finished to expose Next. Status ticks share one top-up; unavailable
successors and transient failures have a 30-second retry cooldown. Completion
joins pending lookahead, and account/player generation changes discard late work.

For diagnosis, compare current-list upcoming IDs with `dumpsys media_session`:
`actions & 16` is Previous and `actions & 32` is Next. A missing Next on the true
final item is correct; a missing Next at an exhausted native window while the
source has a successor is not. Verify the action bit returns after `queue_appended`
without a new player/session start, and test a real system Next command. The
lookahead is JS-owned; it extends the native buffer while JS runs, not indefinitely
while the process is suspended.

## Native-Only Transition Probe

The strongest evidence is a `media_item_transition` without a new JS playback start.

Before forcing transition:

```powershell
adb shell dumpsys media_session
adb shell run-as com.noquitlingo.practice cat shared_prefs/noquitlingo_media3_playback_ledger.xml
```

Find duration from native ledger, media session, or logs. Then use CDP to seek near the end and resume:

```js
(() => {
  const m = globalThis.expo.modules.NoQuitLingoMedia3Audio;
  m.seekTo(<duration_seconds_minus_0_5_to_1_0>);
  m.resume();
  return { resumed: true };
})()
```

After a bounded wait, inspect logs and session state:

```powershell
adb logcat -d -v time --pid=<APP_PID> | findstr /I "Starting Media3 podcast playback Release Init media_item_transition queue_seeded playback_state mediaId positionMs mediaItemCount"
adb shell dumpsys media_session
```

Clean native transition evidence:

- Old `mediaId` plays near the end.
- `media_item_transition` reports the next `mediaId`.
- No new `[AudioService] Starting Media3 podcast playback` appears between seek and transition.
- No old player `Release` followed by new `Init` appears before transition.
- Media session id stays the same.
- Queue remains multi-item and active item index advances.

Confounded transition evidence:

- A new `[AudioService] Starting Media3 podcast playback` appears at the transition time.
- Media session id changes.
- Old player releases and a new player initializes.
- This indicates JS-driven restart or app-level next resolution, not clean native playlist auto-next.

## Ledger Interpretation

Ledger prefs may look like this after playback:

```xml
<long name="next_seq" value="29" />
<string name="events">[]</string>
```

Interpretation:

- `next_seq` advancing confirms native ledger activity occurred.
- `events=[]` does not prove no events happened.
- JS reconciliation may call `getPlaybackLedgerEventsSince(...)` and `ackPlaybackLedgerEvents(...)`, draining stored events quickly.
- A transient stored `progress_checkpoint` with `currentMediaId`, `durationMs`, `mediaItemCount`, and `positionMs` is useful if captured before ack.

Use CDP diagnostics when available:

```js
(() => {
  const m = globalThis.expo.modules.NoQuitLingoMedia3Audio;
  globalThis.__media3Diag = { pending: true };

  Promise.all([
    Promise.resolve(m.getPlaybackCacheInfo()).then((value) => ({
      name: "cacheInfo",
      value,
    })),
    Promise.resolve(m.getPlaybackLedgerEventsSince(0)).then((value) => ({
      name: "ledgerEventsSince0",
      value,
    })),
    Promise.resolve(m.getStats()).then((value) => ({ name: "stats", value })),
  ]).then((items) => {
    globalThis.__media3Diag = { isAvailable: m.isAvailable?.(), items };
  });

  return { started: true };
})();
```

## Background Completion And Foreground Reconciliation

Android Media3 can finish a seeded native queue while React Native JS is suspended or no longer has an active podcast session token. Treat foreground return as a reconciliation boundary, not merely a UI resume event.

A queue top-up may arrive just after the final native item reaches `STATE_ENDED`. The append path must capture the ended state and old queue size **before** `addMediaItems`, then seek to the first newly appended index and resume it. Checking `playbackState` only after `addMediaItems` is unreliable because the timeline mutation can change the observable state; calling Play/prepare without selecting the appended index can replay the completed item. Device evidence for this race is `STOPPED` at the old final index, followed by `queue_appended` and a larger queue that remains `STOPPED`.

Evidence that background completion survived JS suspension:

- Startup logs show one `[AudioService] Starting Media3 podcast playback` with a multi-item `nativeQueueEpisodeIds` list before the app is backgrounded.
- Native logs show `item_completed` for each queued media id, with the last item using `reason: playlist_ended` or MediaSession state ending/stopped.
- `GET /api/podcast/episode/{episode_id}/position` returns `is_finished=true`, `progress_percent=100`, and a duration/position close to native duration for every queued episode.
- Foreground UI settles to a non-loading terminal state such as `PAUSED`; `LOADING` after `playlist_ended` means JS/store buffering was not cleared during ledger/snapshot reconciliation.
- The displayed current episode should advance to the native final media id after foreground reconciliation; a stale first item plus completed backend rows indicates the native facts were persisted but JS UI state did not catch up.

Short controlled feeds are useful, but avoid making episodes so short that foreground/background timing becomes ambiguous. A 2-second item at `2.0x` can complete before the app is actually suspended; around 10 seconds per item gives enough time to prove native background auto-advance while keeping verification bounded.

A practical bounded real-device test shape:

- Serve a temporary RSS feed plus small WAV files from the dev machine on the LAN. Use unique feed title/GUIDs so backend parsing creates fresh episodes and does not reuse old progress rows.
- Use three short episodes, preferably around 10 seconds each, and subscribe through the authenticated podcast API instead of changing app data or database rows directly.
- Open the new feed in the dev-client, start the first listed episode, and wait for logcat evidence that one Media3 start seeded all three native queue ids.
- Send the app to background only after the queue is seeded, then wait long enough for the native queue to finish without JS taps.
- Bring the app foreground and verify both surfaces: UIAutomator text should leave `LOADING`, and `/api/podcast/episode/{id}/position` should report `is_finished=true` / `progress_percent=100` for every queued episode.
- Clean up the temporary subscription and stop the LAN feed server after verification so user-facing podcast lists are not polluted.

`AudioService.checkpoint()` should reconcile Media3 native snapshots and playback ledger whenever a Media3 session exists, even when the JS listening session has already ended. The session heartbeat is conditional on `sessionId`; ledger/snapshot reconciliation is not.

When testing updated JS in an installed dev-client, do not assume `curl http://127.0.0.1:8081/reload` refreshed the native client. In this repo it can return the web HTML shell. If UI behavior still reflects old JS, restart the dev-client with the Expo dev-client URL and confirm the app process loaded the Metro bundle again.

## Pitfalls

- Do not claim visual responsiveness from Router, podcast-store, or Media3 timestamps alone. Use painted milestones and the attribution rules in [Mobile React Profiler](mobile-react-profiler.md).
- Do not use ADB screenshots during automated agent flows.
- Do not clear app data to make a route easier to reach.
- Do not rebuild or prebuild while doing verification-only work.
- Native module changes require a rebuilt and reinstalled dev-client; Metro JS refresh alone is not enough.
- Confirm package/service/native API surface before trusting JS logs.
- Do not confuse current-list tail position with a lookahead bug.
- Do not treat a JS-triggered `Starting Media3 podcast playback` restart as native-only auto-next evidence.
- `events=[]` can mean events were acked, not that native ledger did nothing.
- `LOADING` after native `playlist_ended` is not a Media3 buffering symptom if `dumpsys media_session` shows stopped/ended state; it usually means foreground reconciliation did not clear `isBuffering`.
- Backend finished rows alone do not prove the mobile UI reconciled; pair API assertions with UIAutomator text showing the player left `LOADING`.
- CDP on Windows can print harmless WebSocket shutdown assertions after returning usable JSON.
- Hermes CDP eval may reject some `async` function expressions; use Promise chains.
- `globalThis.__r("module-name")` may fail; inspect `globalThis.__r.getModules()` for module ids and `verboseName`.
