---
name: Desktop Linux Sandbox And Deb Release
description: Use when diagnosing Electron startup on Linux, changing Linux sandbox policy, building or verifying the desktop .deb, or qualifying an Ubuntu release.
---

# Desktop Linux Sandbox & `.deb` Release

> **When to use:** Electron exits on Linux before application main code runs,
> `chrome-sandbox`/user-namespace/AppArmor errors appear, or a NoQuitLingo
> `.deb` must be changed, packaged, verified, or released.

## Stable Contracts

- Linux stable output is `.deb`; AppImage is not a stable release target.
- Electron and electron-builder are pinned exactly in
  `apps/desktop/package.json`; `electron-builder.yml` pins Electron again.
- `.deb` installation follows the pinned electron-builder Linux templates.
  Do not add project-owned `afterInstall` or `appArmorProfile` overrides without
  an explicit release-policy decision and final-artifact tests.
- Chromium SUID sandbox is a legitimate sandbox fallback. It is not equivalent
  to `--no-sandbox`.
- Packaged launch surfaces must never contain `--no-sandbox`.
- Build native PyInstaller sidecars on the oldest supported glibc baseline
  (`ubuntu-22.04` today), not a floating `ubuntu-latest` runner.
- A package is releasable only after inspecting and running the final `.deb`;
  source configuration and a successful electron-builder exit are insufficient.
