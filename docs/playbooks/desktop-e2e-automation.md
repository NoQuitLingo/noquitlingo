---
name: Desktop E2E Automation
description: Use when adding or maintaining Electron desktop end-to-end tests that launch the real desktop shell, preload bridge, and optional full Web page flows.
---

# Desktop E2E Automation

Use this SOP when a flow must prove behavior inside the Electron shell, not only in browser Playwright. Browser Web E2E remains responsible for detailed React business behavior; Desktop E2E verifies Electron boot, preload, origin trust, keyboard/input delivery, desktop source tagging, IPC availability, and runtime network boundaries.

## Layering

- `fixture shell E2E`: start a tiny local HTTP fixture and launch real Electron against it. Assert preload/runtime bridge, keyboard delivery, and protocol-level requests. Keep this fast enough for desktop fast gates.
- `full page E2E`: serve the real Web production build from a local HTTP server, mock only backend API routes, then launch real Electron and navigate to the target route. Use this for release/nightly/manual gates when the feature needs a true desktop plus true Web page check.
- `route performance probe`: launch real Electron against a controlled or remote route, then reuse a generic runner for auth injection, request timelines, repeated measurements, reports, and cleanup. Keep feature behavior in a small scenario module.

## Native podcast transcription

Run the focused tests from the repo root, then build the shell and
[stage the target worker](../../apps/desktop/README.md#on-device-podcast-transcription-in-desktop-dev):

```bash
cargo +1.98.1 test --locked --manifest-path apps/desktop/src/main/podcastTranscription/native/decoder/Cargo.toml
node --test apps/desktop/scripts/podcast-transcription-*.test.mjs
pnpm --filter @noquitlingo/desktop build
pnpm --filter @noquitlingo/desktop build:podcast-transcriber
pnpm --filter @noquitlingo/desktop exec node scripts/podcast-transcription-dev.e2e.mjs
```

Use stock development Electron (on headless Linux, use Xvfb). The gate opens
a disposable profile and checks recovery from a missing sidecar, the loopback
bridge, account binding, the model catalog and native device enumeration.
Append `--model=/absolute/path/to/full.gguf` or `--model=/absolute/path/to/nano.gguf`
to exercise the decoder and CPU inference against the bundled narration.
Add `--gpu` to require a listed accelerator and manual selection, or `--auto`
to check automatic selection including CPU retry. This copies the supplied
model into the disposable profile; no model is downloaded.
Without a model, passing the gate does not prove audio decoding or inference.

## Packaged client acceptance

On macOS and Linux, build a Cloud-enabled package, then run
`pnpm --filter @noquitlingo/desktop exec node scripts/packaged-client.e2e.mjs`
and [packaged recovery](local-recovery.md). Use `xvfb-run -a` on headless Linux.
Pass `--official` for official release builds only. The connected flow checks
the real sidecar-served renderer, Cloud selection, custom-server discovery,
offline download and cache access, linked dictionary lookup, update capability,
and retry after a conflicting listener. Leave ports 8000 and 8011 free.
The Cloud check does not sign in. Release gates exercise the copy from the
DMG or the extracted DEB; set `NOQUITLINGO_PACKAGED_TEST_EXECUTABLE` to run
against such a copy locally. The recovery-only override takes precedence for
that test. Keep the separate Linux sandbox check.

### Packaged Windows acceptance

After a [Cloud-enabled Windows build](../../apps/desktop/README.md#windows), run
`pnpm --filter @noquitlingo/desktop exec node scripts/windows-connected.e2e.mjs`.
Add `--official` only for a build with `NOQUITLINGO_OFFICIAL_UPDATES=true`.
The test checks `app.asar` for source maps and compares its runtime packages
with the installed updater dependency tree. It then launches
`release/win-unpacked/NoQuitLingo.exe` with disposable profiles, blocks
external name resolution and disables automatic update checks. It checks
Cloud selection, custom-server discovery, offline file and cache access, a synthetic
linked dictionary lookup, port ownership, retry and updater admission. It does not
run setup, authenticate a real account or install an update. Run it serially with
other packaged Windows tests; leave the packaged renderer port free.

The default gate also checks the packaged CPU/Vulkan transcriber and excludes bundled GGUF weights. To exercise real inference, append `--podcast-models=C:/path/to/verified-models` to the command above. The directory must contain `nano.gguf` and `full.gguf` matching the [pinned catalog](../../apps/desktop/src/main/podcastTranscription/models.ts). The test copies them and a short narration into a disposable profile; it does not test live model downloads. It selects CPU in Settings, starts transcription in Downloads with the fixture backend stopped, interrupts replacement jobs, changes owners and audio, and checks offline restarts, seeking and active words after model removal. Add `--podcast-gpu` to also require a detected Vulkan GPU and test manual selection.

To test all five engines, append `--podcast-engines` alongside `--podcast-models=…`. Include every artifact under the exact filename from [the catalog](../../apps/desktop/src/main/podcastTranscription/models.ts), including the Whisper config, vocabulary and VAD, the Fun-ASR CTC graph and tokenizer, and the Qwen aligner checkpoint and tokenizer. Allow about 12 GB for disposable copies. The gate selects each engine separately, checks speech timing and pauses after offline generation, then verifies cold playback, seeking and highlights after removing its files.

## Standard Flow

1. Build required runtime artifacts before launch: desktop build for every Electron E2E, and Web build for full-page E2E.
2. Start a local loopback HTTP server on a dynamic port.
3. For fixture tests, return a minimal HTML page that emits the target protocol.
4. For full-page tests, serve `apps/web/dist` statically and fail unexpected `/api/**` routes.
5. Launch Electron with `_electron.launch`, passing `NOQUITLINGO_DESKTOP_WEB_URL` to the local server and disabling sidecars unless the test owns them.
6. Wait for a deterministic, route-owned ready marker before interacting with the window. Do not use `networkidle` as a proxy for user-visible completion.
7. Assert `window.noQuitLingoDesktop.getRuntimeInfo()` exists and `runtimeInfo.appUrl` matches the configured URL.
8. Seed required desktop settings, local storage, and deterministic browser APIs before navigating to the real route.
9. Drive the user flow through Playwright keyboard/click APIs on the Electron window.
10. Assert the final protocol or IPC side effect, not only visible UI.
11. On failure, print `desktop-main.log` from the temporary user data directory.
12. Always close Electron, close the HTTP server, and remove the temporary user data directory.

## Electron Launch Defaults

Use a temp user data directory per test run and keep desktop external dependencies off by default. Keep Chromium's sandbox enabled on Windows and macOS. Linux fixture hosts may use `getElectronTestSandboxArgs()` when their test environment requires `--no-sandbox`; never hardcode that switch for every platform. On Windows, passing the switch has reproduced an Electron 43 native `0xC0000005` before Playwright's `firstWindow()`.

Set `NOQUITLINGO_DESKTOP_PROTOCOL_REGISTRATION=false` for isolated automation,
including packaged tests. Custom app/user-data directories do not isolate OS
deep-link registration. Leave `NOQUITLINGO_DESKTOP_AUTO_LAUNCH` unset so tests do
not modify login-item settings. Test protocol registration separately with a
stub App object, not by overwriting the user's installed handler.

```text
NOQUITLINGO_DESKTOP_BACKEND_MODE=off
NOQUITLINGO_DESKTOP_AUTO_UPDATE=false
NOQUITLINGO_DESKTOP_TRAY=false
NOQUITLINGO_DESKTOP_ALLOW_MULTI_INSTANCE=true
NOQUITLINGO_DESKTOP_DISABLE_HARDWARE_ACCELERATION=true
NOQUITLINGO_DESKTOP_USER_DATA_DIR=<temp-dir>
NOQUITLINGO_DESKTOP_APP_DATA_DIR=<temp-dir>
```

Set both temporary directory variables. Isolating only Electron `userData` does not isolate feature data stored under `app.getPath("appData")`, such as Podcast offline indexes.

Sandboxed preload must remain self-contained apart from Electron's supported
imports. A TypeScript-only contract import is safe; an external runtime
`require("@noquitlingo/...")` is not. Keep payload validation in the trusted main
owner or bundle a genuinely self-contained helper. The desktop smoke gate checks
the compiled preload, then writes/reads a scoped cover through real SQLite IPC,
decodes the private image scheme in Chromium, reloads and verifies invalidation.
Node-only adapter tests cannot substitute for this runtime boundary.

Set `NOQUITLINGO_DESKTOP_WEB_URL` to the local fixture URL or a wait page on the same origin as the later full-page route. A wait page is useful because it lets the test seed settings and inject init scripts before navigating to the real Web route.

## Mock Server Rules

- Mock `/api/**` explicitly and throw on unexpected API routes.
- Keep fixture payloads small but realistic: stable IDs, session IDs, timestamps, route-specific metadata, and deterministic content. Auth fixtures must include nullable profile fields such as `avatar_url`; missing fields can fail session admission even when `/auth/me` returns 200. Seed a token whose subject matches the fixture user and mirror desktop settings into `user_settings` before Web bootstrap.
- Full-page Podcast fixtures must cover preferences, active wordbook entries, highlight state, episode metadata, transcript revisions, and Clip evidence. Record unhandled routes and fail the run, not only the individual HTTP response.
- Before comparing real subtitle geometry, await `document.fonts.ready` and finite entry animations. Otherwise a late font or route animation can change the baseline independently of the interaction under test.
- For media-dependent flows, install a deterministic `Audio` stub before the real route loads.
- For analytics flows, assert the request body received by the local server, including event name, source, content/session IDs, position, input method, and feature-specific attributes.

## Desktop Activity Journey Runner

Use the Activity Journey Runner for exploratory audits where an agent opens real feature pages, chooses semantically meaningful controls, performs the interactions in a real Electron window, and checks whether Current Activity captured the expected domain result.

The runner is `apps/desktop/scripts/activity-journey-runner.mjs`; reusable lifecycle and evidence capture live in `activity-journey-runner-lib.mjs`. Scenarios live under `apps/desktop/scripts/activity-journeys/`. The baseline scenario is `home-review-hub.mjs`; it covers account and main navigation plus Reading/Podcast category selection, not target grading.

Start the local Web app first. The default scenario and Catalog use deterministic authenticated fixtures and do not require a backend or credentials:

```powershell
$env:NOQUITLINGO_ACTIVITY_APP_URL = "http://127.0.0.1:5173"
pnpm --filter @noquitlingo/desktop diagnose:activity-journey

# Run another scenario.
pnpm --filter @noquitlingo/desktop diagnose:activity-journey -- scripts/activity-journeys/<scenario>.mjs
```

A separately approved scenario may set `credentialsRequired: true`. Inject its local diagnostic account only through `NOQUITLINGO_ACTIVITY_EMAIL` and `NOQUITLINGO_ACTIVITY_PASSWORD`; never place credentials in a scenario, command line, Electron child environment, or artifact.

`NOQUITLINGO_ACTIVITY_OUTPUT` may select an artifact directory. Otherwise reports go under ignored `.tmp/desktop-activity-journeys/<scenario>/<timestamp>/`. Never commit credentials or journey artifacts.

A scenario exports a small driver. Every step must provide a deterministic `waitUntil`; do not substitute `networkidle`:

```js
export default {
  name: "feature-audit",
  startPath: "/login",
  credentialsRequired: true,
  async prepare({ page }) {
    await page.getByRole("heading", { name: "Welcome Back" }).waitFor();
  },
  async run(journey) {
    await journey.step({
      id: "open-feature",
      intent: "Open the feature and inspect its domain context.",
      control: { role: "button", name: "Feature" },
      expect: {
        capture: "required",
        primary: { sourceId: "web:feature", domain: "feature" },
      },
      async action({ page }) {
        await page.getByRole("button", { name: "Feature" }).click();
      },
      async waitUntil({ page, waitForPrimary }) {
        await page.getByTestId("feature-ready").waitFor();
        await waitForPrimary({ sourceId: "web:feature" });
      },
    });
  },
};
```

The default mode is an audit, not a hard gate. A missing capture or contract mismatch becomes a finding, the scenario continues, and later pages can still be inspected. Step status is `captured`, `no_context_change`, `finding`, `action_failed`, or `readiness_failed`. Set `strict: true` on a step only when that contract is stable enough to fail the run. A thrown action or failed readiness marker stops the scenario unless `continueOnError: true` is deliberate and the next step can recover safely.

Each step records:

- complete bounded Inspector state before and after the interaction;
- every retained bounded Inspector subscription update observed during the step, including transient Facts; recorder overflow is reported as `activity_update_capture_truncated`;
- a semantic classification (`confirmed_activity`, `ongoing_activity`, `diagnostic_only`, `narration_only`, or `none`);
- expected/missing Fact and Recent types, duplicate Fact counts, primary activity, companion exclusions, narration and coverage findings;
- rendered default and Advanced diagnostics text;
- visible interactive-control inventories without input values;
- app, default Inspector, and Advanced Inspector screenshots.

The control inventory is automation evidence only. It must never be published as Current Activity or treated as domain intent. The agent chooses which controls are semantically meaningful. The Runner refuses controls marked `destructiveCandidate` unless the step explicitly sets `allowDestructive: true`; never add that override for account mutations, purchases, deletions, or external side effects without user approval.

The Runner enforces loopback URLs, isolated Electron `userData` and app-data paths, disabled sidecars, removal of diagnostic credentials from the Electron child environment, artifact redaction, masked credential inputs, report persistence on failure, Electron shutdown, and temporary-directory cleanup. “Complete Inspector state” still means the sanitizer-, capacity-, and TTL-bounded local read model, not permanent history.

### Journey Catalog And Orchestration

`apps/desktop/scripts/activity-journey-catalog.mjs` is the executable audit plan.
It records routes and scenarios by Current Activity domain, lifecycle,
prerequisite, state, semantic control, expected Context, capability ID, mutation
type, risk, and reset policy. Keep planned scenarios in the catalog so gaps remain
visible; mark one `implemented` only when its readiness and reset contracts run.

The Orchestrator runs implemented scenarios sequentially, with a fresh Electron profile per scenario:

```powershell
# Inspect all implemented and planned scenarios without launching Electron.
pnpm --filter @noquitlingo/desktop list:activity-journeys

# Run all implemented safe scenarios (also the default with no selector).
pnpm --filter @noquitlingo/desktop diagnose:activity-journeys -- --all

# Run one domain or one scenario.
pnpm --filter @noquitlingo/desktop diagnose:activity-journeys -- --domain review
pnpm --filter @noquitlingo/desktop diagnose:activity-journeys -- --scenario review.home-to-hub

# Resume the latest failed/interrupted run, or name its directory.
pnpm --filter @noquitlingo/desktop diagnose:activity-journeys -- --resume
pnpm --filter @noquitlingo/desktop diagnose:activity-journeys -- --resume .tmp/desktop-activity-orchestrations/<run>
```

Safe scenarios run by default. Account-mutating scenarios require `--include-mutations` and a cataloged seeded/reset contract. `external` and `destructive` scenarios are never selected automatically; user approval and a separately designed boundary are required before changing that policy.

Each orchestration directory contains:

- `ledger.json`: atomically persisted attempts and scenario lifecycle;
- `coverage.json` and `COVERAGE.md`: Domain, Route, Scenario, State, planned-control, runtime-control, Primary source, Fact, and Recent coverage;
- `scenarios/<scenario-id>/`: the Runner's complete per-step evidence.

`completed_with_findings` is resumable success: findings remain visible but do not block later scenarios. Resume skips `completed` and `completed_with_findings` scenarios and reruns only pending, interrupted, or failed scenarios. A run exits non-zero when a selected scenario still fails, while retaining all prior evidence and aggregate coverage. Route status comes only from route-local before/after step evidence; a completed linked scenario without a recorded visit leaves that route `not_run`.

Use this expansion loop instead of a blind DOM crawler:

1. Add the business journey as `planned`, including prerequisites, mutation risk, states, and reset policy.
2. Run a safe discovery/checkpoint scenario to inventory real controls and reachable states.
3. Let the agent choose semantic controls. UI-only controls should use `capture: "none"` only when no independent ongoing producer can update Context during the step; otherwise use non-asserting `capture: "observe"` while explicitly forbidding the relevant Fact/Recent types.
4. Implement deterministic actions and route-owned readiness markers.
5. Mark the scenario `implemented`, run it, and reconcile Context coverage.
6. Keep missing data as `blocked`, dangerous controls as `skipped_risk`, and product defects as non-blocking findings.

Every V1 scenario installs its authenticated browser state, API interception, media capabilities, and fixture data before application bootstrap. Undeclared `/api/**` requests receive `501` and become `fixture_api_unhandled` findings. Fixture mutations are isolated to one client profile; real account mutations still require `--include-mutations` plus a seeded/reset contract. Media Facts continue to cross the browser media authority (`playing`, `pause`, seek, `ended`) rather than being injected directly.

Treat generated `coverage.json` and `COVERAGE.md` as the current coverage count.
Do not copy those mutable totals into this playbook. Setup/navigation steps may
contribute route evidence without becoming planned semantic controls; the larger
observed-control inventory is discovery evidence, not a requirement to click
every visible control.

Journey linkage alone is not semantic evidence. A capability marked `journey` in the shared domain manifest must be listed in `capabilityIds`, and the scenario's `expectedContext.factTypes` must explicitly include every Fact associated with that capability. Capabilities that are deterministic without UI, including bounded cross-route task lifecycles, may instead use focused `contract` evidence. Run the semantic recall gate whenever either manifest or catalog changes:

```powershell
pnpm context:coverage:check
```

## Route Performance Probes

Use [Application Performance Benchmarking](application-performance-benchmarking.md) for scenario identity, cache profiles, readiness, sampling, and report semantics. The generic runner is `apps/desktop/scripts/route-performance-probe-lib.mjs`. A scenario owns only feature preparation and measurements:

```js
export default {
  name: "feature-route",
  appUrl: process.env.NOQUITLINGO_PERF_APP_URL || "http://127.0.0.1:5173",
  async prepare(context) {
    // Seed storage or validate fixture prerequisites.
  },
  measurements: [
    {
      name: "open-route",
      runs: 3,
      budgetMs: 1500,
      async start(context) {
        await context.page.getByRole("link", { name: "Feature" }).click();
      },
      async waitUntil(context) {
        await context.page.getByTestId("feature-ready").waitFor();
      },
    },
  ],
};
```

The runner owns isolated Electron paths, optional API login, local-storage session installation, request correlation, min/p50/p95/max/average statistics, sanitized JSON reports, optional budgets, and teardown. Request timelines include requests that were already in flight when the measured action began.

Use three automation levels deliberately:

| Level                        | Purpose                                                                    | Policy                                                  |
| ---------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------- |
| Runner unit test             | Redaction, statistics, and request timeline semantics                      | Required in Desktop smoke CI                            |
| Deterministic local scenario | Semantic route readiness and calibrated budget against controlled fixtures | Eligible for a hard CI gate after measuring variance    |
| Real remote scenario         | Production-like account, network, and backend diagnosis                    | On-demand or scheduled report, never a required PR gate |

The Podcast Downloads scenario is `apps/desktop/scripts/podcast-downloads.performance.mjs`. Start the Web app first, then provide diagnostic credentials and the exported desktop Podcast audio map:

```powershell
$env:NOQUITLINGO_PERF_APP_URL = "http://127.0.0.1:5173"
$env:NOQUITLINGO_PERF_BACKEND_URL = "https://backend.example.com"
$env:NOQUITLINGO_PERF_ACCOUNT_ID = "<saved account profile ID from the exported index scope>"
$env:NOQUITLINGO_PERF_EMAIL = "diagnostic-user@example.com"
$env:NOQUITLINGO_PERF_PASSWORD = "<password>"
$env:NOQUITLINGO_PERF_CONTENT_ROOT = "C:\content"
$env:NOQUITLINGO_PERF_PODCAST_AUDIO_MAP = "C:\temp\desktop_exported_audio_map_scope.json"
$env:NOQUITLINGO_PERF_EXPECTED_DOWNLOADS = "7"
pnpm --filter @noquitlingo/desktop diagnose:podcast-downloads
```

The scenario measures cold direct loading plus Library to Downloads navigation and waits for the expected offline episode count. Export a current `desktop_exported_audio_map_v2_<sha256>.json` envelope (`version`, full `scope`, `records`), not a retired bare map. `NOQUITLINGO_PERF_ACCOUNT_ID` must be the saved client profile ID from that scope, not the JWT user ID; the probe uses it for the isolated account registry, checks the account/backend scope, and seeds that same v2 envelope. Every audio-map path must stay under `NOQUITLINGO_PERF_CONTENT_ROOT`. It is diagnostic by default. Set `NOQUITLINGO_PERF_ENFORCE_BUDGET=true` only with a controlled backend and calibrated `NOQUITLINGO_PERF_BUDGET_MS`. Reports default to the system temporary directory; set `NOQUITLINGO_PERF_OUTPUT` when a stable path is needed.

The Library IA has an opt-in real-backend Electron journey. It starts the current Web renderer behind a local Vite proxy, launches the real Electron shell with an isolated profile, verifies all four Home category destinations, and requires a subscribed RSS audiobook to appear in the Audiobooks hub:

```powershell
$env:NOQUITLINGO_LIBRARY_E2E_BACKEND_URL = "https://backend.example.com"
$env:NOQUITLINGO_LIBRARY_E2E_EMAIL = "diagnostic-user@example.com"
$env:NOQUITLINGO_LIBRARY_E2E_PASSWORD = "<password>"
pnpm test:desktop:library-live
```

This journey is read-oriented and on-demand; do not add it to the credential-free PR gate.

Never commit credentials, tokens, exported offline indexes, or remote diagnostic reports. Reports redact URL credentials and sensitive query parameters, but scenario metadata must also avoid account-specific values.

## Desktop Recordings

Keep Desktop recording scripts in `apps/desktop/scripts/recordings/`. Start
with the [recording command](../../apps/desktop/scripts/recordings/record-journey.mjs)
to run a registered scenario with a fresh Electron profile and local renderer.

### Run A Recording Scenario

List the available scenarios with `pnpm --filter @noquitlingo/desktop record:journey --list`.
For a recording, install the Electron runtime and make `ffmpeg` and `ffprobe`
available on `PATH`. Set `NOQUITLINGO_DESKTOP_RECORDING_BACKEND_URL`. For password
sign-in, supply `NOQUITLINGO_DESKTOP_RECORDING_EMAIL` and
`NOQUITLINGO_DESKTOP_RECORDING_PASSWORD` through the local credential loader.

```powershell
pnpm --filter @noquitlingo/desktop desktop:runtime:ensure
pnpm --filter @noquitlingo/desktop build
pnpm --filter @noquitlingo/desktop record:journey login
pnpm --filter @noquitlingo/desktop record:journey login-to-podcasts
```

`record:login-podcasts` is a shortcut for `record:journey login-to-podcasts`.
Each run creates `<scenario>.mp4` and `receipt.json` in a fresh
`noquitlingo-desktop-recordings/<scenario>-*` directory under the OS temporary
directory. Pass `--output-dir "D:\Desktop recordings"` to select another parent
directory. Relative paths resolve from the directory where you invoke the command.
The receipt includes the local output path, configured origin, and scenario
checkpoints. Use the startup capture procedure below for earlier requests.

### Generate A Click-To-Play QA Table On Windows

The [Windows QA table generator](../../apps/desktop/scripts/recordings/review-table/build.mjs)
uses a `review-cases.json` file beside the run's sanitized `clips/` and
`evidence/` directories. Set `locale` to `en-US` for English or `zh-CN` for
Simplified Chinese. The locale controls window text, filters, and status
labels. Supply case titles, results, and attachment labels in the report's
language. An input containing only the case array also works and uses English.

Record separate rows for distinct outcomes. Use `Issue` for an observed
failure, `No issue` for a verified outcome, `Pending` for an unverified or
blocked step, and `Not applicable` for an excluded case. Use these status
values in every locale.

```json
{
  "locale": "en-US",
  "cases": [
    {
      "status": "Issue",
      "id": "H02",
      "title": "Continue after EPUB removal",
      "result": "Home Continue still shows chapter 2 after EPUB removal.",
      "clips": [{ "label": "Reproduction", "file": "clips/remove-epub.mp4" }],
      "evidence": [{ "label": "Checkpoint", "file": "evidence/home.txt" }]
    }
  ]
}
```

Use relative file paths with forward slashes. `clips` accepts MP4 files.
`evidence` accepts TXT, JSON, JSONL, Markdown, PNG, JPEG, and PDF files. Omit
either field for a row without that kind of attachment. The generator uses the
.NET Framework 4.x C# compiler and WPF assemblies. Run it from the repository
root on Windows.

```powershell
pnpm --filter @noquitlingo/desktop record:review-table ".local/runtime-behavior-audits/<run-id>/sanitized-export"
```

Open `Open-Electron-QA.exe` in the export directory. Use the Status filter or
search by case ID, title, or observed result. Click a recording to open it in
the Windows default MP4 player. Keep the EXE beside `clips/` and `evidence/`
when moving the report. Close an open review window before regenerating that
EXE.

### Add A Scenario Or Reuse An Action

Add a module under `recordings/scenarios/` and register it in
`scenarios/index.mjs`. The module provides a unique lowercase hyphenated
`id`, a `description`, and
`run(context, prepared)`. Use `prepare(context)` for work that should happen
before the video starts, and set `requiresCredentials: true` for a password
scenario. The context supplies the Playwright page, renderer and backend
origins, optional credentials, and `checkpoint(name, details)`. Wait for a
page-owned ready condition after each action. Record only controlled status
codes and route names in checkpoints.

The [login action](../../apps/desktop/scripts/recordings/actions/login.mjs)
prepares and masks the form on the supplied Playwright page and returns a
function that submits it. The caller checks the returned status and waits for
its expected landing page. The [login-to-Podcasts scenario](../../apps/desktop/scripts/recordings/scenarios/login-to-podcasts.mjs)
reuses sign-in and Home readiness before navigating to Podcasts.

An existing Electron E2E can import
[`recordPage(page, videoPath, run)`](../../apps/desktop/scripts/recordings/recording.mjs)
and pass its own Playwright page and awaited actions. Give it a new MP4 path in
an existing output directory and apply any scene-specific masking before
calling it. The recorder adds pointer markers, stops capture, and publishes the
MP4 after a full decode check. The E2E continues to own its fixture, window, and
assertions.

### Record A Renderer Journey

1. **Prepare the run.** Resolve the Electron and renderer builds, backend
   origin, scenario, viewport, and artifact paths. Use the isolated launch
   defaults above. For a before/after comparison, replay the same scenario with
   equivalent data, locale, viewport, and fault conditions in fresh profiles.
2. **Start the renderer.** The recording command starts the Desktop renderer
   on loopback and points it at the selected backend. When starting your own
   Vite server, use `apps/web` as its working directory so Tailwind resolves the
   Web styles. Verify the actual renderer origin and a styled, actionable
   control before recording or submitting credentials.
3. **Start capture before the first action.** For login, load credentials in
   the runner, prefill the form, and mask the email and password before
   recording. Keep credential values out of child-process environments,
   action annotations, and evidence. Use Playwright locators to click the
   visible controls. Optional `page.screencast.showActions()` markers can make
   the clicks easier to follow after credential entry.
4. **Assert the result and stop capture.** For Login → Home → Podcasts, verify
   the real login response, wait for Home, click the visible Podcasts tab,
   and wait for the Podcast library content or empty state. Leave the result
   visible briefly in the video. Stop the screencast before closing Electron,
   then close the owned server and remove the temporary profiles.
5. **Verify and deliver.** Export MP4, check its metadata, decode the entire
   file, and inspect frames for the first action, transition, and final state.
   Save a receipt with the builds, target environment, observed checkpoints,
   and verified video path. Follow the shared [visual evidence checks](visual-automation-verification.md).

Wrap the scenario's awaited actions when the Electron page is ready.

```js
await recordPage(page, videoPath, () => runScenario(page));
```

For a manually captured `capture.webm`, run these commands in the artifact
directory after the screencast closes.

```powershell
ffmpeg -nostdin -v error -xerror -i capture.webm -vf "pad=ceil(iw/2)*2:ceil(ih/2)*2" -c:v libx264 -pix_fmt yuv420p -movflags +faststart capture.mp4
ffprobe -v error -show_entries format=duration,size:stream=codec_name,width,height capture.mp4
ffmpeg -nostdin -v error -xerror -i capture.mp4 -map 0 -f null -
```

### Capture Windows Native UI

For native menus, system dialogs, and window behavior, use FFmpeg `gdigrab` in
an interactive Windows session. Capture a desktop region that includes the
popup. Use Windows input for the native controls and Playwright for renderer
steps. Native input requires the target window's foreground focus. Verify that
the popup, action, and result all appear in the exported video.

### Capture Startup Network Evidence

Attach the listener through `webContents.debugger` and await `Network.enable`
before the first `loadURL` when the journey needs startup evidence. Playwright
listeners added after `firstWindow()` begin coverage when installed. Instrument
requests from the Electron main process or backend sidecar at their source when
they matter to the scenario.

Use the request timeline's clock for the capture start and action checkpoints.
For authenticated runs, retain only allowlisted request paths or route
patterns, methods, relative timestamps, durations, and status codes. Verify
that the expected initial document and bootstrap requests are present before
labeling the evidence as a startup capture. Save it beside the video and
receipt.

## Command Pattern

Fast fixture example:

```powershell
pnpm build && node scripts/<feature>-fixture.e2e.mjs
```

Full-page example:

```powershell
pnpm --filter @noquitlingo/web build && pnpm build && node scripts/<feature>-full-page.e2e.mjs
```

Performance probe example:

```powershell
pnpm --filter @noquitlingo/desktop diagnose:route-performance -- scripts/<scenario>.mjs
```

Keep these as separate package scripts so fast gates and release/nightly gates can choose the right layer intentionally.
