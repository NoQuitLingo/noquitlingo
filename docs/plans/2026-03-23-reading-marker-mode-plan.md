# Reading Marker Mode Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add a reading marker mode that records lookups without opening WordInspector popup, so clicks do not interrupt reading flow.

**Architecture:** Keep the behavior isolated to web reading mode by adding a local toggle and branching click handling in `ReadingMode`. Reuse existing lookup data model (`lookupItems`, `studyWordSet`, `studyPhraseSet`) and existing sentence/source metadata flow so side panel and jump behavior remain unchanged. Avoid shared-hook changes to reduce cross-page risk.

**Tech Stack:** React, TypeScript, Vite, existing `apiPost` auth client, existing reading UI components.

---

### Task 1: Add marker mode UI state and toolbar control

**Files:**

- Modify: `apps/web/src/components/reading/ReadingMode.tsx`
- Modify: `apps/web/src/components/reading/ReaderView.tsx`

**Step 1: Write the failing expectation (manual acceptance note)**

Define acceptance for this task: toolbar has a clear `Marker` toggle and toggling updates visual active/inactive state.

**Step 2: Implement minimal UI wiring**

- Add `markerModeEnabled` state in `ReadingMode`.
- Pass `markerModeEnabled` and `setMarkerModeEnabled` props into `ReaderView`.
- Render toggle button in `ReaderView` toolbar.

**Step 3: Verify UI behavior**

Run: `pnpm turbo dev --filter=@lumoralingo/web`

Expected:

- Reading page renders marker toggle.
- Toggle state changes visually and persists while page remains mounted.

### Task 2: Branch word-click behavior for silent marker mode

**Files:**

- Modify: `apps/web/src/components/reading/ReadingMode.tsx`

**Step 1: Write the failing expectation (manual acceptance note)**

Define acceptance for this task: marker mode on -> clicking word does not open `WordInspector`; marker mode off -> existing popup still opens.

**Step 2: Implement minimal behavior branch**

- Add a `logLookupSilently` helper in `ReadingMode` that posts to `/api/vocabulary/log`.
- In `handleWordClick`, when `markerModeEnabled` is true:
  - optionally play TTS if enabled,
  - call `logLookupSilently`,
  - update local `lookupItems`, `studyWordSet`, `studyPhraseSet`,
  - do not call `hookHandleWordClick`.
- Keep original path unchanged when marker mode is false.

**Step 3: Verify behavior**

Run: `pnpm turbo dev --filter=@lumoralingo/web`

Expected:

- Marker ON: no popup, lookup card appears, highlight updates.
- Marker OFF: popup opens exactly as before.

### Task 3: Preserve lookup metadata and error handling

**Files:**

- Modify: `apps/web/src/components/reading/ReadingMode.tsx`

**Step 1: Write the failing expectation (manual acceptance note)**

Define acceptance for this task: lookup cards created in marker mode still jump to sentence and include source-aware metadata.

**Step 2: Implement metadata-safe update path**

- Reuse existing `resolveSentenceIndex` and `sourceId` logic.
- Build key using returned log id when available; fallback to deterministic key.
- On API failure, keep UI responsive and show warning toast (`addToast`).

**Step 3: Verify behavior**

Run: `pnpm turbo dev --filter=@lumoralingo/web`

Expected:

- New card can jump to sentence.
- Failures do not open popup and show warning feedback.

### Task 4: Regression verification

**Files:**

- Verify only: `apps/web/src/components/reading/ReadingMode.tsx`, `apps/web/src/components/reading/ReaderView.tsx`

**Step 1: Run lint/type check for touched package**

Run: `pnpm turbo lint --filter=@lumoralingo/web`

Expected: no new lint errors from touched files.

**Step 2: Run web tests if available for quick safety**

Run: `pnpm turbo test --filter=@lumoralingo/web`

Expected: existing tests pass or unrelated pre-existing failures only.

**Step 3: Manual smoke checklist**

- Reading normal lookup still works.
- Marker mode silent logging works.
- Delete lookup and mark known still work.
- Mobile lookup drawer still opens and shows marker-created items.
