# Mobile Sources IA Alignment Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Replace mobile top-level `Library` and `Discover` tabs with a single `Sources` workspace and update all related routes, labels, and return flows to match web information architecture.

**Architecture:** Keep `apps/mobile/app/sources.tsx` as the only real source-management workspace. Remove `library` / `discover` as top-level mobile destinations, route all source-management entry points through `sources`, and restrict `Library` / `Discover` to internal `Sources` page state only.

**Tech Stack:** Expo Router, React Native, TypeScript, TanStack Query, Vitest

---

### Task 1: Add the unified Sources tab entry and remove old top-level tab exposure

**Files:**

- Create: `apps/mobile/app/(tabs)/sources.tsx`
- Modify: `apps/mobile/app/(tabs)/_layout.tsx`
- Test: `apps/mobile/app/(tabs)/_layout.tsx` (manual structure verification)

**Step 1: Write the failing test**

Add or extend a focused test that asserts the mobile tab topology exposes `Sources` and no longer exposes top-level `Library` / `Discover`. If no practical automated tab-layout test exists, document this as a manual verification point and cover the route contract in route-mapper tests instead.

**Step 2: Run test to verify it fails**

Run the focused test if added. If this stays manual, skip to route verification in later tasks and record that tab exposure is verified by code inspection plus typecheck.

**Step 3: Write minimal implementation**

- Add `apps/mobile/app/(tabs)/sources.tsx` that renders `SourcesScreen` with `hideBack`.
- Update tab config to expose `Sources` instead of `Library` and `Discover`.
- Remove public tab entries for `library` and `discover`.

**Step 4: Run test to verify it passes**

Run the same focused test if one exists, otherwise rely on typecheck and later route verification.

**Step 5: Commit**

Do not commit unless explicitly requested by the user.

### Task 2: Make `/sources?...` the only mobile route-mapping target for source management

**Files:**

- Modify: `apps/mobile/src/utils/mobileRouteMapper.ts`
- Test: `apps/web/src/utils/mobileRouteMapper.test.ts`

**Step 1: Write the failing test**

Add assertions for:

```ts
expect(mapBackendRouteToMobile("/sources?tab=library")).toBe("/sources");
expect(
  mapBackendRouteToMobile("/sources?tab=discover&source_type=podcast"),
).toBe("/sources?tab=discover&source_type=podcast");
```

Adjust exact expectations if the implementation preserves the `library` query explicitly, but do not allow outputs pointing at `/(tabs)/library` or `/(tabs)/discover`.

**Step 2: Run test to verify it fails**

Run:

```bash
pnpm --filter @lumoralingo/web test -- src/utils/mobileRouteMapper.test.ts
```

Expected: FAIL because mapper still points `/sources` to `/(tabs)/library` or `/(tabs)/discover`.

**Step 3: Write minimal implementation**

Update the mapper so `/sources` always returns the unified sources route and preserves query params needed for internal tab/filter state.

**Step 4: Run test to verify it passes**

Run:

```bash
pnpm --filter @lumoralingo/web test -- src/utils/mobileRouteMapper.test.ts
```

Expected: PASS.

**Step 5: Commit**

Do not commit unless explicitly requested by the user.

### Task 3: Remove old route dependencies and update source-entry callers

**Files:**

- Modify: `apps/mobile/app/reading/index.tsx`
- Modify: `apps/mobile/src/components/PlayerBar.tsx`
- Search/update callers under: `apps/mobile/app/**/*.tsx`, `apps/mobile/src/**/*.tsx`
- Test: `apps/web/src/utils/mobileRouteMapper.test.ts`

**Step 1: Write the failing test**

Extend route-mapper tests to ensure source-management paths resolve without any dependence on old `library` / `discover` wrappers.

**Step 2: Run test to verify it fails**

Run the focused route-mapper test.

**Step 3: Write minimal implementation**

- Stop importing or rendering `LibraryScreen` from `reading/index.tsx`.
- Route reading-index fallback to unified `Sources`.
- Update `PlayerBar` tab-screen detection to include `sources` and remove assumptions that `/library` is a primary tab route.
- Replace any remaining direct `/(tabs)/library` or `/(tabs)/discover` navigations with `/sources?tab=...`.

**Step 4: Run test to verify it passes**

