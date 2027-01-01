---
name: Desktop Runtime And Release
description: Use when developing, packaging, testing, or diagnosing the Electron desktop runtime, preload IPC bridge, tray behavior, and release CI/signing pipeline.
---

# Desktop Runtime & Release

> **When to use:** Developing or diagnosing the Electron runtime, preload IPC,
> tray behavior, packaging, release, or CI verification.

## Local Commands

```powershell
pnpm dev:desktop
pnpm test:desktop:smoke
pnpm test:desktop:e2e
pnpm --filter @noquitlingo/desktop test:audio-network # isolated proxy, media and download IPC
$env:VITE_NOQUITLINGO_CLOUD_API_ORIGIN = 'https://api.noquitlingo.net'
pnpm --filter @noquitlingo/desktop dist:win nsis --x64 --publish never
pnpm --filter @noquitlingo/desktop exec node scripts/windows-connected.e2e.mjs
```

In `pnpm dev:desktop`, **NoQuitLingo Cloud** defaults to the production API
(`https://api.noquitlingo.net`) only when neither `VITE_NOQUITLINGO_CLOUD_API_ORIGIN`
nor its legacy alias `VITE_OFFICIAL_CLOUD_API_ORIGIN` is set. To override it, set
`VITE_NOQUITLINGO_CLOUD_API_ORIGIN` in `apps/web/.env.development.local` before
starting Vite. Use an origin without `/api`. Packaged builds still require an
explicit Cloud origin; saved accounts keep their original servers.

Linux-specific commands:

```bash
pnpm --filter @noquitlingo/desktop desktop:runtime:ensure
pnpm --filter @noquitlingo/desktop sandbox:doctor
pnpm --filter @noquitlingo/desktop sandbox:setup:apparmor
pnpm --filter @noquitlingo/desktop dist:linux
pnpm --filter @noquitlingo/desktop verify:linux-package
pnpm --filter @noquitlingo/desktop test:linux-sandbox-runtime
```

Linux sandbox diagnosis, official electron-builder `.deb` behavior, artifact
verification, and Ubuntu qualification are canonical in
`docs/playbooks/desktop-linux-sandbox-release.md`. Keep this playbook focused on
cross-platform desktop runtime contracts.

## Runtime Modes & Sidecar Build

### Connected-only Windows package

