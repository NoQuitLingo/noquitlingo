# Design Tokens Single Source Playbook

This is the current LumoraLingo design-token contract. It replaces generic best-practice notes and older planning drafts for day-to-day development.

## Source Of Truth

Editable design-token source files live only under:

```txt
packages/ui-tokens/tokens/primitive/**
packages/ui-tokens/tokens/semantic/**
packages/ui-tokens/tokens/component/**
packages/ui-tokens/tokens/engineering/**
```

The explicit `engineering` source root owns platform implementation helpers such as NativeWind/RN fallback aliases. Follow [Design Token V2 Architecture And Migration Plan](../plans/2026-06-01-design-token-v2-architecture.md) for architectural context.

Generated files live under `packages/ui-tokens/generated/**`. They are committed to git, but must not be edited by hand.

Legacy Cyber-Noir material may exist only under:

```txt
packages/ui-tokens/tokens/legacy/cyber-noir/**
```

Legacy tokens are historical migration material and must not enter default CSS, Tailwind, RN, NativeWind, docs, or package exports.

Forbidden token sources:

```txt
packages/ui-tokens/tokens/*.json
packages/ui-tokens/tokens/platform/**
```

Platform differences must be expressed through token metadata, transforms, or formats, not editable platform token trees.

## Layering Rules

Token layers are intentionally strict:

```txt
primitive -> semantic -> component -> engineering outputs
```

`engineering` is reserved for platform implementation helpers such as NativeWind fallback aliases and generated RN style helper sources. Product UI should not consume engineering tokens directly.

Primitive tokens may contain raw literals such as colors, dimensions, font families, numbers, and structured shadow objects.

Semantic tokens must alias primitive tokens. A semantic color token must not alias another semantic token.

Component color, status, and surface tokens must alias semantic tokens. They must not alias raw primitive palette values directly.

Long-term color taxonomy target:

```txt
color.neutral.*                 # the only default gray ramp
color.surface.*                 # replaces color.bg.*
color.action.*                  # replaces action-like color.accent.*
color.status.*                  # replaces color.semantic.* status roles
color.learning.*                # replaces color.study.*
color.data.*                    # replaces color.chart.*
color.category.<domain>.*       # replaces hue-named category tokens
engineering.nativeWindFallbacks # replaces component.nativeWindFallbacks
engineering.rn.*                # RN helper style sources
```

Do not add new product-facing color namespaces that conflict with this target without updating the V2 plan first.

Target-specific differences are allowed only when they are real product decisions. Use `$extensions.com.lumoralingo.targets` inside canonical token files (the older `lumoralingo` spelling remains supported). A target may supply a value directly, or `{ "value": "{primitive.alias}", "themes": { "dark": "{primitive.alias}" } }`. Target and theme selection propagate through aliases, including component aliases. The same layer restrictions apply to overrides. Do not hide product decisions inside generator code.

### Shared Neutral Palette

Web, Desktop, and Mobile chrome use an achromatic **Neutral** palette. Colors are stored as sRGB values for compatibility with the existing token formats. Backgrounds are white / `#0a0a0a`, cards and popovers white / `#171717`, muted surfaces `#f5f5f5` / `#262626`, and primary actions `#171717` / `#e5e5e5`. Dark borders retain white at 10% opacity (inputs: 15%); opacity utilities must multiply, not discard, this base alpha.

Interactive neutral controls must use explicit hover roles (`surface.cardHover`, `surface.raisedHover`, `surface.glassHover`, or `action.*.bgHover`), not another elevation's resting color. Neutral card/popover backgrounds coincide, so `bg-surface-card hover:bg-surface-raised` produces no feedback in either theme. Controls already on a muted surface should use the stronger secondary-action hover role. Keep primary, outline, secondary, ghost, and link/text states distinct; disabled shared buttons must not respond visually to hover or press.

The shared chrome palette lives in canonical semantic defaults and named theme overrides, not duplicated platform palettes. Status, learning, data, and category roles retain their existing colors. Shared controls use medium weight and restrained interaction styling; callers retain the existing variant API. Native controls retain touch-friendly targets (at least 44 points, including hit slop) rather than copying compact Web hit areas. Native tabs must not add an opacity pulse or platform ripple before their selected state; regular action buttons retain explicit pressed feedback.

