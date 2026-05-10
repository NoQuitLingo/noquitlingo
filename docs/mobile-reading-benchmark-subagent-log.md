# Mobile Reading Benchmark Subagent Log

This is the shared coordination document for reading benchmark exploration. Every subagent should read this file first, then use the history here to choose a fresh angle of attack.

## Coordination Rules

- Base branch for every subagent start: `coord/reading-benchmark-subagent-base`.
- Start from the base branch, then create your own branch for any code changes, for example `agent/reading-benchmark-<short-topic>`.
- The app is not customer-facing yet, so exploration can be bold. Prefer measurable experiments over conservative polish.
- Do not assume another subagent's branch is present locally. Use this document as the shared memory.
- If you change code, commit on your own branch and report the branch name, commit SHA, tests run, and key findings.
- Keep the benchmark observability useful: preserve or improve `[ReadingBenchmark]` logs rather than removing them.

## Current Baseline

### 2026-05-10 Stress Harness Baseline

- Code baseline commit for this wave: `b4e3482c feat: add reading benchmark stress harness`.
- Every new subagent branch in this wave should start from the same baseline commit, not from another subagent branch.
- The app is not customer-facing yet; subagents may explore bold renderer/runtime changes as long as they produce measurable benchmark evidence and commit to their own branch.
- Avoid `adb exec-out screencap -p > ...` screenshots in automated flows; screenshot capture has interrupted agent workflows. Use logcat/text probes unless explicitly asked for image capture.
- Emulator/dev-client startup recovery: if the app is stuck on an endless loading screen, close the app, fully close the Android emulator, restart the emulator, and open the app again.
- Fresh ADB verification after emulator restart confirmed `/reading-benchmark` emits:
  - `[ReadingBenchmark] data`
  - `[ReadingBenchmark] health`
  - `[ReadingBenchmark] profile`
  - `[ReadingBenchmark] profile-locked`
  - `[ReadingBenchmark] real-resume-summary`
  - `[ReadingBenchmark] background-load-summary`
  - `[ReadingBenchmark] runtime-health`
  - `[ReadingBenchmark] layout-shift-summary`
  - `[ReadingBenchmark] tap-delivery`
- Current parsed capture summary:
  - `totalEvents: 125`
  - `scrollRuns: 2`
  - `realResumeSummaries: 1`
  - `backgroundLoadSummaries: 1`
  - `runtimeHealthSummaries: 1`
  - `tapDeliverySummaries: 1`
  - `parseErrors: []`
- Manual reproduction still shows three real problems:
  - Scroll freezes while background loading is active; it reproduces during both downward and upward scrolling, then recovers after lower/upper content finishes loading.
  - After scrolling, tapping a word or phrase for lookup often does nothing while loading is still active.
  - During fast scroll with other paragraphs loading, the current paragraph moves downward and can be preceded by white screen/blank space, as if earlier content is hydrating and pushing visible content.
- Useful current evidence from `Tap While Loading` capture:
  - `mode: "tap-while-loading"`
  - `totalPublishedSentences: 228`
  - `maxPendingBatchCount: 10`
  - `totalCpuBurnMs: 160`
  - `maxJsLagMs: 444.32969999313354`
  - `jsLagOver100msCount: 4`
- Useful current evidence from `Real Resume` capture:
  - `targetSentenceIndex: 113`
  - `finalVisibleSentence: 3`
  - `sentenceDelta: -110`
  - This indicates the fixture-only resume harness still exposes restore/measurement drift under staged bootstrap.

### Historical Baseline Notes

- Android device/emulator confirmed: `emulator-5554`.
- Package confirmed: `com.lumoralingo.practice`.
- Metro status confirmed: `packager-status:running`.
- Route confirmed: `/reading-benchmark` cold-launches successfully.
- Initial logs confirmed:
  - `[ReadingBenchmark] data`
  - `[ReadingBenchmark] profile`
  - `[ReadingBenchmark] profile-locked`
