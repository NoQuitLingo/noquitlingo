# Design Token V2 Architecture And Migration Plan

> Status: accepted direction, not yet implemented. The current source-of-truth contract remains `packages/ui-tokens/tokens/{primitive,semantic,component}/**` until this plan is executed.

## Goal

Make LumoraLingo's color token system easier to understand and safer to consume by separating design decisions from engineering-generated artifacts, while preserving strict Web and Expo React Native token consumption.

## Context

LumoraLingo is a Web and Mobile English-learning product. Web uses React, Vite, Tailwind, and Storybook. Mobile uses Expo React Native and NativeWind. The product is not customer-facing yet, so breaking internal token names is acceptable when it creates a cleaner long-term system.

Current editable token roots:

```txt
packages/ui-tokens/tokens/primitive/**
packages/ui-tokens/tokens/semantic/**
packages/ui-tokens/tokens/component/**
```

Current generated outputs:

```txt
packages/ui-tokens/generated/css/**
packages/ui-tokens/generated/tailwind/**
packages/ui-tokens/generated/ts/**
packages/ui-tokens/generated/js/**
packages/ui-tokens/generated/rn/**
packages/ui-tokens/generated/nativewind/**
packages/ui-tokens/generated/docs/**
```

Current Mobile wrappers consume generated outputs through:

```txt
apps/mobile/src/styles/tokens.ts
apps/mobile/src/styles/surfaces.ts
apps/mobile/src/styles/status.ts
apps/mobile/src/styles/nativeWindFallbacks.ts
```

Current Storybook shows 227 generated color artifacts:

```txt
primitive: 69
semantic: 62
component: 96
```

Most `component` colors are `component.nativeWindFallbacks.*`, which are React Native / NativeWind implementation aliases rather than designer-facing color decisions. This makes the system feel larger and more confusing than it really is.

## Core Decision

Adopt Option B as the final target:

```txt
tokens/
  primitive/
  semantic/
  component/
  engineering/
```

Use Option A discipline during migration: move one boundary at a time, keep verification passing, and use temporary aliases only when they reduce migration risk.

Do not adopt Option C. Token paths should not become `color.primitive.*` or `color.semantic.*`. The file path expresses the layer; the token path expresses the role.

## Mental Model

```txt
primitive = raw ingredients
semantic = product UI language
component = reusable component decisions
engineering = platform implementation helpers
```

Dependency direction:

```txt
primitive -> semantic -> component -> engineering outputs
```

Product UI should normally consume semantic tokens, real component tokens, or approved generated helpers. Product UI should not directly consume primitive or engineering tokens.

## Target Source Roots

### Primitive

Primitive tokens are raw color ingredients. They should not encode product meaning such as status, study, surface, glass, or overlay.

Target shape:

```txt
color.core.black
color.core.white
color.core.transparent

color.neutral.0
color.neutral.50
color.neutral.100
color.neutral.150
color.neutral.200
color.neutral.250
color.neutral.300
color.neutral.400
color.neutral.500
color.neutral.600
color.neutral.700
color.neutral.800
color.neutral.900
color.neutral.950

color.brand.primary.50..950
color.brand.secondary.50..950

color.hue.blue.50..950
color.hue.cyan.50..950
color.hue.green.50..950
color.hue.yellow.50..950
color.hue.orange.50..950
color.hue.red.50..950
color.hue.purple.50..950
color.hue.pink.50..950
```

Alpha helpers are allowed only if they remain internal to token generation or low-level wrappers:

```txt
color.alpha.white.05
color.alpha.white.10
color.alpha.white.20
color.alpha.white.40
color.alpha.white.80
color.alpha.black.20
color.alpha.black.40
color.alpha.black.60
color.alpha.black.80
```

Avoid primitive groups named:

```txt
palette.semantic
palette.accent
palette.container
palette.study
palette.glass
palette.surface
palette.overlay
```

### Semantic

Semantic tokens are the product UI language. They should describe meaning, not platform property names.

Target shape:

```txt
color.surface.canvas
color.surface.subtle
color.surface.page
color.surface.card
color.surface.cardHover
color.surface.raised
color.surface.raisedHover
color.surface.glass
color.surface.glassHover
color.surface.inverse

color.text.primary
color.text.secondary
color.text.muted
color.text.disabled
color.text.inverse
color.text.link
color.text.linkHover

color.border.default
color.border.subtle
color.border.strong
color.border.hover
color.border.focus
color.border.transparent

color.action.primary.bg
color.action.primary.bgHover
color.action.primary.bgPressed
color.action.primary.fg
color.action.primary.border

color.action.secondary.bg
color.action.secondary.bgHover
color.action.secondary.bgPressed
color.action.secondary.fg
color.action.secondary.border

color.action.ghost.bg
color.action.ghost.bgHover
color.action.ghost.fg
color.action.ghost.border

color.action.destructive.bg
color.action.destructive.bgHover
color.action.destructive.bgPressed
color.action.destructive.fg
color.action.destructive.border

color.status.info.fg
color.status.info.bg
color.status.info.border
color.status.info.container
color.status.info.onContainer

color.status.success.fg
color.status.success.bg
color.status.success.border
color.status.success.container
color.status.success.onContainer

color.status.warning.fg
color.status.warning.bg
color.status.warning.border
color.status.warning.container
color.status.warning.onContainer

color.status.error.fg
color.status.error.bg
color.status.error.border
color.status.error.container
color.status.error.onContainer

color.focus.ring
color.focus.ringOffset

color.overlay.scrim
color.overlay.subtle
color.overlay.strong
color.overlay.white
```

Learning-specific tokens stay first-class because they represent product meaning:

```txt
color.learning.lookup.bg
color.learning.lookup.fg
color.learning.lookup.border

color.learning.wordHighlight.bg
color.learning.wordHighlight.fg
color.learning.wordHighlight.border

color.learning.phraseHighlight.bg
color.learning.phraseHighlight.fg
color.learning.phraseHighlight.border

color.learning.collocation.underline

color.learning.dictionaryMatch.bg
color.learning.dictionaryMatch.fg
color.learning.dictionaryMatch.border

color.learning.mastered.bg
color.learning.mastered.fg
color.learning.mastered.border

color.learning.reviewDue.bg
color.learning.reviewDue.fg
color.learning.reviewDue.border

color.learning.reviewOverdue.bg
color.learning.reviewOverdue.fg
color.learning.reviewOverdue.border

color.learning.transcriptCurrent.bg
color.learning.transcriptCurrent.fg
color.learning.transcriptCurrent.border

color.learning.audioActiveLine.bg
color.learning.audioActiveLine.fg
color.learning.audioActiveLine.border

color.learning.grammar.past
color.learning.grammar.present
color.learning.grammar.future
```

Data and category tokens should describe product roles, not raw hues:

```txt
color.data.series.1..8
color.data.positive
color.data.negative
color.data.neutral
color.data.warning
color.data.heatmap.0..5

color.category.reading.bg
color.category.reading.fg
color.category.reading.border
color.category.sentenceStudy.bg
color.category.sentenceStudy.fg
color.category.sentenceStudy.border
color.category.dictionary.bg
color.category.dictionary.fg
color.category.dictionary.border
color.category.podcast.bg
color.category.podcast.fg
color.category.podcast.border
color.category.audiobook.bg
color.category.audiobook.fg
color.category.audiobook.border
color.category.review.bg
color.category.review.fg
color.category.review.border
color.category.voice.bg
color.category.voice.fg
color.category.voice.border
color.category.analytics.bg
color.category.analytics.fg
color.category.analytics.border
```

Use `status.error` for validation/system state and `action.destructive` for delete/reset/remove actions.

### Component

Component tokens are reusable component decisions. They may alias semantic tokens, but they must not alias primitive or engineering tokens directly.

Target examples:

```txt
component.button.primary.bg
component.button.primary.fg
component.button.primary.border
component.button.primary.bgHover
component.button.primary.bgPressed
component.button.primary.bgDisabled
component.button.primary.fgDisabled

component.button.secondary.*
component.button.ghost.*
component.button.destructive.*

component.card.default.bg
component.card.default.border
component.card.raised.bg
component.card.raised.border
component.card.glass.bg
component.card.glass.border

component.input.default.bg
component.input.default.fg
component.input.default.border
component.input.default.placeholder
component.input.focus.border
component.input.error.border

component.badge.neutral.bg
component.badge.neutral.fg
component.badge.neutral.border
component.badge.success.*
component.badge.warning.*
component.badge.error.*

component.reader.selection.bg
component.reader.selection.border
component.reader.currentSentence.bg
component.reader.currentSentence.border

component.podcast.activeLine.bg
component.podcast.activeLine.border
component.podcast.transcriptMuted.fg

component.review.due.bg
component.review.due.fg
component.review.overdue.bg
component.review.overdue.fg
```

Do not keep RN style objects or NativeWind fallback aliases under `component` long term.

### Engineering

Engineering tokens are platform implementation helpers. They are committed and consumed by wrappers, but they are not designer-facing tokens.

Target examples:

```txt
engineering.nativeWindFallbacks.borderDefault.borderColor
engineering.nativeWindFallbacks.borderSubtle.borderColor
engineering.nativeWindFallbacks.primarySoft.backgroundColor
engineering.nativeWindFallbacks.infoSoft.backgroundColor
engineering.nativeWindFallbacks.whiteBorder05.borderColor
engineering.nativeWindFallbacks.bgSurface80.backgroundColor

engineering.rn.surfaceStyles.appRoot
engineering.rn.surfaceStyles.page
engineering.rn.surfaceStyles.card
engineering.rn.surfaceStyles.elevatedCard
engineering.rn.surfaceStyles.glassCard

engineering.rn.statusStyles.neutral
engineering.rn.statusStyles.success
engineering.rn.statusStyles.warning
engineering.rn.statusStyles.error
```

Some engineering tokens still need source definitions because they include opacity, directional borders, and NativeWind-specific fallback decisions. They should nevertheless remain separate from component design decisions.

## Metadata

Use `$extensions.com.lumoralingo` for machine-readable docs filtering and lifecycle management.

Recommended fields:

```json
{
  "$extensions": {
    "com.lumoralingo": {
      "visibility": "designer",
      "role": "semantic",
      "generated": false,
      "deprecated": false
    }
  }
}
```

Visibility values:

```txt
designer     // primary design review surface
developer    // useful to app engineers, not a design palette choice
engineering  // platform/generated helper detail
internal     // implementation detail not normally shown
deprecated   // migration bridge only
```

Prefer group-level metadata with inheritance. The current token loader stores leaf extensions only, so implementing inheritance requires generator changes.

## Storybook Information Architecture

Main design docs should reduce the visible decision surface.

Target Storybook IA:

```txt
Foundations / Tokens / Color Overview
Foundations / Tokens / Primitive Palette
Foundations / Tokens / Semantic Colors
Foundations / Tokens / Component Colors
Engineering / Token Outputs / NativeWind Fallback Aliases
Engineering / Token Outputs / RN Surface Styles
Engineering / Token Outputs / RN Status Styles
Engineering / Token Outputs / All Generated Artifacts
```

The main Color Tokens page should not say only `227 color tokens`. It should show separate counts:

```txt
Designer-facing color decisions
Primitive reference colors
Developer-facing component colors
Engineering/generated artifacts
Total generated color artifacts
```

## Neutral / Slate Decision

Keep the current slate visual values and rename them into the single product neutral ramp.

Current mapping:

```txt
color.palette.slate.50  -> color.neutral.50
color.palette.slate.100 -> color.neutral.100
color.palette.slate.150 -> color.neutral.150
color.palette.slate.200 -> color.neutral.200
color.palette.slate.250 -> color.neutral.250
color.palette.slate.600 -> color.neutral.600
color.palette.slate.700 -> color.neutral.700
color.palette.slate.900 -> color.neutral.900
color.palette.slate.950 -> color.neutral.950
```

Fill missing conventional stops:

```txt
color.neutral.300
color.neutral.400
color.neutral.500
color.neutral.800
```

Keep `150` and `250` if they remain useful for surfaces and borders. Do not keep a parallel `slate` family long term.

## Deprecated Or Renamed Groups

```txt
color.palette.slate.*       -> color.neutral.*
color.bg.*                  -> color.surface.*
color.accent.*              -> color.action.*
color.semantic.*            -> color.status.*
color.study.*               -> color.learning.*
color.chart.*               -> color.data.*
color.category.orange/blue  -> color.category.<product-domain>.*
color.neon.*                -> deprecated, then deleted
component.nativeWindFallbacks.* -> engineering.nativeWindFallbacks.*
component.surfaceStyles.*       -> engineering.rn.surfaceStyles.*
component.statusStyles.*        -> engineering.rn.statusStyles.*
```

## RN Output Target

Normal Mobile app code should consume semantic colors only, plus approved helpers.

Target public RN shape:

```ts
export const colorTokens = {
  text,
  surface,
  border,
  action,
  status,
  learning,
  overlay,
  focus,
  data,
  category,
} as const;
```

Optional internal-only primitive output:

```ts
export const primitiveColorTokens = {
  core,
  neutral,
  brand,
  hue,
  alpha,
} as const;
```

Temporary bridge aliases may exist during migration:

```ts
colorTokens.bg       -> deprecated alias to colorTokens.surface
colorTokens.accent   -> deprecated alias to colorTokens.action
colorTokens.semantic -> deprecated alias to colorTokens.status
colorTokens.study    -> deprecated alias to colorTokens.learning
```

Delete bridge aliases after Web, Mobile, Storybook, and generated-output checks pass.

## Guardrail Target

