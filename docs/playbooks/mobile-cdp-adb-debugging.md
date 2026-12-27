# Mobile CDP And ADB Debugging Playbook

For Android podcast Media3 queue, session, and ledger verification, use the focused [Mobile Podcast Android Media3 Automation Playbook](mobile-podcast-android-media3-automation.md) after the general CDP/ADB setup below.

For Storybook-specific story discovery, channel-driven traversal, screenshot and accessibility-tree batches, and before/after contact sheets, use the [Mobile Argent Batch Visual Review](storybook.md#mobile-argent-batch-visual-review). Keep that workflow in the Storybook playbook rather than duplicating it here.

For the shared capture manifest, semantic/geometry gates, diagnostics, and artifact contract, use [Visual Automation Verification](visual-automation-verification.md). For performance timing, cache profiles, readiness signals, and report semantics, use [Application Performance Benchmarking](application-performance-benchmarking.md).

## 0. Tool Routing Policy

Use an Argent-first workflow for interactive local debugging, but keep ADB/CDP/Maestro as required fallbacks and project-specific evidence collectors.

Argent setup assumptions for Expo projects:

- Node.js 18+ is available.
- The `argent` CLI is installed globally and on `PATH`.
- Android debugging requires Android SDK Platform Tools, especially `adb`, on `PATH`.
- Expo is running through a development build or Expo Go with the development server alive.
- Current Argent releases support local Windows workflows, Android emulators, and ADB-visible physical Android devices. The CLI can run directly through `argent run ...`; editor MCP registration is optional.

Argent is the preferred adapter when it can see the device and, for React Native-specific tools, the runtime is ready:

- device/app lifecycle: `list-devices`, `boot-device`, `launch-app`, `restart-app`, `reinstall-app`, `open-url`
- UI discovery and interaction: `describe`, `debugger-component-tree`, `native-describe-screen`, `gesture-tap`, `gesture-swipe`, `gesture-custom`, `keyboard`, `button`, `rotate`, `await-ui-element`, `run-sequence`
- runtime context: `debugger-connect`, `debugger-status`, `debugger-evaluate`, `debugger-log-registry`, `debugger-reload-metro`, `debugger-inspect-element`
- network context: `view-network-logs`, `view-network-request-details`; on iOS native-devtools sessions, `native-network-logs`
- native UI context, primarily iOS native-devtools: `native-devtools-status`, `native-find-views`, `native-full-hierarchy`, `native-view-at-point`, `native-user-interactable-view-at-point`
- visual evidence: `screenshot`, `screenshot-diff`
- replayable local flows: `flow-start-recording`, `flow-add-step`, `flow-add-echo`, `flow-finish-recording`, `flow-read-prerequisite`, `flow-execute`
- performance: `react-profiler-*`, `native-profiler-*`, `profiler-cpu-query`, `profiler-commit-query`, `profiler-stack-query`, `profiler-combined-report`, `profiler-load`

Optional/out-of-scope Argent capabilities:

- Argent Lens can stage visual variants with `propose-variant` / `await-user-selection`, but those tools require the `argent-lens` feature flag and are not part of the default debug path.
- Vega/Fire TV uses `describe` plus `tv-remote`, not touch gestures. Use it only for Fire TV/VVD work.
- Chromium/Electron support includes `boot-device` with `electronAppPath`, `chromium-tabs`, `chromium-cookies`, `chromium-storage`, `gesture-scroll`, and `gesture-drag`; this is useful for desktop/web debugging, not for native mobile RN screens.

Keep the legacy path for cases Argent cannot cover or should not own:

- Metro/backend reachability and `adb reverse`
- Expo development-client deep links
- React Native redbox before the JS runtime is ready
- exact bundle download, generated-code inspection, and local `hermesc` compilation
- Android native evidence: `logcat`, `dumpsys`, `run-as`, Media3 services, media sessions, and playback ledgers
- deterministic CI/nightly flows through Maestro
- redacted artifact reports from `apps/mobile/scripts/mobile-cdp-collect.mjs`

### Platform Routing

| Environment                                     | Primary path                                                                     | Fallback path                   | Notes                                                                                                                                              |
| ----------------------------------------------- | -------------------------------------------------------------------------------- | ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Windows local                                   | Argent for emulator or physical-device UI/runtime; ADB/CDP for project probes    | ADB/CDP/Maestro                 | Current releases support both ADB-visible target types. Keep `argent` and `adb` on `PATH`, then confirm the target with `argent run list-devices`. |
| Linux local desktop                             | Argent for device/UI/runtime; ADB/CDP for project probes                         | ADB/CDP/Maestro                 | Run the same device-discovery preflight; SDK path, emulator acceleration, and display/session setup vary by machine.                               |
| Local Android target not discovered by Argent   | ADB for device boot, launch, UI XML, and native logs; Metro CDP for runtime data | Pure ADB/CDP                    | Check `argent`/`adb` visibility, USB authorization, emulator availability, and SDK configuration without treating it as an OS limitation.          |
| Linux headless CI or no Argent device discovery | Maestro + ADB/CDP                                                                | ADB/CDP only                    | Do not make CI depend on Argent MCP availability. Maestro remains the deterministic mobile smoke/regression layer.                                 |
| macOS local iOS simulator                       | Argent for simulator/app/UI/runtime/native-devtools/profiling                    | Expo CLI, Xcode tools, RN CDP   | There is no ADB path for iOS. Use Argent when available; use Xcode/Expo tooling for build/install failures.                                        |
| Runtime not ready / redbox before RN commit     | ADB/UIAutomator + bundle URL extraction + local `hermesc`                        | logcat + Metro bundle fetch     | Argent RN debugger tools require a reachable runtime. Do not wait for component-tree data before classifying this failure.                         |
| Runtime ready and UI issue/perf issue           | Argent debugger/component tree/profilers                                         | legacy CDP collector and logcat | Argent provides richer React context; keep JSON artifacts when a report needs to be shared or archived.                                            |

### Automated Debug Shape

A robust agent/debugger should run these phases in order:

1. Preflight: device visible, Metro `8081`, backend `8000`, app process, and `adb reverse` state.
2. Launch or reload: prefer Argent app/reload tools when available. Let Argent launch or relaunch the app when possible so it can see native modals and system dialogs. Otherwise use the Expo development-client deep link below.
3. Visible-state classifier: call Argent `describe` first, with `screenshot` as visual evidence when useful. Classify blocking UI before deeper runtime collection: Expo developer menu, permission dialogs, login/server selection, unmatched route, loading/blank dev-client surface, or redbox. Dismiss or record the blocker explicitly instead of collecting CDP artifacts against the wrong screen.
4. Failure classifier:
   - no Metro/backend: fix connectivity first.
   - native crash: inspect `AndroidRuntime` from logcat.
   - redbox/runtime-not-ready: parse the redbox text, download the exact `sourceURL` bundle, run local `hermesc`, and inspect generated code around the reported line/column.
   - runtime-ready: connect Argent debugger and collect status, component tree, source inspection, log registry, JS evaluation results, and network logs/details.
5. Scenario evidence: prefer Argent UI discovery and normalized coordinates for local exploration; prefer `open-url` plus `await-ui-element` gates over raw tap chains; prefer saved Argent flows for repeated local interactions; prefer Maestro for repeatable CI/nightly regression flows.
6. Visual evidence: when the assertion is pixel-visible and a stable baseline exists, capture full-resolution baseline/current screenshots and use `screenshot-diff`; otherwise combine screenshot inspection with `describe`/component tree evidence.
7. Performance evidence: prefer Argent React/native dual profiling. React component tree and React profiling require the JavaScript debugging connection, so Metro must stay running. Native profiling needs a development build; in Expo Go it profiles the Expo Go host app rather than this app. For repeated before/after profiles, record an Argent flow before the first run and replay it for each measurement. After both React and native profiling run, analyze both and generate `profiler-combined-report`; use query tools and `profiler-load` for drill-down or before/after comparison.
8. Keep Android native/project evidence: `dumpsys gfxinfo`, `dumpsys meminfo`, `logcat`, Media3 services/sessions, and playback ledger probes remain project-specific evidence outside Argent's RN debugger layer.
9. Artifact hygiene: redact tokens, cookies, auth headers, and token query params before storing or sharing debug reports.

### Command Ownership

Use these ownership rules when turning the workflow into scripts or agent automation:

- Argent owns interactive discovery after it can see the target: coordinates, screenshots, RN component tree, source inspection, UI waits, React profiler, and native profiler.
- ADB owns low-level Android state: `adb devices`, `adb reverse`, `am start`, `logcat`, `uiautomator`, `dumpsys`, `run-as`, and Media3 native state.
- Metro CDP owns raw runtime artifacts: `/json/list`, console/log/network events, response body previews, `performance.getEntries()`, heap usage, and heap snapshots.
- Maestro owns repeatable regression flows and CI smoke coverage.
- Local bundle tooling owns runtime-not-ready failures: fetch the redbox `sourceURL`, save the bundle, run `hermesc`, and inspect generated modules around the reported location.
- Argent flows own repeatable local interaction sequences for manual debugging, profiling comparison, and visual checks. They do not replace Maestro's CI regression contract.
- Argent native-devtools owns app-scoped native hierarchy and native network inspection when injected and connected; ADB remains the fallback and the Android-native authority.
- Argent Lens is a human-in-the-loop design variant tool only when the feature flag is enabled. Do not make automated debug or CI depend on it.

Do not hide fallback evidence behind Argent wrappers. If Argent cannot discover a device, continue with ADB/CDP and record that Argent device discovery failed. If only Argent device discovery fails but Metro has a React Native CDP target, Argent debugger tools may still be useful after the app runtime is ready.

### Foreground And Automation Pitfalls

- Avoid `adb exec-out screencap -p > ...` in automated agent flows unless the user explicitly asks for screenshots; prefer logcat/text verification.
- Use `noquitlingo://nav` for explicit Home and assert the resulting `/nav` pathname. `/` can resolve to the Review Hub or a retained landing state; a successful `open-url` response is not a foreground-ready assertion. Pair the router path with scenario-owned controls before profiling, not during the measured interaction.
- React Navigation retains inactive routes. A component tree containing a button does not prove that button is on the active screen. Conversely, aggressive on-screen filtering can prune tall RN parent containers and hide valid descendants. Use route, host and control evidence together.
- Native modal/sheet tree coordinates may be relative to the modal host rather than the full screen. Verify physical gestures through the selected row or dismissed sheet. Rediscover dynamic Home/Continue cards before each replay instead of reusing stale coordinates.
- Use a fresh JS runtime after editing lifetime-sensitive code. Fast Refresh can retain refs through effect cleanup, leaving stale store/probe references or invalid mount-lifetime observations. Wait for the actual foreground route and loaded current store, and confirm the controlled transport boundary before verification.
- On multi-display Android devices, a successful gesture response can still target the wrong display. Verify the intended control changed; if needed, use `adb -s <device> shell input -d <display-id> tap <x> <y>` with the verified app display and measured screen coordinates.
- Accessibility trees include off-screen nodes with negative bounds. Preserve coordinate signs and require visible, non-empty bounds before tapping; the node's presence or accessibility class alone is not proof of an actionable target.
- In Windows Git Bash, slash-prefixed Node arguments such as `/library` may be converted to Windows paths. Scope `MSYS_NO_PATHCONV=1` to route-assertion commands, or use PowerShell; an assertion failure from argument conversion is a preflight failure, not a routing regression.
- A debugger evaluator may serialize an RN promise wrapper (for example `_x`/`_y` fields) instead of awaiting it. Use an owned, bounded completion probe; collect the sanitized result and delete the probe. Validate required result fields and persist a valid restoration snapshot on the host **before** changing accounts or settings. Never treat a returned promise object as a completed operation, infer missing restoration state from timestamps, or add debugger polling inside a timed interaction.

### Dedicated WebView Automation Pitfalls

A dedicated WebView is part of a native navigation boundary, not a general browser tab:

- Prove a real entry with three signals: the native component/action, creation of the expected WebView target, and its final allowed URL. A final URL alone does not prove how the user reached it.
- Do not use CDP `page.goto(...)` to force the WebView onto a route that the native navigation allowlist would reject. Such a run may isolate Web code, but it must be labeled synthetic rather than reported as a native journey.
- When attached to an app-owned Android WebView, disconnect the CDP session instead of calling Playwright/Puppeteer `browser.close()`. Closing the attached browser can destroy the inspected WebView rather than merely detach the debugger.
- For repeated WebView-creation timing, first leave the screen and confirm the previous target disappeared. React Navigation may retain an off-screen WebView; restart the app between runs when target lifetime is uncertain.
- Rebuilding hosted Web assets does not prove a WebView loaded them: a PWA service worker can still serve the previous shell. Compare the live entry-module hash with the current build and inspect service-worker control. Reset registrations only on an explicitly isolated test origin; do not clear personal cookies, caches, or business stores to make a test pass.
- Discover dynamic cards and controls from the RN component tree or semantic labels immediately before interaction. Home/Continue ordering can change with recent activity, so fixed tap coordinates are not a stable benchmark entry.
- Use Canvas pixels, semantic state, CDP events, and native timing as readiness evidence. Do not add screenshot capture to a timed path; capture visual evidence separately only when required.
- A compressed UIAutomator tree can omit a visible WebView's controls. Check the resumed application and use an uncompressed, app-scoped tree before declaring the reader empty. Ignore off-screen or empty bounds.
- Reader bridge events are nested in the session envelope's `message`; counting only top-level `type` silently misses them. Keep metadata observers bounded and never retain raw credential, cache, or progress payloads.

If automation temporarily changes screen timeout or keep-awake state, record the previous values and restore them during teardown.

## 1. Check Device And Services

```powershell
adb devices -l
Test-NetConnection -ComputerName 127.0.0.1 -Port 8081
Test-NetConnection -ComputerName 127.0.0.1 -Port 8000
```

If `adb devices -l` shows no device, start an AVD first. On Windows, `emulator` may not be on PATH, so use the SDK path:

```powershell
& "$env:ANDROID_HOME\emulator\emulator.exe" -list-avds
Start-Process -FilePath "$env:ANDROID_HOME\emulator\emulator.exe" -ArgumentList @("-avd", "<AVD_NAME>")
adb wait-for-device
adb shell getprop sys.boot_completed
adb devices -l
```

Continue after `sys.boot_completed` returns `1` and the device state is `device`.

### Real Backend Outage Tests

Removing or replacing an `adb reverse` mapping does not necessarily terminate
already-established HTTP connections. A successful reverse-table change is not
proof that the app lost backend access. Keep Metro reachable separately, and use
a test-owned loopback forwarding proxy that can destroy existing connections and
reject new ones. Successful responses must still come from the real backend.
Observe server progress through an independent host-side client so a still-working
native connection cannot be mistaken for an offline local save. Reconnect plus a
real foreground transition can exercise the native sync lifecycle without faking
NetInfo events. Restore only the reverse mappings and processes the test owned.

After native restart, wait for the requested sentence to be visible, not merely
for any sentence node to appear: initial layout can briefly show the start of the
chapter before restoration finishes. Verify that this layout phase does not write
progress. Use stable persisted write identity/ACK state before stopping a scrolling
reader, rather than racing momentum or the first intermediate save.

## 2. Start Dev Client

```powershell
adb shell am start -W -a android.intent.action.VIEW -d "exp+noquitlingo://expo-development-client/?url=http%3A%2F%2F10.0.2.2%3A8081" com.noquitlingo.practice
```

Use LAN IP instead of `10.0.2.2` on a physical Android device.

Open a specific app route after the dev client is connected:

```powershell
adb shell am start -W -a android.intent.action.VIEW -d "noquitlingo://nav" com.noquitlingo.practice
```

Use this explicit route step when the dev client opens a loading screen, launcher screen, or a previously active route.

## 3. Capture RN DevTools CDP Data

```powershell
pnpm --filter @noquitlingo/mobile debug:mobile:cdp -- --out "$env:TEMP\noquitlingo\rn-cdp-report.json" --duration-ms 15000 --reload --network-bodies --body-limit 65536
```

The command above is the known Windows/PowerShell shape. On Linux with pnpm v11, verify argument forwarding before assuming the extra `--` is stripped; if the script receives `--` as a literal option, run the script directly instead:

```bash
node apps/mobile/scripts/mobile-cdp-collect.mjs --out /tmp/rn-cdp-report.json --duration-ms 15000 --reload --network-bodies --body-limit 65536
```

The report includes:

- `Runtime.consoleAPICalled`
- `Log.entryAdded`
- `Network.requestWillBeSent`
- `Network.responseReceived`
- `Network.loadingFinished`
- `Network.loadingFailed`
- optional `Network.getResponseBody` previews
- `performance.getEntries()` snapshot
- `Runtime.getHeapUsage`

`Network.getResponseBody` is best-effort. It is useful for API JSON responses, but Metro `/status`, bundle, media, or native-backed requests may fail with CDP internal errors. Treat those body failures as non-fatal when status and timing events are present.

Captured API origins come from the app runtime account/backend setting. On Android emulator, the app may still use a LAN backend such as `http://192.168.x.x:8000` instead of `10.0.2.2:8000`.

## 4. Read RN DevTools Target Manually

```powershell
Invoke-RestMethod -Uri "http://127.0.0.1:8081/json/list" | ConvertTo-Json -Depth 8
Invoke-RestMethod -Uri "http://127.0.0.1:8081/json/version"
```

Use the `webSocketDebuggerUrl` when a custom CDP probe is needed.

Before wrapping runtime methods in an evaluated probe, smoke-test closure capture
in that exact evaluator without I/O. An observed Android/Hermes debugger evaluation
made closures created by `for (const key of keys)` all capture the final key.
Use a parameterized wrapper factory or `keys.forEach((key) => ...)`, and verify
that each wrapper forwards to its original method with unchanged arguments.
This is especially important for storage: a misrouted read probe can invoke an
invalidation instead. Keep a complete teardown, stop on unexpected behavior, and
exclude faulty-probe runs from acceptance evidence.

## 5. Capture Console Fallback

```powershell
adb logcat -d -v time ReactNativeJS:I ReactNative:I Expo:I AndroidRuntime:E *:S
```

For live logs:

```powershell
adb logcat -v time ReactNativeJS:I ReactNative:I Expo:I AndroidRuntime:E *:S
```

## 6. Execute Mobile Actions

```powershell
adb shell input tap <x> <y>
adb shell input text "text"
adb shell input keyevent KEYCODE_BACK
adb shell input swipe 500 1700 500 500 700
```

Open Android dev menu:

```powershell
adb shell input keyevent 82
```

## 7. Verify UI State

```powershell
adb shell uiautomator dump /sdcard/window.xml
adb shell cat /sdcard/window.xml
adb shell rm /sdcard/window.xml
```

Prefer visible text, `content-desc`, console, and network evidence together. RN/Fabric UI XML can be incomplete.

For a retained Preview screen that goes blank while its tabs still work, capture
`adb shell dumpsys activity com.noquitlingo.practice/.MainActivity` **before**
switching tabs or restarting. Where the device includes `alpha` in `View Hierarchy`,
check the content's ancestor views: mounted text/images below an `alpha=0.0`
wrapper indicate invisible content, not missing query data or detached children.
Compare the same wrapper after tab-switch recovery. A frozen background process
may not provide a client dump until foregrounded. Mocked animation tests cannot
verify this native state; repeat the background/resume check on the rebuilt APK.

## 8. Capture Native Performance

Reset frame stats before the scenario:

```powershell
adb shell dumpsys gfxinfo com.noquitlingo.practice reset
```

Collect frame stats after the scenario:

```powershell
adb shell dumpsys gfxinfo com.noquitlingo.practice framestats
```

Collect process memory:

```powershell
adb shell dumpsys meminfo com.noquitlingo.practice
```

## 9. Use Optional Expo DevTools Plugins

React Query cache debugging:

- package: `@dev-plugins/react-query`
- hook: `useReactQueryDevTools(queryClient)`
- integration point: `apps/mobile/app/_layout.tsx`

Navigation debugging:

- package: `@dev-plugins/react-navigation`
- hook: `useReactNavigationDevTools(navigationRef)`
- Expo Router ref: `useNavigationContainerRef()`
- integration point: `apps/mobile/app/_layout.tsx`

## 10. Mobile Metric Names

Use these for mobile reports:

- app launch timing: `adb shell am start -W`
- JS console/errors: CDP `Runtime.consoleAPICalled` or `adb logcat`
- API requests: CDP `Network.*`
- JS marks/measures: `performance.getEntries()`
- JS heap: `Runtime.getHeapUsage`
- native jank/frame stats: `dumpsys gfxinfo`
- native memory: `dumpsys meminfo`
- UI state: `uiautomator dump`

Do not report Web-only metrics such as `LCP`, `CLS`, `FCP`, `INP`, or browser Navigation Timing for native RN screens.

## 11. Optional Custom Diagnostics Plugin

Use only after CDP/ADB data is insufficient.

- package name: `@noquitlingo/mobile-devtools-plugin`
- proposed plugin id: `noquitlingo-diagnostics`
- API: `useDevToolsPluginClient` from `expo/devtools`
- likely location: `packages/mobile-devtools-plugin`
- mobile integration point: `apps/mobile/app/_layout.tsx`

Candidate channels:

- `snapshot:update`
- `request:snapshot`
- `event:network`
- `event:navigation`
- `event:error`
- `event:audio`

Keep payloads small and redact tokens, cookies, and raw authorization headers.
