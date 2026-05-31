# Storybook Design System Implementation Plan

> Historical plan note: the maintained runtime and usage source is now [Storybook Playbook](../playbooks/storybook.md). After implementation, Mobile on-device controls/actions were intentionally removed to avoid native production package impact. Treat dependency/add-on instructions in this plan as historical context, not current setup.

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add development-only Storybook review surfaces for Web desktop, Web mobile viewport, and native Mobile that render real LumoraLingo components and generated design tokens.

**Architecture:** Web uses `@storybook/react-vite` as an independent local dev server opened from Web Settings. Mobile uses React Native Storybook v10 under `.rnstorybook` and an Expo Router development route opened from Mobile Settings. Stories import real app components and generated token outputs; they may define mock data but must not duplicate production styles.

**Tech Stack:** Storybook 10, `@storybook/react-vite`, `@storybook/react-native`, Expo Router, Metro, NativeWind, React 19, React Native 0.83, generated `@lumoralingo/ui-tokens` outputs.

---

## References

- Design doc: `docs/plans/2026-05-31-storybook-design-system-design.md`
- Token contract: `docs/playbooks/design-tokens-best-practices.md`
- Web app entry: `apps/web/src/main.tsx`
- Web Settings: `apps/web/src/views/SettingsPage.tsx`
- Web UI components: `apps/web/src/components/ui/index.tsx`
- Mobile root layout: `apps/mobile/app/_layout.tsx`
- Mobile Settings: `apps/mobile/app/settings.tsx`
- Mobile routes: `apps/mobile/src/navigation/routes.ts`
- Mobile Metro config: `apps/mobile/metro.config.cjs`
- Mobile UI components: `apps/mobile/src/components/ui/*`

## Implementation Rules

- Do not create a custom dashboard route for Web. Use Storybook.
- Do not use `.storybook` for native Mobile. Use `.rnstorybook`.
- Do not use `@storybook/react-native/withStorybook` for the Mobile route-based setup. Use `@storybook/react-native/metro/withStorybook`.
- Do not copy production component styles into stories. Import real components.
- Do not add hardcoded colors or increase `packages/ui-tokens/token-migration-allowlist.json` counts.
- Do not manually edit generated token files.
- Keep Mobile `app/` route files thin to satisfy `pnpm --filter @lumoralingo/mobile lint:routes`.

## Task 1: Add Storybook Dependencies And Scripts

**Files:**

- Modify: `apps/web/package.json`
- Modify: `apps/mobile/package.json`
- Modify: `package.json`
- Modify: `turbo.json` if root orchestration needs explicit `build-storybook` caching

**Step 1: Add Web Storybook dependencies**

Run:

```powershell
pnpm --filter @lumoralingo/web add -D storybook @storybook/react-vite @storybook/addon-docs @storybook/addon-a11y
```

Expected: `apps/web/package.json` and `pnpm-lock.yaml` update.

**Step 2: Add Web scripts**

Add scripts to `apps/web/package.json`:

```json
{
  "storybook": "cross-env STORYBOOK=true storybook dev -p 6006",
  "build-storybook": "cross-env STORYBOOK=true storybook build"
}
```

Expected: existing scripts remain unchanged.

**Step 3: Add Mobile Storybook dependencies**

Run:

```powershell
pnpm --filter @lumoralingo/mobile add storybook @storybook/react-native @storybook/addon-ondevice-controls @storybook/addon-ondevice-actions @gorhom/bottom-sheet @react-native-community/datetimepicker @react-native-community/slider
```

Expected: `apps/mobile/package.json` and `pnpm-lock.yaml` update.

Note: keep Storybook packages on the same major version. If the installer selects different majors, align them before continuing.

**Step 4: Add Mobile convenience scripts**

Add scripts to `apps/mobile/package.json`:

```json
{
  "storybook": "cross-env STORYBOOK_ENABLED=true EXPO_PUBLIC_STORYBOOK_ENABLED=true expo start --dev-client --lan",
  "storybook:android": "cross-env STORYBOOK_ENABLED=true EXPO_PUBLIC_STORYBOOK_ENABLED=true expo run:android",
  "storybook:ios": "cross-env STORYBOOK_ENABLED=true EXPO_PUBLIC_STORYBOOK_ENABLED=true expo run:ios",
  "storybook-generate": "sb-rn-get-stories"
}
```

