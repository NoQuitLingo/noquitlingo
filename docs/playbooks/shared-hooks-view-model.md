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

## Current Activity Context

- Per-domain owners project `ongoing` state and confirmed `recent` facts; the
  Context projection does not replace authoritative domain state.
- Consumers import this contract only from `@lumoralingo/shared/current-activity`,
  not the root shared barrel or internal `src/currentActivity/*` paths.
- Runtime ownership and shape follow the accepted, implemented
  [Current Activity Context architecture](../plans/2026-08-24-current-activity-context-architecture.md).

## Examples

- `useWordExplainer` exposes explanation state and lookup actions.
- `useAudioPlayer`, `useReadingTracker`, and content hooks should keep playback/progress/business state reusable while leaving controls and visual states to each app.
- Audiobook deliberately shares pure identity/download/progress/Study Basket and
  Current Activity primitives from `packages/shared`, while Web and Mobile keep
  separate app-lived playback services. Browser `HTMLAudioElement`, Android
  Media3, and Expo fallback have materially different lifetimes and native fact
  contracts; forcing them behind one hook would make a shallow module. Share
  presentation controls and pure state transitions, not physical player owners
  or Podcast persistence.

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

## Committed React State

- Do not publish latest props or callbacks by assigning refs during render.
  Web event/timer subscriptions may use a layout effect to update their callback
  refs before paint without restarting the subscription. A suspended render must
  not leak its values to the still-visible committed UI.
- Values consumed during render or passed to another hook (session identity,
  navigation intent, request-refresh status) belong in state. Imperative refs may
  remain for synchronous cancellation/ownership checks, but are not reactive
  subscription inputs.
- Create timestamps in the event that owns them, not during render. A generated
  asset's download name should remain stable until the next asset is generated.
- Imported functions are already stable; do not wrap them in `useCallback(fn, [])`.
  Use an inline callback only when binding arguments or reactive dependencies.

## Guardrails

- Do not move app-only UI side effects into shared hooks just to reduce duplication.
- Do not make shared hooks import from `apps/*`.
- Preserve API-client type contracts from `@lumoralingo/api` when hook data depends on backend schemas.
