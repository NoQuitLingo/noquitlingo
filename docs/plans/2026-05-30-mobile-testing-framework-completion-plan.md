# Mobile Testing Framework Completion Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Finish the mobile test-framework migration from `react-test-renderer`-based mobile source tests to formal `jest-expo`/RNTL tests for user-facing React Native behavior, while keeping Vitest for pure logic and explicit adapter contracts.

**Architecture:** Keep the mobile package in a dual-runner state: formal Jest (`*.jest.test.{ts,tsx}`) owns migrated React Native UI and route behavior, while Vitest remains for pure logic, scripts, guardrails, and explicitly retained adapter contracts. Migrate tests in risk order, preserving behavior-equivalent coverage before deleting legacy renderer tests. Delete the local renderer helper only after no mobile source test references `react-test-renderer`, `renderWithAct`, or `suppressReactTestRendererDeprecationWarning`; remove the package dependency only if peer-dependency verification proves it is safe.

**Tech Stack:** Expo SDK 55, React Native 0.83, React 19.2, `jest-expo`, `@testing-library/react-native`, Vitest, pnpm workspaces.

---

## Repo Constraints

- Do not use git worktrees unless the user explicitly asks.
- Do not commit unless the user explicitly asks. The commit checkpoints below are review boundaries, not commands to run automatically.
- Do not use SubAgent to modify code unless the user explicitly asks.
- Use `apply_patch` for manual file edits.

## Current Evidence To Refresh Before Starting

Run from the repo root:

```powershell
pnpm --filter @lumoralingo/mobile run test:jest
pnpm --filter @lumoralingo/mobile test
pnpm --filter @lumoralingo/mobile typecheck
pnpm --filter @lumoralingo/mobile lint
rg -l 'react-test-renderer|renderWithAct|suppressReactTestRendererDeprecationWarning' "apps/mobile/src" -g "*.test.ts" -g "*.test.tsx" -g "*.ts" -g "*.tsx"
```

Expected starting point from the 2026-05-30 scan:

- 16 formal Jest files under `apps/mobile/src/**/*.jest.test.{ts,tsx}`.
- 21 broad mobile source matches under `apps/mobile/src` when searching for `react-test-renderer`, `renderWithAct`, and `suppressReactTestRendererDeprecationWarning`.
- The broad inventory includes two helper-only consumers that direct package search misses: `apps/mobile/src/features/auth/login-screen-keyboard.test.tsx` and `apps/mobile/src/features/podcast/PodcastHomeScreen.flatListColumns.test.tsx`.

If the list differs, update the task order before editing.

## Existing Patterns To Reuse

- `apps/mobile/src/components/ImageLightbox.jest.test.tsx` for simple visible RNTL assertions.
- `apps/mobile/src/features/podcast/PodcastPlaylistModal.jest.test.tsx` for inputs, presses, and feedback assertions.
- `apps/mobile/src/features/reading/native/ReadingLookupSheet.jest.test.tsx` for bottom-sheet tests and narrow `UNSAFE_getByType` adapter checks.
- `apps/mobile/src/test/renderWithProviders.tsx` for SafeAreaProvider wrapping and `setupUser()`.
- `apps/mobile/src/features/sources/screens/SourceShelfGrid.test.tsx` for FlatList prop capture patterns under RNTL/Vitest.
- `apps/mobile/src/features/podcast/PodcastHomeScreen.flatListColumns.test.tsx` is useful for FlatList mocking but is legacy-contaminated until its renderer warning helper import is removed.

## Explicit Non-Goals

- Do not migrate `packages/shared` renderer-based tests in this mobile-only phase. Those tests currently exist and may still affect whether the workspace needs `react-test-renderer` installed.
- Do not make Maestro a required PR gate.
- Do not remove mobile Vitest entirely.

---

### Task 1: Baseline And Inventory

**Files:**
- Read: `apps/mobile/package.json`
- Read: `apps/mobile/jest.config.cjs`
- Read: `apps/mobile/vitest.config.ts`
- Read: `apps/mobile/src/test/renderWithProviders.tsx`
- Read: all files returned by the broad renderer/helper inventory command.
- Modify if needed: `docs/plans/2026-05-30-mobile-testing-framework-completion-plan.md`

**Step 1: Run the baseline gates**

Run:

```powershell
pnpm --filter @lumoralingo/mobile run test:jest
pnpm --filter @lumoralingo/mobile test
pnpm --filter @lumoralingo/mobile typecheck
pnpm --filter @lumoralingo/mobile lint
```

Expected: all pass or failures are recorded before migration starts. Do not start migration while the baseline is unexplained red.

**Step 2: Refresh the renderer inventory**

Run:

```powershell
rg -l 'react-test-renderer|renderWithAct|suppressReactTestRendererDeprecationWarning' "apps/mobile/src" -g "*.test.ts" -g "*.test.tsx" -g "*.ts" -g "*.tsx"
```

Expected: inventory is close to the current 21-file broad list. If files were added or removed, update the migration batches before editing.

**Step 3: Classify each file**

Use these categories:

- Low-risk UI behavior.
- Hook harness.
- Medium UI with side effects or animation.
- List or virtualization contract.
- Native reading renderer contract.
- Cleanup helper.
- Target runner: formal Jest, Vitest pure, or Vitest adapter contract.

Expected: each file has a target category and a migration target before changes begin.

**Review checkpoint:** Share the refreshed inventory and changed assumptions. Do not commit unless requested.

---

### Task 2: Migrate Low-Risk UI Tests, Batch A

**Files:**
- Create: `apps/mobile/src/components/DictionaryResults.jest.test.tsx`
- Delete after parity: `apps/mobile/src/components/DictionaryResults.test.tsx`
- Create: `apps/mobile/src/features/podcast/PodcastArtworkImage.jest.test.tsx`
- Delete after parity: `apps/mobile/src/features/podcast/PodcastArtworkImage.test.tsx`
- Create: `apps/mobile/src/components/podcast/PodcastDetailView.loadingState.jest.test.tsx`
- Delete after parity: `apps/mobile/src/components/podcast/PodcastDetailView.loadingState.test.tsx`
- Create: `apps/mobile/src/features/reading/native/ReadingTocSheet.jest.test.tsx`
- Delete after parity or reduce to pure resolver-only coverage: `apps/mobile/src/features/reading/native/ReadingTocSheet.test.tsx`

**Step 1: Convert `DictionaryResults.test.tsx`**

Read the existing assertions first. Create the formal Jest replacement. Preserve the memo/export contract if it is intentional, replace renderer rendering with RNTL, and convert `vi.*` mocks to Jest APIs:

```tsx
import { render, screen } from "@testing-library/react-native";
```

Expected target assertions:

- The headword or primary visible result text renders.
- Any memo contract remains a pure assertion that does not use `react-test-renderer`.

**Step 2: Run the focused file**

Run:

```powershell
pnpm --filter @lumoralingo/mobile run test:jest -- --runTestsByPath src/components/DictionaryResults.jest.test.tsx
```

Expected: pass.

**Step 3: Convert `PodcastArtworkImage.test.tsx`**

Replace `create()` with RNTL `render`, `rerender`, and event invocation in a formal Jest file. Prefer visible/testID queries. Use `UNSAFE_getByType` or `UNSAFE_getByProps` only if the component exposes image error handling only through props.

Expected target assertions:

- Initial artwork URI is selected.
- With a single candidate, `onError` hides the image or falls back to the existing icon state.
- With multiple or changed URI candidates, image selection resets to the correct first available source.

**Step 4: Run the focused file**

Run:

```powershell
pnpm --filter @lumoralingo/mobile run test:jest -- --runTestsByPath src/features/podcast/PodcastArtworkImage.jest.test.tsx
```

Expected: pass.

**Step 5: Convert `PodcastDetailView.loadingState.test.tsx`**

Replace renderer usage with RNTL in a formal Jest file. Assert the current episode cover/buffering state with visible text, `testID`, or an `ActivityIndicator` query scoped to the current episode/card surface when possible.

Expected target assertions:

- The loading indicator appears only for the current buffering episode state.
- A non-current episode and a non-buffering current episode do not show the same spinner.
- Existing mocks remain local to the test.

**Step 6: Run the focused file**

Run:

```powershell
pnpm --filter @lumoralingo/mobile run test:jest -- --runTestsByPath src/components/podcast/PodcastDetailView.loadingState.jest.test.tsx
```

Expected: pass.

**Step 7: Convert `ReadingTocSheet.test.tsx`**

Keep `resolveReadingTocItemAction` assertions either in the formal Jest file or in a pure Vitest file without renderer imports. Convert sheet rendering to formal Jest/RNTL, using SafeArea wrapping if required.

Expected target assertions:

- Current and unavailable TOC rows render correctly.
- Pressing a selectable source calls the callback with the existing payload.
- Resolver behavior remains covered without renderer.

**Step 8: Run the focused file**

Run:

```powershell
pnpm --filter @lumoralingo/mobile run test:jest -- --runTestsByPath src/features/reading/native/ReadingTocSheet.jest.test.tsx
```

Expected: pass.

**Step 9: Run batch verification**

Run:

```powershell
pnpm --filter @lumoralingo/mobile run test:jest
pnpm --filter @lumoralingo/mobile test
```

Expected: pass.

