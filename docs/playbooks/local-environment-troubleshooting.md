# Local Environment Troubleshooting Playbook

Use this playbook for host machine and local toolchain failures that are not caused by application code. Good examples include kernel limits, file watcher state, temp build directories, daemon state, local cache corruption, permissions, Docker/ADB/Watchman service state, and other machine-level setup issues.

Keep new entries concise and structured:

- Symptom: exact error text or command behavior.
- Scope: when this fix applies and when it does not.
- Root cause: the local environment condition behind the failure.
- Fix: copyable commands where possible.
- Verification: commands or observations that prove the fix is active.

## Windows Vite exits with EBUSY while another process builds or edits files

- Symptom: `pnpm --filter @noquitlingo/web dev` exits with
  `EBUSY: resource busy or locked, watch .../storybook-static/favicon.svg`
  and an unhandled `FSWatcher` error.
- Cause: Vite recursively watches the app root. Git ignore rules do not define
  its watch exclusions. Storybook output and browser reports can be replaced
  while Vite registers native watches; Windows can reject registration with
  `EBUSY`. The trace identifies the failed watch, not the process holding the
  lock. Concurrent builds, editors, and scanners are possible triggers.
- Fix: Web's `server.watch.ignored` excludes `storybook-static`,
  `playwright-report`, and `coverage` trees. Keep source, public assets, and
  workspace package sources watched. Restart Vite once after applying this
  config. Do not delete output repeatedly as a permanent workaround.
- If the same error subsequently names a required source file, try polling for
  that Web invocation (higher CPU cost):
  `pnpm exec cross-env CHOKIDAR_USEPOLLING=1 CHOKIDAR_INTERVAL=300 pnpm --filter @noquitlingo/web dev`.
  This selects stat polling instead of native watch registration; it does not
  make a persistently unreadable file readable.
- Do not swallow all watcher/uncaught errors: the server may stay alive with
  broken HMR. `awaitWriteFinish` delays change notifications, and
  `ignorePermissionErrors` handles EPERM/EACCES, not EBUSY.
- Verification: `pnpm --filter @noquitlingo/web test scripts/vite-watch.test.mjs`
  injects EBUSY at the real native-watch boundary for disposable output and
  verifies that source edits still produce change notifications.
- Mobile uses Metro, not Vite/Chokidar: `CHOKIDAR_USEPOLLING` is not a Metro fix.
  Obtain its own error code and stack. Keep its existing source-only
  `watchFolders` policy; for `EMFILE`, follow the separate Metro entry below.
  Dependency installs and Metro config changes require a restart.

## Reused Vite server returns outdated optimized PDF worker modules

- Symptom: PDF E2E renders the fallback page image instead of Canvas; browser
  traces show `504 Outdated Optimize Dep` for the optimized PDF worker module.
- Scope: an already-running Vite development server after dependency/optimizer
  changes. This is distinct from a missing worker in a production build.
- Fix: restart the user-owned dev server with permission, or run verification on
  a fresh test-owned server without stopping the user's process:
  `LUMORALINGO_WEB_E2E_PORT=5181 pnpm --filter @noquitlingo/web test:e2e`.
  The existing Playwright config owns and stops this isolated-port server.
  Do not clear account storage/downloads or replace Canvas assertions with
  fallback-image assertions to hide the worker failure.
- A freshly invalidated optimizer cache is a separate failure mode: first PDF
  entry discovers `pdfjs-dist` and then its worker, changing dependency hashes and
  triggering repeated full-page reloads during reader/session bootstrap. A new
  port alone does not prevent this. Keep both `pdfjs-dist` and
  `pdfjs-dist/build/pdf.worker.mjs` in Web's `optimizeDeps.include`; production
  still uses the bundled compatibility worker, not a CDN or bare worker URL.
- Verification: worker requests succeed without optimizer 504s, and both browser
  and native-hosted PDF tests reach their real rendered Canvas assertions. For
  cold verification, start a test-owned Vite with `--force` and run both PDF cache
  E2E tests with retries disabled; do not extend deadlines or accept fallback
  images to hide initialization failures.

## pnpm reports up to date after a lockfile-only restore

- Symptom: pnpm 11 prints `Already up to date` although the restored lockfile's
  importer specifiers differ from the current package manifests. `--force` or
  `--lockfile-only` alone may still take the optimistic repeat-install path.
- Scope: deliberate lockfile restoration/regeneration during dependency work;
  do not discard someone else's lockfile changes to reproduce this.
- Fix: resolve with `pnpm install --lockfile-only --no-optimistic-repeat-install`,
  then synchronize and verify with
  `pnpm install --frozen-lockfile --no-optimistic-repeat-install`.
