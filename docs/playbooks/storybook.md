# Storybook Playbook

This playbook explains how to run and verify the LumoraLingo Storybook review surfaces.

Storybook is a development-only design review surface. Stories should import real app components and generated design-token outputs. Do not create story-only palettes or copy production styles into stories.

For cross-platform batch visual acceptance, use the [Visual Automation Verification](visual-automation-verification.md) contract for manifests, semantic gates, diagnostics, and artifact validation. This playbook keeps only Storybook-specific runtime and story-selection details.

## Surfaces

| Surface          | Location                                                | Runtime                                                                               |
| ---------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Web Storybook    | `apps/web/.storybook`, `apps/web/src/stories`           | Independent Storybook web server on port `6006`                                       |
| Mobile Storybook | `apps/mobile/.rnstorybook`, `apps/mobile/src/storybook` | React Native Storybook inside the Expo dev client, without on-device controls/actions |

## Current Coverage

Storybook is intentionally biased toward standalone, presentational, and fixture-friendly components. Full route views that require Auth, live API calls, router loaders, media stores, or native playback services should be represented through extracted child surfaces first.

Current Web coverage includes:

- Foundations: generated token matrix and typography.
- Components: UI controls, surfaces, cover overlay action states, podcast cover/swipe controls, podcast episode list states, Podcast Player playing/recovering/failed states, and AUI learning cards.
- Patterns: source cards, nav/source subscription chrome, reading source/detail panels including learning-migration blockers, reading loading/recovery/opening states, reading sentence highlights, reading lookup/review panels, reading TOC/confirm dialog, dictionary result and WordInspector shell states, player toolbar/panels, review hub, practice flow, performance widgets including study-time legend toggles, audiobook/comic player shells, auth entry states, library collection cards and AI organizer states, podcast grouped favorites and list shells, and Voice Lab TTS/conversation pipeline states.

Current Mobile coverage includes:

- Foundations: generated RN colors, spacing, radius, surfaces, status, and shadows.
- Components: mobile surfaces/controls, cover overlay action states, Learning Settings controls, podcast artwork/cards, podcast detail episode rows, podcast player controls, unified player panels, unified article list states, and dictionary/inspector modal pieces.
- Patterns: learning cards, source subscription/discovery/shelf and AI organizer states, native reading loading/recovery states, native reading sentence highlights including CJK/Latin boundaries, native reading renderer, native reading toolbar/page/image chrome, reading lookup/TOC/review sheets, login and saved-account states including expanded scrolling layouts, review hub cards, performance widgets including study-time legend toggles, podcast home/playlists/review states, podcast grouped favorites, audiobook library states, visual reading library cards, and nav home loading skeletons.

Known intentional gaps:

- Web full `AppTopNav` is still not directly storied because it depends on private Auth context and router state. The extracted tab chrome is covered.
- Web full auth routes, podcast route views, audiobook library route, comic library route, and weak-points full route still need provider/API mocking or deeper presentational extraction. Current stories cover fixture-friendly entry/list/library surfaces, Podcast Player recovery, and Voice Lab presentation states first.
- Mobile full `ReviewHubScreen`, `PodcastHomeScreen`, hooked dictionary/sentence inspector modals, and full visual-reading screens are store/router/API coupled. Extracted child cards/panels are covered first; Login, AI organizer, and Reading Review presentation surfaces are covered without mounting their routes.
- Mobile comic reader zoom and pan gestures need device or emulator verification because React Native Storybook is not a reliable surface for full-screen native gesture arbitration.
- Mobile on-device Controls and Actions panels are disabled to avoid native package-size impact.

## Root Commands

```powershell
pnpm storybook:web
pnpm storybook:web:build
pnpm storybook:mobile
pnpm test:storybook
```

`pnpm storybook:web` starts the Web Storybook dev server:

```text
http://localhost:6006
```

