# Storybook Playbook

This playbook explains how to run and verify the LumoraLingo Storybook review surfaces.

Storybook is a development-only design review surface. Stories should import real app components and generated design-token outputs. Do not create story-only palettes or copy production styles into stories.

For cross-platform batch visual acceptance, use the [Visual Automation Verification](visual-automation-verification.md) contract for manifests, semantic gates, diagnostics, and artifact validation. This playbook keeps only Storybook-specific runtime and story-selection details.

## Surfaces

| Surface          | Location                                                | Runtime                                                                               |
| ---------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Web Storybook    | `apps/web/.storybook`, `apps/web/src/stories`           | Independent Storybook web server on port `6006`                                       |
| Mobile Storybook | `apps/mobile/.rnstorybook`, `apps/mobile/src/storybook` | React Native Storybook inside the Expo dev client, without on-device controls/actions |

## Theme Review Contract

Theme stories must use the production theme scopes and generated theme outputs. Do not create Storybook-only colors.

- Web has an interactive theme toolbar for exploratory review and explicit Light/Dark story parameters for deterministic captures. `Foundations/Themes` renders the Web/Desktop Neutral palette with real cards, controls, and retained domain accents; `Foundations/Tokens` labels resolve Web-target values rather than unqualified token metadata.
- Web preview must await `initializeWebI18n` with an explicit fixture locale and `storage: null` / `document: null`, then wrap all stories in the production `I18nProvider` using that same runtime, with `dir` and `lang` on the outer theme scope. This also initializes imperative error-feedback mappers; a React-only translator can leave their notice body empty even when buttons are localized. Directional Tailwind variants (including closed swipe rails) require an explicit direction ancestor. Do not rely on the normal app bootstrap or render `useI18n` consumers before initialization. A successful static build or PNG capture is not proof of rendering: check semantic content and console/page errors before accepting screenshots.
- Mobile has no on-device Controls panel, so visually accepted theme states need explicit Light and Dark story IDs. `Foundations/Themes` includes production neutral actions, disabled/loading controls, and interactive collection filters through `ControlsLight` / `ControlsDark`.
- A scoped theme changes semantic CSS/NativeWind variables and the corresponding generated RN token/style map together.
- Storybook proves palette, contrast, and reusable component presentation. Persistence, startup paint, system chrome, Electron `nativeTheme`, and native splash behavior require platform tests.

## Current Coverage

Storybook is intentionally biased toward standalone, presentational, and fixture-friendly components. Full route views that require Auth, live API calls, router loaders, media stores, or native playback services should be represented through extracted child surfaces first.

Current Web coverage includes:

- Foundations: generated Light/Dark theme matrix, token matrix, and typography.
- Components: UI controls, surfaces, cover overlay action states, podcast cover/swipe controls, podcast episode list states, Podcast Player playing/recovering/failed states, and AUI learning cards.
- Patterns: source cards, nav/source subscription chrome, content-upload Orbit drag targets, picker actions, compact current-file progress, neutral unsupported-selection feedback, completion, partial success, and failure recovery, client-cache settings and clear outcomes, reading source/detail panels including learning-migration blockers, reading loading/recovery states, reading sentence highlights, reading lookup/review panels, reading TOC/confirm dialog, dictionary result and cache-retry notices, player toolbar/panels, review hub loading/failure states, practice flow, performance skeletons/widgets/retained-data warnings, audiobook/comic player shells including retained-content failures, auth entry states, library collection cards and retained-shelf alerts, AI organizer states, podcast grouped favorites and list shells, application/device-only/audio recovery, Weak Points initial/load-more failures, actionable notifications, destructive confirmation states, and Voice Lab TTS/conversation pipeline states with milestone-only logs.

Current Mobile coverage includes:

- Foundations: generated Light/Dark theme matrix plus RN colors, spacing, radius, surfaces, status, and shadows.
- Components: mobile surfaces/controls, native notice and dialog feedback states, cover overlay action states, Learning Settings controls, podcast artwork/cards, podcast detail episode rows, podcast player controls, unified player panels, unified article list states, and dictionary/inspector modal pieces.
- Patterns: learning cards, content-upload picker, active/completed/partial/failure cards, unsupported-selection feedback, and Sources-tab indicators, client-cache settings and clear outcomes, source subscription/discovery/shelf states including retained-shelf refresh failures, AI organizer states, native reading loading/recovery states, native reading sentence highlights including CJK/Latin boundaries, native reading renderer, native reading toolbar/page/image chrome, reading lookup/TOC/review sheets, Sentence Study completion loading/ready/failure states, login and saved-account states including expanded scrolling layouts, review hub cards and extracted loading/failure notices, performance skeletons/widgets/retained-data warnings, podcast home/playlists/review states, podcast grouped favorites, podcast subscription import partial/fatal/refresh outcomes, podcast playback recovery dialogs, audiobook library initial/retained-refresh states, visual reading library cards, and nav home loading skeletons.

Additional recovery coverage includes Web dictionary import capability, validation,
job progress, cancellation, partial success and rebuild states; PDF annotation
notices and status markers; podcast discovery loading, empty, rejected and busy
requests; and neutral canceled uploads and insecure-source download feedback on
both platforms. Mobile also covers comic OCR queued/ready/cancelled outcomes,
audiobook resolving/playing/filtered-empty states, podcast clip-plan save states,
and dictionary conversation thinking, streaming and retained-answer failures.