Generated CSS resolves the Web target; RN/NativeWind outputs resolve the RN target. Targets remain available for real platform differences such as fonts. JS/TS token consumers must select `resolvedValuesByTarget.web` for Web/Desktop colors (including PWA metadata and Electron fallbacks). Storybook token labels use `webValuesByTheme` so displayed values agree with rendered swatches. NativeWind translucent colors carry their intrinsic alpha separately and multiply it by opacity modifiers; explicit RN styles should consume the full border token rather than discard or reapply its alpha.

## Named Theme Contract

`light` is the default concrete token theme and `dark` is the first alternate theme. The product appearance preference supports `system`, `light`, and `dark`, and defaults to `system`. `system` is user intent, not a named token theme: never add it to `THEME_IDS` or generated theme maps. Sync only the preference; each client resolves `system` against its local platform color scheme. Keeping preference, named theme, and platform color scheme separate allows future themes such as sepia to still identify as a light color scheme.

Keep the canonical light value in `$value`. A semantic token may declare alternate values through `$extensions.com.lumoralingo.themes`:

```json
{
  "$value": "{color.neutral.100}",
  "$type": "color",
  "$extensions": {
    "com.lumoralingo": {
      "themes": {
        "dark": "{color.neutral.950}"
      }
    }
  }
}
```

Theme overrides are product decisions and must remain in canonical token source. Semantic theme overrides must alias primitive tokens; component and engineering aliases inherit the resolved semantic value for each theme. Do not branch on theme names inside product components or maintain app-local dark palettes.

Generated compatibility exports such as `colorTokens`, `surfaceStyles`, and `statusStyles` remain aliases of the default light theme while Mobile migration is incomplete. New theme-aware code consumes the corresponding `*ByTheme` map through the Mobile theme scope rather than capturing compatibility values in module-level `StyleSheet.create` calls.

## Generated Outputs

The token build produces committed outputs for all consumers:

```txt
packages/ui-tokens/generated/css/variables.css
packages/ui-tokens/generated/css/variables.rgb.css
packages/ui-tokens/generated/tailwind/preset.cjs
packages/ui-tokens/generated/tailwind/preset.mjs
packages/ui-tokens/generated/tailwind/preset.d.ts
packages/ui-tokens/generated/ts/tokens.js
packages/ui-tokens/generated/ts/tokens.d.ts
packages/ui-tokens/generated/ts/token-paths.js
packages/ui-tokens/generated/ts/token-paths.d.ts
packages/ui-tokens/generated/js/index.js
packages/ui-tokens/generated/js/index.d.ts
packages/ui-tokens/generated/rn/index.js
packages/ui-tokens/generated/rn/index.d.ts
packages/ui-tokens/generated/rn/shadows.js
packages/ui-tokens/generated/rn/shadows.d.ts
packages/ui-tokens/generated/rn/status.js
packages/ui-tokens/generated/rn/status.d.ts
packages/ui-tokens/generated/rn/surfaces.js
packages/ui-tokens/generated/rn/surfaces.d.ts
packages/ui-tokens/generated/nativewind/index.js
packages/ui-tokens/generated/nativewind/index.d.ts
packages/ui-tokens/generated/nativewind/preset.cjs
packages/ui-tokens/generated/nativewind/preset.mjs
packages/ui-tokens/generated/nativewind/preset.d.ts
packages/ui-tokens/generated/nativewind/fallbacks.js
packages/ui-tokens/generated/nativewind/fallbacks.d.ts
packages/ui-tokens/generated/nativewind/theme-vars.js
packages/ui-tokens/generated/nativewind/theme-vars.d.ts
packages/ui-tokens/generated/docs/tokens.table.json
packages/ui-tokens/generated/docs/tokens.manifest.json
```

Package exports in `packages/ui-tokens/package.json` are the public consumption surface. Prefer package exports over relative paths into `generated/**`.

NativeWind fallback output must remain a plain object. App code may wrap it with `StyleSheet.create`; generated NativeWind files must not call `StyleSheet.create`.