- Swipe generates `[ReadingBenchmark] scroll-run`.
- `scroll-run` includes:
  - `direction`
  - `deltaY`
  - `startVisibleSentence`
  - `endVisibleSentence`
  - `startItemRange`
  - `endItemRange`
  - `profileStats`
  - `eventCounts`
  - `layoutShiftCount`
  - `tapCommits`
  - `tapCancels`
- Tapping visible tokens outputs `tap` events with `press-in` and `commit`.
- Lookup text can upgrade to collocation phrases:
  - `disquieting trend`
  - `in academia`
  - `past`
- Dragging from a token start does not misfire a tap commit.
- Drag cancellation observed:
  - `phase:"press-out-cancel"`
  - `cancelReason:"moved"`
  - `isDragging:true`
  - `tapCancels:1`
- `Restore Probe` behavior verified:
  - `[ReadingBenchmark] restore-probe`
  - `jump` phases: `requested`, `fine`, `adjusted`
  - `restore-result`
  - `sentenceDelta:0`

## Useful Probe Commands

Tap validation:

```powershell
adb logcat -c; if ($?) { adb shell input tap 250 1635 }; if ($?) { Start-Sleep -Milliseconds 500 }; if ($?) { adb shell input tap 690 1635 }; if ($?) { Start-Sleep -Milliseconds 500 }; if ($?) { adb shell input tap 710 1775 }; if ($?) { Start-Sleep -Seconds 3 }; if ($?) { adb logcat -d | findstr "\\[ReadingBenchmark\\]" }
```

Drag validation:

```powershell
adb logcat -c; if ($?) { adb shell input swipe 250 1635 250 1400 500 }; if ($?) { Start-Sleep -Seconds 5 }; if ($?) { adb logcat -d | findstr "\\[ReadingBenchmark\\]" }
```

Restore probe:

```powershell
adb logcat -c; if ($?) { adb shell input tap 185 545 }; if ($?) { Start-Sleep -Seconds 4 }; if ($?) { adb logcat -d | findstr "\\[ReadingBenchmark\\]" }
```

## Observed Metrics

- Restore probe target:
  - `targetSentenceIndex:6`
  - `startVisibleSentence:1`
  - `itemIndex:7`
  - `offsetY:1812.0002064704895`
- Scroll content metrics:
  - `viewportHeight:660.5714111328125`
  - `contentHeight` around `2552.761962890625` to `2950.857177734375`

## Exploration History

### 0. Coordinator Baseline Validation

- Branch: `coord/reading-benchmark-subagent-base`
- Status: complete
- Attempt: validated the current benchmark observation pipeline with ADB tap, swipe, drag-cancel, and restore probes.
- Result: instrumentation is usable for subagent experiments; it captures scroll, layout, tap, drag-cancel, and restore-position signals.
- Open questions:
  - Which rendering path produces the largest interaction cost under realistic article length?
  - Can benchmark data isolate layout shifts from token press handling?
  - Should the benchmark generate longer synthetic content, replay deterministic gestures, or compare alternate render windows?

## Subagent Entries

Append coordinator-summarized results here after each subagent finishes so later subagents can use the history.

### 2026-05-10 Integration: Pinned Chunks Benchmark Mode

- Branch: `integration/reading-mobile-loading-fixes`
- Status: benchmark mode retained; real Reading remains on the virtualized renderer.
- Attempt: added a benchmark-only `Pinned Chunks` mode that appends prepared chunks through a dedicated `ScrollView` renderer and always renders mounted paragraphs with `lightweight={false}`.
- Files added:
  - `apps/mobile/src/features/reading/benchmark/ReadingBenchmarkPinnedChunks.tsx`
  - `apps/mobile/src/features/reading/benchmark/ReadingBenchmarkPinnedChunks.test.tsx`
  - `apps/mobile/src/features/reading/native/NativePinnedReadingRenderer.tsx`
  - `apps/mobile/src/features/reading/native/pinnedReadingChunks.ts`
  - `apps/mobile/src/features/reading/native/pinnedReadingChunks.test.ts`