These scripts intentionally set both the Metro build-time flag and the Expo public runtime flag. Normal `pnpm --filter @lumoralingo/mobile dev` should not expose the native Storybook route unless those flags are set.

**Step 5: Add root convenience scripts**

Add scripts to root `package.json`:

```json
{
  "storybook:web": "pnpm --filter @lumoralingo/web storybook",
  "storybook:web:build": "pnpm --filter @lumoralingo/web build-storybook",
  "storybook:mobile": "pnpm --filter @lumoralingo/mobile storybook"
}
```

**Step 6: Verify installation state**

Run:

```powershell
pnpm --filter @lumoralingo/web exec storybook --version
pnpm --filter @lumoralingo/mobile exec storybook --version
```

Expected: both commands print the same Storybook major version.

**Step 7: Stage changes if requested**

Do not commit unless the user explicitly asks. If a commit is requested, use:

```powershell
git add package.json apps/web/package.json apps/mobile/package.json pnpm-lock.yaml turbo.json
git commit -m "chore: add storybook dependencies"
```

## Task 2: Configure Web Storybook Runtime

**Files:**

- Create: `apps/web/.storybook/main.ts`
- Create: `apps/web/.storybook/preview.tsx`
- Create: `apps/web/src/stories/storybook-layout.tsx`
- Modify: `apps/web/tailwind.config.js`
- Modify: `apps/web/vite.config.js`

**Step 1: Guard the app PWA plugin for Storybook**

Modify `apps/web/vite.config.js` so the app service worker/PWA plugin does not run in Storybook:

```js
const isStorybook = process.env.STORYBOOK === "true";

if (!isStorybook) {
  plugins.push(
    VitePWA({
      // existing PWA config unchanged
    }),
  );
}
```

Keep all existing PWA options unchanged inside the guarded block. The Web Storybook scripts set `STORYBOOK=true`.

**Step 2: Include Storybook config files in Tailwind content**

Modify `apps/web/tailwind.config.js`:

```js
content: [
  "./index.html",
  "./.storybook/**/*.{js,ts,jsx,tsx,mdx}",
  "./src/**/*.{js,ts,jsx,tsx}",
],
```

This prevents Tailwind classes used only by `.storybook/preview.tsx` from being purged.

**Step 3: Create Web Storybook main config**

Create `apps/web/.storybook/main.ts`:

```ts
import type { StorybookConfig } from "@storybook/react-vite";

const config: StorybookConfig = {
  stories: ["../src/**/*.mdx", "../src/**/*.stories.@(js|jsx|mjs|ts|tsx)"],
  addons: ["@storybook/addon-docs", "@storybook/addon-a11y"],
  framework: {
    name: "@storybook/react-vite",
    options: {},
  },
  typescript: {
    reactDocgen: "react-docgen",
    check: false,
  },
};

export default config;
```

**Step 4: Create Web preview config**

Create `apps/web/.storybook/preview.tsx`:

```tsx
import type { Preview } from "@storybook/react-vite";
import { MINIMAL_VIEWPORTS } from "storybook/viewport";

import "@lumoralingo/ui-tokens/generated/css";
import "../src/index.css";

const lumoraViewports = {
  lumoraMobileWeb: {
    name: "Lumora Mobile Web",
    styles: { width: "390px", height: "844px" },
    type: "mobile",
  },
  lumoraDesktop: {
    name: "Lumora Desktop",
    styles: { width: "1440px", height: "1024px" },
    type: "desktop",
  },
} as const;

const preview: Preview = {
  tags: ["autodocs"],
  parameters: {
    a11y: { test: "todo" },
    controls: {
      matchers: {
        color: /(background|color)$/i,
        date: /Date$/i,
      },
    },
    viewport: {
      options: {
        ...MINIMAL_VIEWPORTS,
        ...lumoraViewports,
      },
    },
  },
  initialGlobals: {
    viewport: { value: "lumoraDesktop", isRotated: false },
  },
  decorators: [
    (Story) => (
      <div className="min-h-screen bg-bg-base p-4 text-text-primary md:p-8">
        <Story />
      </div>
    ),
  ],
};

export default preview;
```