NativeWind fallback aliases and RN helper style sources belong under `tokens/engineering/**` and should be documented as engineering artifacts, not designer-facing component colors.

RN dimension-like outputs must be numbers where React Native expects numbers. RN shadow outputs must be objects, not CSS `box-shadow` strings.

## Web Contract

Web imports generated CSS before local CSS in `apps/web/src/main.tsx`:

```ts
import "@lumoralingo/ui-tokens/generated/css";
import "./index.css";
```

`variables.css` imports `variables.rgb.css`, so Web should not import a second RGB-only CSS entrypoint.

`apps/web/tailwind.config.js` consumes `@lumoralingo/ui-tokens/generated/tailwind/preset` and should not define app-local design-token color, font, shadow, spacing, or radius scales.

`apps/web/vite.config.js` derives PWA manifest colors from generated TS tokens. Do not hardcode manifest colors.

The Web/Desktop renderer resolves the persisted preference against `prefers-color-scheme` and applies the concrete theme before React paints. `WebThemeProvider` owns live root updates and subscribes to system color-scheme changes. It sends the original preference, not the resolved theme, through the typed preload bridge so Electron can set `nativeTheme.themeSource` to `system`, `light`, or `dark`; renderer code must not access Electron IPC directly.

Do not add hardcoded color literals, numeric `rgb(...)` / `rgba(...)`, legacy Tailwind palette classes, legacy undefined classes, direct primitive-token references, or direct engineering-token references in Web product code. The Web color guard scans `src`, `vite.config.js`, and `tailwind.config.js`.

## Mobile Contract

Mobile imports generated CSS before NativeWind directives in `apps/mobile/global.css`.

`apps/mobile/tailwind.config.js` must keep `nativewind/preset` and compose the generated NativeWind preset. A generic Web Tailwind preset must not replace the NativeWind preset.

These Mobile files are thin generated-token consumers:

```txt
apps/mobile/src/styles/tokens.ts
apps/mobile/src/styles/surfaces.ts
apps/mobile/src/styles/status.ts
apps/mobile/src/styles/nativeWindFallbacks.ts
```

Critical shell visuals should keep RN `StyleSheet` fallback styles when NativeWind behavior is unreliable. Use generated theme maps exposed through `apps/mobile/src/theme/`, rather than hardcoded values or direct generated-output imports. Static default-theme aliases such as `colorTokens`, `surfaceStyles`, `statusStyles`, and `nativeWindFallbacks` are intentionally absent; the Mobile style audit rejects reintroducing them.

The Mobile app root passes the preference to `MobileAppThemeScope`, which resolves `useColorScheme()` into a concrete `MobileThemeScope` and owns the React Native `Appearance` override. A `system` preference must call `Appearance.setColorScheme("unspecified")` so the platform remains authoritative; explicit preferences apply the matching override. The status bar consumes the resolved theme. Theme-aware product code should consume `useMobileTheme`, `useThemedValue`, or `useThemedStyles` rather than reading the settings store independently.

Theme-dependent module styles must be built once per supported theme and selected through the Mobile theme scope. Do not allocate replacement color objects on every render, especially in virtualized lists.

Do not use NativeWind alpha slash classes such as `bg-.../10` or `border-.../30` in high-risk surfaces. Use a module-level RN `StyleSheet` or generated `nativeWindFallbacks`; there is no migration bypass.

Do not add hardcoded color literals to Mobile product or Storybook files. `*.test.*` and `*.spec.*` may keep independent literal expectations when importing the implementation token would make a regression test tautological. `lint:styles` reports those test-only literals separately from production debt.

Do not import generated token packages directly in Mobile product UI. Use the approved thin wrappers in `apps/mobile/src/styles/`; Storybook/docs and wrapper files are the only direct generated-output consumers.

## Storybook Review Surfaces

Web and Mobile Storybook stories are design review surfaces, not token sources. Stories must import real app components and generated token outputs. Do not copy production styles into stories or create local palettes. If a visual issue appears in Storybook, fix the real component or token source first.

