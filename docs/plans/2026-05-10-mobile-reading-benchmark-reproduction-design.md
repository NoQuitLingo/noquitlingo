# Mobile Reading Benchmark Reproduction Design

## Context

Real mobile Reading still shows three failures that the current `/reading-benchmark` does not reliably reproduce:

- Scrolling freezes while background paragraph/collocation rendering is still loading, including upward scroll.
- Tapping a word or phrase after scrolling can do nothing while loading is pending.
- Paragraphs jump downward and white space appears when other paragraphs render or hydrate during scroll.

The current benchmark is mostly a static renderer microbenchmark. It uses synchronous fixture data, a static collocation store, precomputed lookup items, and a simplified renderer prop set. It does not model the homepage continue/resume path, async article/lookup/collocation loading, or the real lookup handlers.

## Goal

Improve the benchmark before changing the real reading behavior. The benchmark must make the reported problems reproducible, measurable, and comparable across fixes.

Success means Android logcat can answer:

- Did JS or scroll handling stall during active scroll?
- Did background updates render while the user was scrolling or tapping?
- Did visible content shift because rows above or inside the viewport changed height?
- Did a tap reach the lookup handler, and how long did it take?
- Does a real-resume-style path behave differently from the static benchmark route?

## Scope

In scope:

- Extend `/reading-benchmark` with async loading stress modes.
- Add benchmark-only instrumentation around scroll stalls, background update pressure, layout shifts, hydration, and tap-to-lookup delivery.
- Add a real-resume benchmark mode that mirrors the important state flow of `app/reading/[id].tsx` without depending on the live backend.
- Keep the current static benchmark as a renderer microbenchmark.

Out of scope for this phase:

- Fixing the real reading page behavior before the benchmark can reproduce the failures.
- Adding permanent production UI controls.
- Replacing the content renderer architecture.

## Benchmark Modes

### Static Renderer Mode

Keep the existing fixture-backed benchmark. It remains useful for baseline mount/profile/scroll-run comparisons without async pressure.

### Async Loading Stress Mode

Add a fixture collocation/lookup source that starts partially unloaded and publishes updates in batches. Controls should include:

- Static / Async low / Async burst / CPU heavy.
- Batch size and interval presets.
- Optional CPU burn per batch for emulator stress.
- Downward and upward scroll stress probes.
- Tap-while-loading probe.

The async store should implement real `subscribeSentences` behavior instead of the current no-op store so mounted paragraphs receive update notifications while scrolling.

### Real Resume Harness Mode

Add a benchmark path that mirrors the important real reading flow:

- Async article bootstrap.
- Async lookup-log arrival after mount.
- Dynamic `renderArticle` rebuild.
- Dynamic `richSentenceWindow`, `criticalSentenceRange`, and `interactiveSentenceIndex`.
- Real-style collocation prefetch around the visible/resume anchor.
- Resume jump with `align: "center"` and restore-settled timing.

This mode should not call the live backend. It should use fixture data and controlled timers so ADB captures are deterministic.

## Instrumentation

Add benchmark event/report fields for these categories.

### Scroll Stall

- JS heartbeat lag: `maxJsLagMs`, lag count above thresholds.
- Scroll event gaps: max gap and count above thresholds.
- Whether gaps occurred while dragging, momentum scrolling, background loading, or hydration was active.

### Background Loading

- Batch start/end events.
- Batch size, delay, CPU burn, listener count, pending queue size.
- Flush duration and whether flush was deferred by scroll or lookup priority.

### Layout Shift

Extend `cell-layout` summaries to classify each shift as above, inside, or below the viewport.

Track:

- Above-viewport shift count and total pixels.
- In-viewport shift count and max pixels.
- Content-height delta during a scroll run.
- Active-anchor displacement when available.

### Hydration

Track when paragraph mode changes from lightweight to rich:

- Item index and sentence range.
- Token/sentence count.
- Whether it happened while scrolling.
- Duration or commit cost when measurable.

### Tap Delivery

Track the full path:

- Press-in.
- Press-out commit/cancel.
- Lookup handler start/end.
- Lookup opened or not.
- Whether the tap happened during background loading, scroll idle delay, hydration, or pending collocation flush.

Reports should include tap success rate while loading and max tap-to-handler latency.

## SubAgent Experiment Tracks

Once the benchmark instrumentation skeleton is in place, run independent SubAgent experiments on separate branches or isolated edits for:

- Async loading/tap delivery reproduction.
- Layout-shift and lightweight/rich hydration reproduction.
- Real resume harness parity.
- Renderer mitigation candidates, only after benchmark captures the failure.

Each experiment should return log evidence and a small diff summary, not merge itself into the candidate branch.

## Testing

Add or update focused tests for:

- Async store publishing and subscription behavior.
- Report summaries for JS lag, scroll gaps, layout shifts, background batches, and tap delivery.
- Benchmark controls triggering deterministic stress probes.
- Native renderer event payloads for layout and hydration instrumentation.

Verification commands:

- `pnpm --filter @lumoralingo/mobile exec vitest run src/features/reading/native/NativeReadingRenderer.test.tsx src/features/reading/benchmark/readingBenchmarkData.test.ts src/features/reading/benchmark/readingBenchmarkReport.test.ts src/features/reading/benchmark/ReadingBenchmarkScreen.test.tsx scripts/reading-benchmark-logcat.test.mjs`
- `pnpm --filter @lumoralingo/mobile typecheck`
- ADB smoke for `/reading-benchmark`, including Async stress, Tap while loading, Scroll up/down while loading, and Real resume harness.

## Rollout

Implement benchmark improvements first. After ADB captures reproduce the reported failures, use those captures to compare renderer fixes and only then change the real reading page behavior.
