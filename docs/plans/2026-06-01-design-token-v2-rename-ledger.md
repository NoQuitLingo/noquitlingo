# Design Token V2 Rename Ledger

> Status: completed migration ledger for [Design Token V2 Architecture And Migration Plan](2026-06-01-design-token-v2-architecture.md).

## Legend

```txt
old token path -> new token path -> status -> owner -> verification
```

Statuses:

```txt
planned      # documented target, not started
bridged      # old and new paths both exist temporarily
migrated     # consumers moved to new path
deleted      # deprecated path removed
deferred     # intentionally not handled in this migration batch
```

## Phase 1: Metadata And Storybook IA

```txt
$extensions.com.lumoralingo leaf-only metadata -> group-inherited metadata -> migrated -> ui-tokens -> packages/ui-tokens/scripts/__tests__/token-pipeline.test.mjs
Foundations / Tokens single color surface -> designer and engineering token surfaces -> migrated -> web-storybook -> apps/web/src/stories/foundations/Tokens.stories.test.tsx
```

## Phase 2: Engineering Root

```txt
component.nativeWindFallbacks.* -> engineering.nativeWindFallbacks.* -> deleted -> ui-tokens -> pnpm tokens:build && pnpm tokens:check-generated
component.surfaceStyles.* -> engineering.rn.surfaceStyles.* -> deleted -> ui-tokens -> pnpm tokens:build && pnpm --filter @lumoralingo/mobile typecheck
component.statusStyles.* -> engineering.rn.statusStyles.* -> deleted -> ui-tokens -> pnpm tokens:build && pnpm --filter @lumoralingo/mobile typecheck
```

## Phase 3: Neutral Ramp Merge

```txt
color.palette.slate.50 -> color.neutral.50 -> deleted -> ui-tokens -> pnpm tokens:build && pnpm lint:design-system
color.palette.slate.100 -> color.neutral.100 -> deleted -> ui-tokens -> pnpm tokens:build && pnpm lint:design-system
color.palette.slate.150 -> color.neutral.150 -> deleted -> ui-tokens -> pnpm tokens:build && pnpm lint:design-system
color.palette.slate.200 -> color.neutral.200 -> deleted -> ui-tokens -> pnpm tokens:build && pnpm lint:design-system
color.palette.slate.250 -> color.neutral.250 -> deleted -> ui-tokens -> pnpm tokens:build && pnpm lint:design-system
color.palette.slate.600 -> color.neutral.600 -> deleted -> ui-tokens -> pnpm tokens:build && pnpm lint:design-system
color.palette.slate.700 -> color.neutral.700 -> deleted -> ui-tokens -> pnpm tokens:build && pnpm lint:design-system
color.palette.slate.900 -> color.neutral.900 -> deleted -> ui-tokens -> pnpm tokens:build && pnpm lint:design-system
color.palette.slate.950 -> color.neutral.950 -> deleted -> ui-tokens -> pnpm tokens:build && pnpm lint:design-system
```

## Phase 4: Semantic Taxonomy V2

```txt
color.bg.* -> color.surface.* -> deleted -> ui-tokens -> pnpm tokens:build && pnpm --filter @lumoralingo/web typecheck && pnpm --filter @lumoralingo/mobile typecheck
color.accent.* -> color.action.* -> deleted -> ui-tokens -> pnpm tokens:build && pnpm --filter @lumoralingo/web typecheck && pnpm --filter @lumoralingo/mobile typecheck
color.semantic.* -> color.status.* -> deleted -> ui-tokens -> pnpm tokens:build && pnpm --filter @lumoralingo/web typecheck && pnpm --filter @lumoralingo/mobile typecheck
color.study.* -> color.learning.* -> deleted -> ui-tokens -> pnpm tokens:build && pnpm --filter @lumoralingo/web typecheck && pnpm --filter @lumoralingo/mobile typecheck
color.chart.* -> color.data.* -> deleted -> ui-tokens -> pnpm tokens:build && pnpm --filter @lumoralingo/web typecheck && pnpm --filter @lumoralingo/mobile typecheck
color.category.orange/blue -> color.category.<product-domain>.* -> deleted -> ui-tokens -> pnpm tokens:build && pnpm --filter @lumoralingo/web typecheck && pnpm --filter @lumoralingo/mobile typecheck
color.neon.* -> delete -> deleted -> ui-tokens -> pnpm tokens:build && pnpm lint:design-system
```

## Phase 5: RN Output Shape

```txt
colorTokens.core.* -> colorTokens.overlay.* -> migrated -> mobile -> pnpm --filter @lumoralingo/mobile typecheck
colorTokens.neutral.* -> primitiveColorTokens.neutral.* -> deleted -> mobile -> pnpm --filter @lumoralingo/mobile typecheck
colorTokens.palette.* -> primitiveColorTokens.* or semantic colorTokens.* -> deleted -> mobile -> pnpm --filter @lumoralingo/mobile typecheck
colorTokens.bg.* -> colorTokens.surface.* -> migrated -> mobile -> pnpm --filter @lumoralingo/mobile typecheck
colorTokens.accent.* -> colorTokens.action.* -> migrated -> mobile -> pnpm --filter @lumoralingo/mobile typecheck
colorTokens.semantic.* -> colorTokens.status.* -> migrated -> mobile -> pnpm --filter @lumoralingo/mobile typecheck
colorTokens.study.* -> colorTokens.learning.* -> migrated -> mobile -> pnpm --filter @lumoralingo/mobile typecheck
colorTokens.chart.* -> colorTokens.data.* -> migrated -> mobile -> pnpm --filter @lumoralingo/mobile typecheck
```

## Phase 6: Real Component Tokens

```txt
component.surface.* -> component.card.* / component.input.* / component.button.* -> deleted -> ui-tokens -> pnpm tokens:build && pnpm --filter @lumoralingo/ui-tokens test:tokens
missing button/card/input/badge/reader/podcast/review/transcript decision files -> added -> ui-tokens -> pnpm tokens:build && pnpm --filter @lumoralingo/ui-tokens test:tokens
```

## Phase 7: Guardrails

```txt
direct primitive generated output use in product UI -> reject outside approved exceptions -> migrated -> guardrails -> pnpm lint:design-system
direct engineering generated output use in product UI -> reject outside approved wrappers -> migrated -> guardrails -> pnpm lint:design-system
```