**Review checkpoint:** Inspect `git diff` and confirm no behavior coverage was weakened. Do not commit unless requested.

---

### Task 3: Migrate Low-Risk UI Tests, Batch B

**Files:**
- Create: `apps/mobile/src/features/nav/components/NavHomeSkeleton.jest.test.tsx`
- Delete after parity: `apps/mobile/src/features/nav/components/NavHomeSkeleton.test.tsx`
- Create: `apps/mobile/src/features/nav/components/NavHomeEntrance.jest.test.tsx`
- Delete after parity: `apps/mobile/src/features/nav/components/NavHomeEntrance.test.tsx`
- Create: `apps/mobile/src/features/performance/stats-screen.jest.test.tsx`
- Delete after parity: `apps/mobile/src/features/performance/stats-screen.test.tsx`
- Create: `apps/mobile/src/components/DictionaryModal.jest.test.tsx`
- Delete after parity: `apps/mobile/src/components/DictionaryModal.test.tsx`

**Step 1: Convert `NavHomeSkeleton.test.tsx`**

Use RNTL queries for visible and hidden accessibility behavior. Use narrow `UNSAFE_*` access only for shimmer/testID/style contracts that cannot be observed through public queries.

Expected target assertions:

- Skeleton loading labels remain hidden from visible copy where intended.
- Source and collection placeholders are still distinguishable by stable testIDs.
- Shimmer regression constraints remain covered: narrow shimmer width, no high-alpha band, and no diagonal rotation.

**Step 2: Run the focused file**

Run:

```powershell
pnpm --filter @lumoralingo/mobile run test:jest -- --runTestsByPath src/features/nav/components/NavHomeSkeleton.jest.test.tsx
```

Expected: pass.

**Step 3: Convert `NavHomeEntrance.test.tsx`**

Keep the Animated mock/call-capture logic in a formal Jest file. Replace renderer tree checks with RNTL rendering and visible child assertions.

Expected target assertions:

- Children render.
- Animation starts with the existing native-driver, delay, and translateY behavior if that is what the old test protected.

**Step 4: Run the focused file**

Run:

```powershell
pnpm --filter @lumoralingo/mobile run test:jest -- --runTestsByPath src/features/nav/components/NavHomeEntrance.jest.test.tsx
```

Expected: pass.

**Step 5: Convert `stats-screen.test.tsx`**

Use formal Jest/RNTL for tab labels, KPI sections, SafeArea shell, and CSV export actions. Keep side-effect mocks local.

Expected target assertions:

- Granularity labels render.
- SafeArea shell and edge configuration remain covered.
- KPI strip layout remains covered, including one non-wrapping row and card sizing constraints.
- CSV export uses the same filename, content, encoding, and sharing options.

**Step 6: Run the focused file**

Run:

```powershell
pnpm --filter @lumoralingo/mobile run test:jest -- --runTestsByPath src/features/performance/stats-screen.jest.test.tsx
```

Expected: pass.

**Step 7: Convert `DictionaryModal.test.tsx`**

This test has side effects and tab-driven loading. Migrate to a formal Jest file in two small edits:

- First convert static rendering and memoized heavy-section assertions.
- Then convert usages-tab interaction with `fireEvent.press`.

Expected target assertions:

- Phrase fallback state renders.
- Usages API is not called before the usages tab is opened.
- Usages API is called after opening the tab with the current-book scope.

**Step 8: Run the focused file**

Run:

```powershell
pnpm --filter @lumoralingo/mobile run test:jest -- --runTestsByPath src/components/DictionaryModal.jest.test.tsx
```

Expected: pass.

**Step 9: Run batch verification**

Run:

```powershell
pnpm --filter @lumoralingo/mobile run test:jest
pnpm --filter @lumoralingo/mobile test
```

Expected: pass.

**Review checkpoint:** Inspect `git diff`. Do not commit unless requested.

---

### Task 4: Migrate Simple Hook Harness Tests

**Files:**
- Modify: `apps/mobile/src/features/nav/useNavBackHandler.test.tsx`
- Modify: `apps/mobile/src/features/nav/useRefreshDashboardOnFocus.test.tsx`
- Modify: `apps/mobile/src/features/player/useUnifiedPlayerLocalState.test.tsx`

**Step 1: Establish a null-component harness pattern**

Use a small local component rather than `react-test-renderer`:

```tsx
import { render, waitFor } from "@testing-library/react-native/pure";

function Harness(props: HarnessProps) {
  useHookUnderTest(props);
  return null;
}
```

These hook harnesses may remain Vitest tests when they are not user-facing UI behavior. If retained in Vitest, use `@testing-library/react-native/pure` and focused `vitest run` commands. If a test is moved to formal Jest, rename it to `*.jest.test.tsx`, use `@testing-library/react-native`, and convert all `vi.*` APIs to Jest equivalents.

