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

## Guardrails

- Do not move app-only UI side effects into shared hooks just to reduce duplication.
- Do not make shared hooks import from `apps/*`.
- Preserve API-client type contracts from `@lumoralingo/api` when hook data depends on backend schemas.
