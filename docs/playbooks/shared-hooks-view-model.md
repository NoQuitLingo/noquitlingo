---
name: Shared Hooks View Model
description: Use when moving shared Web/Mobile business logic into packages/shared hooks or adding cross-platform view-model hooks.
---

# Shared Hooks View Model

Use this playbook when extracting reusable Web/Mobile business logic.

## Contract

- Shared hooks live under `packages/shared/src/hooks/`.
- Shared hooks are pure logic/view-model hooks: no DOM, no React Native host components, no platform UI imports.
- Prefer returning `{ data, actions }` so Web and Mobile screens can bind the same state and operations to platform-specific UI.
- Keep platform rendering, layout, accessibility labels, and navigation wiring in `apps/web` or `apps/mobile`.
- If a hook needs platform behavior, depend on an injected adapter or a shared platform abstraction under `packages/shared/src/platform/` instead of importing app code.

## Examples

- `useWordExplainer` exposes explanation state and lookup actions.
- `useAudioPlayer`, `useReadingTracker`, and content hooks should keep playback/progress/business state reusable while leaving controls and visual states to each app.

## Zustand Selector Contracts

- Shared Zustand stores live in `packages/store`. Use named `create` imports and
  stable selector outputs: stored references, primitives, or `useShallow` around
  object/array projections. Allocating a new object, array, or fallback function
  on every snapshot read can loop under Zustand 5.
- `useAuthActions` owns its shallow subscription. Aggregate selectors such as
  `selectProgress` must be wrapped in `useShallow` when used by a React subscriber.
  Do not switch all stores to `zustand/traditional` merely to preserve v4 behavior.
- Persisted settings and downloads retain their existing keys and versions.
  Native hydration waits for the installed storage adapter; do not write defaults
  just to initialize storage or restore the retired unscoped auth snapshot.
- A `setState` replacement (`replace: true`) must include the complete state,
  including actions. Ordinary partial updates keep the default merge behavior.

## Guardrails

- Do not move app-only UI side effects into shared hooks just to reduce duplication.
- Do not make shared hooks import from `apps/*`.
- Preserve API-client type contracts from `@lumoralingo/api` when hook data depends on backend schemas.