**Step 2: Convert `useNavBackHandler.test.tsx`**

Expected target assertions:

- Registers hardware back handler on focus when enabled.
- Consumes back and calls the provided callback.
- Cleans up on unmount or disabled state.

Run:

```powershell
pnpm --filter @lumoralingo/mobile exec vitest run src/features/nav/useNavBackHandler.test.tsx
```

Expected: pass.

**Step 3: Convert `useRefreshDashboardOnFocus.test.tsx`**

Expected target assertions:

- Skips first focus.
- Refetches on later focus.
- Respects disabled behavior and optional `onFocus`.

Run:

```powershell
pnpm --filter @lumoralingo/mobile exec vitest run src/features/nav/useRefreshDashboardOnFocus.test.tsx
```

Expected: pass.

**Step 4: Convert `useUnifiedPlayerLocalState.test.tsx`**

Expected target assertions:

- Loads scoped AsyncStorage state.
- Saves state in the same order as before.
- Clears stale collection state when content scope changes.

Use `waitFor` for async storage effects instead of `act(create(...))`.

Run:

```powershell
pnpm --filter @lumoralingo/mobile exec vitest run src/features/player/useUnifiedPlayerLocalState.test.tsx
```

Expected: pass.

**Step 5: Run batch verification**

Run:

```powershell
pnpm --filter @lumoralingo/mobile exec vitest run src/features/nav/useNavBackHandler.test.tsx src/features/nav/useRefreshDashboardOnFocus.test.tsx src/features/player/useUnifiedPlayerLocalState.test.tsx
pnpm --filter @lumoralingo/mobile test
```

Expected: pass.

**Review checkpoint:** Inspect `git diff`. Do not commit unless requested.

---

### Task 5: Remove Helper-Only Renderer Consumers

**Files:**
- Modify: `apps/mobile/src/features/auth/login-screen-keyboard.test.tsx`
- Modify: `apps/mobile/src/features/podcast/PodcastHomeScreen.flatListColumns.test.tsx`

**Step 1: Convert `login-screen-keyboard.test.tsx` away from `renderWithAct`**

This is a layout/adapter contract rather than a formal Jest UI behavior test. Keep it in Vitest unless the implementation proves easier under Jest. Replace `renderWithAct` with RNTL `/pure` rendering or a minimal adapter prop-capture pattern.

Expected target assertions:

- `KeyboardAvoidingView` keeps `behavior="padding"`.
- `ScrollView` keeps `contentInsetAdjustmentBehavior="automatic"`.
- `ScrollView` keeps `keyboardShouldPersistTaps="handled"`.
- `contentContainerStyle` keeps `flexGrow: 1` and `justifyContent: "center"`.
- The test no longer imports `renderWithAct` or `suppressReactTestRendererDeprecationWarning`.

Run:

```powershell
pnpm --filter @lumoralingo/mobile exec vitest run src/features/auth/login-screen-keyboard.test.tsx
```

Expected: pass.

**Step 2: Remove the warning helper from `PodcastHomeScreen.flatListColumns.test.tsx`**

This file already uses RNTL `/pure`; remove the renderer-warning suppression import and setup. Keep the FlatList `numColumns` key-change regression coverage intact.

Run:

```powershell
pnpm --filter @lumoralingo/mobile exec vitest run src/features/podcast/PodcastHomeScreen.flatListColumns.test.tsx
```

Expected: pass.

**Step 3: Run batch verification**

Run:

```powershell
pnpm --filter @lumoralingo/mobile exec vitest run src/features/auth/login-screen-keyboard.test.tsx src/features/podcast/PodcastHomeScreen.flatListColumns.test.tsx
pnpm --filter @lumoralingo/mobile test
```

Expected: pass.

**Review checkpoint:** Inspect `git diff`. Do not commit unless requested.

---

### Task 6: Migrate List And Virtualization Contract Tests

**Files:**
- Create if user-visible behavior is split to Jest: `apps/mobile/src/features/nav/components/NavSourceGrid.jest.test.tsx`
- Modify or delete after parity: `apps/mobile/src/features/nav/components/NavSourceGrid.test.tsx`
- Create for UI behavior if needed: `apps/mobile/src/components/UnifiedArticleListMobile.jest.test.tsx`
- Modify for pure/helper or adapter contracts: `apps/mobile/src/components/UnifiedArticleListMobile.test.ts`

**Step 1: Read before editing**

Read these source files and current tests:

- `apps/mobile/src/features/nav/components/NavSourceGrid.tsx`
- `apps/mobile/src/features/nav/components/NavSourceGrid.test.tsx`
- `apps/mobile/src/components/UnifiedArticleListMobile.tsx`
- `apps/mobile/src/components/UnifiedArticleListMobile.test.ts`
- Existing FlatList RNTL examples: `apps/mobile/src/features/sources/screens/SourceShelfGrid.test.tsx`, and `apps/mobile/src/features/podcast/PodcastHomeScreen.flatListColumns.test.tsx` after Task 5 removes its helper import.

Expected: know which assertions are user-visible and which are virtualization adapter contracts.

**Step 2: Convert `NavSourceGrid.test.tsx`**

Use formal Jest/RNTL for user-visible source-grid behavior. Keep a Vitest adapter-contract test only if it protects virtualization props that are not user-visible.

Expected target assertions:

- Source rows/cards render the same visible labels.
- Custom renderer behavior remains covered.
- Failed source badge or tooltip behavior still works.
- Virtualization props are asserted through captured FlatList props, not renderer tree snapshots, and are clearly marked as adapter contracts if they remain in Vitest.

Run:

```powershell
pnpm --filter @lumoralingo/mobile run test:jest -- --runTestsByPath src/features/nav/components/NavSourceGrid.jest.test.tsx
pnpm --filter @lumoralingo/mobile exec vitest run src/features/nav/components/NavSourceGrid.test.tsx
```

Expected: pass. If the Vitest file is deleted because all coverage moved to Jest, omit the second command and note that in the review checkpoint.

**Step 3: Split or convert `UnifiedArticleListMobile.test.ts` deliberately**

If the file mixes pure helpers and UI rendering, keep pure helper tests in `UnifiedArticleListMobile.test.ts` and move component behavior to `UnifiedArticleListMobile.jest.test.tsx`. Do not introduce `.behavior.test.tsx` or `.rntl.test.tsx` for formal Jest coverage because those suffixes are Vitest-owned unless runner config changes.

Expected target assertions:

- Back control remains visible and actionable.
- Mark-read action remains covered.
- The list does not fetch every book's chapters eagerly.
- Switching books hides stale chapters immediately.
- Failed catalog books do not request chapters.
- Focus refresh skips the initial focus and reloads on later focus.
- Lazy chapter fetching and loading transitions remain covered.
- Failed conversion messages remain visible.
- FlatList data/virtualization contracts are asserted through RNTL-compatible prop capture.

Run:

```powershell
pnpm --filter @lumoralingo/mobile exec vitest run src/components/UnifiedArticleListMobile.test.ts
pnpm --filter @lumoralingo/mobile run test:jest -- --runTestsByPath src/components/UnifiedArticleListMobile.jest.test.tsx
```

If no Jest split is created because the file is pure/adapter-only after migration, omit the Jest command and document why.

Expected: pass.

**Step 4: Run batch verification**

Run:

```powershell
pnpm --filter @lumoralingo/mobile run test:jest
pnpm --filter @lumoralingo/mobile exec vitest run src/features/nav/components/NavSourceGrid.test.tsx src/components/UnifiedArticleListMobile.test.ts
pnpm --filter @lumoralingo/mobile test
```

Expected: pass. If one of the old Vitest files was deleted because all coverage moved to formal Jest, omit it from the focused Vitest command and document that in the checkpoint.

**Review checkpoint:** Inspect `git diff` and confirm no virtualization contract was silently dropped. Do not commit unless requested.

---

### Task 7: Migrate Native Reading Leaf Tests

**Files:**
- Create for behavior: `apps/mobile/src/features/reading/native/NativeSentence.jest.test.tsx`
- Modify or delete after parity: `apps/mobile/src/features/reading/native/NativeSentence.test.tsx`
- Create for behavior: `apps/mobile/src/features/reading/native/NativeParagraphBlock.jest.test.tsx`
- Modify or delete after parity: `apps/mobile/src/features/reading/native/NativeParagraphBlock.test.tsx`
- Read: `apps/mobile/src/features/reading/native/NativeSentenceStyle.test.ts`

**Step 1: Read old assertions and source code**

Read:

- `apps/mobile/src/features/reading/native/NativeSentence.tsx`
- `apps/mobile/src/features/reading/native/NativeSentence.test.tsx`
- `apps/mobile/src/features/reading/native/NativeParagraphBlock.tsx`
- `apps/mobile/src/features/reading/native/NativeParagraphBlock.test.tsx`

Expected: identify press/timer/style contracts that are not directly visible. Before editing, make a short local checklist of old assertion, contract type, new test location, and retained/rewritten/removed status.

**Step 2: Convert `NativeSentence.test.tsx`**

Use formal Jest/RNTL `render`, `fireEvent`, fake timers, and narrow prop assertions for interaction behavior. Keep or move pure `getNativeSentenceTokenStyle` assertions to `NativeSentenceStyle.test.ts` instead of recreating them through RNTL if that file already covers the variant.

