# LumoraLingo Desktop

Electron desktop shell for the existing web app.

## Dev

```bash
pnpm dev:desktop
```

Electron 42+ does not download its platform runtime during `pnpm install`.
Desktop launch commands run an idempotent preflight that invokes Electron's
documented `install-electron` bin when the pinned runtime is missing, partial,
or version-mismatched. On Linux, the same preflight then checks for a secure
Chromium sandbox path before Vite starts. It never invokes `sudo` or disables
the sandbox automatically.

This command starts:

- backend (`@lumoralingo/backend`) on `http://127.0.0.1:8000`
- web (`@lumoralingo/web`) on fixed `http://127.0.0.1:5173` (strict port)
- desktop shell (`@lumoralingo/desktop`)

### Linux Chromium sandbox

Maintainer runbook: `docs/playbooks/desktop-linux-sandbox-release.md`.

Linux hosts must provide Chromium with either usable unprivileged user
namespaces, a matching AppArmor `userns` grant, or a correctly installed SUID
helper. Diagnose the host before changing permissions:

```bash
pnpm --filter @lumoralingo/desktop sandbox:doctor
pnpm --filter @lumoralingo/desktop sandbox:doctor --json
```

On Ubuntu 24.04+ hosts where AppArmor restricts unprivileged user namespaces,
install a path-specific development profile and rerun the normal `dev` command:

```bash
pnpm --filter @lumoralingo/desktop sandbox:setup:apparmor
pnpm --filter @lumoralingo/desktop dev
```

Some Ubuntu hosts prevent unprivileged processes from reading the kernel's
loaded AppArmor profile set. In that case the doctor reports
`apparmor-profile-unverified` and exits successfully when an exact-path profile
is installed. The normal sandboxed Electron launch supplies the runtime proof;
the doctor also prints a privileged `apparmor_status` verification command.

The generated profile is tied to the current UID, workspace hash, and exact
Electron binary path. Re-run setup after moving the repository or replacing the
Electron binary. Remove it explicitly when it is no longer needed:

```bash
pnpm --filter @lumoralingo/desktop sandbox:remove:apparmor
```

Do not run `sudo pnpm install`, globally disable AppArmor's user-namespace
restriction, or turn the dependency-tree helper into a permanent `4755` file.
For short-lived diagnosis only, Linux has an explicit unsafe entry point:

```bash
pnpm --filter @lumoralingo/desktop dev:unsafe-linux
```

That command disables Chromium's OS sandbox and must never be used for a
packaged build, release artifact, or normal development workflow.

To validate or repair only the Electron runtime without starting the app:

```bash
pnpm --filter @lumoralingo/desktop desktop:runtime:ensure
```

## Environment Variables

- `ELECTRON_MIRROR`: override Electron's binary mirror when GitHub Releases is unavailable
- `ELECTRON_GET_USE_PROXY`: enable Electron's documented proxy support (with the applicable proxy environment variables)
- `LUMORALINGO_DESKTOP_WEB_URL`: override URL loaded by desktop app
- `LUMORALINGO_DESKTOP_OPEN_DEVTOOLS=true`: open devtools automatically in development
- `LUMORALINGO_DESKTOP_BACKEND_MODE`: `external|managed|sidecar|off` (default: dev=`external`, packaged=`sidecar`)
- `LUMORALINGO_DESKTOP_MANAGED_BACKEND=true`: legacy shortcut for `LUMORALINGO_DESKTOP_BACKEND_MODE=managed`
- `LUMORALINGO_DESKTOP_BACKEND_CMD`: backend startup command in `managed` mode (default: `uv run python scripts/dev_backend.py --host 0.0.0.0 --port 8000`)
- `LUMORALINGO_DESKTOP_BACKEND_SIDECAR_CMD`: override sidecar launch command/path
- `LUMORALINGO_DESKTOP_BACKEND_HEALTH_URL`: backend readiness probe URL (default: `http://127.0.0.1:8000/readyz`)
- `LUMORALINGO_DESKTOP_AUTO_UPDATE`: unset for detection-only Windows release checks; `false` disables all update checks; `true` opts in to the packaged installer updater (not for unsigned releases)
- `LUMORALINGO_DESKTOP_AUTO_UPDATE_FEED_URL`: optional generic feed URL for the installer updater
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
- `tray-icon.svg`: monochrome tray icon source
- `tray-icon-win.svg`: Windows tray icon source
- `tray-icon-win.ico`: generated Windows multi-size tray icon (16–64px in 4px steps, plus 256px), with a flat tile and no tinted outline
- `tray-icon-win.png`: generated 64px Windows fallback, kept in sync with the ICO
- `tray-iconTemplate.png` / `tray-iconTemplate@2x.png`: generated macOS 18px / 36px template images