Use it for day-to-day Web component, token, desktop viewport, and mobile viewport review.

`pnpm storybook:web:build` builds the Web Storybook static output into `apps/web/storybook-static`. Use it before submitting Storybook changes to verify the production Storybook build.

`pnpm storybook:mobile` starts the Expo/Metro dev server with Storybook enabled. It does not build or install the Android/iOS app. Use it after a Storybook-enabled dev client is already installed.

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
selection.

### Preconditions

Before collecting evidence:

1. Start Storybook Metro with `pnpm storybook:mobile`.
2. Open the Storybook-enabled dev client and navigate to
   `Settings -> Design System` at least once.
3. Confirm that `argent` and `adb` are on `PATH` and that Argent can see the
   target with `argent run list-devices`.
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

argent run debugger-connect --device_id $deviceId --port $port
```

Use the stable device ID returned by `argent run list-devices` for both
`--device_id` and `--udid` arguments.

### Preflight The Storybook Runtime

The current repository-pinned React Native Storybook exposes the story index and
channel through `globalThis.view`. These are version-sensitive runtime seams, so
check them before starting a large capture:

```powershell
argent run debugger-evaluate `
  --device_id $deviceId `
  --port $port `
  --expression "(() => ({ hasChannel: typeof globalThis.view?._channel?.emit === 'function', hasStoryIndex: typeof globalThis.view?._storyIndex?.entries?.keys === 'function', currentStoryId: globalThis.view?._preview?.currentSelection?.storyId ?? null }))()"
```

Stop if either capability is false. Do not silently fall back to a partial batch.
Use visible Storybook navigation until the pinned Storybook runtime is understood
and this playbook is updated.

List all registered story IDs from the running app:

```powershell
$indexResult = argent run debugger-evaluate `
  --device_id $deviceId `
  --port $port `
  --expression "Array.from(globalThis.view._storyIndex.entries.keys())" |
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
  --expression $expression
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
    --expression $expression | Out-Null

  Start-Sleep -Milliseconds $story.WaitMs

  argent run describe --udid $deviceId |
    Set-Content -Encoding utf8 "$outDir\trees\$($story.Name).json"

  $screenshotResult = argent run screenshot --udid $deviceId --scale 0.3
  $savedLine = $screenshotResult |
    Select-String -Pattern '^Saved screenshot: '
  if (-not $savedLine) {
    throw "Argent did not return a screenshot path for $($story.Id)"
  }
  $sourcePath = $savedLine.Line -replace '^Saved screenshot: ', ''
  Copy-Item -LiteralPath $sourcePath `
    -Destination "$outDir\screenshots\$($story.Name).png"
}
```

Use `await-screen-idle` for static states when useful:

```powershell
argent run await-screen-idle --udid $deviceId --timeoutMs 10000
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

If this command loop is later wrapped in a repository script, keep the interface
small:

- input: Argent device ID, Metro port, output directory, story prefix or explicit
  story manifest, screenshot scale, and per-story waits;
- output: deterministic `screenshots`, `trees`, `contact-sheets`, and
  `summary.json` paths;
- behavior: preflight runtime capabilities, fail on unknown story IDs, use only
  `setCurrentStory`, and preserve partial artifacts on failure;
- scope: local developer acceptance only, never a required CI dependency;
- dependencies: declare any image compositor directly instead of relying on a
  transitive package or an unrecorded global executable.

Keep scenario-specific taps and waits in a small manifest. Do not build a generic
visual-test DSL, screenshot-diff service, or second Storybook framework around
this workflow.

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

If Mobile Settings does not show `Design System`, make sure Metro was started with `pnpm storybook:mobile` rather than the normal `dev` script.

If Mobile Storybook does not list a new story, run:

```powershell
pnpm --filter @lumoralingo/mobile storybook-generate
```

If Mobile Storybook still does not load after changing native dependencies, rebuild the dev client with `storybook:android` or `storybook:ios`.
