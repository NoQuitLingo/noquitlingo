# Mobile Reading Pinned Chunks Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add a benchmark-only `Pinned Chunks` mode that appends already-styled reading chunks and keeps mounted content stable while measuring jump-back, layout shift, and tap delivery.

**Architecture:** Build a separate benchmark renderer under `apps/mobile/src/features/reading/benchmark/` so production Reading stays unchanged. The renderer prepares fixture-backed collocation/highlight data before each chunk is appended, renders chunks through existing native paragraph/sentence components, and emits existing benchmark summaries for comparison.

**Tech Stack:** Expo React Native, TypeScript, React Native ScrollView, existing `NativeParagraphBlock`, benchmark fixture data, Vitest/RNTL, ADB logcat parser.

---

### Task 1: Add Chunk Planning Helpers

**Files:**
- Create: `apps/mobile/src/features/reading/native/pinnedReadingChunks.ts`
- Test: `apps/mobile/src/features/reading/native/pinnedReadingChunks.test.ts`

**Step 1: Write failing tests**

Add tests for:

- Splitting normalized nodes into deterministic chunks.
- Finding the chunk index that contains a resume sentence.
- Selecting initial chunks needed before and around a resume target.

Expected assertions:

```ts
expect(buildPinnedChunkPlan(nodes, { maxParagraphsPerChunk: 4 })).toMatchObject({
  chunks: expect.any(Array),
});
expect(findPinnedChunkForSentence(plan, 113)).toBeGreaterThanOrEqual(0);
expect(selectInitialPinnedChunks(plan, { targetSentenceIndex: 113 })).toContain(0);
```

**Step 2: Run tests and verify red**

Run:

`pnpm --filter @lumoralingo/mobile exec vitest run src/features/reading/native/pinnedReadingChunks.test.ts`

Expected: fail because helper file does not exist.

**Step 3: Implement minimal helpers**

Implement:

- `buildPinnedChunkPlan(nodes, options)`
- `findPinnedChunkForSentence(plan, sentenceIndex)`
- `selectInitialPinnedChunks(plan, options)`

Keep the helpers pure and independent from React.

**Step 4: Run tests and verify green**

Run:

`pnpm --filter @lumoralingo/mobile exec vitest run src/features/reading/native/pinnedReadingChunks.test.ts`

Expected: pass.

**Step 5: Commit**

Commit message:

`feat: add reading pinned chunk planning`

---

### Task 2: Build Benchmark Pinned Chunk Renderer

**Files:**
- Create: `apps/mobile/src/features/reading/benchmark/ReadingBenchmarkPinnedChunks.tsx`
- Modify if needed: `apps/mobile/src/features/reading/native/NativeParagraphBlock.tsx`
- Test: `apps/mobile/src/features/reading/benchmark/ReadingBenchmarkPinnedChunks.test.tsx`

**Step 1: Write failing tests**

Add tests proving:

- Initial chunk renders tokenized text with lookup token test IDs.
- Appended chunks render styled/tokenized content immediately.
- A mounted chunk does not receive `lightweight=true`.
- Pressing a token emits lookup handler events.

**Step 2: Run tests and verify red**

Run:

`pnpm --filter @lumoralingo/mobile exec vitest run src/features/reading/benchmark/ReadingBenchmarkPinnedChunks.test.tsx`

Expected: fail because component does not exist.

**Step 3: Implement component**

Create a component that:

- Uses `ScrollView` for benchmark-only pinned rendering.
- Renders already-appended chunks through `NativeParagraphBlock` with `lightweight={false}`.
- Uses fixture-backed collocation store synchronously so underlines are present at first render.
- Emits benchmark events for `pinned-chunk-append` and existing tap/lookup events.

**Step 4: Run tests and verify green**

Run:

`pnpm --filter @lumoralingo/mobile exec vitest run src/features/reading/benchmark/ReadingBenchmarkPinnedChunks.test.tsx`

Expected: pass.

**Step 5: Commit**

Commit message:

`feat: add reading pinned chunks benchmark renderer`

---

### Task 3: Wire Pinned Chunks Into Benchmark Screen

**Files:**
- Modify: `apps/mobile/src/features/reading/benchmark/ReadingBenchmarkScreen.tsx`
- Modify: `apps/mobile/src/features/reading/benchmark/ReadingBenchmarkScreen.test.tsx`
- Modify: `apps/mobile/src/features/reading/native/types.ts` if a new benchmark event type is needed
- Modify: `apps/mobile/src/features/reading/benchmark/readingBenchmarkReport.ts` if a new summary helper is needed