After editing a tray SVG, regenerate the assets:

```bash
pnpm --filter @lumoralingo/desktop icons:generate
```

Generation uses the pinned Electron renderer without additional image-tool dependencies. Windows passes its file-backed ICO through unchanged so Electron can select the native size. macOS preserves both PNG scale representations for Retina menu bars. Do not resize or PNG-round-trip these primary images; the older PNG assets remain fallbacks (and the existing Linux path).

Packaged builds copy these files into runtime `resources/icons`, preserving the `Template` and `@2x` filenames.

When managed backend mode is enabled, startup logs are written to:

- `%APPDATA%/../Local/<app>/logs/desktop-main.log` (Windows)

If startup fails, Electron opens a recovery page with:

- stable, non-technical guidance that does not expose paths, URLs, or runtime errors
- retry, local-log, diagnostics-export, and close-window actions
- an explicit reminder that diagnostics stay on-device unless the user chooses to share the exported file

Technical startup details remain in local logs and the user-initiated diagnostics bundle; they are not rendered as ordinary product copy.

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

The smoke command builds the desktop shell, runs the audio network journey, and verifies that the desktop preview loads a local fixture page.

## Runtime E2E Regression

```bash
pnpm --filter @lumoralingo/desktop test:e2e
```

This Playwright Electron test validates preload IPC runtime access, settings snapshot persistence, tray task-summary IPC, and deep-link routing (`lumoralingo://...`).

## Route Performance Diagnostics

Desktop route performance journeys use a generic Electron runner with isolated `userData` and `appData`, repeated timings, semantic readiness checks, sanitized request timelines, and optional budgets.

```bash
pnpm --filter @lumoralingo/desktop diagnose:route-performance -- scripts/<scenario>.mjs
```

The Podcast Downloads scenario runs with `pnpm --filter @lumoralingo/desktop diagnose:podcast-downloads` after setting the `LL_PERF_*` environment variables documented in `docs/playbooks/desktop-e2e-automation.md`. Real remote scenarios are diagnostic by default; enforce budgets only against controlled fixtures.

## Package Installer

### Windows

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

### Linux (`.deb` stable channel)

Maintainer build, verification, and clean-VM qualification runbook:
`docs/playbooks/desktop-linux-sandbox-release.md`.

Linux stable releases are Debian packages. AppImage is intentionally not a
stable target because its launcher/security model cannot provide the same
install-time AppArmor integration.

Set a real maintainer identity in the process environment; do not commit a
developer's private email address:

```bash
export LUMORALINGO_DESKTOP_LINUX_MAINTAINER='LumoraLingo Team <maintainer@example.com>'
export LUMORALINGO_ELECTRON_DOWNLOAD_CACHE=/absolute/path/to/electron-cache  # optional
pnpm --filter @lumoralingo/desktop dist:linux
```

`dist:linux` builds both PyInstaller sidecars, creates only a `.deb`, then fails
the build unless all of the following pass:

- Debian metadata, executable paths, archive ownership, and executable modes
- the archived `chrome-sandbox` starts root-owned at `0755`
- electron-builder's official `postinst` contains its conditional userns/SUID fallback
- electron-builder's official exact-path AppArmor profile contains the `userns` grant
- electron-builder's official `postrm` unloads/removes the installed profile
- no package launch surface contains `--no-sandbox`
- both packaged sidecars start and answer `/readyz`; backend SQLite connectivity is confirmed
- an adjacent `*.deb.sha256` file is generated

The recommended end-user installation command is:

```bash
sudo apt install ./lumoralingo-desktop-*-linux-amd64.deb
```

`apt install ./...` resolves dependencies. `sudo dpkg -i ...` also executes the
package's `postinst`, but can leave dependencies unresolved and is therefore not
the recommended user instruction.

The package delegates Linux sandbox installation to the pinned
`electron-builder 26.15.6` templates. The archive ships
`/opt/LumoraLingo/chrome-sandbox` root-owned at `0755`; during installation the
official `postinst` probes user namespaces, keeps `0755` when they work, and may
set root-owned `4755` as Chromium's official SUID sandbox fallback when they do
not. On AppArmor ABI 4 hosts (including Ubuntu 24.04+), the same official
template installs `/etc/apparmor.d/lumoralingo`, granting `userns` to the exact
`/opt/LumoraLingo/lumoralingo` path. Removing the package uses builder's
official `postrm` to unload and remove that profile.

Manual artifact verification is available independently of the build wrapper:

```bash
pnpm --filter @lumoralingo/desktop verify:linux-package
pnpm --filter @lumoralingo/desktop test:linux-sandbox-runtime
```

The second command runs a `--no-sandbox` negative control. Its positive control
may be skipped on a known-blocked developer host; release CI uses the separate
`test:linux-sandbox-runtime:required` gate and never permits that skip.

## Signing and Release CI

- Workflow: `.github/workflows/desktop-release.yml`
- Secrets for signed Windows builds:
  - `LUMORALINGO_WIN_CERT_BASE64`: base64-encoded `.pfx` certificate
  - `LUMORALINGO_WIN_CERT_PASSWORD`: certificate password
- Tag-based signed release trigger: `desktop-v*` (for example `desktop-v1.0.1`)
- Required Linux repository variable:
  - `LUMORALINGO_DESKTOP_LINUX_MAINTAINER`: `Name <email@example.com>`
- Linux release artifacts: verified `.deb`, `*.deb.sha256`, and `latest-linux.yml`
- Linux builds run on the fixed `ubuntu-22.04` baseline to avoid accidentally
  raising the sidecars' glibc requirement through a floating runner image.

Build workflow `.github/workflows/desktop-build.yml`:

- push: Windows typecheck/build/smoke/package
- workflow_dispatch: additional macOS and verified Linux `.deb` artifacts

For an unsigned normal Windows release, build with `pnpm dist:desktop:win` and attach the generated `.exe` under its original filename to a non-prerelease GitHub release tagged `desktop-v<version>`. State that the installer is unsigned and publish its SHA-256 checksum alongside it.

With the update setting unset, packaged Windows checks public GitHub Releases at startup. It offers to open the release page only for a newer normal desktop release with a Windows installer matching the installed architecture. The app does not download or run the installer. The native **Help → Check for updates** action uses the same check, but the frameless Windows window does not expose that menu. Use the same `major.minor.patch` version in `apps/desktop/package.json`, the tag and the artifact name. Bump it for each update.

Before claiming Ubuntu 22.04, 24.04, or 26.04 support, install the exact same
checksum-identified `.deb` in clean VMs for all three releases and verify
install, first launch, renderer sandbox evidence, upgrade, and uninstall. The CI
baseline validates the final artifact on 22.04 but does not replace the 24.04/
26.04 AppArmor/SUID fallback installation matrix.

The desktop package and the repository's original source code are licensed
under the GNU Affero General Public License v3.0 only (`AGPL-3.0-only`); see the
root `LICENSE` file. A separate commercial license may be available from the
copyright holder. Linux packages are currently accompanied by a SHA-256
checksum but are not repository-signed; add an appropriate signing and
key-distribution policy before representing them as signed/trusted packages.

## Bundled Backend in Packaged App

Desktop packages include `apps/desktop/resources/backend` as sidecar runtime files.

- Sidecar mode expects `lumoralingo-backend.exe` (Windows) or `lumoralingo-backend` (macOS/Linux).
- If not present, fallback launcher scripts (`start-backend.cmd` / `start-backend.sh`) can dispatch `LUMORALINGO_DESKTOP_BACKEND_CMD`.