Theme stories use the same platform theme scopes as production code. Web may switch a scoped `data-theme`; Mobile must inject generated NativeWind variables and generated RN theme maps. Keep explicit Light and Dark story IDs for deterministic batch capture even when an interactive Web toolbar is available.

Color token documentation should distinguish designer-facing decisions from generated artifacts. Main color pages should prioritize semantic colors and primitive palette references; engineering-generated aliases such as NativeWind fallback colors should live under engineering token output documentation.

Runtime commands and environment rules live in [Storybook Playbook](storybook.md).

## Guardrails

The root design-system gate is:

```powershell
pnpm lint:design-system
```

It runs token validation, token pipeline tests, generated freshness, Web color lint, and Mobile style lint.

Important checks include:

- Reject `tokens/platform/**`.
- Reject root `tokens/*.json`.
- Reject unexpected token directories.
- Reject semantic tokens and semantic theme overrides that do not alias primitives.
- Reject component color tokens and component theme overrides that do not alias semantic tokens.
- Reject unknown theme IDs and theme values that cannot resolve through canonical aliases.
- Reject required text/action contrast failures in every generated theme.
- Reject `rem` RN numeric outputs.
- Reject CSS-string shadow tokens.
- Reject stale generated outputs.
- Reject default outputs containing legacy Cyber-Noir tokens.
- Reject Web hardcoded color literals and legacy classes.
- Reject Web direct primitive-token and engineering-token consumption outside approved docs/config exceptions.
- Reject Mobile product and Storybook hardcoded colors.
- Reject Mobile high-risk NativeWind alpha utilities without a bypass.
- Reject Mobile direct generated-token imports outside approved low-level wrappers and Storybook/docs.
- Reject Mobile direct primitive-token and engineering-token consumption in product UI.

## Retired Migration Bypass

The former `packages/ui-tokens/token-migration-allowlist.json` mechanism is retired. Token validation rejects that file if it is recreated. Migrate the style to canonical tokens or explicit RN fallbacks instead of adding dates, counts, owners, environment switches, or another allowlist.

## Common Workflows

### Change Or Add A Token

1. Edit `packages/ui-tokens/tokens/{primitive,semantic,component,engineering}/**`.
2. Run `pnpm tokens:build`.
3. Run `pnpm lint:design-system`.
4. Run the relevant Web/Mobile tests for touched surfaces.
5. Commit both source token changes and generated outputs.

### Add A New UI Style

1. Search existing semantic/component tokens first.
2. If the token is missing, add it to the proper source layer.
3. Consume generated Web, RN, or NativeWind output.
4. Do not introduce local Tailwind scales, local color registries, hardcoded production colors, or migration bypasses.

### Fix Generated Drift

Run:

```powershell
pnpm tokens:build
pnpm tokens:check-generated
```

If freshness still fails, inspect the generator or token source. Do not manually patch generated files.

### Retire Mobile Style Debt

1. Replace hardcoded production colors with generated token values.
2. Replace high-risk alpha utilities with module-level RN styles or generated `nativeWindFallbacks`.
3. Preserve independent literal test expectations when they guard exact visual behavior.
4. Run `pnpm --filter @lumoralingo/mobile run lint:styles` and require zero production hardcoded-color failures.

## Commands

```powershell
pnpm --filter @lumoralingo/ui-tokens run test:tokens
pnpm --filter @lumoralingo/ui-tokens tokens:validate
pnpm --filter @lumoralingo/ui-tokens tokens:build
pnpm --filter @lumoralingo/ui-tokens tokens:check-generated
pnpm --filter @lumoralingo/web lint:colors
pnpm --filter @lumoralingo/mobile run lint:styles
pnpm lint:design-system
pnpm test:ci
```

## Do Not

- Do not edit `packages/ui-tokens/generated/**` by hand.
- Do not create `tokens/platform/**`.
- Do not restore root `tokens/*.json`.
- Do not reintroduce app-local design-token registries in Web or Mobile.
- Do not replace `nativewind/preset` with a Web Tailwind preset.
- Do not use token work to restructure unrelated renderers or layout algorithms.
- Do not recreate the retired token migration allowlist or add another bypass.
