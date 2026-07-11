# LumoraLingo Desktop

Electron desktop shell for the existing web app.

## Dev

```bash
pnpm dev:desktop
```

This command starts:

- backend (`@lumoralingo/backend`) on `http://127.0.0.1:8000`
- web (`@lumoralingo/web`) on fixed `http://127.0.0.1:5173` (strict port)
- desktop shell (`@lumoralingo/desktop`)

## Environment Variables

- `LUMORALINGO_DESKTOP_WEB_URL`: override URL loaded by desktop app
- `LUMORALINGO_DESKTOP_OPEN_DEVTOOLS=true`: open devtools automatically in development
- `LUMORALINGO_DESKTOP_BACKEND_MODE`: `external|managed|sidecar|off` (default: dev=`external`, packaged=`sidecar`)
- `LUMORALINGO_DESKTOP_MANAGED_BACKEND=true`: legacy shortcut for `LUMORALINGO_DESKTOP_BACKEND_MODE=managed`
- `LUMORALINGO_DESKTOP_BACKEND_CMD`: backend startup command in `managed` mode (default: `uv run python scripts/dev_backend.py --host 0.0.0.0 --port 8000`)
- `LUMORALINGO_DESKTOP_BACKEND_SIDECAR_CMD`: override sidecar launch command/path
- `LUMORALINGO_DESKTOP_BACKEND_HEALTH_URL`: backend readiness probe URL (default: `http://127.0.0.1:8000/api/performance`)
- `LUMORALINGO_DESKTOP_AUTO_UPDATE=true`: enable packaged app auto-update checks
- `LUMORALINGO_DESKTOP_AUTO_UPDATE_FEED_URL`: optional generic update feed URL
- `LUMORALINGO_DESKTOP_AUTO_LAUNCH=true|false`: force desktop auto-launch at OS login (Windows/macOS)
- `LUMORALINGO_DESKTOP_TRAY=true|false`: control tray mode (default enabled)
- `LUMORALINGO_DESKTOP_EXTERNAL_ORIGINS`: optional comma-separated allowlist for external links (http/https origins)
- `LUMORALINGO_DESKTOP_USER_DATA_DIR`: optional Chromium profile override, primarily for automation
- `LUMORALINGO_DESKTOP_APP_DATA_DIR`: optional Electron app-data override; automated runs should isolate this with the user-data directory

## Desktop API Bridge (Preload)

Renderer gets a scoped `window.lumoraDesktop` API:

- `retryLoad()`
- `upsertTask(task)` / `removeTask(taskId)` / `listTasks()` / `clearTasks()`
- `openLogDir()`
- `openExternal(url)` (http/https only)
- `getRuntimeInfo()`
- `openFileDialog(request)`
- `pickFileFromDialog(request)` (open + read file payload)
- `saveFileToDialog(request)` (save binary payload via native dialog)
- `saveFileToPath(request)` (save binary payload to a target directory)
- `openDirectoryDialog(request)`
- `readClipboardText()` / `writeClipboardText(value)`
- `showNotification({ title, body })`
- `getSystemPath(name)` (`home|downloads|documents|desktop|temp|appData`)
- `readTextFile(filePath)` / `writeTextFile({ filePath, content })`
- `deletePath(filePath)` / `pathExists(filePath)` / `statPath(filePath)` / `listDirectory(directoryPath)`
- `minimizeWindow()` / `toggleMaximizeWindow()` / `closeWindow()`
- `getSettingsSnapshot()` / `saveSettingsSnapshot(settings)` for desktop-local settings persistence
- `exportDiagnosticsBundle()` to generate a desktop diagnostics ZIP bundle

## Permission Guardrails

Desktop runtime allows media/notification permission requests only for the configured app origin.

## Native Menu and Shortcuts

Desktop app now provides native menus:

- File: `Retry Load` (`CmdOrCtrl+R`), `Open Log Folder` (`CmdOrCtrl+Shift+L`)
- File: playback controls (`MediaPlayPause`, `Alt+Up`, `Alt+Down`) to trigger in-app hotkeys
- View: reload/devtools/zoom/fullscreen actions
- Help: quick access to desktop log file
- Help: `Check for Updates` action

