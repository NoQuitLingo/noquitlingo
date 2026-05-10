# Mobile Reading Benchmark Reproduction Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Make `/reading-benchmark` reproduce and quantify real mobile Reading scroll freezes, tap misses, and paragraph/layout jumps before changing production reading behavior.

**Architecture:** Keep the existing static benchmark as a renderer microbenchmark, then add async stress and real-resume harness modes around the same fixture data. Instrument native renderer events and benchmark reports so every experiment produces logcat summaries for scroll stalls, background update pressure, tap delivery, hydration, and layout shift.

**Tech Stack:** Expo React Native, TypeScript, Vitest/RNTL, ADB logcat, existing `NativeReadingRenderer`, benchmark fixture data, shared collocation store contracts.

---

## Guardrails

- Do not fix real Reading behavior until benchmark captures the reported failures.
- Do not use live backend calls in benchmark stress modes; use deterministic fixture timers.
- Do not commit unless the user explicitly asks. Treat "checkpoint" steps as status/diff review only.
- Keep benchmark-only stress code under `apps/mobile/src/features/reading/benchmark/` unless adding renderer instrumentation types/events.
- Preserve existing log labels such as `[ReadingBenchmark] data`, `[ReadingBenchmark] health`, `[ReadingBenchmark] event`, `[ReadingBenchmark] scroll-run`, and `[ReadingBenchmark] replay-summary`.

## Verification Commands

- `pnpm --filter @lumoralingo/mobile exec vitest run src/features/reading/native/NativeReadingRenderer.test.tsx src/features/reading/benchmark/readingBenchmarkData.test.ts src/features/reading/benchmark/readingBenchmarkReport.test.ts src/features/reading/benchmark/ReadingBenchmarkScreen.test.tsx scripts/reading-benchmark-logcat.test.mjs`
- `pnpm --filter @lumoralingo/mobile typecheck`
- ADB route smoke for `/reading-benchmark`, then exercise Async stress, Scroll Down While Loading, Scroll Up While Loading, Tap While Loading, and Real Resume Harness.

---

### Task 1: Add Async Benchmark Collocation Store

**Files:**
- Create: `apps/mobile/src/features/reading/benchmark/readingBenchmarkAsyncStore.ts`
- Test: `apps/mobile/src/features/reading/benchmark/readingBenchmarkAsyncStore.test.ts`
- Modify: `apps/mobile/src/features/reading/benchmark/readingBenchmarkData.ts`

**Step 1: Write failing tests**

Add tests for:

- Store starts with no collocations for selected sentences.
- `subscribeSentences` listener fires when a batch publishes matching sentences.
- Batches can publish with deterministic delay and batch metadata.
- Store can simulate pending queue size and CPU-burn metadata without blocking tests.

Expected assertions:

```ts
expect(store.getCollocations(sentence)).toBeUndefined();
store.publishBatch([sentence]);
expect(listener).toHaveBeenCalledTimes(1);
expect(store.getCollocations(sentence)).toHaveLength(expectedCount);
expect(store.getSnapshot()).toMatchObject({ pendingBatchCount: 0 });
```

**Step 2: Run tests and verify red**

Run:

`pnpm --filter @lumoralingo/mobile exec vitest run src/features/reading/benchmark/readingBenchmarkAsyncStore.test.ts`

Expected: fail because the file/module does not exist.

**Step 3: Implement minimal store**

Implement a benchmark-only store that wraps `readingBenchmarkCollocationsBySentence` by normalized sentence text and exposes:

- `getCollocations(sentence)`
- `getSentencesSnapshot(sentences)`
- `subscribeSentences(sentences, listener)`
- `publishBatch(sentences, metadata?)`
- `reset()`
- `getSnapshot()`

Keep it deterministic and avoid real network calls.

**Step 4: Run tests and verify green**

Run:

`pnpm --filter @lumoralingo/mobile exec vitest run src/features/reading/benchmark/readingBenchmarkAsyncStore.test.ts`

Expected: pass.

**Step 5: Checkpoint**

Review diff. Do not commit unless explicitly requested.

---

### Task 2: Extend Benchmark Report Summaries

**Files:**
- Modify: `apps/mobile/src/features/reading/benchmark/readingBenchmarkReport.ts`
- Test: `apps/mobile/src/features/reading/benchmark/readingBenchmarkReport.test.ts`
- Modify if needed: `apps/mobile/src/features/reading/native/types.ts`

**Step 1: Write failing report tests**

Add tests for summaries of synthetic events:

- JS heartbeat lag: `maxJsLagMs`, `jsLagOver100msCount`.
- Scroll gap: `maxScrollEventGapMs`, `scrollGapOver250msCount`.
- Background loading: batch count, sentence count, max pending queue.
- Layout shift classification: above/inside/below viewport count and pixel totals.
- Tap delivery: tap commits, lookup handler count, tap-without-handler count, max tap-to-handler latency.

**Step 2: Run tests and verify red**

Run:

`pnpm --filter @lumoralingo/mobile exec vitest run src/features/reading/benchmark/readingBenchmarkReport.test.ts`