- Inspector runtime tests must not use `isMovable() === false` as a Linux
  movement assertion: [Electron documents](https://www.electronjs.org/docs/latest/api/browser-window#winismovable-macos-windows)
  that this getter always returns true and its setter is a no-op on Linux.
  Keep the actual drag-gesture, stable native bounds, and zero native movement
  event assertions on every platform; do not skip the Inspector runtime suite.
- Chromium's [X11 full-display guard](https://github.com/chromium/chromium/blob/main/ui/ozone/platform/x11/x11_window.cc)
  (`AdjustSizeForDisplay`) can subtract one physical pixel from both dimensions
  of a monitor-sized request. Inspector E2E permits this exact initial rectangle
  only on Linux at scale 1 when the requested work area fills the display. It
  does not permit position drift or general geometry tolerance; later bounds
  must remain exactly stable, and panel limits use the actual native viewport.

## Responsibility Model

| Layer                     | Responsibility                                                                                 | What it does not do                                                         |
| ------------------------- | ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Electron/Chromium         | Implements renderer process isolation, namespaces, and seccomp                                 | Does not install host AppArmor policy or call `sudo`                        |
| electron-builder          | Creates `.deb` maintainer scripts, AppArmor profile, desktop entry, and Chromium SUID fallback | Does not configure a source checkout's dynamic `node_modules/electron` path |
| Linux kernel/distribution | Decides whether user namespaces, SUID, seccomp, and AppArmor are usable                        | Does not infer application-specific policy from Electron version            |
| NoQuitLingo tooling       | Diagnoses the host, provides explicit dev setup, verifies the final artifact, and gates CI     | Must not silently disable the sandbox                                       |

Upgrading Electron supplies newer Chromium code and security fixes, but cannot
grant a process permission to create a user namespace. Host policy is evaluated
before the application main bundle can repair anything.

## Sandbox Modes

| Mode                   | Outer isolation                                           | Syscall filtering               | Privileged helper                       | Supported policy                                  |
| ---------------------- | --------------------------------------------------------- | ------------------------------- | --------------------------------------- | ------------------------------------------------- |
| User namespace sandbox | user/PID namespaces                                       | seccomp-BPF                     | No                                      | Preferred when available                          |
| Chromium SUID sandbox  | helper creates PID/process isolation and drops privileges | seccomp-BPF                     | root-owned `chrome-sandbox` mode `4755` | Allowed electron-builder fallback                 |
| `--no-sandbox`         | Disabled or materially weakened                           | Not sufficient as a replacement | No                                      | Development diagnosis only; forbidden in packages |

The Ubuntu AppArmor profile used here is an exact-path `userns` grant with
`flags=(unconfined)`. It enables Chromium to construct its own sandbox; it is not
a complete replacement sandbox for the application.

## First Triage

1. Locate the failure boundary. If Electron reports SUID/userns/AppArmor before
   the main bundle logs normal startup, changing `BrowserWindow.webPreferences`
   cannot repair that launch.
2. Treat Vite changing `5173` to another port as a separate condition unless the
   renderer URL itself is wrong. It is not the cause of a Chromium sandbox fatal.
3. Normal desktop development runs a preflight before Vite. The preflight
   verifies the Electron runtime, resolves and runs the package's documented
   `install-electron` bin when Electron 42+ has not populated `dist`/`path.txt`,
   and stops early with the secure AppArmor setup command when the host has no
   sandbox path. It never invokes `sudo` or disables Chromium's sandbox.
4. Run the read-only doctor from the host shell when inspecting the host in
   detail:

   ```bash
   pnpm --filter @noquitlingo/desktop sandbox:doctor
   pnpm --filter @noquitlingo/desktop sandbox:doctor --json
   ```

5. Interpret the result:
   - `ready-userns`: run the normal `dev` command.
   - `ready-apparmor-userns`: the exact-path development profile is loaded.
   - `apparmor-profile-unverified`: a matching exact-path profile is installed,
     but the current user cannot read the kernel's loaded profile set. Continue
     with the normal launch; if it fails, verify the profile with privileged
     `apparmor_status` and inspect the AppArmor audit denial.
   - `ready-suid` / `ready-devel-suid`: a usable root-owned helper exists on a
     mount that honors SUID.
   - `blocked`: no secure launch path was detected.

6. If Ubuntu AppArmor restricts user namespaces, explicitly install the
   path-specific development profile, then rerun doctor:

   ```bash
   pnpm --filter @noquitlingo/desktop sandbox:setup:apparmor
   pnpm --filter @noquitlingo/desktop sandbox:doctor
   pnpm --filter @noquitlingo/desktop dev
   ```

   The setup helper validates and loads the profile through an explicit `sudo`
   prompt. On hosts that hide the kernel profile set from unprivileged users,
   the doctor may report `apparmor-profile-unverified`; the actual sandboxed
   Electron launch is the runtime proof.

7. Remove the development profile explicitly when no longer needed:

   ```bash
   pnpm --filter @noquitlingo/desktop sandbox:remove:apparmor
   ```

The development profile identity includes the UID and workspace hash and binds
the exact Electron path. Re-run setup after moving the checkout or replacing the
Electron binary.

### Electron runtime bootstrap

Electron 42+ no longer declares the historical npm `postinstall` hook that
downloaded the platform runtime. `electron-vite` 5 still expects Electron's
`path.txt` and `dist` executable to exist before launch. Desktop launch commands
therefore run an idempotent runtime check first and call Electron's documented
`install-electron` bin only when the runtime is missing, partial, or
version-mismatched.

Keep this bootstrap scoped to commands that launch the desktop runtime. Do not
add a root or workspace `postinstall` that forces web/mobile/backend-only
developers to download Electron. Pure renderer/main builds do not require the
runtime; development, preview, unsafe diagnosis, and runtime E2E entry points do.

### Evidence boundary for managed environments

An agent/container workspace can be mounted `nosuid` even when the user's host
filesystem is not. `/proc/self/mountinfo`, `unshare`, and AppArmor results from a
managed namespace describe that namespace only. Re-run doctor in the actual
host terminal before changing the host.

### Unsafe development fallback

```bash
pnpm --filter @noquitlingo/desktop dev:unsafe-linux
```

This command is Linux-only, explicit, and warning-heavy. Use it only to prove a
failure is sandbox-related. Never copy its behavior into `dev`, a desktop entry,
electron-builder config, CI, or a release package.

Never run `sudo pnpm install`, globally disable AppArmor's unprivileged-userns
restriction, or turn a dependency-tree helper into a persistent root SUID file
as an automated project step.

## Official-First Packaging Policy

Before changing Linux package policy, inspect the templates shipped by the
currently pinned builder rather than relying on memory or an old blog post:

```bash
node -e "const p=require.resolve('app-builder-lib/package.json',{paths:['apps/desktop']}); console.log(require('node:path').dirname(p))"
```

Review these files below the printed directory:

```text
templates/linux/after-install.tpl
templates/linux/apparmor-profile.tpl
templates/linux/after-remove.tpl
```

For electron-builder `26.15.6`, the official `.deb` behavior is:

1. The archive carries root-owned `chrome-sandbox` at `0755`.
2. `postinst` probes `unshare --user true`.
3. A successful probe keeps `0755`; failure may set root-owned `4755` for the
   Chromium SUID sandbox.
4. On compatible AppArmor ABI systems, `postinst` installs the exact executable
   profile with `userns,` and loads it.
5. `postrm` unloads and removes the profile.

Archive mode and installed mode are different facts. `dpkg-deb --extract`
shows the archive payload and usually maps ownership to the extracting user; use
`dpkg-deb --contents` to inspect archive owner/group, and a clean installed VM to
observe the final `0755` or `4755` decision.

Customize an official template only when all of the following are recorded:

- the exact upstream behavior that violates a product requirement;
- the compatibility/security tradeoff of changing it;
- a final-package test that would fail if the customization disappeared;
- an upgrade owner responsible for comparing the next builder templates.

## Build The `.deb`

Use a real project maintainer identity supplied through the environment. Do not
commit a developer's private Git email as a fallback.

```bash
export NOQUITLINGO_DESKTOP_LINUX_MAINTAINER='NoQuitLingo Team <maintainer@example.com>'
export NOQUITLINGO_ELECTRON_DOWNLOAD_CACHE=/absolute/cache/path  # optional
pnpm --filter @noquitlingo/desktop dist:linux
```

`dist:linux` builds the Electron bundles and both native sidecars, creates the
`.deb`, verifies it, runs sidecar readiness, and writes an adjacent
`*.deb.sha256` file.

Recommended user installation:

```bash
sudo apt install ./noquitlingo-desktop-*-linux-amd64.deb
```

Raw `dpkg -i` executes `postinst` but does not resolve missing dependencies, so
it is not the primary user instruction.

## Final Artifact Verification

Run independently when reviewing an existing artifact:

```bash
pnpm --filter @noquitlingo/desktop verify:linux-package
```

The verifier must check at least:

- Debian package/version/architecture/maintainer/homepage/license fields;
- `/opt/NoQuitLingo/noquitlingo`, `resources/app.asar`, and both sidecars;
- root ownership and executable modes from the archive listing;
- official conditional `0755`/`4755` maintainer-script behavior;
- exact-path AppArmor profile with `userns,`;
- official profile removal behavior;
- desktop `Exec=/opt/NoQuitLingo/noquitlingo %U`;
- absence of `--no-sandbox` from package launch surfaces;
- sidecar `/readyz` responses and backend SQLite connectivity;
- a reproducible SHA-256 file.

Checksum values change when payload or control scripts change. Never reuse a
checksum from a previous build merely because the version number is unchanged.

## Runtime Verification

When running packaged recovery E2E through `xvfb-run`, preserve its `XAUTHORITY`
alongside `DISPLAY` in the test's child-environment allowlist. Passing only
`DISPLAY` loses the virtual display cookie and fails before app startup. Do not
work around this with `xhost +`, an unauthenticated display, or sandbox changes.

### Sidecars

PyInstaller success proves only that an executable was emitted. It does not
prove dynamically imported packages are present. Frozen entry points should
prefer explicit imports and direct ASGI objects over Uvicorn strings such as
`"app.main:app"`; known dynamic handlers may require explicit hidden imports.

The release gate launches both final package sidecars on isolated loopback ports
and waits for `/readyz`. Backend verification also requires
`db_connected=true` against an isolated SQLite database. A dictionary process
can respond with structured `not_ready` when the verification artifact directory
is intentionally empty; do not misreport that as bundled dictionary data being
ready.

### Chromium renderer

```bash
pnpm --filter @noquitlingo/desktop test:linux-sandbox-runtime
```

The runtime report is test-only and written to a fixed filename under isolated
Electron `userData`. Verification requires:

- no unsafe sandbox switch;
- `NoNewPrivs=1`;
- `Seccomp=2` and at least one filter;
- zero effective capabilities;
- renderer PID namespace separation.

User-namespace separation is recorded when present. PID namespace separation
also accommodates Chromium's official SUID sandbox path. The test first runs a
`--no-sandbox` negative control, which must be rejected.

Developer runs may use `--allow-blocked-host` through the normal package script
only when doctor independently reports that the managed host cannot launch the
positive control. Release CI uses:

```bash
pnpm --filter @noquitlingo/desktop test:linux-sandbox-runtime:required
```

and must never skip the positive control.

## CI And Release Gates

- Build workflow: `.github/workflows/desktop-build.yml`.
- Release workflow: `.github/workflows/desktop-release.yml`. A new validated
  `desktop-v*` tag builds Linux alongside Windows and macOS. Choose `linux`
  on a manual run for an artifact-only rehearsal. Never let electron-builder
  publish directly from a tag build.
- Linux runner: fixed `ubuntu-22.04`.
- Required repository variable:
  `LUMORALINGO_DESKTOP_LINUX_MAINTAINER=Name <email@example.com>`.
- Both workflows set `VITE_NOQUITLINGO_CLOUD_API_ORIGIN=https://api.noquitlingo.net` when building the frozen Web UI.
- Upload only after package verification, sidecar readiness, checksum check,
  required Chromium sandbox verification and [client and recovery checks](desktop-e2e-automation.md#packaged-client-acceptance)
  on the extracted DEB pass.
- Stage `.deb`, `.deb.sha256`, and `latest-linux.yml` in Actions. The release
  workflow also stages `linux/x64/deb` metadata for the combined desktop
  `update-manifest.json`. Publish the DEB and checksum, not the Linux feed.
  Publishing and [Update Center activation](desktop-runtime-release.md#desktop-update-center)
  are separate approvals. Do not publish an AppImage on the stable channel.
- Qualify in-app upgrades from the installed DEB with an interactive PolicyKit
  agent. Check authorization refusal, service recovery, successful package
  replacement, restart and Chromium sandbox evidence. Extraction alone cannot
  qualify an upgrade; first installs still use `apt` to resolve dependencies.

## Clean VM Qualification Matrix

Build once on Ubuntu 22.04 and test the exact same `.deb`/SHA-256 pair everywhere.
Do not rebuild per target OS.

| OS           | Required checks                                                        |
| ------------ | ---------------------------------------------------------------------- |
| Ubuntu 22.04 | Install, first launch, sandbox evidence, upgrade, uninstall            |
| Ubuntu 24.04 | Same checks plus AppArmor profile/load state and installed helper mode |
| Ubuntu 26.04 | Repeat the 24.04 checks against the same artifact                      |

For each row:

1. Verify SHA-256 before installation.
2. Install with `sudo apt install ./artifact.deb`.
3. Record `stat` owner/mode for `/opt/NoQuitLingo/chrome-sandbox`; both official
   `0755` userns and root-owned `4755` SUID outcomes require runtime evidence.
4. Confirm `/etc/apparmor.d/noquitlingo` and its loaded state where applicable.
5. Launch from both CLI and desktop entry; verify no `--no-sandbox`.
6. Run representative sidecar-backed application behavior, not readiness alone.
7. Upgrade from the previous supported package.
8. Remove the package and confirm the AppArmor profile is unloaded/removed.
9. Do not claim support for a row until the exact artifact passes it.

## Upgrade Checklist

When changing Electron or electron-builder:

1. Pin the intended exact versions and update the lockfile.
2. Read the new builder Linux install/profile/remove templates.
3. Update configuration guard tests to describe official behavior.
4. Build on the oldest supported glibc baseline.
5. Inspect the final control archive, payload owner/modes, profile, desktop entry,
   and updater metadata.
6. Run both sidecars from the final artifact.
7. Run Chromium sandbox negative and required positive controls.
8. Re-run the clean VM matrix using one artifact.
9. Publish a new checksum; never carry the previous checksum forward.
10. Update this playbook when the upstream contract or support matrix changes.

## Release Boundaries

- Desktop package metadata and final `.deb` verification use the repository's
  `AGPL-3.0-only` SPDX identifier. Any license change must be reviewed and kept
  aligned across root/package manifests and release-artifact verification.
- SHA-256 detects corruption only when obtained through a trusted channel. The
  current `.deb` is not repository-signed; define signing and key distribution
  before describing it as a signed/trusted package.
- Automated extraction/runtime checks do not prove the Ubuntu 24.04/26.04
  `apt`/AppArmor lifecycle; that evidence comes from the clean VM matrix.
