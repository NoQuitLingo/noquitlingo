# Mobile CDP And ADB Debugging Playbook

For Android podcast Media3 queue, session, and ledger verification, use the focused [Mobile Podcast Android Media3 Automation Playbook](mobile-podcast-android-media3-automation.md) after the general CDP/ADB setup below.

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

## 2. Start Dev Client

```powershell
adb shell am start -W -a android.intent.action.VIEW -d "exp+lumoralingo-mobile://expo-development-client/?url=http%3A%2F%2F10.0.2.2%3A8081" com.lumoralingo.practice
```

Use LAN IP instead of `10.0.2.2` on a physical Android device.

Open a specific app route after the dev client is connected:

```powershell
adb shell am start -W -a android.intent.action.VIEW -d "lumoralingo://nav" com.lumoralingo.practice
```

Use this explicit route step when the dev client opens a loading screen, launcher screen, or a previously active route.

## 3. Capture RN DevTools CDP Data

```powershell
pnpm --filter @lumoralingo/mobile debug:mobile:cdp -- --out "C:\Users\Example\AppData\Local\Temp\opencode\rn-cdp-report.json" --duration-ms 15000 --reload --network-bodies --body-limit 65536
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

## 8. Capture Native Performance

Reset frame stats before the scenario:

```powershell
adb shell dumpsys gfxinfo com.lumoralingo.practice reset
```

Collect frame stats after the scenario:

```powershell
adb shell dumpsys gfxinfo com.lumoralingo.practice framestats
```

Collect process memory:

```powershell
adb shell dumpsys meminfo com.lumoralingo.practice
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

- package name: `@lumoralingo/mobile-devtools-plugin`
- plugin id: `lumoralingo-diagnostics`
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