- Files changed:
  - `AGENTS.md`
  - `apps/mobile/scripts/reading-benchmark-logcat.mjs`
  - `apps/mobile/scripts/reading-benchmark-logcat.test.mjs`
  - `apps/mobile/src/features/reading/benchmark/ReadingBenchmarkScreen.tsx`
  - `apps/mobile/src/features/reading/benchmark/ReadingBenchmarkScreen.test.tsx`
  - `apps/mobile/src/features/reading/benchmark/readingBenchmarkReport.ts`
  - `apps/mobile/app/reading/[id].tsx`
  - `apps/mobile/src/features/reading/native/types.ts`
- Result: `/reading-benchmark` now exposes a `Pinned Chunks` control and `renderMode: "pinned-chunks"`. The pinned renderer emits existing background-load events plus `pinned-chunk-append` events for chunk append observability. The logcat parser now summarizes wrapped `event` payload taps and pinned chunk append counts.
- Important implementation note: helper filename moved to `native/pinnedReadingChunks.ts` to avoid a Windows case-insensitive import collision with `ReadingBenchmarkPinnedChunks.tsx` and to let benchmark plus real Reading reuse one chunk plan.
- Tests:
  - `pnpm --filter @lumoralingo/mobile exec vitest run src/features/reading/native/NativeReadingRenderer.test.tsx src/features/reading/native/pinnedReadingChunks.test.ts src/features/reading/benchmark/ReadingBenchmarkPinnedChunks.test.tsx src/features/reading/benchmark/ReadingBenchmarkScreen.test.tsx scripts/reading-benchmark-logcat.test.mjs` passed (`51` tests) after real Reading wiring.
  - `pnpm --filter @lumoralingo/mobile typecheck` passed.
- ADB evidence:
  - Initial post-change launch had the app process focused but emitted no `[ReadingBenchmark]` logs. Applying the emulator recovery flow (force-stop app, close emulator with `adb emu kill`, restart `Medium_Phone_API_36.1`, reopen dev-client app) restored benchmark logging.
  - After recovery, `/reading-benchmark` emitted `renderMode:"viewport"` baseline logs, then tapping `Pinned Chunks` emitted `renderMode:"pinned-chunks"` plus initial `pinned-chunk-append` events.
  - Parser result for initial pinned mount: `totalEvents: 30`, `pinnedChunkAppends: 2`, `pinnedChunkFinalMountedCount: 2`, `pinnedChunkTotalCount: 22`, `parseErrors: []`.
  - Parser result after deeper pinned scrolling: `scrollRuns: 1`, `layoutShiftCount: 0`, `eventCounts.pinned-chunk-append: 1`, `pinnedChunkAppends: 1`, `pinnedChunkFinalMountedCount: 3`, `parseErrors: []`.
  - Parser result after tapping visible pinned text: `tapCommits: 1`, `parseErrors: []`; raw logs included `lookup-handler-start` and `lookup-handler-end` for `flow of funds`.
  - Earlier Real Reading hidden route smoke: `lumoralingo://reading/epub%3A065eafb32f935ab9%3A2?renderer=pinned` emitted `[ReadingPinned] enabled`, initial `pinned-chunk-append` events, and a resume jump request to sentence `21`; first attempt showed `jump failed`, so `NativePinnedReadingRenderer` now coarse-scrolls to the target node while waiting longer for sentence layout.
  - Final Real Reading policy: `renderer=pinned` is disabled for the production route and falls back to `NativeReadingRenderer`; keep pinned chunks benchmark-only unless a future profiler run proves a bounded production variant safe.
  - Accidental dynamic `Tap While Loading` run during coordinate probing still showed high lag: `runtime-health.maxJsLagMs: 921.6172000020742`, `layout-shift-summary.shiftCount: 0`, `tap-delivery.tapCommits: 0`.
- Recommendation: treat this as benchmark-only until ADB evidence shows lower boundary jumps/layout shifts and acceptable JS lag.

### 1. Replay Summary Probe