- Verification: compare importer versions with manifests and inspect the package
  delta. `Already up to date` alone is not frozen-lockfile verification.

## Windows Electron GUI/E2E crashes inside the Codex outer sandbox

- Symptom: an agent-launched Electron fails before UI load with GPU
  `exitCode=-1073741515`, renderer `launch-failed 49`, or a Windows
  `0x80000003` dialog.
- Scope: apply only when `whoami` is a Codex sandbox account and the same launch
  succeeds as the interactive Windows user.
- Root cause: Codex's outer sandbox conflicts with Electron's process sandbox.
- Fix: run GUI/E2E commands outside the Codex sandbox through normal approval;
  keep Electron's sandbox enabled and never add `--no-sandbox` or
  `sandbox: false`.
- Verification: the normal-user run passes without a dialog or residual
  `electron.exe`. If it also fails, investigate it as a separate host issue.

## Android lists look empty while cached pages still load

- Inspect query connectivity before clearing storage. Ordinary online queries can
  remain paused after a missed native reconnect callback while cache-backed reads
  and direct API requests still work. A paused query has no error and may report
  `isLoading=false`; that is not a successful empty result.
- Compare native list state with authenticated API counts and bounded server logs.
  No incoming list request plus working direct requests points to client scheduling,
  not missing server data. A true `adb shell am force-stop
com.lumoralingo.practice` followed by relaunch can recover stale process state
  without deleting downloads or account data; removing a task from Recents is not
  always a process restart.
- `queryLifecycle.ts` rechecks native connectivity on foreground and explicit
  recovery, with read/event ordering fences. Keep this app-level owner rather than
  adding screen-specific network listeners or globally bypassing offline pausing.

## Android development reload leaves client-cache SQLite locked

- Symptom: covers repeatedly disappear/reload at the same URL, cache diagnostics
  accumulate `storage-failure`/`obsolete`, and `openMobileCacheStorage()` rejects
  with `NativeDatabase.execAsync ... database is locked`.
- Scope: diagnose after JS/dev-client reloads. Native SQLite connections can
  outlive the replaced JS owner; do not assume the same cause for a cold-start
  production failure. Failed cache-clear recovery can retire images repeatedly
  while the database remains locked.
- Fix: fully stop and reopen the native app, not only Metro or Fast Refresh:
  `adb shell am force-stop com.lumoralingo.practice`, then open the development
  client after Metro is reachable. Do not clear app data, downloads, progress,
  or SQLite journal files.
- Verification: `openMobileCacheStorage()` resolves in the new native process;
  resume artwork remains visible through playback and foreground refreshes.
  If the lock survives a cold native restart, investigate transaction ownership
  instead of weakening cache denial/clear fences or changing image URLs.

## Argent returns no Android devices after wireless ADB reconnects

- Symptom: `argent run list-devices --json` reports `devices: []` after a
  wireless transport disconnect, while a fresh `adb devices` lists the serial in
  state `device`.
- Scope: use this diagnosis only when ADB itself reports a ready Android target.
  An `offline` or `unauthorized` row, a missing serial, or an `adb devices` hang
  is an ADB transport/daemon problem and must be repaired first.
- Root cause: Argent 0.25.x bounds its Android listing with one `adb devices`
  subprocess and degrades a timeout/error to an empty Android branch. A wireless
  transport can recover immediately after that one query, leaving the empty
  result inconsistent with the next direct ADB query.
- Fix: repository-owned Mobile Storybook and EPUB runtime probes cross-check an
  empty Argent result with a bounded `adb devices` call, retry Argent once, and
  use the proven ready ADB serial if the retry is still empty. Do not restart a
  healthy shared ADB daemon just to refresh discovery. For a full Storybook
  catalog, `pnpm storybook:mobile:capture:catalog` applies the same fallback. If
  ADB itself is proven unresponsive by a bounded command, the catalog runner can
  restart it, reconnect a known wireless serial, restore required reverse state,
  and resume pending Story IDs. A standalone workflow can instead use
  `adb kill-server && adb start-server`, reconnect the wireless target, and
  restore required `adb reverse` mappings; restarting the daemon removes them.
- Verification: run `pnpm storybook:mobile:preflight`. Device discovery should
  either report that Argent recovered on retry or emit an `ADB fallback` warning
  naming the ready serial, then continue to the normal ADB, Metro, and runtime
  checks. A catalog run also records every fallback, daemon restart, reconnect,
  and cleanup result under `diagnostics/diagnostics.json`. A later Argent command
  failure is not masked; reconnect the transport and resume the catalog.