**Step 5: Create reusable story shell helpers**

Create `apps/web/src/stories/storybook-layout.tsx`:

```tsx
import type { ReactNode } from "react";

export function StorySection({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <section className="space-y-4 rounded-2xl border border-border bg-bg-surface p-5 shadow-soft">
      <div>
        <h2 className="font-serif text-xl font-bold text-text-primary">{title}</h2>
        {description ? (
          <p className="mt-1 max-w-2xl text-sm text-text-secondary">
            {description}
          </p>
        ) : null}
      </div>
      {children}
    </section>
  );
}

export function StoryGrid({ children }: { children: ReactNode }) {
  return <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{children}</div>;
}
```

**Step 6: Run Web Storybook build**

Run:

```powershell
pnpm --filter @lumoralingo/web build-storybook
```

Expected: build succeeds and writes `apps/web/storybook-static` unless Storybook uses the default output in package root. Add Storybook static output to `.gitignore` if not already ignored. Confirm the build does not emit/register the app PWA service worker.

**Step 7: Stage changes if requested**

Do not commit unless the user explicitly asks. If a commit is requested, use:

```powershell
git add apps/web/.storybook apps/web/src/stories/storybook-layout.tsx apps/web/tailwind.config.js apps/web/vite.config.js .gitignore
git commit -m "feat: configure web storybook"
```

## Task 3: Add Web Foundation And Component Stories

**Files:**

- Create: `apps/web/src/stories/foundations/Tokens.stories.tsx`
- Create: `apps/web/src/stories/foundations/Typography.stories.tsx`
- Create: `apps/web/src/stories/components/WebControls.stories.tsx`
- Create: `apps/web/src/stories/components/WebSurfaces.stories.tsx`
- Create: `apps/web/src/stories/patterns/WebLearningPatterns.stories.tsx`

**Step 1: Create token story**

Create `apps/web/src/stories/foundations/Tokens.stories.tsx` that imports token rows:

```tsx
import type { Meta, StoryObj } from "@storybook/react-vite";
import tokenRows from "@lumoralingo/ui-tokens/generated/docs/tokens.table.json";

import { StorySection } from "../storybook-layout";

type TokenRow = {
  name: string;
  path: string;
  layer: string;
  type: string;
  resolvedValue: string;
  webCssVar?: string | null;
};

const rows = tokenRows as TokenRow[];
const colorRows = rows.filter((row) => row.type === "color").slice(0, 80);

const meta = {
  title: "Foundations/Tokens",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

export const Colors: Story = {
  render: () => (
    <StorySection
      title="Color Tokens"
      description="Generated token docs; edit source tokens, never generated output."
    >
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        {colorRows.map((row) => (
          <div key={row.path} className="rounded-xl border border-border bg-bg-elevated p-3">
            <div
              className="mb-3 h-12 rounded-lg border border-border"
              style={{ background: row.resolvedValue }}
            />
            <p className="font-mono text-xs text-text-primary">{row.path}</p>
            <p className="mt-1 font-mono text-[11px] text-text-muted">
              {row.resolvedValue}
            </p>
          </div>
        ))}
      </div>
    </StorySection>
  ),
};
```

**Step 2: Create typography story**

Create a story that renders real Tailwind font classes (`font-sans`, `font-serif`, `font-mono`) and text color classes. Do not hardcode colors.

**Step 3: Create Web controls story**

Import from `apps/web/src/components/ui/index.tsx`:

```tsx
import { Button, Input, Select, Badge, Tag } from "../../components/ui";
```

Render all real variants and states. Use Storybook `args` for at least one primary `Button` story so controls work.

**Step 4: Create Web surfaces story**

Import real `Card`, `Dialog`, `DialogButton`, and `ToastProvider`/`useToast`. Render representative surface and interaction states.

