# Mobile Reading Benchmark ADB Playbook

This document records pitfalls encountered when debugging the Mobile Reading benchmark, Expo dev client, ADB/logcat, and React Profiler. The goal is stable metrics, a reliable entry point, and clear interpretation the next time data is collected. Follow [Application Performance Benchmarking](application-performance-benchmarking.md) for general scenario identity, cache, ready-signal, sampling, and reporting conventions.

> **Entry point archived**: There is currently no `/reading-benchmark` route under `apps/mobile/app/`.
> The route wrapper is retained at `apps/mobile/archive/reading-benchmark-entry/reading-benchmark.route.tsx`,
> and the fixture/harness is retained under `apps/mobile/src/features/reading/benchmark/`.
> The deep links and fixed data below document a historical fixture, not an available product entry point or a general performance budget.
> If a temporary entry point is needed, retain the existing auth guard and complete preflight with a development account; do not add an anonymous allowlist entry.
> Archive and remove the temporary entry point afterward, then run the full gate. Follow
> [Mobile React Profiler](mobile-react-profiler.md) for collection and cleanup in new experiments.

## Key Conclusions

- Metro normally uses `8081`, and the API backend normally uses `8000`. The `192.168.0.101` address below is only a historical example; replace it with the current Metro address reachable from the device.
- When cold-starting the dev client through ADB, open `exp+lumoralingo-mobile://expo-development-client/?url=...:8081` before opening an in-app deep link.
- Isolate offline-fixture timing from account setup and backend networking. Login and server selection belong in preflight, not inside the timed window, and are not reasons to bypass the auth guard. Real product cold-start scenarios must retain and report these costs as appropriate.
- React Profiler's `commitCount` increases with actual render updates. New commits while scrolling a virtualized list are normal.
- Separate initial-render and scroll benchmarks. Freeze the initial profile after a settling window; scrolling must not continue changing initial metrics.
- The benchmark's primary goal is structured observation, not a single performance score. Rendering, list, and tap experiments should inspect initial, scroll-run, layout, hydration, tap, and restore events together.
- Do not retain the `Full Rich` reporting category. The main Reading path no longer has the full-rich/window-based tap gate, so labeling results as full rich would misdirect optimization.

## Historical Entry-Point Startup Sequence

Use the historical commands below only after preparing a temporary entry point and completing development-account preflight.
Connect the dev client to the current Metro server before opening the benchmark route. Accept the initial profile only after confirming that the foreground screen is the fixture,
not a login screen or unmatched route. Trigger scroll/jump timing after readiness:

```powershell
adb logcat -c; if ($?) { adb shell am force-stop com.lumoralingo.practice }; if ($?) { adb shell am start -W -a android.intent.action.VIEW -d "exp+lumoralingo-mobile://expo-development-client/?url=http%3A%2F%2F192.168.0.101%3A8081" com.lumoralingo.practice }; if ($?) { Start-Sleep -Seconds 10 }; if ($?) { adb shell am start -W -a android.intent.action.VIEW -d "lumoralingo://reading-benchmark" com.lumoralingo.practice }; if ($?) { Start-Sleep -Seconds 8 }; if ($?) { adb logcat -d | findstr "\[ReadingBenchmark\]" }
```

To verify that scrolling does not contaminate the initial profile:

```powershell
adb shell input swipe 500 1700 500 500 700; Start-Sleep -Seconds 8; adb logcat -d | findstr "\[ReadingBenchmark\]"
```

## Pitfall: Landing on the Dev Launcher Server Selector

Symptom: Opening through ADB shows Expo Dev Launcher's server selector instead of the benchmark page.

Root cause: The dev client has not yet loaded the Metro bundle when `lumoralingo://reading-benchmark` is opened directly.

Fix: First open `exp+lumoralingo-mobile://expo-development-client/?url=http://192.168.0.101:8081`, wait for the bundle to load, then open `lumoralingo://reading-benchmark`.

Signal: Logcat should show `Running "main"`, followed by `[ReadingBenchmark] data`.

## Pitfall: Treating 8081 as the API Backend

Symptom: Mixing up the server and backend sends the investigation in the wrong direction.

Root cause: The Expo dev server uses `8081`; the API backend normally uses `8000`. The Mobile runtime derives the API URL from `hostUri`, for example, deriving `http://192.168.0.101:8000` from `192.168.0.101:8081`.

Fix: Inspect `8081` when debugging dev-client startup. Inspect `getApiBaseUrl()`, the active account's backend origin, and settings overrides when debugging API requests.

Rule: Offline-fixture timing windows should not include API backend requests. Confirm the account, token, and backend override during preflight. Do not modify production auth/bootstrap behavior to obtain a smaller number.

## Pitfall: Mistaking an Auth Redirect for Benchmark Readiness

Symptom: Opening the deep link produces no `[ReadingBenchmark]` logs, and the UI shows `Welcome Back` or an account/server selection screen.