Expected target assertions:

- Token text renders with native layout contracts only when not already covered by `NativeSentenceStyle.test.ts`.
- Stale drag commit and active drag cancel behavior remain covered.
- Late scroll abort and follow-up press suppression remain covered.
- Benchmark event behavior remains covered if it existed before.

Run:

```powershell
pnpm --filter @lumoralingo/mobile run test:jest -- --runTestsByPath src/features/reading/native/NativeSentence.jest.test.tsx
pnpm --filter @lumoralingo/mobile exec vitest run src/features/reading/native/NativeSentenceStyle.test.ts
```

Expected: pass.

**Step 3: Convert `NativeParagraphBlock.test.tsx`**

Expected target assertions:

- Sentence ordering and layout callbacks remain covered.
- Token press payloads remain covered.
- Highlight timers and touch target props remain covered.
- Image block URL, lightbox, and dimension behavior remain covered.

Run:

```powershell
pnpm --filter @lumoralingo/mobile run test:jest -- --runTestsByPath src/features/reading/native/NativeParagraphBlock.jest.test.tsx
```

Expected: pass.

**Step 4: Run batch verification**

Run:

```powershell
pnpm --filter @lumoralingo/mobile run test:jest -- --runTestsByPath src/features/reading/native/NativeSentence.jest.test.tsx src/features/reading/native/NativeParagraphBlock.jest.test.tsx
pnpm --filter @lumoralingo/mobile exec vitest run src/features/reading/native/NativeSentenceStyle.test.ts
pnpm --filter @lumoralingo/mobile test
```

Expected: pass.

**Review checkpoint:** Inspect `git diff` and confirm native interaction edge cases are preserved. Do not commit unless requested.

---

### Task 8: Migrate High-Risk Native Reading Renderer Contracts

**Files:**
- Modify: `apps/mobile/src/features/reading/native/NativePageReadingRenderer.test.tsx`
- Modify: `apps/mobile/src/features/reading/native/NativeReadingRenderer.test.tsx`

**Step 1: Read adapter context before editing**

Read:

- `apps/mobile/src/features/reading/native/NativePageReadingRenderer.tsx`
- `apps/mobile/src/features/reading/native/NativePageReadingRenderer.test.tsx`
- `apps/mobile/src/features/reading/native/NativeReadingRenderer.tsx`
- `apps/mobile/src/features/reading/native/NativeReadingRenderer.test.tsx`
- Any local `LegendListAdapter` or virtualization adapter used by those components.

Expected: classify each assertion as behavior, pure mapping, or adapter contract. Do not delete adapter contracts just because RNTL cannot express them directly.

Before editing either file, create a temporary assertion inventory in the task notes or progress doc with this shape:

| Old assertion | Contract type | New test location | Status | Removal reason if dropped |
| --- | --- | --- | --- | --- |
| `latestLegendListProps.extraData` stability | Adapter contract | `NativeReadingRenderer.test.tsx` | Rewritten | n/a |

Do not delete renderer assertions until each row is accounted for.

**Step 2: Convert `NativePageReadingRenderer.test.tsx`**

Use RNTL `/pure` plus local mocks for list adapters if this remains a Vitest adapter-contract test. If helper extraction is needed, make the smallest source change and add pure tests for the helper.

Expected target assertions:

- Page and image rendering remain covered.
- Asset URL params and aspect ratios remain covered.
- Empty state remains covered.
- Initial scroll index, recycling estimates, imperative `jumpToPage`, section continuation, prefetch, and visible-page calculations remain covered.

Run:

```powershell
pnpm --filter @lumoralingo/mobile exec vitest run src/features/reading/native/NativePageReadingRenderer.test.tsx
```

Expected: pass.

**Step 3: Convert `NativeReadingRenderer.test.tsx`**

This is the highest-risk file. Migrate in slices, running the focused test after each slice:

- Retention range and list data/props.
- Performance marks and visible sentence measurement.
- Scroll throttling.
- Rich/lightweight row behavior.
- `extraData` stability.
- Jump/restore alignment and dynamic layout corrections.

Expected: every old assertion is either preserved, rewritten as a clearer behavior/contract assertion, or explicitly removed with a documented reason in the plan/progress notes.

Run after each slice:

```powershell
pnpm --filter @lumoralingo/mobile exec vitest run src/features/reading/native/NativeReadingRenderer.test.tsx
```

Expected: pass.

**Step 4: Run batch verification**

Run:

```powershell
pnpm --filter @lumoralingo/mobile exec vitest run src/features/reading/native/NativePageReadingRenderer.test.tsx src/features/reading/native/NativeReadingRenderer.test.tsx
pnpm --filter @lumoralingo/mobile test
```

