# Stats Granularity Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Replace fixed Stats ranges with day/week/month granularity on Web first, then Mobile, with separate commits.

**Architecture:** Keep the existing `days` lookback mechanism and add a `granularity` query parameter. Backend aggregates local-day rows into week/month buckets; Web and Mobile share one TypeScript helper for granularity labels and default windows.

**Tech Stack:** FastAPI, SQLAlchemy aggregation helpers, React/Vite, Expo React Native, Vitest, pytest.

---

### Task 1: Backend Granularity Buckets

**Files:**

- Modify: `app/database/performance_aggregations.py`
- Modify: `app/database/performance.py`
- Modify: `app/api/routers/core/stats.py`
- Test: `tests/test_performance_timezone_boundaries_unit.py`

**Step 1: Write failing tests**

Add tests for `_aggregate_daily_rows(..., granularity="week")` and `_aggregate_daily_rows(..., granularity="month")`.

**Step 2: Verify RED**

Run: `uv run pytest tests/test_performance_timezone_boundaries_unit.py -v`

Expected: FAIL because `_aggregate_daily_rows` does not exist.

**Step 3: Implement minimal backend support**

Add `granularity` normalization and aggregate the already timezone-local daily rows into day/week/month buckets.

**Step 4: Verify GREEN**

Run: `uv run pytest tests/test_performance_timezone_boundaries_unit.py tests/test_performance_podcast_v2_aggregation_unit.py -v`

Expected: PASS.

### Task 2: Web Granularity UI

**Files:**

- Create: `packages/shared/src/utils/performanceGranularity.ts`
- Modify: `packages/shared/src/index.ts`
- Modify: `apps/web/src/components/performance/PerformanceReport.tsx`
- Modify: `apps/web/src/components/performance/widgets/StudyTimeChart.tsx`
- Test: `apps/web/src/components/performance/performanceGranularity.test.ts`

**Step 1: Write failing tests**

Test that `day`, `week`, and `month` map to `30`, `84`, and `365` days and expose display labels.

**Step 2: Verify RED**

Run: `pnpm --filter @lumoralingo/web test apps/web/src/components/performance/performanceGranularity.test.ts`

Expected: FAIL because the helper is missing.

**Step 3: Implement minimal Web support**

Use the shared helper in `PerformanceReport.tsx`, send `granularity` to both performance endpoints, update labels, and display bucket labels in the chart.

**Step 4: Verify GREEN**

Run: `pnpm --filter @lumoralingo/web test apps/web/src/components/performance/performanceGranularity.test.ts apps/web/src/components/performance/widgets/StudyTimeChart.test.ts`

Expected: PASS.

**Step 5: Commit Web work**

Commit backend + shared + web + docs changes only with a Web-focused message.

### Task 3: Mobile Granularity UI

**Files:**

- Modify: `apps/mobile/app/(tabs)/stats.tsx`
- Test: `apps/mobile/src/features/performance/stats-screen.test.tsx`

**Step 1: Write failing test**

Assert the loaded Stats screen renders `Day`, `Week`, and `Month` selector labels instead of fixed day windows.

**Step 2: Verify RED**

Run: `pnpm --filter @lumoralingo/mobile test src/features/performance/stats-screen.test.tsx`

Expected: FAIL because labels are still `7D`, `30D`, and `90D`.

**Step 3: Implement minimal Mobile support**

Use the shared helper, send `granularity` to study-time requests, pass bucket labels through trend UI, and keep the yearly heatmap daily.

**Step 4: Verify GREEN**

Run: `pnpm --filter @lumoralingo/mobile test src/features/performance/stats-screen.test.tsx`

Expected: PASS.

**Step 5: Commit Mobile work**

Commit mobile changes only with a Mobile-focused message.

### Task 4: Final Verification

Run targeted backend, Web, and Mobile verification after both commits. If any command fails, fix before reporting completion.
