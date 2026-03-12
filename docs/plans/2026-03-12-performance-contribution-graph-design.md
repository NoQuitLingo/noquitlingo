# Performance Contribution Graph Design

Date: 2026-03-12
Status: Approved

## Goal

Add a GitHub-style contribution graph to `/performance` that visualizes daily study activity intensity by color depth, scoped to the existing time-range selector (`7D`, `30D`, `90D`).

## Scope

- Frontend-only change (no backend API contract update)
- Reuse existing `/api/performance/study-time` response (`daily[]`)
- Add one new widget and one new card in the performance dashboard

## User Experience

- New section: `Learning Activity` below existing `Daily Trends`
- Grid looks like GitHub contributions calendar (week columns, day rows)
- Each day cell color is determined by total study minutes for that day
- Tooltip on hover shows date and total study minutes
- Empty/no-study day remains neutral color
- Time-range selector affects graph data exactly the same as existing charts

## Data and Color Rules

Input: `studyTimeDetail.daily` entries where `total` is seconds.

Color intensity uses absolute thresholds (GitHub-like stable semantics):

- Level 0: `0 min` (no activity)
- Level 1: `1-14 min`
- Level 2: `15-44 min`
- Level 3: `45-89 min`
- Level 4: `>= 90 min`

## Technical Design

### Component

Create `apps/web/src/components/performance/widgets/StudyContributionGraph.tsx` using `react-activity-calendar`.

Responsibilities:

- Normalize and index daily data by `YYYY-MM-DD`
- Build a continuous date list for selected `days` ending at today (user local timezone)
- Compute contribution level (0-4) by threshold table
- Build a contiguous `days` range so the library always receives complete activity data
- Render GitHub-style calendar via library theme/tooltips props

### Integration

Update `apps/web/src/components/performance/PerformanceReport.tsx`:

- Import new widget
- Add a new `Card` section (title: `Learning Activity`)
- Pass `studyTimeDetail?.daily || []` and current `days`

No backend changes required.

## Styling Direction

- Keep existing page visual language (surface cards, token colors)
- Use green scale for contribution levels to match user expectation
- Preserve accessibility with visible border/contrast for zero-level cells

## Error Handling and Edge Cases

- If no data: show zero-level cells for full range and legend still visible
- Missing days in API payload: treated as 0-minute days
- Future dates are never rendered
- Invalid or malformed dates in payload are ignored safely

## Testing Strategy

- Manual verification on `/performance` with `7D/30D/90D` switching
- Confirm tooltip values match `Daily Trends` totals for same day
- Confirm thresholds map correctly at boundary values (0, 1, 14, 15, 44, 45, 89, 90)
- Confirm mobile layout keeps cells visible and wrapped without overlap

## Non-Goals

- No per-mode contribution toggles (reading/sentence/podcast split)
- No backend aggregation format changes
- No CSV export for contribution data in this iteration