## Windows Metro crashes with EMFILE during long-running development or Storybook

- Symptom: Metro exits during ordinary development HMR or repeated Storybook selection with
  `EMFILE: too many open files`. The failing open may point at `metro-cache` or a
  Metro implementation file such as `@expo/metro/metro/lib/formatBundlingError.js`.
- Scope: this entry applies to long-running Mobile development and Storybook
  capture on Windows when Metro uses its Node fallback watcher. An EMFILE from
  pnpm, Electron packaging, or another process has a different owner. The
  `InteractionManager` deprecation warning is unrelated to file-handle exhaustion.
- Two independently relevant sources of pressure: watching the hoisted root
  `node_modules` opens one Node fallback watcher per directory; warm transform
  caches also allow thousands of simultaneous `BinaryFileStore.get` reads before
  Metro's transform-worker pool. Windows Node can exhaust its file descriptors
  around 8,192 concurrent opens. Formatting watched sources normally triggers
  Fast Refresh and can expose the cache burst; a refreshing banner alone is not
  an error. Cache deletion and worker-count changes do not bound these reads.
- Fix: keep `apps/mobile/metro.config.cjs` filtering the hoisted root
  `node_modules` from `watchFolders` while retaining it in
  `resolver.nodeModulesPaths`. It also wraps Expo's existing binary cache with
  `scripts/metro-cache-store.cjs`, sharing 64 concurrent operations between reads
  and writes per store. Preserve cache serialization, misses, error propagation,
  and clear behavior; do not patch global filesystem APIs or discard every cache
  on startup. Restart Metro after configuration/dependency changes so the wrapper
  takes effect. This bounds the reproduced cache burst, not every possible
  long-running handle leak. For a complete visual catalog, use
  `pnpm storybook:mobile:capture:catalog`: it owns Metro when the port was free,
  preserves completed screenshots, detects the runtime/log failure, performs a
  bounded Metro restart, reopens Storybook, and resumes only pending IDs. It
  never restarts or stops a Metro process that it did not start.
- Verification: `pnpm --filter @noquitlingo/mobile test scripts/metro-config.test.mjs scripts/metro-cache-store.test.mjs`
  checks watch/resolution boundaries, the configured concurrency limit, a real
  Expo cache with 9,000 simultaneous read requests, mixed reads/writes, and slot
  recovery after failures. A catalog run must finish with all expected IDs in
  `verification.json`; inspect `diagnostics/diagnostics.json` and the recorded
  `diagnostics/metro-*.log` files to confirm any EMFILE restart and resume. This
  recovery makes the review command bounded and resumable; it is not proof that
  the remaining Windows handle leak has been eliminated.
- Controlled-test containment: use a test-owned no-watch Metro with
  `CI=1 pnpm --filter @noquitlingo/mobile exec expo start --dev-client --lan --max-workers 2`.
  Keep development debugging enabled; this is not `--no-dev` or a production fix.
  Explicitly restart Metro and the app after edits, then verify the loaded bundle
  and reader route. Preserve accounts, downloads, bookmarks, database evidence
  and original reverse mappings; never clear app data to recover the test.

## Android Runtime Preflight

Restart a wedged Android emulator/dev client before blaming product code. For
failures before ADB registration, diagnose the host before recreating the AVD;
recreate it only when there is separate evidence that its image or data is corrupt.

## Linux Argent Android emulator exits before ADB registration

### Symptom

Argent discovers an existing Android AVD, but `boot-device` fails almost immediately, before the emulator appears in `adb devices`:

```text
[Tool:boot-device] emulator binary terminated by signal SIGABRT before the device booted
```

Recreating the AVD may reproduce the same failure. `emulator -accel-check` may independently report:

```text
/dev/kvm is not found
```

### Scope

Use this entry when the failure happens before ADB registration and the host is headless or the verbose emulator log mentions a Qt, display, platform-plugin, or crash-dialog problem. A `SIGABRT` by itself is not enough to prove this cause. If those signs are absent, run the emulator with `-verbose` and diagnose the exact error first.

This is not an app, Metro, or dev-client diagnosis. General Argent device setup and interaction procedures remain in the installed Argent skills.

Changing the Argent MCP environment does not modify the AVD. Keep the existing AVD unless there is separate evidence that its image or data is corrupt.

### Root Cause

An immediate `SIGABRT` is a symptom, not one unique diagnosis. It can also come from snapshot corruption, a hypervisor crash, or host memory pressure.

In a headless or incompatible Linux display session, an Argent MCP process started without `ARGENT_EMULATOR_NO_WINDOW=1` can hit the emulator's Qt/display startup path and abort before ADB registration. Use this fix when the host session or verbose emulator log points to that display path.