## Deep Link Protocol

Desktop registers `lumoralingo://` protocol on startup.

- Example: `lumoralingo://player/podcast/123`
- App maps protocol URL to the configured web base URL and focuses existing window

## Tray Mode (Optional)

By default tray mode is enabled. Set `LUMORALINGO_DESKTOP_TRAY=false` to disable it.

When tray mode is enabled:

- closing the window hides app to system tray
- tray menu provides task summary, Show App / Open Task Center / Retry Load / Quit actions

## Icon Resources

Desktop icon assets live in `apps/desktop/assets/icons`.

- `app-icon.svg`: window/app icon source
- `tray-icon.svg`: tray icon source

Packaged builds copy these files into runtime `resources/icons`.

When managed backend mode is enabled, startup logs are written to:

- `%APPDATA%/../Local/<app>/logs/desktop-main.log` (Windows)

If startup fails, Electron opens a diagnostics page with:

- failure reason and target URLs
- backend mode + health probe URL
- one-click log folder access and retry action

Runtime crash handling:

- renderer crash/unresponsive events are logged
- critical failures prompt relaunch/close recovery dialog

## Build

```bash
pnpm build:desktop
```

This builds Electron main/preload bundles under `apps/desktop/out`.

To build packaged sidecar backend binary only:

```bash
pnpm --filter @lumoralingo/desktop build:sidecar:backend
```

This compiles `scripts/desktop_sidecar_backend.py` into `apps/desktop/resources/backend/lumoralingo-backend(.exe)` and bundles `apps/web/dist` for packaged startup.

## Smoke Test

```bash
pnpm test:desktop:smoke
```

The smoke script starts a local fixture page, boots desktop preview, verifies URL load in logs, then auto-exits.

## Runtime E2E Regression

```bash
pnpm --filter @lumoralingo/desktop test:e2e
```

This Playwright Electron test validates preload IPC runtime access, settings snapshot persistence, tray task-summary IPC, and deep-link routing (`lumoralingo://...`).

## Route Performance Diagnostics

Desktop route performance journeys use a generic Electron runner with isolated `userData` and `appData`, repeated timings, semantic readiness checks, sanitized request timelines, and optional budgets.

```bash
pnpm --filter @lumoralingo/desktop test:route-performance-probe
pnpm --filter @lumoralingo/desktop diagnose:route-performance -- scripts/<scenario>.mjs
```

The Podcast Downloads scenario runs with `pnpm --filter @lumoralingo/desktop diagnose:podcast-downloads` after setting the `LL_PERF_*` environment variables documented in `docs/playbooks/desktop-e2e-automation.md`. Real remote scenarios are diagnostic by default; enforce budgets only against controlled fixtures.

## Package Installer

```bash
pnpm dist:desktop:win
```

Generated installer artifacts are output to `apps/desktop/release`.

Desktop packaging now automatically builds sidecar backend before `electron-builder`.

Installer defaults:

- NSIS allows install directory selection
- desktop and start-menu shortcuts are created
- app launches after installer finish

Signed Windows build (requires code-signing certificate env vars):

```bash
pnpm dist:desktop:win:signed
```

## Signing and Release CI

- Workflow: `.github/workflows/desktop-release.yml`
- Required repository secrets:
  - `LUMORALINGO_WIN_CERT_BASE64`: base64-encoded `.pfx` certificate
  - `LUMORALINGO_WIN_CERT_PASSWORD`: certificate password
- Tag-based release trigger: `desktop-v*` (for example `desktop-v0.2.0`)

Build workflow `.github/workflows/desktop-build.yml`:

- push: Windows typecheck/build/smoke/package
- workflow_dispatch: additional macOS/Linux packaging artifacts

## Bundled Backend in Packaged App

Desktop packages include `apps/desktop/resources/backend` as sidecar runtime files.

- Sidecar mode expects `lumoralingo-backend.exe` (Windows) or `lumoralingo-backend` (macOS/Linux).
- If not present, fallback launcher scripts (`start-backend.cmd` / `start-backend.sh`) can dispatch `LUMORALINGO_DESKTOP_BACKEND_CMD`.