Root cause: Login preflight for the temporary entry point is incomplete, or the route has not been restored at all. A successful deep link does not prove that the measured component mounted.

Fix: Retain the auth guard, use an authorized development account, and confirm the foreground route and fixture-ready signal. Do not reintroduce an old experiment's public-route exception into product code; anonymous access to protected pages should continue redirecting to login.

Regression contract: Auth route tests must continue protecting anonymous redirects. After archiving/removing the temporary entry point, the route scanner should no longer find it.

## Pitfall: `uiautomator dump` Cannot Read RN Text

Symptom: `uiautomator dump` shows only container nodes, not benchmark metric text.

Root cause: The current React Native new architecture/Fabric views do not guarantee that all Text appears as readable UI XML nodes.

Fix: Do not rely on UI XML to read metrics. Emit structured JSON with `console.info`, then capture `ReactNativeJS` through `adb logcat`.

Expected log:

```text
ReactNativeJS: '[ReadingBenchmark] data', '{...}'
ReactNativeJS: '[ReadingBenchmark] profile', '{...}'
ReactNativeJS: '[ReadingBenchmark] profile-locked', '{...}'
ReactNativeJS: '[ReadingBenchmark] event', '{...}'
ReactNativeJS: '[ReadingBenchmark] scroll-run', '{...}'
```

## Pitfall: The Metrics UI Contaminates the Profiler

Symptom: Refreshing `profileStats` triggers another Profiler commit, causing `commitCount` to increase on its own.

Root cause: The profiled subtree and the parent displaying metrics share a render chain. Calling `setProfileStats` rerenders the page.

Fix: Wrap the measured `NativeReadingRenderer` in a memoized profiled child so metrics UI updates do not rerender the measured subtree.

Regression test: After the first stats refresh, advancing another refresh tick must not produce a new profile log, and the mock renderer's render count must remain unchanged.

## Pitfall: `commitCount` Keeps Increasing After Scrolling

Symptom: The initial profile has been emitted, but manually scrolling down continues to increase `commitCount`.

Root cause: Reading uses a virtualized list. Scrolling really does render/recycle later items, so continued Profiler sampling is normal.

Fix: Separate initial and scroll benchmarks. After the final renderer commit, wait for a settling window and freeze the initial profile. Scrolling afterward must not change the initial profile log.

Regression test: Simulate an internal renderer-child update after initial lock; it must not produce another `[ReadingBenchmark] profile` log.

## Pitfall: Incomplete Initial HAR Data

Symptom: The HAR contains only the first screen or first few collocation batches, making the benchmark much lighter than real reading.

Root cause: Network logs capture only requests that actually occurred. Reading collocations may load incrementally with visibility and scrolling.

Fix: Before freezing the benchmark fixture, confirm full coverage of the article body, lookup logs, and collocations. Fill missing collocations using the local backend.

Expected coverage for this fixture:

```text
sentences: 228
blocks: 71
lookupLogs: 117
collocationSentenceCount: 228
collocationCount: 771
emptyCollocationSentences: 5
```

## Pitfall: Noise from `baseUrl=""` or Empty Resource URIs

Symptom: Logcat reports `source.uri should not be an empty string`.

Root cause: Image or resource URLs in the offline fixture were emptied, but the renderer can still reach the image/source path.

Fix: Prevent empty resources from reaching actual image rendering. If measuring text-only rendering, normalize image blocks so they cannot produce empty native-image URIs.

## Data Contract

`[ReadingBenchmark] data` should describe fixture completeness, not performance:

```json
{
  "sourceId": "epub:065eafb32f935ab9:2",
  "renderMode": "viewport",
  "articleSentences": 228,
  "articleBlocks": 71,
  "renderNodes": 135,
  "lookupLogs": 117,
  "lookupItems": 110,
  "masteredLookupTexts": 2,
  "collocationSentenceCount": 228,
  "collocationCount": 771,
  "emptyCollocationSentences": 5
}
```

`[ReadingBenchmark] profile` should describe the initial-render snapshot:

```json
{
  "renderMode": "viewport",
  "commitCount": 5,
  "mountActualMs": 45.6,
  "lastActualMs": 154.7,
  "maxActualMs": 236.2,
  "averageActualMs": 94.3,
  "lastBaseMs": 449.5
}
```

Automated consumers should prefer `[ReadingBenchmark] profile-locked`. The UI may refresh `profile` multiple times during capture; `profile-locked` is the stable record at the end of the initial settling window.

`[ReadingBenchmark] event` is a structured renderer event. It may have `runId:null` for initial layout or before a scroll run, or an actual scroll-run ID:

```json
{
  "runId": 1,
  "type": "scroll",
  "offsetY": 1280,
  "direction": "down",
  "viewportHeight": 760,
  "contentHeight": 12400,
  "activeSentenceIndex": 42
}
```

Common `event.type` values:

- `scroll-activity`: Scroll start/stop; scroll runs are segmented automatically from these events.
- `scroll`: Samples during scrolling, including offset, direction, content height, and the current active sentence.
- `viewable-range`: The current visible item/sentence range in FlatList.
- `active-sentence`: A visible-sentence signal for saving/restoring progress, distinguishing `measured` from `viewable-fallback`.
- `cell-layout`: Changes to cell y/height; scroll runs summarize layout-shift count and maximum delta.
- `paragraph-mode`: Whether a paragraph is lightweight; a transition from `lightweight:true` to `false` counts as hydration.
- `jump`: The requested/coarse/fine/adjusted/failed phases of a `Restore Probe` or lookup jump.
- `tap`: Token press-in, press-out commit/cancel, commit, and duplicate-suppressed events, used to diagnose missed taps or accidental activation after scrolling.

To keep logcat itself from distorting scroll performance, `cell-layout` emits raw events only when the y/height delta exceeds a threshold; `paragraph-mode` emits only transitions into lightweight mode or hydration back to full rendering. Scroll-run summaries still count these events.

`[ReadingBenchmark] scroll-run` is an aggregate summary of one real scroll. Wait until initial status shows `locked` before scrolling, or no run will be created. After scrolling stops, a settling window includes subsequent lightweight hydration, layout changes, and Profiler commits in the same run:

```json
{
  "runId": 1,
  "direction": "down",
  "durationMs": 832,
  "startOffsetY": 0,
  "endOffsetY": 1420,
  "deltaY": 1420,
  "startVisibleSentence": 6,
  "endVisibleSentence": 31,
  "profileStats": {
    "commitCount": 4,
    "maxActualMs": 88.2
  },
  "layoutShiftCount": 2,
  "maxAbsDeltaY": 14,
  "maxAbsDeltaHeight": 20,
  "lightweightRows": 3,
  "hydratedRows": 3,
  "tapCommits": 1,
  "tapCancels": 0
}
```

`Restore Probe` emits:

```text
ReactNativeJS: '[ReadingBenchmark] restore-probe', '{...}'
ReactNativeJS: '[ReadingBenchmark] restore-result', '{...}'
```

Use these to inspect the requested restore sentence, final visible sentence, and `sentenceDelta`; do not judge success only by whether the page appears to have jumped roughly to the right place.

## Verification Checklist

- Open the Expo dev-client URL through ADB before opening `lumoralingo://reading-benchmark`.
- Confirm `[ReadingBenchmark] data` in logcat.
- Confirm `[ReadingBenchmark] profile` in logcat.
- Swipe after initial lock; no new initial-profile log should appear.
- Swipe after initial lock; a new `[ReadingBenchmark] scroll-run` should appear, with `profileStats` describing only commits during that scroll.
- During rapid up/down scrolling, inspect `cell-layout`, `paragraph-mode`, and `active-sentence` in `[ReadingBenchmark] event` for complete layout-shift, hydration, and visible-sentence signals.
- Manually tap a word/phrase after scrolling. Expect `press-in`, `press-out-commit`, and `commit` tap events; accidental taps or drags should produce `press-out-cancel` and `cancelReason`.
- Tap `Restore Probe` and expect `restore-probe`, `jump` events, and `restore-result`.
- Keep the auth guard on the temporary entry point; complete login and account/backend confirmation before offline-fixture timing.
- Time the offline fixture's initial mount and post-ready interactions separately. Do not present these results as a real product cold start including auth/bootstrap.
- Ensure fixture data covers the complete article body, lookup logs, and collocations.
- Run `pnpm --filter @lumoralingo/mobile typecheck`.
- Run `pnpm --filter @lumoralingo/mobile run lint:styles`.
- Run `pnpm --filter @lumoralingo/mobile run lint:routes`.

## Reading Problem Observation Matrix

When comparing implementations, do not reward only apparently fast scrolling. Inspect at least these dimensions:

- Stutters/slow loading: inspect `scroll-run.profileStats.maxActualMs`, `averageActualMs`, `commitCount`, scroll direction, and `deltaY`.
- Blank areas/loading boundaries: inspect whether `paragraph-mode.lightweight` appears and whether `hydratedRows` catches up after scrolling stops.
- Progress restoration: inspect `restore-result.sentenceDelta`, `jump` phases, and `active-sentence.source`.
- Paragraph flicker: inspect `layoutShiftCount`, `maxAbsDeltaY`, and `maxAbsDeltaHeight`, using `cell-layout` events to locate the item.
- Missed taps after scrolling: manually tap a token after scrolling stops; expect a complete `tap` chain ending in `commit`.
- Accidental activation after scrolling: taps near dragging/momentum should record `isDragging`, `isMomentum`, `sinceScrollEndMs`, and `cancelReason`.
- Collocation/lookup availability: `lookupText` in tap events should upgrade from word fallback to the collocation phrase. Visible decoration alone is not proof.