Re-run the focused route-mapper test and then typecheck.

**Step 5: Commit**

Do not commit unless explicitly requested by the user.

### Task 4: Align Sources workspace titles, CTA copy, and return flows

**Files:**

- Modify: `apps/mobile/app/sources.tsx`
- Modify: `apps/mobile/app/study/[id].tsx`
- Modify: `apps/mobile/app/nav.tsx`
- Test: `apps/mobile/app/study/[id].tsx` (behavior via typecheck/manual flow)

**Step 1: Write the failing test**

Add a focused test if practical for the route or string-level behavior. If not practical, identify exact strings and return targets to verify manually after typecheck:

- `Source Library` -> `Sources`
- `Return to Library` -> `Return to Sources`
- `Go to Library` -> `Go to Sources`
- `Open Source Library` -> `Open Sources`

Keep `Go to Discover` where it refers to the internal Sources subview.

**Step 2: Run test to verify it fails**

Run the focused test if added; otherwise verify the old strings still exist before editing.

**Step 3: Write minimal implementation**

- Update the workspace header in `sources.tsx` to `Sources`.
- Keep internal view labels `Library` / `Discover` only where they describe page-internal tabs.
- Update sentence-study fallback and completion buttons to route to `/sources?tab=library` and use `Sources` wording.
- Update nav collection empty-state CTA wording to `Open Sources` while still routing to `/sources?tab=library`.

**Step 4: Run test to verify it passes**

Run typecheck and confirm the updated source/return wording appears only where intended.

**Step 5: Commit**

Do not commit unless explicitly requested by the user.

### Task 5: Remove obsolete top-level `library` / `discover` tab files if no callers remain

**Files:**

- Delete: `apps/mobile/app/(tabs)/library.tsx`
- Delete: `apps/mobile/app/(tabs)/discover.tsx`
- Search/update references across: `apps/mobile/**/*.{ts,tsx}`

**Step 1: Write the failing test**

Use the existing route-mapper test plus compile checks as the safety net. There may not be a dedicated file-existence test worth adding.

**Step 2: Run test to verify it fails**

Skip direct failure if unnecessary; the meaningful failure is any unresolved import or route usage after deletion.

**Step 3: Write minimal implementation**

- Delete obsolete tab wrapper files once all references are gone.
- Confirm no imports or direct pushes to those routes remain.

**Step 4: Run test to verify it passes**

Run mobile TypeScript compile check to catch any stale imports or route references.

**Step 5: Commit**

Do not commit unless explicitly requested by the user.

### Task 6: Update documentation to reflect the new mobile IA contract

**Files:**

- Modify: `docs/playbooks/mobile-architecture.md`
- Modify: `docs/plans/2026-03-27-mobile-web-parity-plan.md`

**Step 1: Write the failing test**

No automated test required. The failure condition is stale documentation that still describes mobile top-level `Library` / `Discover` tabs as the intended IA.

**Step 2: Run test to verify it fails**

Read the relevant sections and confirm they still describe the obsolete topology.

**Step 3: Write minimal implementation**

- Update mobile architecture docs to describe `Sources` as the mobile top-level workspace.
- Update the older parity plan with a dated follow-up note explaining the previous 6-tab structure was superseded by the unified `Sources` IA.

**Step 4: Run test to verify it passes**

Re-read the updated sections and confirm they match the new contract.

**Step 5: Commit**

Do not commit unless explicitly requested by the user.

### Task 7: Run focused verification

**Files:**

- Test: `apps/web/src/utils/mobileRouteMapper.test.ts`
- Verify: mobile app source files changed in previous tasks

**Step 1: Run focused route test**

```bash
pnpm --filter @lumoralingo/web test -- src/utils/mobileRouteMapper.test.ts
```

Expected: PASS.

**Step 2: Run mobile TypeScript compile**

```bash
pnpm --filter @lumoralingo/mobile exec tsc --noEmit
```

Expected: PASS.

**Step 3: Run mobile style audit**

```bash
pnpm --filter @lumoralingo/mobile run lint:styles
```

Expected: PASS.

**Step 4: Optional additional verification**

If a focused web typecheck or affected test suite is needed after route test changes, run it before completion.

**Step 5: Commit**

Do not commit unless explicitly requested by the user.