Transient feedback needs a directly selectable story whose state remains visible
until an explicit interaction. Use the real presentational notice/dialog or the
existing indefinite lifetime of an actionable toast; do not change production
timeouts or patch global timers. Provide per-mount local recovery and reset or
replay controls. Dialogs and sheets must close through their real controls and
be reachable again after dismissal. Keep busy controls disabled until an explicit
fixture action supplies a result. These fixtures do not prove API persistence or
native overlay rendering.

Known intentional gaps:

- Web full `AppTopNav` is still not directly storied because it depends on private Auth context and router state. The extracted tab chrome is covered.
- Web full auth routes, podcast route views, audiobook library route, comic library route, and weak-points full route still need provider/API mocking or deeper presentational extraction. Current stories cover fixture-friendly entry/list/library surfaces, Podcast Player recovery, and Voice Lab presentation states first.
- Mobile full `ReviewHubScreen`, `PodcastHomeScreen`, hooked dictionary/sentence inspector modals, and full visual-reading screens are store/router/API coupled. Extracted child cards, loading surfaces, retained-data notices, and retry panels are covered first; Login, AI organizer, and Reading Review presentation surfaces are covered without mounting their routes.
- Mobile comic reader zoom and pan gestures need device or emulator verification because React Native Storybook is not a reliable surface for full-screen native gesture arbitration.
- Mobile on-device Controls and Actions panels are disabled to avoid native package-size impact.
- Native full-page stories should set `parameters.layout: "fullscreen"`; the preview decorator otherwise adds 16 points on every edge for standalone components. Do not judge app-sized page layout inside that padded component canvas.

AI collection organizer stories on both platforms include Comics and Audio prompts,
initial previews and new-item reviews, with explicit Light/Dark variants. They use
the production source-aware titles, examples, metadata rows and neutral item copy;
existing loading, error, degraded and limit stories cover the shared states.

## Audiobook Stories

`Patterns/Web/Audiobook Transcript Picker` and
`Patterns/Mobile/Audiobook Transcript Picker` use the production picker and shared
choices model, with Light/Dark entries for selected/default publications, both
pagination boundaries, empty/loading states, retained rows while saving, load
failure and save conflict. Retry and selection operate on local data; close and
reopen replay the selected scenario while retaining a deliberate local choice.
They do not mount playback or persistence services.

`Prototypes/Audiobook Experience/Web` and
`Prototypes/Audiobook Experience/Mobile` provide isolated states for the
[audiobook RSS design](../plans/2026-09-18-audiobook-rss-unified-audio-experience-plan.md).
They reuse production controls, tokens, and native layout primitives without
calling APIs, persisting state, or playing media. Keep fixtures deterministic,
use the local publisher artwork, and set full-page Mobile stories to
`parameters.layout: "fullscreen"`.

Stories should cover the stable Book Details, chapter, download, playback,
transcript, and Intensive Listening states without duplicating production route
or service logic. They are visual review surfaces, not evidence for offline
admission, exact-byte publication, native background playback, or lock-screen
behavior. Runtime ownership and product invariants belong in
[Audiobook System](audiobook-system.md).

## Coverage Evidence Matrix

Do not require one Storybook entry for every route or implementation file. Match each changed behavior to the smallest review surface that can prove it without duplicating production UI:

| Changed behavior                                        | Required evidence                                                                                   |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Reusable presentational state                           | Storybook story using the real component or an extracted production surface                         |
| Keyboard, focus, accessibility, or interaction contract | Web behavior test or Mobile RNTL test; add a story when the resulting visual state is also distinct |
| Route, store, API, or optimistic-state orchestration    | Behavior or integration test, with an extracted child story only when the presentation is reusable  |
| Critical user journey                                   | Playwright, Maestro, or the matching deterministic E2E layer                                        |
| Native service or Desktop recovery                      | Platform harness/smoke/E2E rather than a fabricated Storybook implementation                        |
| Sanitization, diagnostics, or non-disclosure boundary   | Logic/contract test with intentionally sensitive fixture input                                      |

A UI release is Storybook-complete when every reusable, visually distinct loading, empty, failure, retained-work, retry, busy, cancellation, and partial-success state is either represented by a real story or explicitly classified into a more appropriate row above. Import reachability alone is not state coverage. Keep route-only and native-service gaps listed under **Known intentional gaps** instead of copying their markup into story-only components.

## Root Commands

```powershell
pnpm storybook:web
pnpm storybook:web:build
pnpm storybook:web:capture
pnpm storybook:web:capture:running
pnpm storybook:mobile
pnpm storybook:mobile:preflight
pnpm storybook:mobile:capture
pnpm storybook:mobile:capture:catalog
pnpm test:storybook
```

`pnpm storybook:web` starts the Web Storybook dev server:

```text
http://localhost:6006
```

Use it for day-to-day Web component, token, desktop viewport, and mobile viewport review.

