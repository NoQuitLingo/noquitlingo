# Desktop Development (Electron)

## Overview

Desktop support is implemented as an Electron shell under `apps/desktop`.

- `apps/desktop/src/main/index.ts`: window lifecycle and URL loading
- `apps/desktop/src/preload/index.ts`: secure preload bridge
- `apps/desktop/src/shared/ipc.ts`: central IPC channel and payload types
- `apps/desktop/src/renderer/index.html`: fallback page when web service is unreachable
- `apps/desktop/assets/icons/`: desktop icon sources (window + tray)
- `apps/desktop/electron-builder.yml`: installer packaging configuration

The desktop app loads:

- development default: `http://127.0.0.1:5173`
- packaged default: `http://127.0.0.1:8000`

## Run Desktop in Dev

```bash
pnpm dev:desktop
```

This starts backend, web, and desktop together.

## Build Desktop

```bash
pnpm build:desktop
```

Build output is generated in `apps/desktop/out`.

Build sidecar backend binary (used by packaged default `sidecar` mode):

```bash
pnpm --filter @lumoralingo/desktop build:sidecar:backend
```

This command compiles `scripts/desktop_sidecar_backend.py` via PyInstaller and writes `apps/desktop/resources/backend/lumoralingo-backend(.exe)` with bundled `apps/web/dist`.

## Smoke Test

```bash
pnpm test:desktop:smoke
```

This runs a startup smoke check against a local fixture page and verifies desktop can load and quit cleanly in CI.

## Runtime E2E Regression

```bash
pnpm test:desktop:e2e
```

This runs a Playwright Electron regression that covers preload IPC availability, settings snapshot round-trip, tray task-summary bridge, and deep-link routing behavior.

## Package Desktop Installer

```bash
pnpm dist:desktop:win
```

Installer output is generated in `apps/desktop/release`.

Packaging commands now auto-run sidecar backend build before `electron-builder`.

NSIS packaging defaults include desktop/start-menu shortcuts and run-after-finish behavior.

Signed Windows package:

```bash
pnpm dist:desktop:win:signed
```

## Environment Variables

- `LUMORALINGO_DESKTOP_WEB_URL`: override web entry URL loaded by Electron
- `LUMORALINGO_DESKTOP_OPEN_DEVTOOLS=true`: open DevTools automatically in development
- `LUMORALINGO_DESKTOP_BACKEND_MODE`: `external|managed|sidecar|off`
- `LUMORALINGO_DESKTOP_MANAGED_BACKEND=true`: legacy shortcut for managed mode
- `LUMORALINGO_DESKTOP_BACKEND_CMD`: backend command in managed mode
- `LUMORALINGO_DESKTOP_BACKEND_SIDECAR_CMD`: override sidecar launch command/path
- `LUMORALINGO_DESKTOP_BACKEND_HEALTH_URL`: readiness probe URL before loading window
- `LUMORALINGO_DESKTOP_AUTO_UPDATE=true`: enable auto-updater in packaged app
- `LUMORALINGO_DESKTOP_AUTO_UPDATE_FEED_URL`: optional generic feed URL for updater
- `LUMORALINGO_DESKTOP_AUTO_LAUNCH=true|false`: force open-at-login behavior on Windows/macOS
- `LUMORALINGO_DESKTOP_TRAY=true|false`: control tray behavior (default enabled)

Desktop runtime settings sync now also includes backend override contract:

- `backendOverrideEnabled` (boolean)
- `backendBaseUrl` (origin only, no path)

When override is enabled, desktop renderer resolves both API and WebSocket targets from this origin and appends auth token for protected WS routes.

Remote backend override pitfalls (local desktop -> remote backend):

- `backendBaseUrl` must be origin-only ingress (for example `http://1.2.3.4`), not internal container port like `:8000`.
- Local web dev must not force `upgrade-insecure-requests` when backend override uses plain `http://` IP; otherwise requests are auto-upgraded to `https://` and fail with `ERR_CERT_COMMON_NAME_INVALID` on IP/cert mismatch.
- Relative backend asset URLs (for example `/api/content/asset?...`) must be resolved through backend-origin helpers in UI rendering paths; direct use in renderer styles can fall back to local dev origin and produce `404` under override.
- Cross-origin cover asset requests may not carry refresh cookies in IP-based HTTP override mode; nav cover URLs append access token query (`token=...`) for `/api/content/asset` to avoid `401`.

Windows code signing env vars used by `electron-builder`:

- `CSC_LINK`: path/URL to `.pfx` certificate (`file:///...` in CI)
- `CSC_KEY_PASSWORD`: certificate password

## Notes

- Desktop app currently acts as a shell around existing web/backend services.
- Packaged app defaults to sidecar backend mode and looks for runtime files in `resources/backend`.
- If target URL or backend startup fails, Electron shows a local diagnostics page with retry and open-log-folder actions.
- Single-instance lock is enabled (second launch focuses existing window).
- External navigation is blocked in-app and opened in system browser.
- Main process logs are written to app userData logs directory (`desktop-main.log`).
- Desktop capability calls are exposed through typed preload APIs (`retryLoad`, `openLogDir`, `openExternal`, `getRuntimeInfo`).
- Desktop task center APIs (`upsertTask`, `removeTask`, `listTasks`, `clearTasks`) persist podcast/transcription task records in main process (`userData/desktop-tasks.json`) and drive tray summary state.
- Native capability APIs include file/folder picker, clipboard read/write, system notification, and system path lookup.
- Native application menu is enabled with desktop-oriented actions and shortcuts (`CmdOrCtrl+R`, `CmdOrCtrl+Shift+L`).
- Auto-update checks are integrated via `electron-updater` (disabled by default; enabled by env in packaged builds).
- Runtime crash recovery hooks handle renderer/main failures and offer relaunch flow with logged diagnostics.
- Custom protocol deep links (`lumoralingo://...`) are registered and routed to app URLs in existing/single-instance window.
- Optional tray mode keeps app resident and exposes quick actions via tray menu.
- Tray/window icons are loaded from desktop icon assets and packaged into `resources/icons`.

## Release Workflow

- CI build workflow: `.github/workflows/desktop-build.yml` (unsigned package + artifact upload)
- CI build workflow: `.github/workflows/desktop-build.yml` (typecheck + build + smoke + unsigned package + artifact upload)
- Manual dispatch of `.github/workflows/desktop-build.yml` also packages macOS and Linux artifacts.
- Release workflow: `.github/workflows/desktop-release.yml` (signed package, tag trigger `desktop-v*`, GitHub release asset upload)
