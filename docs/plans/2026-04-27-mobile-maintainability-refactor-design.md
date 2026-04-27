# Mobile Maintainability Refactor Design

**Goal:** Reduce mobile technical debt through small, independently committable refactors that improve module boundaries, shared logic reuse, and architecture guardrails without changing product behavior.

**Context:** The mobile app already has useful feature boundaries under `apps/mobile/src/features`, native-first reading rendering, shared API/store packages, and mobile style audits. The main maintenance risks are concentrated in giant screens/routes, duplicated transcript/collocation rendering, inconsistent store subscription patterns, and weak automation around known architecture pitfalls.

## Approach

Use incremental refactoring instead of a broad rewrite. Each step should preserve behavior, run the narrowest relevant checks, and be committed before the next step starts.

## Task Boundaries

1. **Collocation Filtering Convergence**
   - Replace local `basic|core|full` difficulty filtering in Podcast intensive and Audiobook flows with `filterCollocationsByLevel` from `@lumoralingo/shared`.
   - Keep page-specific prefetch, segment selection, and rendering unchanged.

2. **Reading Store Subscription Tightening**
   - Replace full `useSettingsStore()` subscription in the Reading route with selectors for the exact settings used by the screen.
   - Preserve existing reading behavior, lookup logging, content review, and marker-mode flows.

3. **Mobile Guardrail Hardening**
   - Extend route/style audits to make known debt visible and prevent new high-risk patterns.
   - Prefer warning/reporting for existing debt and strict failures only where the project already has safe boundaries.

4. **Route And Screen Boundary Refactors**
   - Gradually move large route files toward route adapter + feature screen + view-model hook.
   - Start with low-risk extraction and avoid changing navigation contracts.

5. **Transcript And Sentence Rendering Reuse**
   - Extract shared transcript/collocation UI primitives for Podcast intensive and Audiobook before touching native Reading.
   - Later, move cross-platform sentence span computation into `packages/shared` so Web and mobile renderers share semantics.

6. **Playback Boundary Cleanup**
   - Clarify audio controller, session tracking, route-local state, and global podcast playback responsibilities.
   - Avoid one-shot replacement of `AudioService`; migrate in small, smoke-tested steps.

## Non-Goals

- Do not redesign the mobile UI.
- Do not change backend API contracts.
- Do not revert mobile Reading to WebView rendering.
- Do not remove existing routes without wired replacements.
- Do not introduce mobile native dependencies into shared packages.
- Do not rewrite the full player stack in one pass.

## Verification

For each committed step, run the smallest relevant mobile checks. Style or route audit changes should include `pnpm --filter @lumoralingo/mobile run lint`. Refactors touching shared logic should include targeted tests when available, and final summaries should state exactly which checks passed or failed.
