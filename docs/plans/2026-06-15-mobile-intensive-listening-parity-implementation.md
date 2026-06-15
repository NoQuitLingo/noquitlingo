# Mobile Intensive Listening Parity Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Align native mobile podcast Intensive Listening with web mobile Focus Listening and server-backed study basket persistence.

**Architecture:** Add the shared study basket API wrapper first, then make the native unified player state hook hydrate and save through that wrapper with AsyncStorage as cache/fallback. Finally expose the native Focus Listening controls that already exist but are not wired into the real route.

**Tech Stack:** TypeScript, React Native/Expo, React hooks, TanStack Query mutation already in the route, Jest/Vitest-style package tests used by the repo.

---

### Task 1: Study Basket API Wrapper

**Files:**
- Create: `packages/api/src/endpoints/study-basket.ts`
- Modify: `packages/api/src/endpoints/index.ts`
- Test: `packages/api/src/endpoints/study-basket.test.ts`

**Steps:**
1. Write tests for `studyBasketApi.get(sourceType, contentId)` and `studyBasketApi.save(sourceType, contentId, payload)` verifying encoded URLs and payload forwarding.
2. Run the focused package API tests and confirm they fail because the wrapper does not exist.
3. Implement generated-schema type aliases for `StudyBasketPayload` and `StudyBasketResponse`, plus `get` and `save` methods using existing `apiGet` and `apiPut` helpers.
4. Export the wrapper from `packages/api/src/endpoints/index.ts`.
5. Re-run the focused package API tests and confirm they pass.

### Task 2: Native Study Basket Sync

**Files:**
- Modify: `apps/mobile/src/features/player/useUnifiedPlayerLocalState.ts`
- Modify: `apps/mobile/src/features/player/unifiedPlayerStorage.ts` if mapping helpers fit there better
- Test: `apps/mobile/src/features/player/useUnifiedPlayerLocalState.test.tsx`

**Steps:**
1. Add failing tests for server hydration overriding stale local cache when the API succeeds, AsyncStorage fallback when the API fails, and debounced server save after local state changes.
2. Implement mapping between mobile local `studyBasket`, `bookmarkedSentences`, `unclearMarks` and backend `StudyBasketPayload` / `StudyBasketResponse` shapes.
3. Keep scoped AsyncStorage reads/writes as the first cache/fallback layer.
4. Save to server only for supported `podcast` and `audiobook` source types with a short debounce, and avoid saving before initial hydration completes.
5. Re-run the focused mobile hook tests.

### Task 3: Native Focus Listening UI Wiring

**Files:**
- Modify: `apps/mobile/app/player/[sourceType]/[contentId].tsx`
- Modify: `apps/mobile/src/features/player/mobileUnifiedPlayerLayout.ts`
- Test: `apps/mobile/src/features/player/mobileUnifiedPlayerLayout.test.ts`

**Steps:**
1. Add failing tests showing podcast session tools include a Focus unclear section while audiobook remains unchanged.
2. Replace the route’s hard-coded `focusListeningActive = false` with state and default podcasts to Focus mode.
3. Add a compact Focus/Intensive toggle near the existing player header controls.
4. Render `FocusUnclearPanel` inside the session tools modal for podcast content.
5. Make `markUnclear` trigger replay only when replay count is greater than zero.
6. Re-run the layout tests and TypeScript/lint checks available for the touched mobile files.

### Task 4: Review And Verification Loop

**Files:**
- Inspect all changed files.

**Steps:**
1. Dispatch SubAgent review for spec compliance.
2. Apply only review findings that are in scope and technically justified.
3. Dispatch SubAgent review for code quality.
4. Apply only review findings that improve correctness, maintainability, or test reliability without broadening scope.
5. Repeat review if fixes are made.
6. Run focused verification commands and report any unavailable or failing commands exactly.