- Subagent branch: `agent/reading-benchmark-replay-summary`
- Commits:
  - `2e6a3d20 feat: add mobile reading replay probe`
  - `68761739 docs: record reading benchmark replay probe`
- Attempt: added deterministic benchmark replay through sentence checkpoint jumps.
- Result: introduced `Replay Probe` plus `[ReadingBenchmark] replay-start`, `replay-step`, and `replay-summary` logs.
- Tests: `pnpm --filter @lumoralingo/mobile test -- src/features/reading/benchmark/ReadingBenchmarkScreen.test.tsx src/features/reading/benchmark/readingBenchmarkReport.test.ts` passed (`104` files / `470` tests).
- Key finding: replay logs can now expose stable jump/settle drift metrics, but real device `logcat` verification is still needed to compare FlatList settling and render-window costs.

### 2. Long Corpus Stress Variant

- Subagent branch: `agent/reading-benchmark-long-content`
- Commits:
  - `3f186ff5 feat: add mobile reading long corpus benchmark`
  - `76a86930 docs: record reading benchmark long corpus attempt`
  - `92f1b3d3 docs: add reading benchmark long corpus smoke result`
- Attempt: added a long synthetic content stress path for `/reading-benchmark`, deliberately avoiding the replay-summary direction.
- Result: introduced `Long x4` / `Baseline` toggle, `corpusVariant`, `repeatCount`, repeated in-memory article corpus, and report fields.
- Tests: `pnpm --filter @lumoralingo/mobile test -- src/features/reading/benchmark/readingBenchmarkData.test.ts src/features/reading/benchmark/readingBenchmarkReport.test.ts src/features/reading/benchmark/ReadingBenchmarkScreen.test.tsx` passed (`104` files / `471` tests).
- Device smoke: ADB captured `[ReadingBenchmark] data` for `repeat-4x` on `emulator-5554`.
- Key finding: `repeat-4x` emits comparable identifiers (`912` sentences, `284` blocks, `renderNodes:540`) and showed heavier initial profile cost on emulator (`maxActualMs` about `196.6 ms`). Next useful step is controlled baseline-vs-long scroll runs to compare layout shifts and hydration cost.

### 3. Scroll Run Comparison Helper

- Subagent branch: `agent/reading-benchmark-output-compare`
- Commits:
  - `2e5aa371 feat: add reading benchmark scroll comparison`
  - `1302733f docs: record reading benchmark comparison attempt`
- Attempt: added a helper for comparing two `scroll-run` benchmark outputs.
- Result: introduced `buildReadingBenchmarkScrollRunComparisonReport` with signed deltas for runtime, scroll, visibility, layout shift, hydration, tap, profile, and event-count fields.
- Tests: `pnpm --filter @lumoralingo/mobile test -- src/features/reading/benchmark/readingBenchmarkReport.test.ts` passed (`104` files / `469` tests).
- Key finding: existing `scroll-run` JSON already has enough stable fields for baseline-vs-candidate diffing. Next useful step is a CLI/logcat parser or UI action that compares two captured scroll runs.

### 4. Logcat Parser CLI

- Subagent branch: `agent/reading-benchmark-logcat-parser`
- Commits:
  - `1c0154f2 feat: add reading benchmark logcat parser`
  - `baec2841 docs: record reading benchmark logcat parser attempt`
- Attempt: added a CLI/logcat parser for captured `[ReadingBenchmark]` JSON.
- Result: introduced `apps/mobile/scripts/reading-benchmark-logcat.mjs`, tests, and a `benchmark:reading:logcat` package script.
- Tests: `pnpm --filter @lumoralingo/mobile test -- scripts/reading-benchmark-logcat.test.mjs` passed (`105` files / `470` tests). CLI stdin smoke also passed.
- Key finding: `scroll-run.tapCancels` and individual tap cancellation events can duplicate the same gesture; the parser treats `scroll-run` totals as authoritative and uses tap events for cancellation reason distribution.

### 5. Render Window Boundary Diagnostics