`pnpm storybook:web:build` builds the Web Storybook static output into `apps/web/storybook-static`. Use it before submitting Storybook changes to verify the production Storybook build.

`pnpm storybook:web:capture` builds Web Storybook, enumerates its runtime
`index.json`, and captures every registered story with Playwright. It writes
full-resolution PNGs and `summary.json` under the OS temporary directory unless
`--output` is supplied.

`pnpm storybook:web:capture:running` skips the build and talks to an already
running Storybook. Pass `--base-url` for a custom port or host; this is useful
for quick group listings and small review batches.

`pnpm storybook:mobile` starts the Expo/Metro dev server with Storybook enabled. It does not build or install the Android/iOS app. Use it after a Storybook-enabled dev client is already installed.

`pnpm storybook:mobile:preflight` probes the Argent command capabilities, target
device, ADB state and reverse mapping when applicable, Metro, the connected JS
runtime, and the live Storybook index without taking screenshots. `pnpm
storybook:mobile:capture` runs the same preflight and only starts capture when
all required checks pass.

`pnpm storybook:mobile:capture:catalog` is the one-command, full-catalog
workflow. It starts an owned Storybook Metro when necessary, opens the installed
dev client and Design System route, captures the live index, resumes after
bounded ADB/Metro failures, and writes screenshots into stable business-area and
scenario folders. Use the lighter commands when local runtime state must remain
strictly non-mutating.

`pnpm test:storybook` runs the explicit Storybook automation guardrail: Web `build-storybook` plus Mobile generated requires freshness checking. It is intentionally separate from `pnpm test:ci`.

## Web Workflow

Start Web Storybook:

```powershell
pnpm storybook:web
```

Open:

```text
http://localhost:6006
```

Review desktop and mobile layouts through the Storybook viewport toolbar.

The Web Settings page shows a development-only `Design System` button when the normal Web app runs in Vite dev mode. That button only opens `localhost:6006`; it does not start Storybook for you.

Start the normal Web app separately if needed:

```powershell
pnpm --filter @lumoralingo/web dev
```

## Web Batch Capture

The default batch captures every `type: "story"` entry at the repository desktop
viewport (`1440x1024`) using full-page screenshots:

```powershell
pnpm storybook:web:capture
```

The runner uses one structured Storybook URL per entry, waits for the preview
render state, fonts, and images, records console/page/request diagnostics, and
validates each PNG signature and dimensions. It preserves successful artifacts
when another story fails, records failed IDs in `retryStoryIds`, and exits
nonzero after writing `summary.json`.

Useful bounded variants are:

```powershell
pnpm storybook:web:capture -- --viewport mobile
pnpm storybook:web:capture -- --viewport-only
pnpm storybook:web:capture -- --story-prefix patterns-web-reading-
pnpm storybook:web:capture -- --include-docs
pnpm storybook:web:capture -- --limit 3 --output C:\Temp\lumora-storybook
pnpm storybook:web:capture -- --list-groups
pnpm storybook:web:capture -- --list-groups --json
pnpm storybook:web:capture -- --list-stories --group "Patterns/Web/Reading Recovery States"
pnpm storybook:web:capture -- --list-stories --json --story-prefix patterns-web-reading-
pnpm storybook:web:capture -- --story-id patterns-web-reading-recovery-states--service-failure
pnpm storybook:web:capture -- --group "Patterns/Web/Reading Recovery States"
pnpm storybook:web:capture -- --group "Patterns/Web/Reading Recovery States" --group Foundations
```

The parser accepts the standalone `--` used by PowerShell/pnpm and Linux shells.
Use `pnpm storybook:web:capture:running -- --base-url http://127.0.0.1:6006`
to reuse a running Storybook without rebuilding. The default artifact path is
outside the repository and is derived from Node's `os.tmpdir()`, so the same
command works on Windows, macOS, and Linux. An explicit output directory must
be empty so artifacts from an earlier run cannot be mistaken for current
results.

Story groups come from the Storybook entry `title`, not from the source
filesystem directory. `Patterns/Web` includes titles beneath that slash-delimited
path, including `Patterns/Web/Reading Recovery States`. A space is not a path
separator: `Patterns/Web/Reading` does not select `Reading Recovery States`.
Use `--list-groups --json` when another script
needs the stable group paths and story/doc counts. Listing does not create a
screenshot output directory. Use `--list-stories` to print the exact selected
IDs, title, story name, and entry type before capture; `--story-id` is
repeatable when a reviewed list is more precise than a whole group. The
group list includes selectable parent paths and counts matching descendants.
The commands are shell-neutral; the examples use PowerShell path syntax only
where a Windows output directory is shown.

## Web Environment Rules

Web uses two separate environment checks:

| Check                              | Where                     | Purpose                                                                  |
| ---------------------------------- | ------------------------- | ------------------------------------------------------------------------ |
| `import.meta.env.DEV`              | Browser code              | Show development-only app UI such as the Settings `Design System` button |
| `process.env.STORYBOOK === "true"` | `apps/web/vite.config.js` | Detect the Storybook process and disable the app PWA plugin              |

The Web Storybook package scripts set `STORYBOOK=true`:

```json
"storybook": "cross-env STORYBOOK=true storybook dev -p 6006",
"build-storybook": "cross-env STORYBOOK=true storybook build"
```

