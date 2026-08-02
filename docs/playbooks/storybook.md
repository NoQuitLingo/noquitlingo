# Storybook Playbook

This playbook explains how to run and verify the LumoraLingo Storybook review surfaces.

Storybook is a development-only design review surface. Stories should import real app components and generated design-token outputs. Do not create story-only palettes or copy production styles into stories.

## Surfaces

| Surface          | Location                                                | Runtime                                                                               |
| ---------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Web Storybook    | `apps/web/.storybook`, `apps/web/src/stories`           | Independent Storybook web server on port `6006`                                       |
| Mobile Storybook | `apps/mobile/.rnstorybook`, `apps/mobile/src/storybook` | React Native Storybook inside the Expo dev client, without on-device controls/actions |

## Current Coverage

Storybook is intentionally biased toward standalone, presentational, and fixture-friendly components. Full route views that require Auth, live API calls, router loaders, media stores, or native playback services should be represented through extracted child surfaces first.

Current Web coverage includes:

- Foundations: generated token matrix and typography.
- Components: UI controls, surfaces, cover overlay action states, podcast cover/swipe controls, podcast episode list states, AUI learning cards.
- Patterns: source cards, nav/source subscription chrome, reading source/detail panels including learning-migration blockers, reading loading/recovery states, reading sentence highlights, reading lookup/review panels, reading TOC/confirm dialog, dictionary result and WordInspector shell states, player toolbar/panels, review hub, practice flow, performance widgets including study-time legend toggles, audiobook/comic player shells, auth entry states, library collection cards, podcast grouped favorites, and podcast list shell states.

Current Mobile coverage includes:

- Foundations: generated RN colors, spacing, radius, surfaces, status, and shadows.
- Components: mobile surfaces/controls, cover overlay action states, Learning Settings controls, podcast artwork/cards, podcast detail episode rows, podcast player controls, unified player panels, unified article list states, and dictionary/inspector modal pieces.
- Patterns: learning cards, source subscription/discovery/shelf states, native reading loading/recovery states, native reading sentence highlights, native reading renderer, native reading toolbar/page/image chrome, reading lookup/TOC sheets, review hub cards, performance widgets including study-time legend toggles, podcast home/playlists/review states, podcast grouped favorites, audiobook library states, visual reading library cards, and nav home loading skeletons.

Known intentional gaps:

- Web full `AppTopNav` is still not directly storied because it depends on private Auth context and router state. The extracted tab chrome is covered.
- Web full auth routes, podcast route views, audiobook library route, comic library route, and weak-points full route still need provider/API mocking or deeper presentational extraction. Current stories cover fixture-friendly entry/list/library surfaces first.
- Mobile full `ReviewHubScreen`, `PodcastHomeScreen`, hooked dictionary/sentence inspector modals, and full visual-reading screens are store/router/API coupled. Extracted child cards/panels are covered first.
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