- Subagent branch: `agent/reading-benchmark-window-boundary`
- Commits:
  - `3e68c4f0 feat: add reading benchmark render window diagnostics`
  - `7235c66e docs: record reading benchmark window diagnostics`
- Attempt: added render-window boundary diagnostics for mobile reading `scroll-run` captures.
- Result: `scroll-run` now includes `renderWindow` summary fields derived from `viewable-range` events while preserving existing `[ReadingBenchmark]` fields.
- Tests: `pnpm --filter @lumoralingo/mobile test -- src/features/reading/benchmark/readingBenchmarkReport.test.ts src/features/reading/benchmark/ReadingBenchmarkScreen.test.tsx` passed (`104` files / `469` tests).
- Key finding: existing `viewable-range` events are enough to correlate render-window movement with `layoutShiftCount`, hydration, and profiler max duration. Next useful step is an ADB baseline-vs-long scroll capture comparing `renderWindow.rangeChangeCount` and span deltas.

### 6. Gesture Latency Summary

- Subagent branch: `agent/reading-benchmark-gesture-latency`
- Commits:
  - `da0501f2 feat: summarize reading benchmark tap latency`
  - `802087bc docs: record reading benchmark gesture latency attempt`
- Attempt: added gesture latency and cancellation summary instrumentation to reading benchmark `scroll-run`.
- Result: `scroll-run` now includes `tapSummary` while preserving existing `tapCommits` and `tapCancels`.
- Tests:
  - `pnpm --filter @lumoralingo/mobile test -- src/features/reading/benchmark/readingBenchmarkReport.test.ts src/features/reading/benchmark/ReadingBenchmarkScreen.test.tsx` passed (`104` files / `470` tests).
  - `pnpm --filter @lumoralingo/mobile typecheck` passed.
- Key finding: existing tap events already contain enough timing, movement, drag, and scroll-proximity data for per-scroll-run gesture diagnostics. Next useful step is deterministic ADB drag-cancel capture comparing `tapSummary.cancelReasons`, `nearScrollCancels`, and `durationMs` across baseline vs long corpus.

### 7. Capture ID Correlation

- Subagent branch: `agent/reading-benchmark-run-id`
- Commits:
  - `e646563a feat: add reading benchmark capture ids`
  - `106a2a4d docs: record reading benchmark capture id attempt`
- Attempt: added structured capture-level IDs to correlate separate mobile reading benchmark `logcat` captures.
- Result: `[ReadingBenchmark]` data, profile, event, `scroll-run`, and restore payloads now include `captureId`; the UI shows the active capture ID; `Reset Run` creates a new capture ID.
- Tests:
  - `pnpm --filter @lumoralingo/mobile test -- src/features/reading/benchmark/readingBenchmarkReport.test.ts src/features/reading/benchmark/ReadingBenchmarkScreen.test.tsx` passed (`104` files / `470` tests).
  - `pnpm --filter @lumoralingo/mobile typecheck` passed.
- Key finding: parser/comparison tooling should group records by `captureId` before comparing baseline-vs-long or drag-cancel captures.

### 8. Benchmark Health Report

- Subagent branch: `agent/reading-benchmark-health-report`
- Commits:
  - `16a39080 feat: add reading benchmark health report`
  - `aec979dc docs: record reading benchmark health report attempt`
- Attempt: added route-level benchmark fixture health reporting before comparing performance captures.
- Result: `/reading-benchmark` now emits `[ReadingBenchmark] health` with pass/warn checks for fixture size and observability.
- Tests:
  - `pnpm --filter @lumoralingo/mobile test -- src/features/reading/benchmark/readingBenchmarkReport.test.ts src/features/reading/benchmark/ReadingBenchmarkScreen.test.tsx` passed (`104` files / `471` tests).
  - `pnpm --filter @lumoralingo/mobile typecheck` passed.
- Key finding: current baseline fixture passes health checks; future long-corpus or regenerated fixtures should compare `[ReadingBenchmark] health` before trusting profiler or `scroll-run` deltas.