**Step 1: Write failing tests**

Add tests proving:

- `Pinned Chunks` control is visible.
- Pressing it switches benchmark mode.
- It logs chunk append or pinned summary output.
- Existing modes still render.

**Step 2: Run tests and verify red**

Run:

`pnpm --filter @lumoralingo/mobile exec vitest run src/features/reading/benchmark/ReadingBenchmarkScreen.test.tsx`

Expected: fail on missing control/mode.

**Step 3: Implement wiring**

Add `pinned-chunks` to the benchmark mode union and render `ReadingBenchmarkPinnedChunks` when selected.

Preserve existing controls:

- `Static`
- `Async Burst`
- `Scroll Down Loading`
- `Scroll Up Loading`
- `Tap While Loading`
- `Real Resume`

**Step 4: Run tests and verify green**

Run:

`pnpm --filter @lumoralingo/mobile exec vitest run src/features/reading/benchmark/ReadingBenchmarkScreen.test.tsx`

Expected: pass.

**Step 5: Commit**

Commit message:

`feat: add reading pinned chunks benchmark mode`

---

### Task 4: Extend Logcat Parser And Reports If Needed

**Files:**
- Modify: `apps/mobile/scripts/reading-benchmark-logcat.mjs`
- Modify: `apps/mobile/scripts/reading-benchmark-logcat.test.mjs`
- Modify if needed: `apps/mobile/src/features/reading/benchmark/readingBenchmarkReport.ts`
- Modify if needed: `apps/mobile/src/features/reading/benchmark/readingBenchmarkReport.test.ts`

**Step 1: Write failing tests**

If `Pinned Chunks` emits new labels, add parser tests for them.

Expected summary fields:

- pinned chunk append count
- final mounted chunk count
- parse errors remain empty

**Step 2: Run tests and verify red**

Run:

`pnpm --filter @lumoralingo/mobile exec vitest run scripts/reading-benchmark-logcat.test.mjs src/features/reading/benchmark/readingBenchmarkReport.test.ts`

Expected: fail if new labels are unsupported.

**Step 3: Implement parser/report support**

Keep unknown labels ignored unless a summary field is required.

**Step 4: Run tests and verify green**

Run:

`pnpm --filter @lumoralingo/mobile exec vitest run scripts/reading-benchmark-logcat.test.mjs src/features/reading/benchmark/readingBenchmarkReport.test.ts`

Expected: pass.

**Step 5: Commit**

Commit message:

`feat: summarize reading pinned chunks logs`

---

### Task 5: Focused Verification And ADB Capture

**Files:**
- Modify: `docs/mobile-reading-benchmark-subagent-log.md`

**Step 1: Run focused tests**

Run:

`pnpm --filter @lumoralingo/mobile exec vitest run src/features/reading/native/NativeReadingRenderer.test.tsx src/features/reading/benchmark/readingBenchmarkData.test.ts src/features/reading/benchmark/readingBenchmarkReport.test.ts src/features/reading/benchmark/ReadingBenchmarkScreen.test.tsx src/features/reading/benchmark/readingBenchmarkAsyncStore.test.ts src/features/reading/native/pinnedReadingChunks.test.ts src/features/reading/benchmark/ReadingBenchmarkPinnedChunks.test.tsx scripts/reading-benchmark-logcat.test.mjs`

Note: helper filename intentionally moved to `native/pinnedReadingChunks.ts` to avoid a Windows case-insensitive import collision with `ReadingBenchmarkPinnedChunks.tsx` and to let real Reading reuse the same chunk plan.

Expected: all tests pass.

**Step 2: Run typecheck**

Run:

`pnpm --filter @lumoralingo/mobile typecheck`

Expected: exit 0.

**Step 3: Run ADB benchmark smoke**

Use the existing dev-client launch flow from `docs/playbooks/mobile-reading-benchmark-adb.md`.

Do not use screenshot capture.

If app is stuck loading, close app, fully close emulator, restart emulator, and retry.

**Step 4: Capture pinned chunk logs**

Exercise `Pinned Chunks`, then run:

`adb logcat -d | pnpm --filter @lumoralingo/mobile benchmark:reading:logcat -`

Expected:

- `parseErrors: []`
- pinned chunk append logs present
- tap delivery still works on styled tokens
- layout shift/jump evidence is lower or absent compared with dynamic modes

**Step 5: Update shared doc**

Append:

- branch name
- commit SHAs
- test results
- ADB evidence
- recommendation for whether to migrate production Reading

**Step 6: Commit**

Commit message:

`docs: record reading pinned chunks experiment`
