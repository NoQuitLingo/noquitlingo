# NoQuitLingo Desktop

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

- backend (`@noquitlingo/backend`) on `http://127.0.0.1:8000`
- web (`@noquitlingo/web`) on fixed `http://127.0.0.1:5173` (strict port)
- desktop shell (`@noquitlingo/desktop`)

### On-device podcast transcription in desktop dev

On Windows x64, macOS or glibc Linux (arm64/x64), install the host's native
build tools and the workspace's optional dependencies. Windows also requires
[MSVC, CMake and Ninja](../../docs/playbooks/desktop-runtime-release.md#connected-only-windows-package).
Stage the worker on the target machine, then start or restart Electron:

```bash
rustup toolchain install 1.98.1 --profile minimal --no-self-update
pnpm --filter @noquitlingo/desktop build:podcast-transcriber
pnpm dev:desktop
```

Dev uses the same native files as packaging, under
`apps/desktop/resources/podcast-transcriber/<platform>-<arch>`. Rebuild after
worker or decoder changes. Startup does not compile code or download models.
Use a loopback renderer and follow the [private transcription steps](#private-podcast-transcription).

### On-device comic OCR in desktop dev

Build the Rust CPU helper on the target OS using the Rust toolchain above.
Restart the desktop app after staging the helper. Release builds stage it
automatically. No model is included in the app.

```bash
pnpm --filter @noquitlingo/desktop build:comic-ocr
pnpm dev:desktop
```

1. Sign in to Cloud or a self-hosted server and enable **Comics** under **Settings → Beta features**. Open **Content & Playback → Comic OCR** and select **On this device**. The default is **Server**. Local-Only does not offer Comics or this setting.
2. Download **PaddleOCR-VL 1.8** (2.07 GB including PP-DocLayoutV4). The installer also checks the local Hugging Face cache. It verifies each file against a pinned size and SHA-256 digest.
3. Open a comic, then **Reader tools → Scan page on this device**. Tap a region, then a word. Link a local dictionary in Settings for definitions. An offline scan requires an original page in cache.
4. Use the comic card menu to scan a whole book. Closing the dialog keeps it running. Cancel and try again to skip completed pages. During **Scan again**, retry skips only pages refreshed in that pass; older results stay readable until replaced. Quitting ends active work. Starting a normal scan reuses saved results.
5. **Remove** deletes the shared model. **Clear saved scans** deletes this account's local comic results. Switching to Server leaves local results on disk.

If the server is unreachable when restarting the connected desktop app, open **Library** and select the last comic you read with a saved on-device scan. This shortcut needs the same account, the existing opt-in, and the cached manifest and matching scan. Only cached images can be displayed. Reconnect to start a new scan or browse the full Comics shelf. An explicit feature restriction still applies.

For a real-model regression run, build web, desktop and the helper. Use an
English multi-page CBZ and a word on its first page. This launches a disposable
local server with server OCR disabled, imports the CBZ, installs the weights
in an isolated Electron profile, scans offline, selects the word, restarts
Electron, checks saved results, cancels and resumes a batch, and removes the
results and model. Omit `--batch` for a quick first-page check. Use a display
or Xvfb on Linux. Set `HF_HUB_CACHE` to reuse predownloaded files.

```bash
pnpm --filter @noquitlingo/web build
pnpm --filter @noquitlingo/desktop build
uv run python scripts/comic_ocr_desktop_e2e.py example.cbz --expect morning --batch
```

### Linux Chromium sandbox

Maintainer runbook: `docs/playbooks/desktop-linux-sandbox-release.md`.

Linux hosts must provide Chromium with either usable unprivileged user
namespaces, a matching AppArmor `userns` grant, or a correctly installed SUID
helper. Diagnose the host before changing permissions:

```bash
pnpm --filter @noquitlingo/desktop sandbox:doctor
pnpm --filter @noquitlingo/desktop sandbox:doctor --json
```

On Ubuntu 24.04+ hosts where AppArmor restricts unprivileged user namespaces,
install a path-specific development profile and rerun the normal `dev` command:

```bash
pnpm --filter @noquitlingo/desktop sandbox:setup:apparmor
pnpm --filter @noquitlingo/desktop dev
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
pnpm --filter @noquitlingo/desktop sandbox:remove:apparmor
```

Do not run `sudo pnpm install`, globally disable AppArmor's user-namespace
restriction, or turn the dependency-tree helper into a permanent `4755` file.
For short-lived diagnosis only, Linux has an explicit unsafe entry point:

```bash
pnpm --filter @noquitlingo/desktop dev:unsafe-linux
```

That command disables Chromium's OS sandbox and must never be used for a
packaged build, release artifact, or normal development workflow.

To validate or repair only the Electron runtime without starting the app:

```bash
pnpm --filter @noquitlingo/desktop desktop:runtime:ensure
```

## Environment Variables

- `ELECTRON_MIRROR`: override Electron's binary mirror when GitHub Releases is unavailable
- `ELECTRON_GET_USE_PROXY`: enable Electron's documented proxy support (with the applicable proxy environment variables)
- `NOQUITLINGO_DESKTOP_WEB_URL`: override the renderer URL outside packaged Windows
- `NOQUITLINGO_DESKTOP_OPEN_DEVTOOLS=true`: open devtools automatically in development
- `NOQUITLINGO_DESKTOP_BACKEND_MODE`: `external|managed|sidecar|off` (dev default `external`, macOS/Linux package default `sidecar`, Windows package always `off`)
- `NOQUITLINGO_DESKTOP_MANAGED_BACKEND=true`: legacy shortcut for `NOQUITLINGO_DESKTOP_BACKEND_MODE=managed`
- `NOQUITLINGO_DESKTOP_BACKEND_CMD`: backend startup command in `managed` mode (default: `uv run python scripts/dev_backend.py --host 0.0.0.0 --port 8000`)
- `NOQUITLINGO_DESKTOP_BACKEND_SIDECAR_CMD`: override sidecar launch command/path
- `NOQUITLINGO_DESKTOP_BACKEND_HEALTH_URL`: backend readiness probe URL (default: `http://127.0.0.1:8000/readyz`)
- `NOQUITLINGO_OFFICIAL_UPDATES=true`: build-time opt-in for the Update Center on Windows x64, Apple Silicon and Linux amd64
- `NOQUITLINGO_DESKTOP_AUTO_UPDATE=false`: disable the updater for an isolated run. Runtime settings cannot enable an unofficial build or redirect its update feed.
- `NOQUITLINGO_DESKTOP_AUTO_LAUNCH=true|false`: set launch at login on Windows, macOS and packaged Linux (XDG Autostart). Leave unset to preserve the current setting.
- `NOQUITLINGO_DESKTOP_TRAY=true|false`: control tray mode (default enabled)
- `NOQUITLINGO_DESKTOP_EXTERNAL_ORIGINS`: optional comma-separated allowlist for external links (http/https origins)
- `NOQUITLINGO_DESKTOP_USER_DATA_DIR`: optional Chromium profile override, primarily for automation
- `NOQUITLINGO_DESKTOP_APP_DATA_DIR`: optional Electron app-data override; automated runs should isolate this with the user-data directory

## Desktop API Bridge (Preload)

Renderer gets a scoped `window.noQuitLingoDesktop` API:

- `retryLoad()`
- `upsertTask(task)` / `removeTask(taskId)` / `listTasks()` / `clearTasks()`
- `openLogDir()`
- `openExternal(url)` (http/https only)
- `getRuntimeInfo()`
- `updates.getState()` / `updates.subscribe(listener)` / `updates.onCheckRequested(listener)` / `updates.dispatch(command)` on supported builds only; installer URLs stay in the main process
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

Desktop registers `noquitlingo://` protocol on startup.

- Example: `noquitlingo://player/podcast/123`
- App maps protocol URL to the configured web base URL and focuses existing window

## Tray Mode (Optional)

By default tray mode is enabled. Set `NOQUITLINGO_DESKTOP_TRAY=false` to disable it.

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
pnpm --filter @noquitlingo/desktop icons:generate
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

To build the backend and dictionary executables separately (not required for Windows packaging):

```bash
pnpm --filter @noquitlingo/desktop build:sidecar:backend
```

This writes `noquitlingo-backend` and `noquitlingo-dictionary-service` to `apps/desktop/resources/backend/` and bundles `apps/web/dist` with the backend. Windows adds `.exe` to both names.

## Smoke Test

```bash
pnpm test:desktop:smoke
```

The smoke command builds the desktop shell, runs the audio network journey, and verifies that the desktop preview loads a local fixture page.

## Runtime E2E Regression

```bash
pnpm --filter @noquitlingo/desktop test:e2e
```

This Playwright Electron test validates preload IPC runtime access, settings snapshot persistence, tray task-summary IPC, and deep-link routing (`noquitlingo://...`).

## Route Performance Diagnostics

Desktop route performance journeys use a generic Electron runner with isolated `userData` and `appData`, repeated timings, semantic readiness checks, sanitized request timelines, and optional budgets.

```bash
pnpm --filter @noquitlingo/desktop diagnose:route-performance -- scripts/<scenario>.mjs
```

The Podcast Downloads scenario runs with `pnpm --filter @noquitlingo/desktop diagnose:podcast-downloads` after setting the `NOQUITLINGO_PERF_*` environment variables documented in `docs/playbooks/desktop-e2e-automation.md`. Real remote scenarios are diagnostic by default; enforce budgets only against controlled fixtures.

## Package Installer

### Private podcast transcription

Windows, macOS and Linux use a bundled Rust audio decoder. No separate
FFmpeg installation is needed. Local-Only keeps its existing executor.

In a signed-in session, open **Settings → Content & Playback → Podcast transcription → On this device**. Cloud remains the default. Select and download a model, then download an episode. Choosing a different model does not download it or change existing transcripts.

**Download** reuses verified files already in Desktop and copies matching files from your local Hugging Face Hub cache. Only missing or invalid files are fetched over the network. Desktop keeps its own copy, so removing a model leaves the Hub cache untouched.

- **Cohere Transcribe 2.0 Nano** (528 MB) and **Full** (2.35 GB) support word timing and optional spoken-word highlighting.

Windows x64 also supports:

- **Faster Whisper large-v3** (3.09 GB) runs on CPU. Its download includes speech detection; Whisper supplies word timing.
- **Fun-ASR-Nano-2512** (1.16 GB) uses its own trained CTC head. Its highlights follow token emissions, which can be shorter than the spoken word.
- **Qwen3-ASR 1.7B** (4.03 GB including **Qwen3 Forced Aligner 0.6B**) uses the aligner for word timing. The aligner and Fun-ASR timing run on CPU even when a GPU is selected for recognition.

In **Podcast → Downloads**, click the Intensive Listening book to transcribe offline. Click the spinner to cancel, or click the finished book to listen. Right-click or hold the book to retranscribe or remove the private transcript. Removing a model keeps saved transcripts intact.

Auto can use Metal on Apple silicon, Vulkan on Windows or a discrete Linux GPU, or CPU. You can also pin CPU or a listed GPU. No CUDA installation is required. See [On-device podcast transcription](../../docs/playbooks/podcast-transcription-deployment-modes.md#on-device-podcast-transcription) for limits and privacy boundaries.

### Windows

Windows x64 ships the Web UI with Electron. It connects to NoQuitLingo Cloud or a self-hosted server. Neither Python service is built or shipped. Native linked dictionaries, downloads and client caches remain available. Local-Only profiles and their backup/restore tools still require a local backend and are not available in this package. The native transcription engine requires the Microsoft Visual C++ x64 runtime 14.40 or later.

For a Cloud-enabled unsigned build, install Visual Studio 2022 C++ x64 tools with CMake and Ninja, and the pinned Rust toolchain. The first build fetches pinned native sources and the Windows ONNX Runtime binding, not model weights. Run from the repository root:

```powershell
rustup toolchain install 1.98.1 --profile minimal --no-self-update
$env:VITE_NOQUITLINGO_CLOUD_API_ORIGIN = 'https://api.noquitlingo.net'
pnpm --filter @noquitlingo/desktop dist:win nsis --x64 --publish never
pnpm --filter @noquitlingo/desktop exec node scripts/windows-connected.e2e.mjs
```

Generated installer artifacts are output to `apps/desktop/release`. The official updater requires a separate build-time opt-in.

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
export NOQUITLINGO_DESKTOP_LINUX_MAINTAINER='NoQuitLingo Team <maintainer@example.com>'
export NOQUITLINGO_ELECTRON_DOWNLOAD_CACHE=/absolute/path/to/electron-cache  # optional
pnpm --filter @noquitlingo/desktop dist:linux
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
sudo apt install ./noquitlingo-desktop-*-linux-amd64.deb
```

`apt install ./...` resolves dependencies. `sudo dpkg -i ...` also executes the
package's `postinst`, but can leave dependencies unresolved and is therefore not
the recommended user instruction.

The package delegates Linux sandbox installation to the pinned
`electron-builder 26.15.6` templates. The archive ships
`/opt/NoQuitLingo/chrome-sandbox` root-owned at `0755`; during installation the
official `postinst` probes user namespaces, keeps `0755` when they work, and may
set root-owned `4755` as Chromium's official SUID sandbox fallback when they do
not. On AppArmor ABI 4 hosts (including Ubuntu 24.04+), the same official
template installs `/etc/apparmor.d/noquitlingo`, granting `userns` to the exact
`/opt/NoQuitLingo/noquitlingo` path. Removing the package uses builder's
official `postrm` to unload and remove that profile.

Manual artifact verification is available independently of the build wrapper:

```bash
pnpm --filter @noquitlingo/desktop verify:linux-package
pnpm --filter @noquitlingo/desktop test:linux-sandbox-runtime
```

The second command runs a `--no-sandbox` negative control. Its positive control
may be skipped on a known-blocked developer host; release CI uses the separate
`test:linux-sandbox-runtime:required` gate and never permits that skip.

## Signing and Release CI

- Workflow: `.github/workflows/desktop-release.yml`
- Push a new `desktop-vX.Y.Z` (Stable) or `desktop-vX.Y.Z-beta.N` (Preview) tag on a merged commit matching the package version and bundled release notes. This builds Windows x64, macOS Apple Silicon and Linux amd64. Approve macOS signing and notarization in the protected environment.
- After all three builds pass, the workflow creates **one draft** with the unsigned `.exe`, notarized `.dmg`, `.deb`, their checksums and the Windows blockmap and `latest.yml`. Do not pre-create the release. Review it and publish manually. See [macOS direct downloads](../../docs/playbooks/desktop-runtime-release.md#macos-direct-downloads) for signing and verification.
- The draft also includes a macOS updater ZIP and one `update-manifest.json` covering Windows NSIS and its companions, the Mac ZIP and the Linux DEB. The DMG is for first installs. Publishing a draft does not activate an update. A manual Desktop Release run builds only the selected Windows or Linux rehearsal without creating a draft.
- Required Linux repository variable:
  - `LUMORALINGO_DESKTOP_LINUX_MAINTAINER`: `Name <email@example.com>`
- Linux staging artifacts: verified `.deb`, `*.deb.sha256`, `latest-linux.yml` and target metadata for the combined manifest.
- Linux builds run on the fixed `ubuntu-22.04` baseline to avoid accidentally
  raising the sidecars' glibc requirement through a floating runner image.

Run `.github/workflows/desktop-build.yml` manually for Windows checks and packaging, a verified Linux `.deb`, and an ad-hoc Apple Silicon DMG. Leave Windows-only beta publication off for the full rehearsal. The ad-hoc DMG is not notarized and is not for public distribution.

On official Windows x64, Apple Silicon and Linux amd64 builds, use **Settings → About** to check for updates, change channels or turn off startup checks. The Update Center selects a compatible version independently of the learning server. **Update now** downloads and verifies the selected release, installs it and restarts the app. The operating system may ask for permission. Linux requires the installed Debian package and a working PolicyKit agent. The release proof does not replace platform signing. See [Desktop Update Center](../../docs/playbooks/desktop-runtime-release.md#desktop-update-center).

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

## Bundled Backend on macOS and Linux

These packages include the backend and dictionary service from `apps/desktop/resources/backend`. Sidecar mode expects `noquitlingo-backend`; the fallback launcher `start-backend.sh` can dispatch `NOQUITLINGO_DESKTOP_BACKEND_CMD`.
