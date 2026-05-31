# Storybook Design System Dashboard Design

> Historical plan note: the maintained runtime and usage source is now [Storybook Playbook](../playbooks/storybook.md). After implementation, Mobile on-device controls/actions were intentionally removed to avoid native production package impact. Treat dependency/add-on instructions in this plan as historical context, not current setup.

## Goal

Build a development-only design system review surface for LumoraLingo across Web desktop, Web mobile viewport, and native Mobile. The review surface must render real product components and generated design tokens so that changes made for review are the same changes users see in the app.

## Official Documentation Inputs

This design was checked against the current Storybook documentation and React Native Storybook documentation:

- Storybook docs: https://storybook.js.org/docs
- React/Vite framework docs: https://storybook.js.org/docs/get-started/frameworks/react-vite
- Styling and CSS docs: https://storybook.js.org/docs/configure/styling-and-css
- Viewport docs: https://storybook.js.org/docs/essentials/viewport
- Writing stories docs: https://storybook.js.org/docs/writing-stories
- Autodocs docs: https://storybook.js.org/docs/writing-docs/autodocs
- Accessibility addon docs: https://storybook.js.org/docs/writing-tests/accessibility-testing
- React Native tutorial: https://storybook.js.org/tutorials/intro-to-storybook/react-native/en/get-started/
- React Native Storybook v10 README: https://github.com/storybookjs/react-native/tree/next
- React Native Storybook Expo Router setup: https://storybookjs.github.io/react-native/docs/intro/getting-started/expo-router
- React Native Storybook manual in-app setup: https://storybookjs.github.io/react-native/docs/intro/getting-started/manual-setup
- React Native Storybook Metro configuration: https://storybookjs.github.io/react-native/docs/intro/configuration/metro-configuration
- React Native Storybook environment variables: https://storybookjs.github.io/react-native/docs/intro/configuration/environment-variables

Key corrections from the docs:

- Web Storybook should use `@storybook/react-vite` because `apps/web` is a Vite React app.
- Web global CSS should be imported from `.storybook/preview.tsx`, not through a copied app shell. The import order must match the app: generated token CSS first, then `apps/web/src/index.css`.
- Web mobile review should use Storybook's Viewport feature rather than a custom iframe dashboard.
- Web stories should use Component Story Format (CSF), `args`, controls, decorators, and parameters where practical.
- Autodocs can be enabled with `tags: ["autodocs"]`; it is useful but should not replace intentionally curated review stories.
- The accessibility addon is useful for Web review, but first adoption should use warning/TODO behavior rather than immediately failing all stories.
- React Native Storybook v10 uses `.rnstorybook/`, not Web's `.storybook/`.
- React Native Storybook inside an Expo Router app is supported as a dedicated route, but it must use `@storybook/react-native/metro/withStorybook`, not the bundler-agnostic `@storybook/react-native/withStorybook` wrapper. The bundler-agnostic wrapper performs entry-point swapping and would replace the app.
- React Native Storybook route-based setup embeds Storybook in the app bundle when enabled, so production builds must disable the Metro Storybook wrapper and hide the route.
- For route-based Mobile Storybook, use explicit opt-in flags (`STORYBOOK_ENABLED=true` for Metro and `EXPO_PUBLIC_STORYBOOK_ENABLED=true` for runtime UI). Do not rely on `NODE_ENV !== "production"` as the primary production-safety guard.
- React Native Storybook v10 backgrounds should use the `features.ondeviceBackgrounds` API instead of installing `@storybook/addon-ondevice-backgrounds`.

## Scope

### In Scope

- Web Storybook for desktop and mobile-web viewport review.
- Native Mobile Storybook rendered inside the Expo dev-client through a development-only route.
- Development-only Settings entries that open the relevant Storybook surface.
- Foundation stories for generated tokens, typography, surfaces, and states.
- Component stories that import real Web and Mobile components.
- Pattern stories with fixed mock data for learning-specific cards and controls.
- Guardrails that prevent stories from becoming a parallel design system.

### Out Of Scope

- Production Storybook publishing.
- Chromatic or visual regression CI.
- A custom `/debug/design-system` dashboard that reimplements Storybook.
- React Native Web Storybook for native components in the browser.
- Backend-backed stories that call live APIs.
- Replacing product smoke/e2e verification. Storybook complements but does not replace real route testing.

## Architecture

### Web

Web Storybook runs as a separate local development server:

```powershell
pnpm --filter @lumoralingo/web storybook
```

The Web Settings page shows a development-only `Open Design System` action. It opens the local Storybook dev server in a new browser tab and explains that the Storybook dev server must be running.

Web Storybook configuration lives under:

```txt
apps/web/.storybook/main.ts
apps/web/.storybook/preview.tsx
```

`preview.tsx` imports styling in the same order as `apps/web/src/main.tsx`:

```ts
import "@lumoralingo/ui-tokens/generated/css";
import "../src/index.css";
```

The Web Storybook uses official viewport support. It should include at least:

- Desktop review viewport.
- Mobile-web review viewport around `390 x 844`.
- Optional standard Storybook minimal or initial viewports.

