# Mobile Podcast Android Media3 Automation Playbook

Use this playbook to verify Android podcast playback through the custom `LumoraMedia3Audio` Media3 module in an already-running Expo dev-client or emulator. It focuses on observable evidence for service/session startup, native queue seeding, current-list lookahead, native playlist transitions, and native ledger behavior.

## Preconditions

- Android emulator or device is already running.
- Metro and backend are already running.
- App package is `com.lumoralingo.practice`.
- Do not capture screenshots during automated agent flows.
- Do not clear app data, reinstall, rebuild, prebuild, or generate native files unless the user explicitly asks.
- Prefer text evidence from ADB, UIAutomator XML, logcat, dumpsys, app `run-as`, and CDP.

## CDP Capture Timing (Important)

`GET /api/podcast/current-list` is issued as soon as the play button is tapped, before native Media3 initialization completes. If you need to capture this network request (e.g., to verify `limit` parameter or response structure), **start the CDP capture before tapping play**:

```powershell
# Start CDP capture FIRST, then tap play
pnpm --filter @lumoralingo/mobile debug:mobile:cdp `
  -- --out "C:\Users\Example\AppData\Local\Temp\opencode\rn-cdp-current-list.json" `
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
adb shell pidof com.lumoralingo.practice
adb shell ps -A | findstr /C:"com.lumoralingo.practice"
```

Evidence to capture:

- Emulator/device state is `device`.
- Metro `8081` and backend `8000` are reachable.
- App process exists.

## Native Surface Check

```powershell
adb shell dumpsys package com.lumoralingo.practice
```

Evidence to capture:

- `expo.modules.lumoramedia3audio.LumoraMedia3AudioPlaybackService` is declared.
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
  const m = globalThis.expo?.modules?.LumoraMedia3Audio;
  return {
    hasModule: !!m,
    isAvailable: m?.isAvailable?.(),
    keys: m ? Object.keys(m).sort() : null,
  };
})()
```

Expected methods for the current Media3 path include `start`, `stop`, `pause`, `resume`, `seekTo`, `setPlaybackRate`, `getStats`, `getPlaybackCacheInfo`, `getPlaybackLedgerEventsSince`, and `ackPlaybackLedgerEvents`.

## Safe UI Start Path

Inspect UI text instead of using screenshots:

```powershell
adb shell uiautomator dump /sdcard/window.xml
adb shell cat /sdcard/window.xml
adb shell rm /sdcard/window.xml
```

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
adb shell dumpsys activity services com.lumoralingo.practice
adb shell run-as com.lumoralingo.practice ls shared_prefs
adb shell run-as com.lumoralingo.practice cat shared_prefs/lumora_media3_playback_ledger.xml
```

Evidence to capture:

- `[AudioService] Starting Media3 podcast playback`.
- `nativeQueueLength` and `nativeQueueEpisodeIds`.
- Native `queue_seeded` with `mediaItemCount` and `mediaIds`.
- `ExoPlayerImpl Init` and `MediaSessionImpl Init` with AndroidX Media3 version.
- `dumpsys media_session` contains `androidx.media3.session.id.lumora-media3-audio`.
- Media session queue size is greater than 1 for auto-next verification.
- `LumoraMedia3AudioPlaybackService` is active, foreground, and notification category is `transport`.

## Current-List And Lookahead

The normal Media3 path requests current-list with current plus up to 10 lookahead items. The actual native queue can be shorter if the selected episode is near the tail of the returned current-list window.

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

## Native-Only Transition Probe

The strongest evidence is a `media_item_transition` without a new JS playback start.

Before forcing transition:

```powershell
adb shell dumpsys media_session
adb shell run-as com.lumoralingo.practice cat shared_prefs/lumora_media3_playback_ledger.xml
```

Find duration from native ledger, media session, or logs. Then use CDP to seek near the end and resume:

```js
(() => {
  const m = globalThis.expo.modules.LumoraMedia3Audio;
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
  const m = globalThis.expo.modules.LumoraMedia3Audio;
  globalThis.__media3Diag = { pending: true };

  Promise.all([
    Promise.resolve(m.getPlaybackCacheInfo()).then((value) => ({ name: "cacheInfo", value })),
    Promise.resolve(m.getPlaybackLedgerEventsSince(0)).then((value) => ({ name: "ledgerEventsSince0", value })),
    Promise.resolve(m.getStats()).then((value) => ({ name: "stats", value })),
  ]).then((items) => {
    globalThis.__media3Diag = { isAvailable: m.isAvailable?.(), items };
  });

  return { started: true };
})()
```

## Pitfalls

- Do not use ADB screenshots during automated agent flows.
- Do not clear app data to make a route easier to reach.
- Do not rebuild or prebuild while doing verification-only work.
- Native module changes require a rebuilt and reinstalled dev-client; Metro JS refresh alone is not enough.
- Confirm package/service/native API surface before trusting JS logs.
- Do not confuse current-list tail position with a lookahead bug.
- Do not treat a JS-triggered `Starting Media3 podcast playback` restart as native-only auto-next evidence.
- `events=[]` can mean events were acked, not that native ledger did nothing.
- CDP on Windows can print harmless WebSocket shutdown assertions after returning usable JSON.
- Hermes CDP eval may reject some `async` function expressions; use Promise chains.
- `globalThis.__r("module-name")` may fail; inspect `globalThis.__r.getModules()` for module ids and `verboseName`.
