# Performance Contribution Graph Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add a GitHub-style contribution graph to `/performance` that shows daily study intensity by color depth for the selected time range.

**Architecture:** Keep backend unchanged and reuse `/api/performance/study-time` daily totals. Implement a new frontend widget that normalizes date series, maps total minutes to fixed absolute thresholds, and renders a week-column/day-row heatmap with tooltip and legend. Integrate the widget into the existing performance dashboard card stack.

**Tech Stack:** React, TypeScript, Tailwind utility classes, existing performance card system.

---

### Task 1: Build contribution-level mapping and calendar shape in a dedicated widget

**Files:**

- Create: `apps/web/src/components/performance/widgets/StudyContributionGraph.tsx`

**Step 1: Write helper types and threshold mapping function**

```tsx
interface DailyStudyItem {
  date: string;
  total: number;
}

const getContributionLevel = (totalSeconds: number): 0 | 1 | 2 | 3 | 4 => {
  const minutes = Math.round(totalSeconds / 60);
  if (minutes <= 0) return 0;
  if (minutes <= 14) return 1;
  if (minutes <= 44) return 2;
  if (minutes <= 89) return 3;
  return 4;
};
```

**Step 2: Write date-normalization utilities for continuous range**

```tsx
const toDateKey = (d: Date) => d.toISOString().slice(0, 10);

const buildDateRange = (days: number): string[] => {
  const result: string[] = [];
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  for (let i = days - 1; i >= 0; i -= 1) {
    const cursor = new Date(today);
    cursor.setDate(today.getDate() - i);
    result.push(toDateKey(cursor));
  }
  return result;
};
```

**Step 3: Build week-column data structure with zero-fill days**

```tsx
const indexed = new Map(dailyData.map((entry) => [entry.date, entry]));
const dayCells = buildDateRange(days).map((key) => {
  const total = indexed.get(key)?.total ?? 0;
  return { date: key, total, level: getContributionLevel(total) };
});

const weeks: (typeof dayCells)[] = [];
for (let i = 0; i < dayCells.length; i += 7) {
  weeks.push(dayCells.slice(i, i + 7));
}
```

**Step 4: Render the grid, tooltip title, and legend using token-friendly classes**

```tsx
const levelClass = [
  "bg-bg-elevated border-border-default",
  "bg-emerald-900/45 border-emerald-700/50",
  "bg-emerald-700/60 border-emerald-600/60",
  "bg-emerald-500/75 border-emerald-400/70",
  "bg-emerald-400 border-emerald-300/90",
];
```

**Step 5: Export default component and keep props explicit**

```tsx
interface StudyContributionGraphProps {
  dailyData: DailyStudyItem[];
  days: number;
}
```

### Task 2: Integrate contribution graph card into performance dashboard

**Files:**

- Modify: `apps/web/src/components/performance/PerformanceReport.tsx`

**Step 1: Import new widget**

```tsx
import StudyContributionGraph from "./widgets/StudyContributionGraph";
```

**Step 2: Add new card section below Daily Trends and above Podcast Ranking**

```tsx
<div className="mb-12">
  <Card title="Study Contribution" icon={BarChart2}>
    <StudyContributionGraph
      dailyData={studyTimeDetail?.daily || []}
      days={days}
    />
  </Card>
</div>
```

**Step 3: Verify no type conflicts with existing DailyStudyEntry shape**

```tsx
interface DailyStudyEntry {
  date: string;
  total: number;
  // existing mode fields preserved
}
```

### Task 3: Validate behavior manually with selected ranges

**Files:**

- Modify (if needed): `apps/web/src/components/performance/widgets/StudyContributionGraph.tsx`

**Step 1: Run frontend dev server (or full stack)**

Run: `pnpm turbo dev --filter=@lumoralingo/web`
Expected: web app starts and `/performance` loads.

**Step 2: Verify graph rendering and level mapping**

Check:

- `7D`, `30D`, `90D` each render expected number of cells.
- Boundary checks: 0, 1, 14, 15, 44, 45, 89, 90 minutes map to levels 0..4.
- Tooltip date/minutes are correct and stable.

**Step 3: Verify responsive behavior**

Check:

- Mobile width: card remains usable, cells visible.
- Desktop width: no overlap with surrounding sections.

**Step 4: Run targeted lint/type checks for changed package**

Run: `pnpm --filter @lumoralingo/web lint`
Expected: no lint errors in modified files.

**Step 5: Commit**

```bash
git add apps/web/src/components/performance/PerformanceReport.tsx apps/web/src/components/performance/widgets/StudyContributionGraph.tsx docs/plans/2026-03-12-performance-contribution-graph-design.md docs/plans/2026-03-12-performance-contribution-graph-plan.md
git commit -m "feat: add study contribution graph to performance dashboard"
```