Expected: pass.

**Review checkpoint:** Inspect `git diff` carefully. This batch should get a separate human review before cleanup. Do not commit unless requested.

---

### Task 9: Migrate Reading Tracker Hook Harness

**Files:**
- Modify: `apps/mobile/src/features/reading/useReadingTracker.test.tsx`

**Step 1: Read tracker context before editing**

Read:

- `apps/mobile/src/features/reading/useReadingTracker.ts`
- `apps/mobile/src/features/reading/useReadingTracker.test.tsx`
- Any storage/event helper imported by the test.

Expected: understand timer, storage, retry, stale-response, and progress-event contracts.

**Step 2: Replace renderer harness with RNTL harness**

Use a null component or RNTL `/pure`-compatible hook harness under Vitest. Preserve fake timers and async waits.

Expected target assertions:

- Saves progress and activity.
- Emits content progress events.
- Flushes on background.
- Stores pending offline keys and retries.
- Cleans canonical aliases.
- Protects stale responses.
- Restores same-device progress.

**Step 3: Run focused verification**

Run:

```powershell
pnpm --filter @lumoralingo/mobile exec vitest run src/features/reading/useReadingTracker.test.tsx
```

Expected: pass.

**Step 4: Run batch verification**

Run:

```powershell
pnpm --filter @lumoralingo/mobile test
pnpm --filter @lumoralingo/mobile typecheck
```

Expected: pass.

**Review checkpoint:** Inspect `git diff`. Do not commit unless requested.

---

### Task 10: Promote Stable Route Spike Coverage

**Files:**
- Read: `apps/mobile/jest-spike/app-routes.jest-spike.test.tsx`
- Create if stable: `apps/mobile/src/navigation/appRoutes.jest.test.tsx`
- Modify if needed: `apps/mobile/jest-spike/app-routes.jest-spike.test.tsx`

**Step 1: Run the spike**

Run:

```powershell
pnpm --filter @lumoralingo/mobile run test:jest-spike
```

Expected: pass.

**Step 2: Decide whether promotion is safe**

Promotion is safe only if the test does not depend on experimental root-layout mounting or unstable Expo Router behavior. The current spike covers `apps/mobile/app/books/[filename].tsx` redirect without mounting `_layout.tsx`, which is a good candidate.

**Step 3: Create formal route test if safe**

Create `apps/mobile/src/navigation/appRoutes.jest.test.tsx` using the same pattern:

```tsx
import React from "react";
import { Text } from "react-native";
import { renderRouter, screen, waitFor } from "expo-router/testing-library";

import LegacyBookArticlesRoute from "../../app/books/[filename]";

describe("mobile app route modules", () => {
  it("redirects the legacy dynamic book route to sentence study", async () => {
    renderRouter(
      {
        "books/[filename]": LegacyBookArticlesRoute,
        "sentence-study": () => <Text>Sentence Study Landing</Text>,
      },
      { initialUrl: "/books/legacy%20book?from=old" },
    );

    await waitFor(() => {
      expect(screen.getByText("Sentence Study Landing")).toBeTruthy();
    });
  });
});
```

Adjust the relative import if Jest resolution requires a different path.

**Step 4: Run formal Jest**

Run:

```powershell
pnpm --filter @lumoralingo/mobile run test:jest -- --runTestsByPath src/navigation/appRoutes.jest.test.tsx
pnpm --filter @lumoralingo/mobile run test:jest
```

Expected: pass.

**Step 5: Keep or trim the spike**

If the formal test fully replaces the spike route case, either remove that duplicate spike case or leave the spike only for genuinely experimental route/runtime coverage. Do not let `test:jest-spike` duplicate required formal coverage without a reason.

**Review checkpoint:** Inspect `git diff`. Do not commit unless requested.

---

### Task 11: Remove Mobile Renderer Helper Usage

**Files:**
- Delete when unused: `apps/mobile/src/test/render.tsx`
- Read: `apps/mobile/package.json`
- Read: `pnpm-lock.yaml` only if dependency changes are explicitly justified

**Step 1: Verify no source references remain**

Run:

```powershell
rg 'react-test-renderer|renderWithAct|suppressReactTestRendererDeprecationWarning' "apps/mobile/src"
```

Expected: no matches, except possibly this plan/doc files if searching the whole repo.

**Step 2: Delete the legacy helper**

Delete `apps/mobile/src/test/render.tsx` only after Step 1 has no source matches.

**Step 3: Decide whether the direct dependency can be removed**

Run:

```powershell
pnpm --filter @lumoralingo/mobile why react-test-renderer
```

Expected: if `@testing-library/react-native`, `jest-expo`, or Expo tooling still requires or peers on `react-test-renderer`, keep the dependency. The completion criterion is no mobile source-test usage, not lockfile absence.