**Step 5: Create Web patterns story**

Use fixed mock data and import real available product components where props are practical. Start with lightweight components to avoid backend/provider coupling.

Recommended first imports:

```tsx
import ArticleCard from "../../components/shared/ArticleCard";
import { SourceSelectorPanel } from "../../components/voice/SourceSelectorPanel";
```

If a component is too tightly coupled to app providers, create a small story wrapper that supplies mock props rather than duplicating styles.

**Step 6: Verify Web stories**

Run:

```powershell
pnpm --filter @lumoralingo/web build-storybook
pnpm --filter @lumoralingo/web lint
pnpm lint:design-system
```

Expected: all commands pass.

**Step 7: Stage changes if requested**

Do not commit unless the user explicitly asks. If a commit is requested, use:

```powershell
git add apps/web/src/stories
git commit -m "feat: add web design system stories"
```

## Task 4: Add Web Settings Entry

**Files:**

- Modify: `apps/web/src/views/SettingsPage.tsx`
- Test: add or update a behavior/unit test if an existing Settings test target exists; otherwise rely on typecheck/lint for first version.

**Step 1: Add a dev-only Storybook opener**

Inside `SettingsPage`, add a helper:

```ts
const openDesignSystemStorybook = () => {
  const host = window.location.hostname || "localhost";
  window.open(`http://${host}:6006`, "_blank", "noopener,noreferrer");
};
```

Render a settings row only under `import.meta.env.DEV`:

```tsx
{import.meta.env.DEV ? (
  <SettingsRow
    title="Design System"
    description="Open the local Storybook review surface. Run pnpm --filter @lumoralingo/web storybook first."
  >
    <button
      type="button"
      onClick={openDesignSystemStorybook}
      className="w-full rounded-xl border border-border bg-bg-elevated px-4 py-2.5 text-sm font-semibold text-text-primary transition hover:border-accent-primary/40 hover:bg-bg-surface"
    >
      Open Design System
    </button>
  </SettingsRow>
) : null}
```

Place it in an existing developer/system section. Do not add hardcoded colors.

**Step 2: Verify Web Settings**

Run:

```powershell
pnpm --filter @lumoralingo/web typecheck
pnpm --filter @lumoralingo/web lint
```

Expected: both pass.

**Step 3: Stage changes if requested**

Do not commit unless the user explicitly asks. If a commit is requested, use:

```powershell
git add apps/web/src/views/SettingsPage.tsx
git commit -m "feat: link web storybook from settings"
```

## Task 5: Configure Native Mobile Storybook Runtime

**Files:**

- Create: `apps/mobile/.rnstorybook/main.ts`
- Create: `apps/mobile/.rnstorybook/preview.tsx`
- Create: `apps/mobile/.rnstorybook/index.tsx`
- Generate/include: `apps/mobile/.rnstorybook/storybook.requires.ts`
- Modify: `apps/mobile/metro.config.cjs`
- Modify: `apps/mobile/app/_layout.tsx`
- Create: `apps/mobile/app/debug/design-system.tsx`
- Modify: `apps/mobile/src/navigation/routes.ts`
- Modify: `apps/mobile/scripts/style-audit.mjs`
- Test: `apps/mobile/src/navigation/routes.jest.test.ts`
- Test: `apps/mobile/src/navigation/routeFiles.jest.test.ts`

**Step 1: Create `.rnstorybook/main.ts`**

```ts
import type { StorybookConfig } from "@storybook/react-native";

const main: StorybookConfig = {
  stories: ["../src/storybook/**/*.stories.?(ts|tsx|js|jsx)"],
  deviceAddons: [
    "@storybook/addon-ondevice-controls",
    "@storybook/addon-ondevice-actions",
  ],
  features: {
    ondeviceBackgrounds: true,
  },
};