The PWA plugin must stay disabled in Storybook so Storybook does not register the app service worker or get affected by app caching.

## Mobile Workflow

Mobile Storybook runs inside the native app and needs Metro, not a `localhost:6006` Storybook website.

If the Storybook-enabled dev client is already installed, start Metro with Storybook enabled:

```powershell
pnpm storybook:mobile
```

Then open the app and navigate to:

```text
Settings -> Design System
```

If the dev client is not installed, or if native dependencies changed, build/install it first:

```powershell
pnpm --filter @lumoralingo/mobile storybook:android
```

For iOS:

```powershell
pnpm --filter @lumoralingo/mobile storybook:ios
```

After the app is installed, day-to-day Storybook review normally only needs:

```powershell
pnpm storybook:mobile
```

## Mobile Argent Batch Visual Review

Use this workflow when a developer explicitly requests local visual acceptance
across several Mobile stories. It is a device-review aid, not a CI gate, and does
not replace `pnpm test:ci`, `pnpm test:storybook`, or Maestro regression flows.

Argent makes the review fast by selecting stories through the running Storybook
channel instead of tapping through the on-device sidebar for every state. The
workflow still uses Storybook's normal selection event, so the previous story is
unmounted and the selected story is rendered through the same path as a sidebar
selection. Before saving each PNG, the runner verifies that Storybook reports the
requested story as the active selection.

### One-command Full Catalog

For the normal complete review, run:

```powershell
pnpm storybook:mobile:capture:catalog
```

The command uses the live Storybook index as the expected set and fails closed
when `apps/mobile/scripts/storybook-catalog-taxonomy.json` does not classify a
story title. Checked-in category folders and generated paths are ASCII-only. By
default, artifacts are written to a timestamped
`LumoraLingo-Mobile-Storybook-*` folder on the Desktop, with an OS-temp fallback
when no Desktop directory exists.

The catalog runner:

1. Reuses a healthy Metro on the requested port, or starts and later stops its
   own Storybook-enabled Metro.
2. Discovers a phone/tablet through Argent, cross-checks an empty Android result
   against bounded ADB discovery, and only restarts the shared ADB daemon after a
   bounded probe proves that the daemon itself is unresponsive.
3. Saves the selected Android device's screen timeout, stay-awake value, and
   relevant reverse state; wakes the device, configures Metro reverse, and opens
   the dev-client and Design System links.
4. Captures only pending Story IDs into immutable `_attempts` directories and
   promotes valid PNGs into `<business-area>/<scenario>/screenshots`.
5. On a lost transport/runtime, relaunches the dev client against a healthy
   Metro instead of restarting it. It restarts an owned Metro only when Metro is
   unavailable, reports `EMFILE`, or fails Storybook capability validation; a
   restart waits for the retiring endpoint to disappear and the replacement to
   become stably ready. Transient recovery-setup failures consume the bounded
   recovery budget instead of aborting after the first failed setup.
6. Restores command-owned Android settings/reverse changes, closes a dev client
   that would otherwise be stranded on command-owned Metro, and stops only Metro
   processes that it started.

A completed catalog includes `index.html`, `artifact-index.json`,
`verification.json`, `catalog-manifest.json`, per-category/per-scenario
summaries, raw attempt summaries, diagnostics/Metro logs, and deterministic SVG
contact sheets. PNG signatures, dimensions, hashes, expected IDs, and optional
trees are machine-checked. Semantic content and visual acceptance remain manual:
open `index.html`, inspect every contact sheet, and open full-resolution PNGs for
ambiguous tiles.

Useful bounded or resumable variants are:

```powershell
pnpm storybook:mobile:capture:catalog -- --limit 3
pnpm storybook:mobile:capture:catalog -- --device emulator-5554
pnpm storybook:mobile:capture:catalog -- --group "Patterns/Mobile/Reading Recovery States"
pnpm storybook:mobile:capture:catalog -- --trees --screen-idle
pnpm storybook:mobile:capture:catalog -- --output C:\Temp\mobile-catalog
pnpm storybook:mobile:capture:catalog -- --output C:\Temp\mobile-catalog --resume
pnpm storybook:mobile:capture:catalog -- --max-recoveries 7
```

Resume requires the same absolute output path and validates the live Storybook
IDs/titles and taxonomy within the original recorded selection (groups, prefix,
explicit IDs and limit). Resume flags do not redefine that scope. An added story
in a full or group selection invalidates resume; unrelated additions outside an
explicit-ID or bounded selection do not. It preserves the original scale/tree
artifact contract, revalidates canonical files, and returns missing or corrupt
artifacts to the pending queue. If the selected index or taxonomy changed, start
a new output directory rather than mixing evidence sets. A reused external Metro is never restarted or
stopped; if it fails, restart it explicitly and resume the catalog.

### Lightweight Automated Preflight And Capture

Run the non-mutating preflight before a bounded batch or when setup is uncertain:

```powershell
pnpm storybook:mobile:preflight
```