Only remove the direct devDependency if peer resolution remains satisfied without it. If removal is safe, remove from `apps/mobile/package.json`:

```json
"react-test-renderer": "19.2.0"
```

Then update the lockfile:

```powershell
pnpm install --lockfile-only
```

Expected: dependency is either deliberately retained as peer/transitive plumbing or safely removed with a lockfile update.

**Step 4: Run cleanup verification**

Run:

```powershell
pnpm --filter @lumoralingo/mobile run test:jest
pnpm --filter @lumoralingo/mobile test
pnpm --filter @lumoralingo/mobile typecheck
pnpm --filter @lumoralingo/mobile lint
rg 'react-test-renderer|renderWithAct|suppressReactTestRendererDeprecationWarning' "apps/mobile/src"
```

Expected: gates pass and `rg` returns no source matches.

**Review checkpoint:** Inspect `git diff`. Do not commit unless requested.

---

### Task 12: Update Testing Documentation

**Files:**
- Modify: `docs/playbooks/frontend-mobile-testing.md`
- Modify or append dated result: `docs/plans/2026-05-25-mobile-jest-migration-roadmap.md`
- Modify or append dated result: `docs/plans/2026-05-25-mobile-jest-spike-design.md`
- Modify if needed: `docs/plans/2026-05-30-mobile-testing-framework-completion-plan.md`
- Modify if needed: `AGENTS.md`

**Step 1: Update long-lived testing policy**

In `docs/playbooks/frontend-mobile-testing.md`, update the mobile sections to say:

- Formal Jest/RNTL owns migrated user-facing mobile React Native UI and route behavior tests.
- Vitest remains for mobile pure logic, scripts, style audit, route audit, and explicitly retained adapter-contract tests.
- `react-test-renderer`, `renderWithAct`, and renderer-warning suppression helpers are no longer part of the mobile source-test stack.
- `test:jest-spike` remains opt-in and experimental.

**Step 2: Update migration status docs**

In the 2026-05-25 plan/progress docs, prefer appending a dated `2026-05-30 completion result` section or creating a new progress note. Do not rewrite historical status as if it was true on 2026-05-25 unless the document is explicitly maintained as a living roadmap.

Use commands:

```powershell
$formal = @(rg --files "apps/mobile/src" -g "*.jest.test.ts" -g "*.jest.test.tsx"); "formal_jest_files=$($formal.Count)"
rg -l 'react-test-renderer|renderWithAct|suppressReactTestRendererDeprecationWarning' "apps/mobile/src" -g "*.test.ts" -g "*.test.tsx" -g "*.ts" -g "*.tsx"
```

Expected: docs match the actual post-migration state.

**Step 3: Update `AGENTS.md` only if stable policy changed**

Only update `AGENTS.md` if the stable memory contract changes. Do not add temporary migration counts there.

**Step 4: Run docs-adjacent verification**

Run:

```powershell
pnpm --filter @lumoralingo/mobile run test:jest
pnpm --filter @lumoralingo/mobile test
pnpm --filter @lumoralingo/mobile typecheck
pnpm --filter @lumoralingo/mobile lint
```

Expected: pass.

**Review checkpoint:** Inspect `git diff`. Do not commit unless requested.

---

### Task 13: Final Mobile Gate

**Files:**
- No planned file edits.

**Step 1: Run final focused gates**

Run:

```powershell
pnpm --filter @lumoralingo/mobile run test:jest
pnpm --filter @lumoralingo/mobile test
pnpm --filter @lumoralingo/mobile typecheck
pnpm --filter @lumoralingo/mobile lint
pnpm --filter @lumoralingo/mobile run test:jest-spike
```

Expected: all pass.

**Step 2: Run root frontend/mobile gate**

Run:

```powershell
pnpm test:ci
```

Expected: pass.

**Step 3: Verify cleanup invariant**

Run:

```powershell
rg 'react-test-renderer|renderWithAct|suppressReactTestRendererDeprecationWarning' "apps/mobile/src"
```

Expected: no matches.

**Step 4: Report final status**

Report:

- Final formal Jest file count.
- Final mobile Vitest file count if useful.
- Confirmation that mobile source references to `react-test-renderer`, `renderWithAct`, and `suppressReactTestRendererDeprecationWarning` are gone.
- Whether the direct `react-test-renderer` dependency was retained for peer/transitive tooling or safely removed.
- Any deliberately retained Vitest-only scope.
- Exact commands run and outcomes.

**Review checkpoint:** If the user asks for a commit, inspect `git status`, `git diff`, and `git log --oneline -10`, then stage only intended files and commit. Otherwise stop after reporting status.