Expected: fail because report helpers/fields are missing.

**Step 3: Implement report helpers**

Add small pure helpers in `readingBenchmarkReport.ts`:

- `summarizeReadingBenchmarkRuntimeHealth(events)`
- `summarizeReadingBenchmarkBackgroundLoading(events)`
- `summarizeReadingBenchmarkLayoutShift(events)`
- `summarizeReadingBenchmarkTapDelivery(events)`

Keep them pure and independent of React.

**Step 4: Run tests and verify green**

Run:

`pnpm --filter @lumoralingo/mobile exec vitest run src/features/reading/benchmark/readingBenchmarkReport.test.ts`

Expected: pass.

**Step 5: Checkpoint**

Review diff. Do not commit unless explicitly requested.

---

### Task 3: Instrument Native Renderer Layout, Hydration, And Tap Delivery

**Files:**
- Modify: `apps/mobile/src/features/reading/native/types.ts`
- Modify: `apps/mobile/src/features/reading/native/NativeReadingRenderer.tsx`
- Modify: `apps/mobile/src/features/reading/native/NativeParagraphBlock.tsx`
- Modify if needed: `apps/mobile/src/features/reading/native/NativeSentence.tsx`
- Test: `apps/mobile/src/features/reading/native/NativeReadingRenderer.test.tsx`
- Test if needed: `apps/mobile/src/features/reading/native/NativeParagraphBlock.test.tsx`

**Step 1: Write failing renderer tests**

Add tests that simulate:

- `cell-layout` event includes viewport position classification when layout changes.
- Paragraph mode transitions emit enough metadata to distinguish lightweight/rich hydration.
- Word press emits lookup handler delivery event when `onWordPress` runs.

**Step 2: Run tests and verify red**

Run:

`pnpm --filter @lumoralingo/mobile exec vitest run src/features/reading/native/NativeReadingRenderer.test.tsx`

Expected: fail on missing event fields/types.

**Step 3: Implement minimal instrumentation**

Extend `NativeReadingBenchmarkEvent` with benchmark-only event shapes:

- `js-heartbeat` stays in benchmark screen, not renderer.
- `background-load-*` stays in benchmark screen/store.
- Renderer emits enriched `cell-layout` with `viewportTop`, `viewportBottom`, `positionRelativeToViewport`, and active sentence when available.
- Renderer/paragraph emits `paragraph-mode` or `paragraph-hydrate` metadata.
- Tap path emits `lookup-handler-start` and `lookup-handler-end` only when benchmark handler exists.

Avoid adding production behavior changes.

**Step 4: Run tests and verify green**

Run:

`pnpm --filter @lumoralingo/mobile exec vitest run src/features/reading/native/NativeReadingRenderer.test.tsx`

Expected: pass.

**Step 5: Checkpoint**

Review diff. Do not commit unless explicitly requested.

---

### Task 4: Add Benchmark Stress Controls And Probes

**Files:**
- Modify: `apps/mobile/src/features/reading/benchmark/ReadingBenchmarkScreen.tsx`
- Test: `apps/mobile/src/features/reading/benchmark/ReadingBenchmarkScreen.test.tsx`

**Step 1: Write failing screen tests**

Add tests for visible controls and log output:

- `Async Burst` starts background loading and logs `[ReadingBenchmark] background-load-start`.
- `Scroll Down Loading` emits a stress summary.
- `Scroll Up Loading` emits a stress summary.
- `Tap While Loading` logs tap delivery summary or at least starts the mode.
- Existing `Long x4`, `Replay Probe`, and `Reset Run` still work.

**Step 2: Run tests and verify red**

Run:

`pnpm --filter @lumoralingo/mobile exec vitest run src/features/reading/benchmark/ReadingBenchmarkScreen.test.tsx`

Expected: fail on missing controls/logs.

**Step 3: Implement controls minimally**

Add UI controls in `ReadingBenchmarkScreen.tsx`:

- `Async Burst`
- `Static`
- `Scroll Down Loading`
- `Scroll Up Loading`
- `Tap While Loading`

Wire them to the async benchmark store and existing renderer ref. Add JS heartbeat while any stress mode is active.

**Step 4: Run tests and verify green**

Run:

`pnpm --filter @lumoralingo/mobile exec vitest run src/features/reading/benchmark/ReadingBenchmarkScreen.test.tsx`

Expected: pass.

**Step 5: Checkpoint**

Review diff. Do not commit unless explicitly requested.

---

### Task 5: Add Real Resume Harness Mode

**Files:**
- Create: `apps/mobile/src/features/reading/benchmark/ReadingBenchmarkResumeHarness.tsx`
- Modify: `apps/mobile/src/features/reading/benchmark/ReadingBenchmarkScreen.tsx`
- Test: `apps/mobile/src/features/reading/benchmark/ReadingBenchmarkScreen.test.tsx`
- Modify if a pure helper exists/needed: `apps/mobile/src/features/reading/resume.ts`

**Step 1: Write failing tests**

Add tests proving:

- `Real Resume` mode renders and logs resume bootstrap.
- It starts with fixture article pending, then applies article, then lookup logs, then restore jump.
- It passes dynamic renderer props: `criticalSentenceRange`, `richSentenceWindow`, `interactiveSentenceIndex`, `onWordPress`, `onViewableSentenceAnchorChange`.

**Step 2: Run tests and verify red**

Run:

`pnpm --filter @lumoralingo/mobile exec vitest run src/features/reading/benchmark/ReadingBenchmarkScreen.test.tsx`

Expected: fail on missing mode/harness.

**Step 3: Implement fixture-only harness**

Build a small component that mirrors real reading timing but uses benchmark fixture data:

- Delayed article bootstrap.
- Delayed lookup-log publish.
- Dynamic render article rebuild.
- Dynamic resume plan around 25%, 50%, 75% targets.
- Real `jumpToSentence(..., { animated: false, align: "center" })` after bootstrap.

Keep it narrow; do not import the real screen wholesale.

**Step 4: Run tests and verify green**

Run:

`pnpm --filter @lumoralingo/mobile exec vitest run src/features/reading/benchmark/ReadingBenchmarkScreen.test.tsx`

Expected: pass.

**Step 5: Checkpoint**

Review diff. Do not commit unless explicitly requested.

---

### Task 6: Update Logcat Parser For New Summaries

**Files:**
- Modify: `apps/mobile/scripts/reading-benchmark-logcat.mjs`
- Test: `apps/mobile/scripts/reading-benchmark-logcat.test.mjs`

**Step 1: Write failing parser tests**

Add sample log lines for:

- background loading summaries.
- runtime health summaries.
- tap delivery summaries.
- real resume summaries.

Assert parser groups by `captureId` and prints/returns the new summary fields.

**Step 2: Run tests and verify red**

Run:

`pnpm --filter @lumoralingo/mobile exec vitest run scripts/reading-benchmark-logcat.test.mjs`

Expected: fail on unsupported fields.

**Step 3: Implement parser support**

Extend the parser without changing existing labels. Keep unknown lines ignored.

**Step 4: Run tests and verify green**

Run:

`pnpm --filter @lumoralingo/mobile exec vitest run scripts/reading-benchmark-logcat.test.mjs`

Expected: pass.

**Step 5: Checkpoint**

Review diff. Do not commit unless explicitly requested.


---

### Task 7: Focused Verification And ADB Capture

**Files:**
- No required code files.
- Update docs only if capture notes are worth preserving: `docs/mobile-reading-benchmark-subagent-log.md`

**Step 1: Run focused tests**

Run:

`pnpm --filter @lumoralingo/mobile exec vitest run src/features/reading/native/NativeReadingRenderer.test.tsx src/features/reading/benchmark/readingBenchmarkData.test.ts src/features/reading/benchmark/readingBenchmarkReport.test.ts src/features/reading/benchmark/ReadingBenchmarkScreen.test.tsx scripts/reading-benchmark-logcat.test.mjs`

Expected: all tests pass.

**Step 2: Run typecheck**

Run:

`pnpm --filter @lumoralingo/mobile typecheck`

Expected: exit 0.

**Step 3: Run Android benchmark smoke**

Run the existing ADB launch flow from `docs/playbooks/mobile-reading-benchmark-adb.md`, then exercise:

- Static route launch.
- Async Burst.
- Scroll Down Loading.
- Scroll Up Loading.
- Tap While Loading.
- Real Resume.

Expected log labels:

- `[ReadingBenchmark] data`
- `[ReadingBenchmark] health`
- `[ReadingBenchmark] background-load-start`
- `[ReadingBenchmark] background-load-summary`
- `[ReadingBenchmark] runtime-health`
- `[ReadingBenchmark] tap-delivery`
- `[ReadingBenchmark] layout-shift-summary`
- `[ReadingBenchmark] real-resume-summary`

**Step 4: Parse capture**

Run:

`pnpm --filter @lumoralingo/mobile benchmark:reading:logcat <capture-file>`

Expected: grouped summaries by `captureId`.

**Step 5: Checkpoint**

Summarize whether benchmark now reproduces:

- Scroll freeze or JS lag.
- Tap-without-handler while loading.
- Above/inside viewport layout shifts.

Do not commit unless explicitly requested.

---

### Task 8: Dispatch SubAgent Experiment Tracks

**Files:**
- No direct edits by coordinator unless integrating an approved experiment.

**Step 1: Dispatch research/experiment agents only after Task 7 passes**

Use fresh SubAgents for independent tracks:

- Track A: Async loading and tap delivery reproduction.
- Track B: Layout shift from lightweight/rich hydration.
- Track C: Real resume harness parity against homepage continue path.
- Track D: Renderer mitigation candidates, only using benchmark evidence.

**Step 2: Require each SubAgent to return**

- Branch or diff summary.
- Exact ADB/logcat evidence.
- Tests run.
- Whether the experiment should be integrated, discarded, or used only as evidence.

**Step 3: Integrate only one small validated experiment at a time**

After each integration, rerun focused tests and at least one ADB benchmark capture.

**Step 4: Checkpoint**

Report findings before moving from benchmark reproduction to real reading fixes.