- Windows packages copy `apps/web/dist` to `resources/web` without the PWA service worker. Neither Python service is packaged. Both service modes stay `off` regardless of launch overrides. Development is unchanged.
- Keep all Electron language packs and original Web assets. Vite bundles the workspace code, including translations. The Windows `files` filter keeps third-party notices and the external `electron-updater` dependency tree without source maps or a second copy of the speech data. When dependencies change, check the [packaged client](desktop-e2e-automation.md#packaged-windows-acceptance) and update the filter for any changed runtime imports.
- The pinned `app-builder-lib` patch uses solid 7z compression with a 64 MiB dictionary and the installer's supported BCJ filter for standard NSIS. The updater downloads full installers. Keep `differentialPackage` enabled: disabling it also removes the external blockmap and feed size required by `scripts/build_update_manifest.py`. After upgrading the builder, use a fresh frozen install, verify the feed and compare the extracted payload with `win-unpacked`.
- Electron serves the bundled UI at `http://127.0.0.1:42853` to keep browser storage stable. Bind before loading the trusted window. A port conflict opens the file-based diagnostics screen; retry only after releasing the port. Do not fall back to a remote renderer or another process's listener.
- Cloud and self-hosted connections use the native API transport. Downloads follow its active account, not the pending sign-in origin. The local renderer never proxies `/api`. Linked MDX/MDD dictionaries, native downloads and client caches do not require Python.
- Local-Only and its recovery tools are unavailable. Cloud podcast transcription requires a server publisher URL offer. The separate [on-device provider](podcast-transcription-deployment-modes.md#on-device-podcast-transcription) uses downloaded audio, not a server job, upload or configurable ASR endpoint.
- `build:podcast-transcriber` stages the pinned Windows x64 CPU/Vulkan libraries, Koffi, utility entry point and notices in `resources/podcast-transcriber/win32-x64`, outside ASAR. Keep the Windows optional packages installed at build time. Do not add model weights to the installer.
- [Native adapter build](../../apps/desktop/scripts/build-podcast-engines.mjs): install MSVC x64 with CMake/Ninja and Rust 1.98.1. Pinned CTranslate2 CPU sources (including ruy) and Microsoft ONNX Runtime Node archives are cached by SHA-256 under `.tmp/podcast-native`. Only verified archives are reused. Build Whisper statically without MKL, CUDA or a Python wheel, and compile the Rust aligner as a separate DLL. Stage only ONNX Runtime's CPU binding and JavaScript; keep telemetry disabled before loading it. Run the [packaged gate](desktop-e2e-automation.md#packaged-windows-acceptance) after changes.

### Development and sidecar packages

For [on-device podcast transcription](../../apps/desktop/README.md#on-device-podcast-transcription-in-desktop-dev),
run `pnpm --filter @noquitlingo/desktop build:podcast-transcriber` on the
target host before starting Electron. Keep optional dependencies installed.
The same staging script runs for packaging. It builds the locked Rust decoder
with toolchain 1.98.1, and copies the native binding, provider and licenses to
`resources/podcast-transcriber/<platform>-<arch>` outside ASAR. Windows x64
also builds its three extra adapters. macOS and glibc Linux (arm64/x64) keep
their Python sidecars, but the private Cohere path uses neither Python nor a
system FFmpeg. Do not pass renderer-selected paths, PATH, provider overrides
or credentials to the utility.

Run the [native gate](desktop-e2e-automation.md#native-podcast-transcription)
after changing the decoder, worker or bridge. The packaging hook compares
the target's installed files with staging. Never include model weights.

Full Local-Only backup/restore boundaries are maintained in
[Local Recovery](local-recovery.md); portable logical export and client-cache
clearing are separate operations.

- Desktop backend modes: `NOQUITLINGO_DESKTOP_BACKEND_MODE=external|managed|sidecar|off` (packaged default: `sidecar`).
- Desktop dictionary modes: `NOQUITLINGO_DESKTOP_DICTIONARY_MODE=external|managed|sidecar|off` (packaged default: `sidecar`, dev default: `off`).
- Bundled sidecars receive separate, fresh `NOQUITLINGO_DESKTOP_SIDECAR_ID` labels from Electron. A successful readiness response must return that child's `X-NoQuitLingo-Sidecar` value before Desktop opens the renderer. This prevents accidentally using another installation's listener without changing the packaged origin. The label is not an authentication credential. Do not set it in `.env`. External services and custom launch commands retain their own readiness contracts.
- Spawn packaged POSIX executables directly, not as shell commands. Keep the script fallback as a separate argument to `/bin/sh`. The native menu and diagnostics retry both start missing owners before navigating.
- The backend sidecar sets `NOQUITLINGO_EMBEDDED_BACKEND=true` before app imports.
  Backend Sentry is hard-off in embedded/frozen and Local-Only runtimes even if
  hosted reporting credentials were inherited. Ordinary managed development
  servers may opt in explicitly; see [Log Bridge](log-bridge.md#optional-backend-only-sentry-errors).
- Normal quit must explicitly prevent Electron's default quit until owned
  backend/dictionary process trees and database handles have closed. Electron
  does not await an async `before-quit` listener. An unconfirmed stop keeps the
  app alive with retry/cancel feedback; fire-and-forget termination can leave a
  frozen Python child holding the old database or executable after app exit.
  Drain any active Local-Only recovery operation first, including short-lived
  workers and their temporary cleanup; reject new recovery admission during
  quit. See [Local Recovery](local-recovery.md) for the bounded idle fence.
  On Windows, the bundled backend executable gets a private stdin pipe. Closing
  it requests Uvicorn lifespan shutdown before the owned process-tree fallback;
  the graceful attempt and fallback share the 15-second stop budget. Both normal
  quit and recovery installation use this path. There is no HTTP shutdown API.
  Legacy launchers and short-lived recovery workers keep their existing stop paths.
  Shutdown diagnostics record only the failing phase and error class. Recovery
  automation must honor the error dialog's cancel/default response rather than
  blindly choosing its first action, which can create an automatic retry loop.
- Each sidecar/recovery worker owns a freshly allocated temporary directory via
  `spawnOwnedSidecar`; its `TEMP`, `TMP` and `TMPDIR` point only there. Windows
  process-tree termination bypasses PyInstaller's normal `_MEI` cleanup, so
  confirmed shutdown must await disposal of that exact directory. Never sweep
  the OS temp directory or include runtime extraction files in business backups.
  The real packaged recovery gate checks for no remaining extraction directories
  after every normal close; process-level tests cover independent owners,
  natural exit, forced exit and spawn failure while retaining unrelated data.
  Compare canonical temporary roots in these tests: macOS may report `/var/...`
  from `tmpdir()` while the process owner resolves the same root to `/private/var/...`.
  This follows PyInstaller's documented [forced-exit cleanup limitation](https://www.pyinstaller.org/en/stable/operating-mode.html#how-the-one-file-program-works)
  and [runtime temporary-directory environment controls](https://www.pyinstaller.org/en/stable/usage.html#defining-the-extraction-location).
- Packaged recovery E2E allows 30 seconds for normal app close: the production
  child shutdown fence already allows 15 seconds, followed by cache-handle and
  automation-connection cleanup. A forced test cleanup remains a failed normal
  exit; preserve its original error and bounded process/pipe diagnostics instead
  of replacing it with a secondary cleanup or dead-page inspection error.
- macOS and Linux packaging builds the sidecars automatically. The explicit `pnpm --filter @noquitlingo/desktop build:sidecar:backend` command remains available for development, including on Windows.
- The pinned `app-builder-lib` patch selects its existing declared-dependency
  traversal collector for our pnpm 11 hoisted workspace. CLI listing can both
  exhaust Windows file handles while scanning unused packages and report virtual
  paths that resolve to incorrect installed versions. Do not truncate dependency
  depth, omit runtime packages or add another collector implementation. The
  packaged Windows check compares the updater dependency names and versions
  in `app.asar` against the installed graph. For direct collector tests, use
  `node --test` with default process isolation: `temp-file` can register an
  `async-exit-hook` that overwrites a direct Node test's failure exit with zero.
- Sidecar build compiles both `scripts/desktop_sidecar_backend.py` and `scripts/desktop_sidecar_dictionary.py` with PyInstaller; the executables are `apps/desktop/resources/backend/noquitlingo-backend(.exe)` and `noquitlingo-dictionary-service(.exe)` beside it.
  Build through `uv run --isolated --no-default-groups --locked`: only declared
  runtime dependencies plus the build tool are available. Reusing the developer's
  `.venv` can silently bundle optional local Torch/CUDA/OCR engines, adding
  gigabytes and long extraction delays. Do not uninstall those development
  packages or increase startup timeouts to conceal this build contamination.
- Both frozen entry points must call `multiprocessing.freeze_support()` before
  importing Uvicorn or either service application. PyInstaller needs this on
  every platform to dispatch spawned workers and POSIX resource trackers instead
  of restarting the HTTP server. Preserve fresh-process parsing limits; do not
  switch to threads or `fork` to hide a frozen startup failure. Real packaged
  acceptance must index a synthetic EPUB and read its units, not stop at
  `/readyz` or a title-only Home card. See
  [PyInstaller multiprocessing guidance](https://pyinstaller.org/en/stable/common-issues-and-pitfalls.html#multi-processing).
- Windows sidecars bundle the official SQLite 3.53.4 DLL, verified against the
  pinned upstream SHA3-256 in `scripts/prepare_desktop_sqlite_runtime.py`, in a
  private `sqlite-runtime` directory. A frozen runtime hook loads it before the
  Python driver; it never replaces the developer's Python installation. Other
  platforms must supply a Python runtime with a fixed SQLite library. Every built
  backend runs `--sqlite-runtime-probe` before the build is accepted: actual
  version, compile options, verified durability/foreign keys, concurrent writes
  and checkpoint plus integrity results. An unsupported runtime fails release,
  even if the build machine's Python version looked correct. See
  [Database Management](database-management.md#desktop-local-only-sqlite).
- Standard packaged desktop sidecar does not bundle PaddleOCR-VL. Local Content OCR should default to disabled in packaged sidecar unless an OCR-capable runtime is explicitly shipped or configured; use Official API or an external/managed backend for OCR.
- Backend-generated speech in the standard packaged Desktop sidecar uses the same zero-key Edge default as the backend. Lookup pronunciation defaults to local Nano WASM in the shared Web worker (Eleanor, with ten synced voice choices) and can explicitly use a synced server/provider selection; see [Voice Integrations](voice-integrations.md). The sidecar does not bundle GPU model frameworks or weights; selecting a better backend provider remains an explicit backend/Worker configuration.

## CI / Release / Verification

- Build workflow: `.github/workflows/desktop-build.yml` (Windows package plus
  manually dispatched macOS and Linux jobs). Linux uses the fixed
  `ubuntu-22.04` build baseline; do not replace it with `ubuntu-latest` while
  sidecars remain native, glibc-sensitive PyInstaller executables.
- `.github/workflows/desktop-release.yml` validates a new `desktop-vX.Y.Z` or
  `desktop-vX.Y.Z-beta.N` tag against the default branch, source version and
  release notes before starting Windows x64, Linux amd64 and the protected
  Apple Silicon build. Approve macOS signing in `macos-release`. After all
  three builds pass, a separate job verifies and attests the EXE, stapled DMG
  and DEB. The provenance record is public. Only the draft job can write a
  release; it rechecks the installers against the attested checksums. Review
  the **draft** and publish manually. A tag does not publish a release or
  activate an update. Manual Windows or Linux runs rehearse only the selected
  target and create neither attestations nor drafts.
- Linux CI requires repository variable
  `LUMORALINGO_DESKTOP_LINUX_MAINTAINER=Name <email@example.com>` and fails
  clearly when it is absent. Never commit a private developer email as a
  fallback.
- Detailed Linux gates and qualification evidence:
  `docs/playbooks/desktop-linux-sandbox-release.md`.
- Verification commands:
  - `pnpm test:desktop:smoke`
  - `pnpm test:desktop:e2e`
  - `pnpm --filter @noquitlingo/desktop verify:linux-package`
  - `pnpm --filter @noquitlingo/desktop test:linux-sandbox-runtime:required` (release CI only)

### macOS direct downloads

- **Rehearsal:** run **Desktop Build** manually with Windows beta publication
  off. This uses ad-hoc signing, no Apple secrets, and no release upload. The
  Mac job verifies the mounted image, copied app, ARM64 executables, SQLite
  runtime and both services. It also runs the [packaged client and recovery checks](desktop-e2e-automation.md#packaged-client-acceptance)
  against the copied app. It does not establish Gatekeeper acceptance.
- **One-time setup:** restrict creation, update and deletion of `desktop-v*`
  tags to release admins. Configure the `macos-release` environment with a
  required reviewer, no admin bypass and only the `desktop-v*` **tag** pattern,
  not branches. A sole reviewer who creates tags must be able to self-review.
  Store the following as environment secrets only:
  - `APPLE_CERTIFICATE_BASE64`: Base64 PKCS#12 containing one Developer ID
    Application identity and private key. `APPLE_CERTIFICATE_PASSWORD` unlocks
    that export. Do not use an Installer or Apple Development certificate.
  - `APPLE_API_KEY_BASE64`: Base64 App Store Connect team API key (`.p8`) for
    notarization, plus `APPLE_API_KEY_ID` and `APPLE_API_ISSUER`. A Sign in
    with Apple key is not a notarization credential.
- **Media access:** keep the main app's Hardened Runtime audio-input and camera entitlements and both usage descriptions. The release check inspects the signature in the mounted app copy. Test user-approved dictation and camera sharing on a Mac separately; signature checks do not exercise privacy consent.
- **Signing:** review the exact commit and workflow before approving the
  environment. Approval permits signing and submission to Apple, not public
  release. Import the identity before freezing the two PyInstaller `--onefile`
  services: signing the outer app later cannot sign their embedded libraries.
  The [release config](../../apps/desktop/electron-builder.mac-release.yml)
  preserves both services and the signed dictionary host. Only the signed
  outer DMG goes to `notarytool`. Require `Accepted`, staple, check Developer
  ID signatures and Gatekeeper and run the packaged probes before hashing.
- **Publication:** keep the stapled DMG for first installs. The in-app updater
  uses a ZIP made with `ditto` from the verified, stapled app copied out of that
  DMG, before launch. The draft includes both Mac assets, the Windows installer,
  its blockmap and `latest.yml`, the Linux `.deb` and `update-manifest.json`.
  The `noquitlingo.desktop.v1` bundle binds all three update targets to one
  commit, version and approval. Each target gets its own signed release proof.
  The write job refuses to replace a draft or published release. Do not
  pre-create the release, include pre-stapling blockmaps or put the DMG in the
  in-app update manifest. Download and verify the DMG from the draft with
  `shasum -a 256 -c <filename>.dmg.sha256` and check first launch from a fresh
  Mac download before separately approving publication. A signed app exposes
  the certificate's publisher identity. On failure, leave the draft unpublished;
  correct the source under a new version rather than moving a release tag.

### Desktop Update Center

Official Windows x64, macOS arm64 and Linux amd64 builds opt in at build time with `NOQUITLINGO_OFFICIAL_UPDATES=true`. **Help → Check for Updates** and **Settings → About** use the same controller and corner notices. An empty channel is not proof of currency. A retry time must come from the server. Never query the GitHub release list from the app.

Deploy the multi-target Update Center Worker before activating a bundled desktop release. Use the matching publisher for sync, activation, withdrawal and renewal. Review the digest of the complete bundle. One tag is activated or withdrawn atomically; GitHub publication alone never enables updates. Legacy Windows-only releases remain Windows-only.

After explicit approval, revalidate the signed offer before transfer and before handing off. Stop both sidecars and close databases before installation. Windows uses NSIS; macOS uses the native signed-app updater with a private loopback feed of the verified ZIP; Linux requires the installed DEB, `pkexec` authorization and `dpkg`. Never substitute a shell command, arbitrary download URL or unattended privilege elevation. Before activation, qualify signed upgrades, declined authorization, interrupted transfers and recovery on each real platform.

Only the packaged main frame is trusted: the Electron-owned listener on Windows or the verified bundled sidecar on macOS and Linux. Operator-provided renderers and sidecar commands cannot opt into the updater. Signing alone does not enable it. Stable is the default;
Preview also sees compatible Stable upgrades. Changing channels never downgrades
an installation. Automatic checks use a six-hour cooldown; manual checks bypass it.

The Electron main process checks `https://updates.noquitlingo.com/api/updates/check`
independently of the learning server. The latter supplies compatibility information
only. Never pass its URL, credentials or account data to the catalog. The direct
Android APK uses the same check with the `mobile-v*` release family and its own
`update-manifest.json`. Enable GitHub release immutability **before publishing**
either draft. After review, publish the exact client draft with
`gh release edit "$TAG" --draft=false --latest=false`. The draft's own flag
does not control a later UI publication. Keep Latest for older self-host
Runtimes and [check server discovery](self-host-release.md#promote-the-server-after-publication).
A published release is not an update offer: activation is separate.

Clients verify the signed release proof against the installer and companion files.
They recheck the offer before downloading and again before handing it to the OS.
A transient download failure may retry the same verified release on GitHub,
never a different latest release.
A digest or policy failure stops installation. **Update now** approves the download,
verified shutdown and restart; Windows may still show a security prompt. Content
digests do not establish an Authenticode publisher identity.

### Unsigned Windows beta

Run **Actions → Desktop Build → Run workflow** from `main` with **Publish an unsigned Windows-only prerelease on GitHub Releases** enabled. The input is off by default; leave it off for normal build artifacts without publishing. Use this option only when ready to publish a beta.

The Windows build runs its normal checks, confirms the installer is unsigned, and writes its SHA-256 checksum. The publish job uploads only the `*-unsigned-beta.exe` and its checksum as a prerelease on `desktop-beta-v<version>-<run-number>`, pinned to the built commit. It does not mark the release as latest. The beta does not require Windows signing secrets or Linux maintainer metadata, and does not publish updater metadata. This internal beta path is separate from the Update Center Preview channel.

## Diagnostics, Logs, and Recovery

- Upstream runtime acquisition follows Electron's
  [42.0 breaking change](https://www.electronjs.org/docs/latest/breaking-changes#behavior-changed-electron-no-longer-downloads-itself-via-postinstall-script)
  and
  [advanced installation contract](https://www.electronjs.org/docs/latest/tutorial/installation#binary-download-step):
  the dependency no longer downloads its binary from `postinstall`; first use
  or the public `install-electron` bin performs the on-demand download.
- Electron 42+ intentionally leaves the platform runtime for first use, so
  workspace `pnpm install` must not force a desktop binary download through a
  root or workspace lifecycle hook.
- Desktop development and preview run `desktop:dev:preflight` before Vite. It
  resolves Electron's documented `install-electron` bin from the installed
  package and repairs a missing, partial, or version-mismatched runtime. On
  Linux it then stops early with secure host setup guidance when no Chromium
  sandbox path exists. It must never invoke `sudo` or select `--no-sandbox`
  automatically.
- `apparmor-profile-unverified` means a matching exact-path development profile
  exists but the current user cannot read the kernel profile set. Normal launch
  is allowed and provides the runtime proof; use the printed privileged
  `apparmor_status` command if Electron still fails.
- On backend/web boot failure, Electron opens a local recovery page with safe guidance plus retry, open-log-folder, diagnostics-export, and close-window actions. Raw exceptions, paths, URLs, modes, and health endpoints stay out of the page query and product copy; technical detail remains in local logs and user-initiated exports.
- In macOS/Linux sidecar packages, Electron starts the dictionary sidecar before the backend sidecar and injects `DICTIONARY_QUERY_MODE=remote`, `DICTIONARY_SERVICE_MANAGED=false`, and `DICTIONARY_SERVICE_BASE_URL=http://127.0.0.1:8011` into the backend sidecar environment.
- Packaged desktop should inject or preserve an explicit `CONTENT_OCR_PROVIDER=disabled` for the standard sidecar to avoid routing users to a missing PaddleOCR runtime.
- Desktop dictionary readiness should probe `http://127.0.0.1:8011/readyz`; the base URL derived for backend injection must strip either `/readyz` or legacy `/healthz` suffixes.
- Main desktop log: `desktop-main.log` (app userData logs).
- Diagnostics export: `exportDiagnosticsBundle` writes ZIP with `runtime.json`, `desktop-main.log`, `desktop-settings.json`. Export is user-initiated and never implies or performs an automatic upload.
- Log rotation: `desktop-main.log` rotates to `desktop-main.log.1` around ~5MB.
- Runtime options:
  - updates: `NOQUITLINGO_DESKTOP_AUTO_UPDATE=false` disables the updater for isolated runs. A runtime flag cannot opt a community build in or select an alternate feed.
  - deep links: `noquitlingo://`
  - auto launch: `NOQUITLINGO_DESKTOP_AUTO_LAUNCH=true|false`. Leave unset to preserve the OS preference. Packaged Linux uses the user's XDG `autostart/noquitlingo-autostart.desktop` under Electron's appData directory; an appData override isolates this file during checks.
  - tray mode: `NOQUITLINGO_DESKTOP_TRAY=false` disables close-to-tray

## Preload IPC Contract

- `clientCache` exposes only bounded read/commit/invalidate/usage/subscription
  operations. Electron owns `userData/cache/client-read.sqlite`; renderers cannot
  choose a database path, execute SQL, or change budgets. The store opens lazily
  in both remote and Local-Only modes without starting Python. It uses one physical
  SQLite connection with serialized short transactions; the Local-Only business
  and profile databases remain separate. See [Client Read Cache](client-read-cache.md).

- Renderer and main-process clocks can differ slightly even on one machine.
  JSON/media IPC accepts at most 5 seconds of positive timestamp skew, then
  clamps validation time to the captured main-process time and shifts expiry by
  the same amount before publication or media revalidation. This preserves the
  original retention lifetime and never freshens older entries. Do not relax the
  SQLite index's future-timestamp guard.

- Contract source: `apps/desktop/src/shared/ipc.ts`, exposed as `window.noQuitLingoDesktop`.
- Runtime/diagnostics APIs: `retryLoad`, `openLogDir`, `openExternal`, `getRuntimeInfo`, `exportDiagnosticsBundle`.
- Dialog/file APIs: `pickFileFromDialog`, `saveFileToDialog`, `saveFileToPath`, `readTextFile`, `writeTextFile`, `deletePath`, `pathExists`, `statPath`, `listDirectory`, `listDirectoryPage`.
- `listDirectoryPage(directoryPath, after?)` returns `DesktopDirectoryPage` from
  `apps/desktop/src/shared/ipc.ts`: `{ status, entries, nextCursor }`. Entries
  carry `name`, `path`, `isDirectory`, `size`, and `mtimeMs`. The handler in
  `apps/desktop/src/main/fileSystemIpc.ts` stats at most 2000 names per page in
  UTF-16 name order, strictly after the cursor. `partial` carries a string
  `nextCursor`; continue with that exact cursor until `complete` returns `null`.
  Earlier-page deletions do not shift keyset continuation. This is not a snapshot
  or a bounded native directory scan: each call still reads the full directory.
- `unavailable` returns empty entries and a `null` cursor for invalid/unapproved
  paths or access/stat failures; it is never evidence that retained files were
  deleted. A missing directory (`ENOENT`) returns `complete` with empty entries;
  disappearing entries are skipped. Cleanup must not infer absence from partial
  pages, `unavailable`, legacy `listDirectory`'s capped array, or `pathExists=false`.
  `statPath=null` likewise means unavailable; only `ENOENT`/`ENOTDIR` produces
  `exists=false`. Cursors must be nonempty names of at most 255 characters,
  excluding `.`, `..`, slash, backslash and NUL. These APIs do not grant renderer
  SQL, arbitrary database paths, or unrestricted filesystem access.
- Settings snapshot APIs: `getSettingsSnapshot`, `patchSettingsSnapshot`. Main process serializes every patch, merges provider domains, atomically replaces the file, and returns the committed snapshot. `saveSettingsSnapshot` remains a merge-only compatibility alias; it is not a full-replacement path.
- Window control APIs: `minimizeWindow`, `toggleMaximizeWindow`, `closeWindow`.
- Retained audiobook APIs: `storeAudiobookDownload`,
  `cancelAudiobookDownload`, `removeAudiobookDownload`,
  `hasAudiobookDownload`, `admitAudiobookDownloadOwner`, and
  `revokeAudiobookDownloadOwner`. The renderer sends chapter/source identity,
  a signed same-backend `download-source` capability, and progress callbacks.
  Main returns observed size, locally computed SHA-256, type, and an opaque
  storage handle; progress totals may be unknown. Audio bytes never cross IPC
  as base64 or a whole-buffer result.

## System Audio Networking and Host-Local Backend Trust

Podcast publisher playback, direct Podcast file downloads, and retained audiobook
publisher downloads use Electron `net.request` through the nonpersistent
`noquitlingo-public-audio` session. The session uses system proxy/PAC configuration,
disables disk caching, and omits cookies and session authentication. Publisher
requests never carry renderer headers or application credentials.

Every URL and redirect must be HTTP(S), without URL credentials, unsafe literal
addresses, local hostnames or HTTPS downgrade. DIRECT routes screen hostname DNS
answers through the same Electron session, admitting public addresses and the
fake-IP pools `198.18.0.0/15` (IPv4) and `2001:2::/64` (Clash Verge's IPv6 TUN
default). No launch setting is needed for these defaults. Explicit proxy routes
delegate DNS to the configured system proxy, including proxy-only hostnames.
A TUN may report DIRECT; it must actually route the fake IPs.

If a trusted local TUN uses a different fake IPv6 pool,
`NOQUITLINGO_DESKTOP_TRUSTED_FAKE_IPV6_CIDR` in the Desktop launch environment
replaces the default with one network-aligned `/64` inside `2001:2::/48`. A
present but invalid value disables the fake IPv6 exception. Every screened DNS
lookup still fails if any answer is outside the allowed public and fake pools.
The exceptions never admit fake IPs used directly in URLs, change the system
route, or change the backend relay's DNS policy.

This is DNS screening, not approved-IP connection pinning: Chromium can resolve
again, and proxies hide their final destination. The system resolver, proxy and
TUN are trusted network infrastructure. TLS verification, credential isolation,
per-hop URL checks and signed audiobook source approval remain required. Playback
also retains its separate final-URL/ETag/length asset checks across ranges.

For both connected and sidecar packages, an active remote account binding takes precedence over the settings snapshot for Podcast and Audiobook downloads. Never route downloads to a pending sign-in. Same-origin and Local-Only sessions retain the local fallback.

Authenticated Podcast proxy downloads are a separate path. Main admits only the
current backend's exact episode download endpoint and allowlisted authorization
headers; Electron rejects redirects so credentials cannot follow a publisher URL.
Local transcription consumes the downloaded file (or its repaired sibling), and
an HTTP transcription worker receives a file upload. It does not fetch that
publisher URL again.

The existing machine-local `network.trustedDnsCidrs` field remains available for
Desktop-owned managed/sidecar Python processes as `PODCAST_TRUSTED_DNS_CIDRS`.
Canonical IPv4 subnets within `198.18.0.0/15` are accepted; malformed/broader ranges
are rejected. An explicit empty list withdraws additional Python trust; an absent
setting preserves the backend operator environment. Invalid on-disk settings fail
closed without resetting other runtime/provider settings. Network changes restart
only owned backends; external/remote backends are never configured by Desktop.
Account switches and ordinary renderer patches preserve this field. This field
does not select Chromium's audio route or disable automatic Desktop fake-IP
support. Python/server, RSS XML/artwork and provider-endpoint policies remain
independently administered; see
[Environment Configuration](environment-configuration.md).

## Main Process Structure

- `apps/desktop/src/main/index.ts` delegates IPC registration to:
  - `ipcWindowSystemHandlers.ts`
  - `ipcTaskRuntimeHandlers.ts`
  - `ipcFileHandlers.ts`
  - `audiobookDownloadIpc.ts` for capability approval, retained audiobook
    storage, and the range-capable local protocol
  - `audiobookPublisherTransport.ts` for isolated Chromium publisher requests,
    system proxy routing, DNS screening and redirect validation
  - `podcastDownloadTransport.ts` for publisher/backend download authorization
  - `outboundNetworkPolicy.ts` for shared host-local public-address/fake-IP DNS
    admission and strict configuration validation
- Backend lifecycle orchestration lives in `backendLifecycle.ts`.

## Security Guardrails

- Permission requests (`media`, `notifications`) are app-origin only.
- Optional external-link allowlist via `NOQUITLINGO_DESKTOP_EXTERNAL_ORIGINS`.
- Privileged IPC validates sender origin + main frame.
- Path-based file-system IPC only accepts absolute paths under approved roots
  (`downloads/documents/desktop/temp/userData` and scoped `appData/noquitlingo`,
  not all of `home` or `appData`). Directory-page requests and each scanned child
  use that approval boundary; sender origin/main-frame validation remains required
  on every continuation. User-selected dialog operations are separate capabilities.
- Audiobook retention is narrower than generic file IPC. Main accepts only
  signed chapter-scoped `download-source` capabilities on the active backend,
  validates sender/frame, owner admission, and the returned source identity,
  then downloads through isolated Chromium networking with per-hop URL checks
  and system-route DNS screening. No renderer headers, app cookies, or bearer tokens reach publishers.
  Only a capability-approved relay may be attempted, once, after an eligible
  network/access failure. Storage, cancellation, invalid files, and unsafe URLs
  do not relay. Main uses opaque owner/chapter tokens, rejects path/symlink
  escape, and never accepts renderer-selected destinations.
- `app.enableSandbox()` runs before `app.whenReady()`, and each desktop window
  retains `contextIsolation: true`, `nodeIntegration: false`, and `sandbox: true`.
- Linux stable output, dev sandbox diagnosis, official builder template policy,
  and runtime evidence follow
  `docs/playbooks/desktop-linux-sandbox-release.md`. Packaged launch surfaces
  must never contain `--no-sandbox`.

## Web/Desktop Integration

- Desktop local development must support configured `http://` IP backends. A
  Web-entry CSP must not force `upgrade-insecure-requests` for those backends.
- Desktop uses one unified download base directory (`desktopContentDownloadDir`).
- Podcast offline audio is saved under `<desktopContentDownloadDir>/podcasts`.
- Explicit audiobook audio is stored by Electron under its managed user-data
  root with an owner-hashed serialized index. Main streams to an owned partial,
  enforces positive bounded completed size and response length when supplied,
  computes SHA-256 locally, and atomically publishes before returning
  `noquitlingo-audiobook://download/...`. Publisher-declared length is not an
  exact-byte prerequisite. Source revision is metadata evidence, not that hash.
  Startup removes only managed partials and unindexed orphan payloads. Failed
  index publication removes the new payload without replacing retained history.
- The dedicated protocol admits only the current owner and supports `HEAD`, one
  byte range (`206` + `Content-Range`), and unsatisfied `416`. Revocation
  withdraws protocol access without deleting files. Explicit removal validates
  owner/book/chapter/revision and the managed path before deletion.
- Desktop uses a hybrid retained record: Electron owns large audio bytes;
  renderer IndexedDB owns allowlisted metadata and optional source-matching
  transcript snapshots, with a separate cover-only Cache Storage cache. Covers
  use revocable blob URLs, not a retained-audio service worker. These records
  survive ordinary read-cache clearing. Cover/transcript failure does not fail
  an otherwise valid audio download. Failed manifest publication best-effort
  removes only the new native payload while its originating runtime is current;
  a retired renderer must not delete a successor's same-identity file.
- When local transcription detects decoder errors or a stale declared duration, the loopback backend stages and validates a repaired MP3 beside the download. Without a system FFmpeg, a full PyAV preflight lets healthy media continue but returns `ffmpeg_required_for_playback_repair` for affected media before ASR starts. Web switches the scoped Desktop audio record only after ASR succeeds, retains the original path for rollback, and removes both paths when the offline episode is deleted.
- Desktop runtime stores the web settings snapshot in app userData. Renderer writers must send only changed fields through `patchSettingsSnapshot`; the main process is the sole read-modify-write authority so runtime, provider, dictionary-artifact, and unknown settings survive concurrent writers.
- All packaged desktops load their bundled UI directly. Before first navigation, retire legacy service workers on the packaged sidecar origin only; do not delete Cache Storage, IndexedDB, or user downloads. Browser PWA registration is unchanged.
- Tray task center persists to `desktop-tasks.json` via preload task APIs (`upsertTask`, `removeTask`, `listTasks`, `clearTasks`).
- Quick action path: `/podcast/downloads`. Audiobook download management stays
  in the Book Details Chapters panel; do not add a separate audiobook Downloads
  page.

## Packaging Assets

- NSIS creates desktop/start-menu shortcuts and can auto-run app after install.
- Window/tray icons come from `apps/desktop/assets/icons` and are packaged to runtime `resources/icons`.
- Tray artwork stays in `tray-icon.svg` and `tray-icon-win.svg`. After editing either source, run `pnpm --filter @noquitlingo/desktop icons:generate` with the pinned Electron runtime and commit the generated assets.
- Windows prefers the file-backed `tray-icon-win.ico`, with directly rendered frames at 16–64px (4px steps) plus 256px. Generation also refreshes the 64px `tray-icon-win.png` fallback. Electron selects the system small-icon size from the ICO; do not resize or PNG-round-trip that `NativeImage`, which discards its ICO path.
- Keep the Windows tray tile flat: no tinted outline or inset border, which reads as a blurry rim at notification-area sizes. Regression tests must check that straight perimeter pixels equal the tile fill, not only that generated assets match the SVG. Normal antialiasing at rounded corners and logo curves should remain.
- macOS prefers `tray-iconTemplate.png` (18px) with `tray-iconTemplate@2x.png` (36px). Preserve both representations and the template flag; normalizing to a single 18px PNG makes Retina menu bars blurry. The existing PNG normalization is an emergency fallback only for these platforms; Linux retains its existing path.
- Linux packaging and release qualification are defined in
  `docs/playbooks/desktop-linux-sandbox-release.md`.

## Frozen Backend Cold Startup

The frozen backend gets 90 readiness attempts, with a two-second per-request
timeout and one-second retry pause. Managed development keeps 30 attempts;
external/off modes do not start a local owner. Stop probing when the owned
process exits. Do not shorten this to the old 30-attempt frozen budget: a fresh
macOS bundle was ready only at that deadline after extraction and imports, so
the launcher stopped a healthy backend. Verify changes with the actual packaged
Local-Only startup and normal/damaged-cache recovery gates, not only a Python
readiness probe or a larger test timeout.

## Windows UI Pitfalls

- Use the pinned collector selection above, not a global package-manager change.
  Workspace filtering did not prevent the pnpm 11 `EMFILE` failure; adding a `*`
  list filter avoided that scan but still selected four wrong dependency versions.
  Verify dependency identity as well as successful packaging and recovery.
- On Windows, Electron GUI/E2E commands launched by Codex must run outside the
  Codex outer sandbox while retaining Electron's own sandbox. A nested launch
  can crash GPU/renderer children with `0xC0000135` / `launch-failed 49` and
  surface a misleading `0x80000003` application-error dialog. Never work around
  this with `--no-sandbox` or `sandbox: false`; follow
  `docs/playbooks/local-environment-troubleshooting.md`.
- Tray SVG may render transparent in some environments; prefer the generated ICO/template PNG assets above. Retain the raster PNG round-trip only in the emergency fallback, never on the multi-resolution primary images.
- Frameless rounded corners are reliable with native shaping (`BrowserWindow.setShape`), not CSS-only clip/radius.
- Avoid `overflow: hidden` / `clip-path` on `html`/`body`/`#root` for shell effects; this can break embedded app route scroll.
- Custom titlebar needs explicit drag region + no-drag buttons, and controls should route via preload window-control IPC.
- The Windows Context Inspector must not forward mouse movement across its transparent work-area window: its renderer can overwrite the cursor of the underlying app. Main owns input using OS cursor hit tests against the renderer's visible surface rectangles, with no forwarding. Poll only while visible, deduplicate native input-mode changes, and retain input during a held drag. Do not use `setShape` to solve this: native clipping can make the sprite disappear. Keep painting and native bounds unchanged, validate surface IPC against the dedicated Inspector sender, refresh rectangles on layout/narration/drag/drop/display changes, and stop polling on hide/destroy. macOS uses forwarded hover events; X11 uses the same cursor hit tests as Windows because forwarding is unsupported. Native Wayland lacks global cursor coordinates: use a small compositor-managed window, not an input-blocking transparent work area. Compare Inspector shown/hidden when diagnosing cursor flicker; browser CSS and synthetic pointer movement alone cannot verify the native cursor.

### Frameless Titlebar Viewport Contract

When `frame: false` + custom titlebar are enabled, desktop layout must treat the titlebar as a viewport crop, not extra document spacing.

- Do NOT use `body padding-top` as titlebar compensation while app content still uses `100vh/100dvh`; this double-counts height and creates ghost scrolling.
- Pin the app root to the usable rectangle: `#root { position: fixed; top: var(--noquitlingo-titlebar-height); right: 0; bottom: 0; left: 0; }`.
- Keep document-level scrolling disabled (`html/body`) and let route content own scrolling inside the root viewport.
- Any `min-height: calc(100dvh-...)` formula in web routes must subtract `var(--noquitlingo-titlebar-height, 0px)` to stay desktop-safe.
- Fullscreen route wrappers should use a titlebar-aware viewport utility (for example `height: calc(100dvh - var(--noquitlingo-titlebar-height, 0px))`) instead of raw `100dvh`/`h-safe-viewport`.
- Renderer polish ordering matters: apply injected CSS first, then run geometry/titlebar script; parallel execution can trigger delayed root reflow and visible page jump.

Quick debug checklist (desktop ghost scroll):

- Confirm which layer scrolls (`html`, `body`, `#root`, or route container) via `scrollHeight > clientHeight`.
- Verify titlebar offset is applied exactly once (either geometry crop or spacing, never both).
- Check route-specific `100vh/100dvh` formulas for missing `--noquitlingo-titlebar-height` subtraction.
- If layout shifts after initial paint (~1s), check desktop polish injection order (`insertCSS` before geometry `executeJavaScript`).