After migration, product UI should not directly import or consume:

```txt
primitive token outputs
engineering token outputs
nativeWindFallbacks directly, except through approved wrappers
```

Allowed exceptions:

```txt
packages/ui-tokens/**
low-level token wrappers
chart/data visualization utilities
storybook/docs
generated files
```

Existing guardrails already reject Mobile raw color literals, named NativeWind palette utilities, and new high-risk alpha utilities. Extend them after V2 migration to reject direct primitive/engineering token usage in app and feature code.

## Migration Plan

### Phase 0: Baseline

Capture current behavior before renaming:

```powershell
pnpm tokens:check-generated
pnpm lint:design-system
pnpm --filter @lumoralingo/web typecheck
pnpm --filter @lumoralingo/mobile typecheck
pnpm --filter @lumoralingo/mobile test
pnpm test:storybook
```

Create a rename ledger:

```txt
old token path -> new token path -> status -> owner -> verification
```

### Phase 1: Metadata And Storybook IA

1. Add group-level `$extensions.com.lumoralingo` inheritance support to the token loader.
2. Mark designer/developer/engineering/deprecated visibility.
3. Split Storybook into designer-facing and engineering-generated token pages.
4. Keep generated outputs stable unless metadata needs docs output updates.

### Phase 2: Engineering Root

1. Allow `packages/ui-tokens/tokens/engineering/**` in validation.
2. Update `getTokenLayer()` to return `engineering`.
3. Move `component.nativeWindFallbacks.*` to `engineering.nativeWindFallbacks.*`.
4. Move RN helper style tokens to `engineering.rn.*`.
5. Update generator output builders to consume engineering paths.
6. Keep temporary deprecated aliases only if needed to keep wrappers compiling.

### Phase 3: Neutral Ramp Merge

1. Replace current `color.neutral.*` with the slate visual values.
2. Fill missing neutral stops.
3. Update semantic aliases to `color.neutral.*`.
4. Deprecate and hide `color.palette.slate.*`.
5. Remove slate aliases after consumer migration.

### Phase 4: Semantic Taxonomy V2

Rename by namespace:

```txt
bg -> surface
accent -> action
semantic -> status
study -> learning
chart -> data
category hue names -> category product domains
```

Run typecheck and targeted tests after each namespace migration.

### Phase 5: RN Output Shape

1. Generate public semantic-only `colorTokens`.
2. Generate optional internal `primitiveColorTokens`.
3. Add bridge aliases.
4. Migrate Mobile consumers namespace by namespace.
5. Delete bridge aliases after all tests pass.

### Phase 6: Real Component Tokens

Split component tokens into reusable component decision files:

```txt
button.json
card.json
input.json
badge.json
reader.json
podcast.json
review.json
transcript.json
```

Keep validation strict: component color tokens may alias semantic tokens only.

### Phase 7: Guardrails

1. Add lint rules against direct primitive output use in product UI.
2. Add lint rules against direct engineering output use in product UI.
3. Keep approved wrapper exceptions explicit.
4. Remove old allowlist entries as token debt shrinks.

### Phase 8: Delete Deprecated Aliases

After all verification passes, delete:

```txt
color.palette.slate.*
color.bg.*
color.accent.*
color.semantic.*
color.study.*
color.neon.*
component.nativeWindFallbacks.*
component.surfaceStyles.*
component.statusStyles.*
```

## Verification Commands

Run these after each migration phase:

```powershell
pnpm tokens:build
pnpm tokens:check-generated
pnpm --filter @lumoralingo/ui-tokens test:tokens
pnpm lint:design-system
pnpm --filter @lumoralingo/web typecheck
pnpm --filter @lumoralingo/mobile typecheck
pnpm --filter @lumoralingo/mobile run lint:styles
pnpm test:storybook
```

Run broader suites before deleting aliases:

```powershell
pnpm --filter @lumoralingo/web lint
pnpm --filter @lumoralingo/mobile test
pnpm test:ci
```

## Risks

- Generated CSS variables, Tailwind utilities, RN token shapes, and Storybook docs may all change.
- Mobile has broad token consumption; typecheck will catch many but not all visual regressions.
- Some current tokens are doing double duty as design decisions and implementation helpers; classify before moving.
- `danger` to `error/destructive` requires careful product semantics.
- Category taxonomy needs product-domain review before hard-coding names.

## Non-Goals

- Do not introduce `color.primitive.*` / `color.semantic.*` path namespaces.
- Do not preserve `slate` as a second gray ramp long term.
- Do not keep NativeWind fallbacks visible as primary design tokens.
- Do not allow product UI to solve missing color needs with raw literals or local palettes.