The Web Tailwind config must include `.storybook/**/*.{js,ts,jsx,tsx,mdx}` in `content`, or all Storybook-only Tailwind class usage must live under `src/stories`. Because `preview.tsx` needs a global decorator, update Tailwind content explicitly.

The Web Storybook Vite setup must prevent the app PWA plugin from running for Storybook. The current app `vite.config.js` always pushes `VitePWA`, so the implementation should either add a Storybook `viteFinal` override or guard the app Vite plugin with a Storybook environment check. `build-storybook` should not emit or register the app service worker.

### Mobile

Native Mobile Storybook runs inside the Expo dev-client as a route launched from Settings. This matches the user's requirement to open the design system from development Settings while preserving native fidelity.

React Native Storybook configuration lives under:

```txt
apps/mobile/.rnstorybook/main.ts
apps/mobile/.rnstorybook/preview.tsx
apps/mobile/.rnstorybook/index.tsx
```

The route should be development-only, for example:

```txt
apps/mobile/app/debug/design-system.tsx
```

The route imports the generated Storybook UI from `.rnstorybook`. The Root Stack should hide or protect the route in production. The route itself should also redirect or render nothing outside `__DEV__` as a defense-in-depth guard.

The current Mobile Metro config already uses NativeWind:

```js
module.exports = withNativeWind(config, { input: "./global.css" });
```

Storybook must be composed with NativeWind using the Metro-specific wrapper:

```js
const { withStorybook } = require("@storybook/react-native/metro/withStorybook");

module.exports = withStorybook(withNativeWind(config, { input: "./global.css" }), {
  enabled: process.env.STORYBOOK_ENABLED === "true",
});
```

The mobile Storybook Settings entry should be visible only when `__DEV__` and `process.env.EXPO_PUBLIC_STORYBOOK_ENABLED === "true"`. Start the native dev-client with a Storybook script that sets both environment variables. This keeps production builds safe by default and prevents the Settings button from opening a stubbed Storybook route when Metro disabled Storybook.

The global mobile `PlayerBar` should be hidden for the Storybook route, just like full-screen player/auth/comic routes.

## Story Organization

Stories should be curated for review rather than auto-generated from every component. The first version should use these groups.

### Web Stories

```txt
apps/web/src/stories/foundations/*.stories.tsx
apps/web/src/stories/components/*.stories.tsx
apps/web/src/stories/patterns/*.stories.tsx
```

Recommended groups:

- `Foundations/Tokens`: render rows from `@lumoralingo/ui-tokens/generated/docs/tokens.table.json`.
- `Foundations/Typography`: render real Web font classes and type hierarchy.
- `Components/Web/Button`: import `Button` from `apps/web/src/components/ui`.
- `Components/Web/Forms`: import real `Input` and `Select`.
- `Components/Web/Surfaces`: import real `Card`, `Badge`, `Tag`, `Dialog`, and `Toast`.
- `Patterns/Web/LearningCards`: render representative article, nav, podcast, and dictionary cards with fixed mock data.
- `States/Web`: loading, empty, disabled, selected, success, warning, and danger states.

### Mobile Stories

```txt
apps/mobile/src/storybook/foundations/*.stories.tsx
apps/mobile/src/storybook/components/*.stories.tsx
apps/mobile/src/storybook/patterns/*.stories.tsx
```

Recommended groups:

- `Foundations/Tokens`: render generated RN token groups through `apps/mobile/src/styles/tokens.ts`, `surfaces.ts`, and `status.ts`.
- `Foundations/Typography`: render current Expo fonts and NativeWind text classes.
- `Components/Mobile/SafeScreen`: import real `SafeScreen`.
- `Components/Mobile/SurfaceCard`: import real `SurfaceCard` variants.
- `Components/Mobile/Forms`: import real `SearchInput` and form-like controls.
- `Components/Mobile/Chrome`: import real `MobileTopHeader`, `IconButton`, and `BottomSafeActionBar`.
- `Components/Mobile/Status`: import real `Chip` and status styles.
- `Patterns/Mobile/LearningCards`: render representative nav cards, article cards, podcast episode rows, dictionary result cards, and collocation controls with fixed mock data.
- `States/Mobile`: loading, empty, disabled, selected, success, warning, and danger states.

## Synchronization Contract

Storybook must not become a second UI implementation.

Rules:

- Stories must import real production components where those components exist.
- Stories may define mock data, but not duplicated production styles.
- Stories must consume generated tokens through package exports and app wrappers, not local token registries.
- If a story exposes a visual problem, fix the real component or token first. Only change the story when the scenario itself is wrong.
- Do not create story-only variants unless they model a real intended component state.
- Do not add hardcoded colors in stories. Web still obeys `lint:colors`; Mobile still obeys `lint:styles`.

Allowed story-only code:

- Layout wrappers and decorators that provide padding, backgrounds, safe-area context, gesture root, or fixed preview dimensions.
- Mock props and fixture data.
- Story documentation text.
- Action handlers for Storybook controls/actions.

Disallowed story-only code:

- Parallel button/card/input implementations.
- Copied Tailwind class recipes from production components instead of importing the component.
- Local color palettes.
- Local typography scales.
- Mobile hardcoded color additions or new NativeWind alpha utility debt.

## Settings Entry Behavior

### Web Settings

The Web Settings page should show the entry only when `import.meta.env.DEV` is true.

Behavior:

- Button label: `Open Design System`.
- Opens Storybook in a new tab. Prefer `http://${window.location.hostname || "localhost"}:6006` so LAN-hosted development can open the matching host.
- Helper copy: `Run pnpm --filter @lumoralingo/web storybook first.`
- Production builds should not show the section or button.

### Mobile Settings

The Mobile Settings page should show the entry only when `__DEV__` is true and `process.env.EXPO_PUBLIC_STORYBOOK_ENABLED === "true"`.

Behavior:

- Button label: `Open Design System`.
- Navigates to `/debug/design-system`.
- Helper copy: `Run pnpm --filter @lumoralingo/mobile storybook to enable native Storybook.`
- Production builds should not show the section or button.

## Dependencies

### Web

Expected Web development dependencies:

```txt
storybook
@storybook/react-vite
@storybook/addon-docs
@storybook/addon-a11y
```

If Storybook's installer adds additional docs/test packages, keep only what is needed for the first version unless there is a concrete benefit.

### Mobile

Expected Mobile development/runtime dependencies for route-based RN Storybook:

```txt
storybook
@storybook/react-native
@storybook/addon-ondevice-controls
@storybook/addon-ondevice-actions
@gorhom/bottom-sheet
@react-native-community/datetimepicker
@react-native-community/slider
```

Already-present dependencies that satisfy official setup requirements include:

```txt
@react-native-async-storage/async-storage
react-dom
react-native-safe-area-context
react-native-reanimated
react-native-gesture-handler
react-native-svg
```

The implementation must align Storybook packages to the same major version. The React Native Storybook README explicitly warns that mixed major versions can cause broken behavior.

## Testing And Verification

### Web Verification

```powershell
pnpm --filter @lumoralingo/web build-storybook
pnpm --filter @lumoralingo/web typecheck
pnpm --filter @lumoralingo/web lint
pnpm lint:design-system
```

Manual review:

- Run `pnpm --filter @lumoralingo/web storybook`.
- Open Settings in Web dev and click `Open Design System`.
- Verify the desktop viewport renders correctly.
- Switch to mobile-web viewport and verify responsive behavior.
- Confirm token CSS changes hot reload into Storybook.

### Mobile Verification

```powershell
pnpm --filter @lumoralingo/mobile typecheck
pnpm --filter @lumoralingo/mobile lint:routes
pnpm --filter @lumoralingo/mobile lint:styles
pnpm lint:design-system
```

Manual review:

- Run the Expo dev-client app with `pnpm --filter @lumoralingo/mobile storybook` or equivalent `STORYBOOK_ENABLED=true EXPO_PUBLIC_STORYBOOK_ENABLED=true` environment.
- Open Settings and click `Open Design System`.
- Verify native Storybook renders inside the app.
- Verify at least one story from each group appears.
- Confirm token or component edits refresh into native Storybook.
- Confirm production-like configuration hides the Settings entry and does not expose the route.

## Risks And Mitigations

### React Native Storybook Dependency Weight

React Native Storybook UI may require additional dependencies such as `@gorhom/bottom-sheet`. This increases install footprint.

Mitigation: keep Mobile Storybook development-only, disable Metro Storybook wrapper for production builds, and do not add Storybook to runtime navigation outside dev.

### Metro Wrapper Composition

NativeWind and Storybook both wrap Metro config.

Mitigation: follow the React Native Storybook Metro docs and compose wrappers explicitly. Start with `withStorybook(withNativeWind(config, { input: "./global.css" }), options)` because the docs use this composition pattern as an example.

### Production Leakage

Route-based Storybook can accidentally remain in the app bundle if the wrapper is always enabled.

Mitigation: gate the Metro wrapper with explicit Storybook environment variables, protect the route, hide the Settings entry unless Storybook is enabled, and run route/type checks.

### Parallel UI Drift

Stories can drift if authors create story-only component copies.

Mitigation: document and enforce the synchronization contract. Prefer real component imports and mock props.

### CI Cost

Building Web Storybook and running Storybook tests can add CI time.

Mitigation: first version adds `build-storybook` as a verification command, not a required root CI gate. CI integration can be added after the first stable baseline.

## Acceptance Criteria

- Web Settings shows `Open Design System` only in development.
- Mobile Settings shows `Open Design System` only in development when native Storybook is explicitly enabled.
- Web Storybook starts on `localhost:6006` and renders foundations, components, patterns, and states.
- Web Storybook supports desktop and mobile-web viewport review.
- Mobile Storybook renders through an Expo Router route inside the dev-client.
- Storybook stories import real components and generated tokens.
- No new hardcoded Web colors, Mobile hardcoded color debt, or high-risk NativeWind alpha debt is introduced.
- Production builds do not expose a Storybook Settings entry.
- Documentation and implementation plan reference the official Storybook setup constraints.
