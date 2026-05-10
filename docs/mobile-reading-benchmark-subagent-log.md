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

### 1. Replay Summary Probe

- Subagent branch: `agent/reading-benchmark-replay-summary`
- Commits:
  - `2e6a3d20 feat: add mobile reading replay probe`
  - `68761739 docs: record reading benchmark replay probe`
- Attempt: added deterministic benchmark replay through sentence checkpoint jumps.
- Result: introduced `Replay Probe` plus `[ReadingBenchmark] replay-start`, `replay-step`, and `replay-summary` logs.
- Tests: `pnpm --filter @lumoralingo/mobile test -- src/features/reading/benchmark/ReadingBenchmarkScreen.test.tsx src/features/reading/benchmark/readingBenchmarkReport.test.ts` passed (`104` files / `470` tests).
- Key finding: replay logs can now expose stable jump/settle drift metrics, but real device `logcat` verification is still needed to compare FlatList settling and render-window costs.