The runner is capability-gated rather than version-gated. A reported Argent
version is recorded for diagnostics when the installed CLI exposes one, but it
is never used as a minimum-version or compatibility gate. Treat the installed
CLI's `argent run <tool> --help` output and real `--json` responses as
authoritative; checked-in skill examples may lag behind the installed CLI.

The preflight checks, in order:

1. `argent` is on `PATH`; its reported version is optional and recorded only for
   diagnostics.
2. Argent discovers a ready non-TV Android/iOS target, or reports the exact
   `boot-device --avdName` command for an available stopped AVD. If Argent's
   Android branch is unexpectedly empty after a wireless disconnect, preflight
   cross-checks ADB, retries Argent once, and reports an `ADB fallback` warning
   before using a serial that ADB proved ready.
3. Android targets are authorized in ADB, awake, and unlocked; a missing Metro
   reverse is reported with the exact `adb -s ... reverse` command but remains
   a warning until the runtime connectivity check runs. If the device does not
   expose a recognizable keyguard state, the runner prints a manual check. iOS
   lock/visibility state is always reported as a manual check because the
   cross-platform CLI does not expose an equally reliable probe.
4. Metro responds on the requested port.
5. Argent `debugger-status` reports a connected runtime for the selected device.
6. The runtime exposes both the Storybook channel and live story index.

The runner cannot infer whether every fixture is free of private/live data or
which phase of a time-based story is the intended evidence. It prints these as
manual checks instead of claiming they passed.

Capture all registered Mobile stories after preflight passes:

```powershell
pnpm storybook:mobile:capture
```

Useful options are:

```powershell
pnpm storybook:mobile:preflight -- --device emulator-5554
pnpm storybook:mobile:capture -- --story-prefix patterns-mobile-reading-
pnpm storybook:mobile:capture -- --limit 3 --trees --screen-idle
pnpm storybook:mobile:capture -- --output C:\Temp\lumora-mobile-storybook
pnpm storybook:mobile:capture -- --selection-timeout-ms 30000
pnpm storybook:mobile:capture -- --list-groups
pnpm storybook:mobile:capture -- --list-groups --json
pnpm storybook:mobile:capture -- --list-stories --group "Patterns/Mobile/Reading Recovery States"
pnpm storybook:mobile:capture -- --list-stories --json --story-prefix patterns-mobile-reading-
pnpm storybook:mobile:capture -- --story-id patterns-mobile-reading-recovery-states--loading
pnpm storybook:mobile:capture -- --group "Patterns/Mobile/Reading Recovery States"
pnpm storybook:mobile:capture -- --group "Patterns/Mobile/Reading Recovery States" --group Foundations
```

The lightweight `storybook:mobile:capture` runner does not boot a device,
install/rebuild the dev client, start Metro, unlock a device, change ADB reverse
mappings, or navigate to the Design System route. The catalog command automates
the safe subset of those actions but still cannot install a missing dev client
or unlock a secure keyguard. Those actions change local state or may take
several minutes, so lightweight runner failures print the next command or
visible action and stop before screenshot capture. The
runner uses argument-safe process spawning on Windows and requires an explicit
output directory to be empty. After emitting the normal Storybook selection
event, it polls the active story and requires two consecutive reads of the
requested ID before saving a screenshot; `--selection-timeout-ms` bounds this
wait for slow or still-busy fixtures. If Argent reports a lost CDP/Metro
connection, the runner stops the batch, records the already captured stories and
the number skipped, writes explicit `skipped` artifact records plus
`retryStoryIds`, and prints a restart/preflight command instead of retrying every
remaining story against a dead runtime.

Mobile group listing performs the normal non-capturing preflight first, then
reads title metadata from the live Storybook index. It does not take screenshots
or create an output directory. `--group` is repeatable and selects the union of
the requested groups and their descendants; `--json` is valid only with
one listing option (`--list-groups` or `--list-stories`). `--list-stories`
prints the final filtered set, and `--story-id` is repeatable for exact
selection. Group listings include selectable parent paths with descendant
counts. If a runtime exposes IDs but no title metadata, preflight keeps
ID/prefix capture available and prints a warning that group listing/filtering is
not reliable.

### Lightweight Runner Preconditions

Before collecting evidence with `storybook:mobile:capture`:

1. Start Storybook Metro with `pnpm storybook:mobile`.
2. Open the Storybook-enabled dev client and navigate to
   `Settings -> Design System` at least once.
3. Confirm that the current Argent CLI and `adb` are on `PATH`, then run
   `pnpm storybook:mobile:preflight`. A direct `argent run list-devices --json`
   is useful diagnostic output, but preflight is authoritative for this workflow
   because it detects the transient empty-list failure against ADB. `argent
--version` is optional diagnostic information, not a compatibility
   requirement.
4. Keep fixtures deterministic. Do not point this workflow at authenticated
   routes, live APIs, native media services, or screens containing private user
   data.
5. Create a timestamped output directory outside the repository. Screenshots and
   accessibility trees are local review artifacts unless the user explicitly
   asks to commit them.

A PowerShell setup shape is:

```powershell
$deviceId = "<argent-device-id>"
$port = 8081
$outDir = Join-Path $env:TEMP (
  "lumoralingo-storybook-argent\" + (Get-Date -Format "yyyyMMdd-HHmmss")
)
New-Item -ItemType Directory -Force -Path "$outDir\screenshots" | Out-Null
New-Item -ItemType Directory -Force -Path "$outDir\trees" | Out-Null
New-Item -ItemType Directory -Force -Path "$outDir\contact-sheets" | Out-Null

argent run debugger-connect --device_id $deviceId --port $port --json
```

Use the stable device ID returned by `argent run list-devices` for both
`--device_id` and `--udid` arguments.

The commands in this playbook are reference examples. Treat the installed CLI's
`argent run <tool> --help` output as authoritative, and update this playbook only
when the repository wrapper's capability contract changes.

### Preflight The Storybook Runtime

The React Native Storybook runtime exposes the story index and channel through
`globalThis.view` in the supported dev client. The index entries may be a plain
object or a map-like value depending on the installed Storybook runtime, so the
repository runner checks the capability and normalizes both shapes before a
batch:

```powershell
argent run debugger-evaluate `
  --device_id $deviceId `
  --port $port `
  --expression "(() => { const entries = globalThis.view?._storyIndex?.entries; const storyIds = entries && typeof entries.keys === 'function' ? Array.from(entries.keys()) : entries && typeof entries === 'object' ? Object.keys(entries) : []; return { hasChannel: typeof globalThis.view?._channel?.emit === 'function', hasStoryIndex: Boolean(entries && typeof entries === 'object'), storyIds, currentStoryId: globalThis.view?._preview?.currentSelection?.storyId ?? null }; })()" `
  --json
```

Stop if either capability is false. Do not silently fall back to a partial batch.
Use visible Storybook navigation until the installed runtime exposes the required
capabilities.

List all registered story IDs from the running app:

```powershell
$indexResult = argent run debugger-evaluate `
  --device_id $deviceId `
  --port $port `
  --expression "(() => { const entries = globalThis.view._storyIndex.entries; return entries && typeof entries.keys === 'function' ? Array.from(entries.keys()) : Object.keys(entries); })()" `
  --json |
  ConvertFrom-Json

$storyIds = @($indexResult.result)
$storyIds | Where-Object { $_ -like "patterns-mobile-*" }
```

Prefer an explicit reviewed list or a narrow title prefix over blindly capturing
every registered story. Explicit lists make special waits and before/after pairs
visible in review history.

### Select Stories Through The Channel

Select a story with the same core event used by Storybook navigation:

```powershell
$storyId = "patterns-mobile-login--expanded-panels-long-page"
$expression = "globalThis.view._channel.emit('setCurrentStory',{storyId:'$storyId',viewMode:'story'}); 'selected'"

argent run debugger-evaluate `
  --device_id $deviceId `
  --port $port `
  --expression $expression `
  --json
```

Only use story IDs discovered from the running story index. Generated Storybook
IDs contain safe lowercase letters, digits, and hyphens; do not interpolate
arbitrary user input into the JavaScript expression.

Do not use either of these shortcuts:

- `globalThis.view._setStory(...)`: it bypasses required render context and can
  fail with errors such as `prevMountedDecorators` being undefined.
- `selectionStore.setSelection(...)` by itself: it can update selection state
  without causing the preview to render the new story.

After a failed private-runtime experiment, restore a clean renderer before
continuing:

```powershell
argent run debugger-reload-metro --device_id $deviceId --port $port
```

### Capture Loop

Keep the capture list local and explicit. Give each story a stable artifact name
and a bounded wait:

```powershell
$stories = @(
  @{
    Id = "patterns-mobile-native-reading-sentence--long-unspaced-cjk"
    Name = "cjk-long"
    WaitMs = 1200
  },
  @{
    Id = "patterns-mobile-login--expanded-panels-long-page"
    Name = "login-expanded-long"
    WaitMs = 1200
  }
)

foreach ($story in $stories) {
  $expression = "globalThis.view._channel.emit('setCurrentStory',{storyId:'$($story.Id)',viewMode:'story'}); 'selected'"
  argent run debugger-evaluate `
    --device_id $deviceId `
    --port $port `
    --expression $expression `
    --json | Out-Null

  Start-Sleep -Milliseconds $story.WaitMs

  # Selection starts an asynchronous render. Require two consecutive reads of
  # the requested ID before saving evidence.
  $settledReads = 0
  for ($attempt = 0; $attempt -lt 150 -and $settledReads -lt 2; $attempt++) {
    $current = argent run debugger-evaluate `
      --device_id $deviceId `
      --port $port `
      --expression "globalThis.view?._preview?.currentSelection?.storyId ?? null" `
      --json | ConvertFrom-Json
    if ($current.result -eq $story.Id) {
      $settledReads++
    } else {
      $settledReads = 0
    }
    if ($settledReads -lt 2) { Start-Sleep -Milliseconds 100 }
  }
  if ($settledReads -lt 2) {
    throw "Story selection did not settle: $($story.Id)"
  }

  argent run describe --udid $deviceId --json |
    Set-Content -Encoding utf8 "$outDir\trees\$($story.Name).json"

  argent run screenshot `
    --udid $deviceId `
    --scale 1 `
    --includeImageInContext false `
    --out "$outDir\screenshots\$($story.Name).png"
}
```