Missing `/dev/kvm` is a separate performance condition. The emulator can fall back to TCG software emulation, but cold boot becomes much slower. In the verified local scenario, a successful headless cold boot took about 140 seconds without KVM.

### Fix

In the local, Git-ignored `.codex/config.toml`, add the environment value to the existing `[mcp_servers.argent]` table:

```toml
env = { ARGENT_EMULATOR_NO_WINDOW = "1" }
```

Keep the existing `command`, `args`, and any other environment values. If an `env` value already exists, merge this key into it. Do not add a second `[mcp_servers.argent]` table. Place the `env` line before any `[mcp_servers.argent.tools.*]` tables.

Restart Codex after changing the MCP environment. MCP environment variables are captured when the MCP process starts, so an already-running Argent MCP process will continue launching the emulator with its old environment.

Do not delete or recreate a healthy AVD just to apply this change. After Codex restarts, Argent should discover and boot the same AVD.

For performance, run:

```bash
emulator -accel-check
```

If `/dev/kvm` is missing, enable host virtualization and KVM separately. Until then, allow a longer cold-boot budget and distinguish a slow active boot from the immediate `SIGABRT` failure above.

### Verification

After restarting Codex:

1. Confirm Argent `list-devices` still lists the existing AVD.
2. Run Argent `boot-device` for that AVD and verify it returns `booted: true`.
3. Confirm the device state is `device` rather than treating a slow TCG cold boot as a hang.

If the emulator still exits immediately, do not assume that the environment was ignored or that the AVD is bad. Read the exact emulator error first:

```bash
emulator -avd <AVD_NAME> -verbose
```

A Qt, display, platform-plugin, or crash-dialog error supports the headless fix above. Snapshot, hypervisor, out-of-memory, or disk errors need their own fix. If `.codex/config.toml` was just changed, confirm that the `env` line is inside the existing `[mcp_servers.argent]` table and restart Codex once.

## Linux Watchman inotify limit exhausted during local EAS Gradle builds

### Symptom

Local EAS or Gradle Android build fails while Metro builds the bundle:

```text
[RUN_GRADLEW] metro-file-map: Watchman crawl failed. Retrying once with node crawler.
[RUN_GRADLEW] Usually this happens when watchman isn't running. Create an empty `.watchmanconfig` file in your project's root folder or initialize a git or hg repository in your project.
[RUN_GRADLEW] Error: Watchman error: A non-recoverable condition has triggered.
[RUN_GRADLEW] opendir(/tmp/.../eas-build-local-nodejs/.../build/app) -> The user limit on the total number of inotify watches was reached; increase the fs.inotify.max_user_watches sysctl
```

Watchman may keep returning the same poison-state error until the underlying limit is fixed and the Watchman server is restarted.

### Scope

This fix applies when the log explicitly mentions `fs.inotify.max_user_watches`, `max_user_instances`, `max_queued_events`, or the Linux inotify watch limit.

Do not treat this as an app dependency, Metro config, or React Native code problem. It is a host OS limit.

### Root Cause

Linux host inotify limits are too low for the temporary local EAS/Metro build tree. Local Expo builds can create a large file graph under `/tmp/.../eas-build-local-nodejs/...`, and Watchman fails once the per-user watch limit is exhausted.

### Fix

Raise host inotify limits, reload sysctl config, then reset Watchman state:

```bash
cat <<'EOF' | sudo tee /etc/sysctl.d/90-expo-watchman.conf
fs.inotify.max_user_watches=1048576
fs.inotify.max_user_instances=2048
fs.inotify.max_queued_events=32768
EOF

sudo sysctl --system

watchman watch-del-all || true
watchman shutdown-server || true
```

### Verification

Confirm the applied values before rerunning the Expo/EAS build:

```bash
sysctl fs.inotify.max_user_watches
sysctl fs.inotify.max_user_instances
sysctl fs.inotify.max_queued_events
```

Expected values:

```text
fs.inotify.max_user_watches = 1048576
fs.inotify.max_user_instances = 2048
fs.inotify.max_queued_events = 32768
```

Then rerun the build command that failed.

### Notes

- This requires `sudo` because it changes host kernel settings.
- Do not commit `/etc/sysctl.d/90-expo-watchman.conf`; it belongs on the developer/build machine.
- If Watchman still reports a poison state after limits are fixed, run `watchman watch-del-all` and `watchman shutdown-server` again, then restart the build.
- If Metro only says Watchman is not running and does not mention inotify limits, confirm the repo has a `.git` directory or add an empty `.watchmanconfig` at the project root.