export default main;
```

**Step 2: Create `.rnstorybook/preview.tsx`**

```tsx
import type { Preview } from "@storybook/react-native";
import { View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { surfaceStyles } from "../src/styles/surfaces";
import { colorTokens } from "../src/styles/tokens";

const preview: Preview = {
  decorators: [
    (Story) => (
      <GestureHandlerRootView style={surfaceStyles.appRoot}>
        <SafeAreaProvider>
          <View style={[surfaceStyles.page, { flex: 1, padding: 16 }]}>
            <Story />
          </View>
        </SafeAreaProvider>
      </GestureHandlerRootView>
    ),
  ],
  parameters: {
    backgrounds: {
      options: {
        page: { name: "Page", value: colorTokens.bg.base },
        surface: { name: "Surface", value: colorTokens.bg.surface },
        elevated: { name: "Elevated", value: colorTokens.bg.elevated },
      },
    },
  },
  initialGlobals: {
    backgrounds: { value: "page" },
  },
};

export default preview;
```

If `lint:styles` flags the numeric padding as acceptable? Numeric layout values are allowed. Do not add color literals.

**Step 3: Create `.rnstorybook/index.tsx`**

```tsx
import AsyncStorage from "@react-native-async-storage/async-storage";
import { view } from "./storybook.requires";

const StorybookUIRoot = view.getStorybookUI({
  storage: {
    getItem: (key) => AsyncStorage.getItem(key),
    setItem: (key, value) => AsyncStorage.setItem(key, value),
  },
});

export default StorybookUIRoot;
```

**Step 4: Update Metro config**

Modify `apps/mobile/metro.config.cjs`:

```js
const { getDefaultConfig } = require("expo/metro-config");
const { withNativeWind } = require("nativewind/metro");
const { withStorybook } = require("@storybook/react-native/metro/withStorybook");

const config = getDefaultConfig(__dirname);
const nativeWindConfig = withNativeWind(config, { input: "./global.css" });
const storybookEnabled = process.env.STORYBOOK_ENABLED === "true";

module.exports = withStorybook(nativeWindConfig, {
  enabled: storybookEnabled,
});
```

This is intentionally explicit opt-in. Native Storybook is available when starting Mobile with `pnpm --filter @lumoralingo/mobile storybook` or equivalent `STORYBOOK_ENABLED=true EXPO_PUBLIC_STORYBOOK_ENABLED=true` environment.

**Step 5: Add Mobile route helper**

Modify `apps/mobile/src/navigation/routes.ts`:

```ts
designSystem: () => "/debug/design-system",
```

Also update `shouldHideGlobalPlayerBar` so the global player bar does not render over Storybook:

```ts
pathname.startsWith("/debug/design-system") ||
```

Add tests in `routes.jest.test.ts`:

```ts
it("builds the development design system route", () => {
  expect(mobileRoutes.designSystem()).toBe("/debug/design-system");
});
```

Add route file coverage in `routeFiles.jest.test.ts`:

```ts
{
  name: "design system storybook",
  route: mobileRoutes.designSystem(),
  routePattern: /^\/debug\/design-system$/,
  routeFile: "debug/design-system.tsx",
}
```

**Step 6: Add Expo route**

Create `apps/mobile/app/debug/design-system.tsx`:

```tsx
import { Redirect } from "expo-router";
import type { ComponentType } from "react";

const isStorybookRuntimeEnabled =
  __DEV__ && process.env.EXPO_PUBLIC_STORYBOOK_ENABLED === "true";

export default function DesignSystemStorybookRoute() {
  if (!isStorybookRuntimeEnabled) {
    return <Redirect href="/(tabs)/settings" />;
  }

  const StorybookUIRoot = require("../../.rnstorybook").default as ComponentType;
  return <StorybookUIRoot />;
}
```

Check the relative import. From `apps/mobile/app/debug/design-system.tsx`, the path to `.rnstorybook` is `../../.rnstorybook`. Keep the `require` behind the runtime guard; do not add a top-level Storybook import in `app/` because that can force Storybook resolution in production-like bundles.

**Step 7: Register root Stack route**

Modify `apps/mobile/app/_layout.tsx`. The root stack already uses `headerShown: false`, satisfying the official recommendation to disable the Storybook route header. Prefer official protected routes if Expo Router types support it:

```tsx
const isStorybookRuntimeEnabled =
  __DEV__ && process.env.EXPO_PUBLIC_STORYBOOK_ENABLED === "true";

<Stack.Protected guard={isStorybookRuntimeEnabled}>
  <Stack.Screen name="debug/design-system" />
</Stack.Protected>
```

If `Stack.Protected` does not typecheck in Expo Router 55, add a normal `Stack.Screen` and rely on the route-level runtime redirect. Always run `pnpm --filter @lumoralingo/mobile lint:routes` after changing Stack screen names; route file tests are not a substitute for the route audit.

**Step 8: Generate `storybook.requires.ts`**

Run the generator and commit the generated runtime file so typecheck/CI do not depend on Metro having been started locally:

```powershell
pnpm --filter @lumoralingo/mobile run storybook-generate
```

Expected: `.rnstorybook/storybook.requires.ts` is generated or updated.

Do not use only a declaration shim. A shim can satisfy TypeScript but does not provide the runtime module.

**Step 9: Extend Mobile style audit to cover Storybook config**

Modify `apps/mobile/scripts/style-audit.mjs`:

```js
const SCAN_DIRS = ["app", "src", ".rnstorybook"];
```

This keeps `.rnstorybook/preview.tsx` under the same no-hardcoded-color expectation as `app` and `src`. If `storybook.requires.ts` creates false positives, inspect the generated content before adding any allowlist entry.

**Step 10: Verify Mobile route setup**

Run:

```powershell
pnpm --filter @lumoralingo/mobile typecheck
pnpm --filter @lumoralingo/mobile lint:routes
pnpm --filter @lumoralingo/mobile lint:styles
```

Expected: all pass.

**Step 11: Stage changes if requested**

Do not commit unless the user explicitly asks. If a commit is requested, use:

```powershell
git add apps/mobile/.rnstorybook apps/mobile/metro.config.cjs apps/mobile/app/_layout.tsx apps/mobile/app/debug/design-system.tsx apps/mobile/src/navigation/routes.ts apps/mobile/scripts/style-audit.mjs apps/mobile/src/navigation/routes.jest.test.ts apps/mobile/src/navigation/routeFiles.jest.test.ts
git commit -m "feat: configure native storybook route"
```

## Task 6: Add Mobile Settings Entry

**Files:**

- Create: `apps/mobile/src/features/settings/DesignSystemSettingsRow.tsx`
- Modify: `apps/mobile/app/settings.tsx`

**Step 1: Create a small settings row component outside `app/`**

Create `apps/mobile/src/features/settings/DesignSystemSettingsRow.tsx`:

```tsx
import { Text, TouchableOpacity, View } from "react-native";
import { ChevronRight } from "lucide-react-native";

import { mobileRoutes } from "../../navigation/routes";
import { nativeWindFallbacks } from "../../styles/nativeWindFallbacks";
import { colorTokens } from "../../styles/tokens";

export function shouldShowDesignSystemSettingsRow() {
  return __DEV__ && process.env.EXPO_PUBLIC_STORYBOOK_ENABLED === "true";
}

export function DesignSystemSettingsRow({
  onNavigate,
}: {
  onNavigate: (path: string) => void;
}) {
  if (!shouldShowDesignSystemSettingsRow()) {
    return null;
  }

  return (
    <TouchableOpacity
      onPress={() => onNavigate(mobileRoutes.designSystem())}
      className="mt-2 flex-row items-center justify-between rounded-xl border bg-bg-elevated p-4"
      style={nativeWindFallbacks.borderDefault}
    >
      <View className="flex-1 pr-3">
        <Text className="font-semibold text-text-primary">Design System</Text>
        <Text className="mt-1 text-xs text-text-muted">
          Open native Storybook inside this dev client.
        </Text>
      </View>
      <ChevronRight size={18} color={colorTokens.text.muted} />
    </TouchableOpacity>
  );
}
```

This keeps the already-large `app/settings.tsx` route file from growing more than necessary.

**Step 2: Render the row from Settings**

In `apps/mobile/app/settings.tsx`, import the component and render it in an appropriate development/system section:

```tsx
<DesignSystemSettingsRow
  onNavigate={(path) => router.push(path as never)}
/>
```

The row is visible only when `__DEV__` and `EXPO_PUBLIC_STORYBOOK_ENABLED=true`. Do not add color literals.

**Step 3: Verify Mobile Settings**

Run:

```powershell
pnpm --filter @lumoralingo/mobile typecheck
pnpm --filter @lumoralingo/mobile lint:styles
```

Expected: both pass without increasing hardcoded color allowlist counts.

**Step 4: Stage changes if requested**

Do not commit unless the user explicitly asks. If a commit is requested, use:

```powershell
git add apps/mobile/app/settings.tsx apps/mobile/src/features/settings/DesignSystemSettingsRow.tsx
git commit -m "feat: link native storybook from settings"
```

## Task 7: Add Native Mobile Stories

**Files:**

- Create: `apps/mobile/src/storybook/foundations/Tokens.stories.tsx`
- Create: `apps/mobile/src/storybook/foundations/Typography.stories.tsx`
- Create: `apps/mobile/src/storybook/components/MobileSurfaces.stories.tsx`
- Create: `apps/mobile/src/storybook/components/MobileControls.stories.tsx`
- Create: `apps/mobile/src/storybook/patterns/MobileLearningPatterns.stories.tsx`
- Modify: `apps/mobile/src/components/ui/index.ts` if central exports are preferred

**Step 1: Create Mobile token story**

Import app token wrappers:

```tsx
import { colorTokens, radiusTokens, spacingTokens } from "../../styles/tokens";
import { surfaceStyles } from "../../styles/surfaces";
import { statusStyles } from "../../styles/status";
```

Render token groups with `View` and `Text`. Do not use hardcoded colors.

**Step 2: Create Mobile typography story**

Render `Text` examples using current NativeWind classes and loaded fonts:

```tsx
<Text className="text-text-primary text-3xl font-bold font-sans">Heading</Text>
<Text className="text-text-secondary text-base font-serif">Reading serif body</Text>
<Text className="text-text-muted text-xs font-mono uppercase">Mono caption</Text>
```

**Step 3: Create Mobile surfaces story**

Either export `SafeScreen` and `BottomSafeActionBar` from `apps/mobile/src/components/ui/index.ts`, or import them directly from their component files. Current `index.ts` exports `Chip`, `IconButton`, `MobileTopHeader`, `SearchInput`, and `SurfaceCard`, but not `SafeScreen` or `BottomSafeActionBar`.

Preferred central export update:

```ts
export * from "./BottomSafeActionBar";
export * from "./SafeScreen";
```

Then import real components:

```tsx
import { SafeScreen, SurfaceCard, Chip } from "../../components/ui";
```

Render all `SurfaceCard` variants and `Chip` variants.

**Step 4: Create Mobile controls story**

Import real components:

```tsx
import { IconButton, MobileTopHeader, SearchInput, BottomSafeActionBar } from "../../components/ui";
```

For stateful `SearchInput`, create a small story render component with `useState`.

**Step 5: Create Mobile patterns story**

Import real product components that are practical with fixed mock props, such as:

```tsx
import { SectionHeader, CoverCard, MiniCoverStack } from "../../components/nav/NavCards";
import { DictionaryResultView } from "../../components/DictionaryResultView";
```

If a component requires backend data or app stores, use mock props or defer it to a later story. Do not duplicate styles.

**Step 6: Verify Mobile stories**

Run:

```powershell
pnpm --filter @lumoralingo/mobile typecheck
pnpm --filter @lumoralingo/mobile lint:styles
```

Expected: both pass.

**Step 7: Stage changes if requested**

Do not commit unless the user explicitly asks. If a commit is requested, use:

```powershell
git add apps/mobile/src/storybook apps/mobile/src/components/ui/index.ts
git commit -m "feat: add native design system stories"
```

## Task 8: Add Web And Mobile Documentation Updates

**Files:**

- Modify: `docs/playbooks/design-tokens-best-practices.md`
- Modify: `AGENTS.md`
- Optional Modify: `docs/playbooks/frontend-mobile-testing.md`

**Step 1: Document Storybook synchronization contract**

Add a short section to `docs/playbooks/design-tokens-best-practices.md`:

```md
## Storybook Review Surfaces

Web and Mobile Storybook stories are design review surfaces, not token sources. Stories must import real app components and generated token outputs. Do not copy production styles into stories or create local palettes. If a visual issue appears in Storybook, fix the real component or token source first.
```

**Step 2: Add AGENTS memory only after implementation is stable**

Add a short stable memory item to `AGENTS.md` after Storybook is verified:

```md
- Design system review surfaces use Storybook: Web uses `apps/web/.storybook` with React/Vite and Mobile uses `apps/mobile/.rnstorybook` through a dev-only Expo Router route. Stories must import real components and generated tokens; do not maintain parallel story-only styling.
```

**Step 3: Verify docs and guards**

Run:

```powershell
pnpm lint:design-system
git diff --check
```

Expected: design-system lint passes and no whitespace errors.

**Step 4: Stage changes if requested**

Do not commit unless the user explicitly asks. If a commit is requested, use:

```powershell
git add docs/playbooks/design-tokens-best-practices.md AGENTS.md docs/playbooks/frontend-mobile-testing.md
git commit -m "docs: document storybook design review contract"
```

## Task 9: End-To-End Verification

**Files:**

- No source changes expected unless verification finds issues.

**Step 1: Run design-system guard**

Run:

```powershell
pnpm lint:design-system
```

Expected: passes.

**Step 2: Run Web verification**

Run:

```powershell
pnpm --filter @lumoralingo/web build-storybook
pnpm --filter @lumoralingo/web typecheck
pnpm --filter @lumoralingo/web lint
```

Expected: all pass.

**Step 3: Run Mobile verification**

Run:

```powershell
pnpm --filter @lumoralingo/mobile typecheck
pnpm --filter @lumoralingo/mobile lint:routes
pnpm --filter @lumoralingo/mobile lint:styles
```

Expected: all pass.

**Step 4: Manually verify Web Settings entry**

Run:

```powershell
pnpm --filter @lumoralingo/web storybook
```

Then run the app normally, open Web Settings in development, click `Open Design System`, and verify Storybook opens at `http://${window.location.hostname || "localhost"}:6006`.

Expected: Web stories render, desktop viewport works, mobile-web viewport works.

**Step 5: Manually verify Mobile Settings entry**

Run:

```powershell
pnpm --filter @lumoralingo/mobile storybook
```

Open Mobile Settings in the dev-client, click `Open Design System`, and verify native Storybook renders.

Expected: native stories render inside the app, with controls/actions/backgrounds available if installed.

**Step 6: Verify production hiding**

Build or inspect production-mode configuration enough to confirm:

- Web Settings does not render the button when `import.meta.env.DEV` is false.
- Mobile Settings does not render the button when `__DEV__` is false or `EXPO_PUBLIC_STORYBOOK_ENABLED` is absent.
- Mobile Metro Storybook wrapper is disabled when `STORYBOOK_ENABLED` is absent.

**Step 7: Stage final fixes if requested**

If verification required fixes, do not commit unless the user explicitly asks. If a commit is requested, use:

```powershell
git add <fixed-files>
git commit -m "fix: stabilize storybook design system setup"
```

## Review Checklist

Before implementation is considered complete, review against:

- Official Storybook React/Vite docs for framework config.
- Official Storybook CSS docs for global CSS import location and HMR.
- Official Storybook viewport docs for mobile-web review.
- Official React Native Storybook Expo Router docs for route-based native setup.
- Official React Native Storybook Metro docs for wrapper choice and production disabling.
- LumoraLingo token playbook for generated token consumption and guardrails.

## Execution Options

Plan complete and saved to `docs/plans/2026-05-31-storybook-design-system-implementation.md`. Two execution options:

1. **Direct implementation (this session)** - Implement task-by-task in this session; use subagents only if the user explicitly asks.
2. **Parallel Session (separate)** - Open a new session with executing-plans, batch execution with checkpoints.

Implementation should start only after the design and plan review feedback is addressed.