Use `await-screen-idle` for static states when useful:

```powershell
argent run await-screen-idle --udid $deviceId --timeoutMs 10000 --json
```

Do not require screen-idle success for intentional spinners or continuously
animated states. Use a fixed wait for those stories and record that choice in the
capture list.

For time-based stories, capture each meaningful phase explicitly. For example,
an Applying fixture that settles after six seconds should have one immediate
capture and a second capture after the configured delay. Do not increase one
global sleep until every story becomes slow.

### Interaction Probes

Static screenshots are insufficient for stateful surfaces. Add focused Argent
interactions after the batch capture when the component naturally supports them:

- close a native Modal and confirm Storybook navigation or the story trigger is
  reachable again;
- tap the trigger and confirm the surface reopens;
- expand representative rows and scroll to the end of the content;
- confirm fixed footers and safe-area actions remain visible while body content
  scrolls;
- wait for locked async states to reach a dismissible result;
- inspect the Storybook Tools overlay and fullscreen affordances for collisions
  with story controls.

Use `argent run describe` before tapping. Derive normalized tap coordinates from
the reported element bounds instead of keeping device-specific pixel positions.

A native Modal can cover the entire Storybook UI. The story fixture must own a
real close transition back to `{ phase: "closed" }`; automation cannot compensate
for a fixture that leaves a Modal permanently mounted.

### Evidence And Error Review

Collect a debugger log baseline before the batch and compare it with the final
registry:

```powershell
argent run debugger-log-registry --device_id $deviceId --port $port
```

Only attribute new entries to the batch. A known error from an earlier failed
experiment is not evidence of a current story failure, but it should be called out
rather than hidden.

Search captured trees for redbox and render-failure text, then inspect the images
for conditions that accessibility data cannot prove:

- blank or stale stories;
- clipped text and long-word overflow;
- overlapping controls;
- unstable fixed footers or unsafe bottom insets;
- unreachable close, cancel, retry, or trigger actions;
- incorrect CJK/Latin wrapping and highlight boundaries;
- loading, disabled, error, and settled states that are visually indistinguishable.

### Contact Sheets And Before/After Comparisons

Use two different image artifacts:

- A batch contact sheet answers "did every state render correctly?" Group related
  stories together, keep deterministic filename order, and put the story name
  above each screenshot.
- A before/after comparison answers "did this fix solve the observed defect?"
  Use two columns with Before on the left and After on the right. Put one defect
  per row so several fixes can be reviewed in one image.

Capture the Before image before editing. For every pair, keep the same device,
orientation, Storybook story ID, viewport, screenshot scale, wait, interaction,
and scroll position. Preserve the original PNGs and let the compositor normalize
only the display cell size. Do not compare differently cropped states or imply
pixel equivalence when the setup changed.

The comparison sheet should include short labels inside the image and should be
written under the same timestamped output directory as the source screenshots.
At handoff, report the final contact sheet or comparison sheet using its absolute
path. Do not make the user reconstruct paths from an Argent temporary-media
message.

### Local Script Contract

The repository wrapper keeps this interface small:

- input: Argent device ID, Metro port, empty output directory, story prefix,
  repeatable exact story IDs or Storybook title groups, optional story limit,
  screenshot scale, initial post-selection wait, and a bounded
  selection-settle timeout;
- output: deterministic `screenshots`, optional `trees`, and `summary.json`
  paths under an explicit directory or the OS temporary directory;
- behavior: preflight runtime capabilities, list groups or the exact selected
  story set without capturing, filter by IDs/prefix/title groups, fail on
  unknown story IDs, use only `setCurrentStory`, wait for two consecutive reads
  of the requested active story, and preserve partial artifacts on failure;
- scope: local developer acceptance only, never a required CI dependency;
- dependencies: a current Argent CLI exposing the required tools and structured
  JSON contract, plus the platform SDK; declare any future image compositor
  directly instead of relying on a transitive package or an unrecorded global
  executable.

Keep scenario-specific taps and waits outside this batch runner in a small,
reviewed flow. Do not build a generic visual-test DSL, screenshot-diff service,
or second Storybook framework around this workflow.

## Mobile Environment Rules

Mobile Storybook is explicit opt-in and requires both flags:

```text
STORYBOOK_ENABLED=true
EXPO_PUBLIC_STORYBOOK_ENABLED=true
```

The scripts set both flags:

```json
"storybook": "cross-env STORYBOOK_ENABLED=true EXPO_PUBLIC_STORYBOOK_ENABLED=true expo start --dev-client --lan",
"storybook:android": "cross-env STORYBOOK_ENABLED=true EXPO_PUBLIC_STORYBOOK_ENABLED=true expo run:android",
"storybook:ios": "cross-env STORYBOOK_ENABLED=true EXPO_PUBLIC_STORYBOOK_ENABLED=true expo run:ios"
```

`STORYBOOK_ENABLED` controls Metro/build-time Storybook inclusion. `EXPO_PUBLIC_STORYBOOK_ENABLED` controls runtime app UI such as the Settings row and guarded debug route.

Normal Mobile development uses:

```powershell
pnpm --filter @lumoralingo/mobile dev
```

That normal command should not show the `Design System` entry and should not load Storybook.

## Mobile Package-Size Boundary

Mobile Storybook intentionally does not use `@storybook/addon-ondevice-controls` or `@storybook/addon-ondevice-actions`.

Reason: the full React Native Storybook UI has native peer dependencies, and the controls/actions add-ons add more native UI dependencies such as `@react-native-community/datetimepicker` and `@react-native-community/slider`. Expo autolinking can include direct app native dependencies in release builds even when Storybook is hidden behind development flags. Keeping Mobile Storybook as a visual review surface avoids adding those native packages to production Android/iOS binaries.

Guardrails:

- `apps/mobile/src/utils/noExpoAvDependency.test.ts` checks that the Mobile package does not keep the on-device Storybook add-ons or their native UI packages as direct app dependencies.
- `@gorhom/bottom-sheet` can still appear in `pnpm-lock.yaml` as a dev-only peer of `@storybook/react-native` / `@storybook/react-native-ui`; that is acceptable only if Android/iOS autolinking does not include it in the app dependency graph.
- Verify autolinking when changing Mobile Storybook dependencies:

```powershell
pnpm --filter @lumoralingo/mobile exec expo-modules-autolinking react-native-config --platform android --json
pnpm --filter @lumoralingo/mobile exec expo-modules-autolinking react-native-config --platform ios --json
```

The output must not include `@gorhom/bottom-sheet`, `@react-native-community/datetimepicker`, or `@react-native-community/slider` unless the release binary impact has been explicitly accepted.

Current Mobile Storybook trade-off:

- Supported: story browsing, visual design review, generated token review, component state examples rendered as explicit stories.
- Not supported: on-device Controls panel and Actions panel.

To restore on-device controls/actions later, make it an explicit production-size decision:

1. Add the packages back:

```powershell
pnpm --filter @lumoralingo/mobile add -D @storybook/addon-ondevice-controls @storybook/addon-ondevice-actions
pnpm --filter @lumoralingo/mobile add @gorhom/bottom-sheet @react-native-community/datetimepicker @react-native-community/slider
```

2. Re-add `deviceAddons` in `apps/mobile/.rnstorybook/main.ts`:

```ts
deviceAddons: [
  "@storybook/addon-ondevice-controls",
  "@storybook/addon-ondevice-actions",
],
```

3. Run:

```powershell
pnpm --filter @lumoralingo/mobile storybook-generate
```

4. Update or remove the package-size guard in `apps/mobile/src/utils/noExpoAvDependency.test.ts` only after accepting the release binary impact or adding a proven production autolinking exclusion.

5. Verify release package size before and after the change.

## Mobile Story Generation

React Native Storybook uses a generated requires file:

```text
apps/mobile/.rnstorybook/storybook.requires.ts
```

Regenerate it after adding, removing, or renaming Mobile stories:

```powershell
pnpm --filter @lumoralingo/mobile storybook-generate
```

Commit the generated file when it changes. Do not hand-edit it.

Check that the committed generated file is fresh without leaving local modifications:

```powershell
pnpm --filter @lumoralingo/mobile storybook:check-generated
```

Mobile fonts are loaded through the normal Expo root in `app/_layout.tsx`. Do not duplicate font loading in `.rnstorybook/preview.tsx` unless Storybook is mounted outside the app root.

## Verification

For Storybook-related changes, run the relevant checks:

```powershell
pnpm lint:design-system
pnpm test:storybook
pnpm --filter @lumoralingo/web build-storybook
pnpm --filter @lumoralingo/web typecheck
pnpm --filter @lumoralingo/web lint
pnpm --filter @lumoralingo/mobile storybook-generate
pnpm --filter @lumoralingo/mobile storybook:check-generated
pnpm --filter @lumoralingo/mobile typecheck
pnpm --filter @lumoralingo/mobile lint:routes
pnpm --filter @lumoralingo/mobile lint:styles
pnpm --filter @lumoralingo/mobile exec vitest run src/utils/noExpoAvDependency.test.ts
pnpm --filter @lumoralingo/mobile exec jest --config jest.config.cjs --runInBand src/navigation/routes.jest.test.ts src/navigation/routeFiles.jest.test.ts
pnpm --filter @lumoralingo/mobile exec vitest run src/features/settings/DesignSystemSettingsRow.test.ts
git diff --check
```

Use the subset that matches the files touched. Always run `storybook-generate` first if Mobile story file names changed.

## Troubleshooting

If the Web Settings button opens a blank or unreachable page, make sure `pnpm storybook:web` is running.

After changing the generated Tailwind preset, restart an already-running Web Storybook server before visual acceptance. It can retain old utility definitions while loading new token variables (for example, turning translucent dark borders opaque). A fresh static Storybook build is another deterministic check; token freshness alone does not prove the running CSS is fresh.

If Mobile Settings does not show `Design System`, make sure Metro was started with `pnpm storybook:mobile` rather than the normal `dev` script.

If Mobile Storybook does not list a new story, run:

```powershell
pnpm --filter @lumoralingo/mobile storybook-generate
```

If Mobile Storybook still does not load after changing native dependencies, rebuild the dev client with `storybook:android` or `storybook:ios`.
