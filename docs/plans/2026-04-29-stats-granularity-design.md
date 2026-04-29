# Stats Granularity Design

## Goal

Replace the Stats page range selector (`7D`, `30D`, `90D`) with a granularity selector (`Day`, `Week`, `Month`) across Web and Mobile.

## User Model

The selector changes the reporting grain, not just a fixed range:

- `Day`: recent daily activity.
- `Week`: recent weekly totals, with weeks starting on Monday in the user's local timezone.
- `Month`: recent monthly totals in the user's local timezone.

## Backend Contract

Extend the existing Stats endpoints with `granularity=day|week|month` while keeping `days` for the lookback window:

- `/api/performance?days=30&granularity=day`
- `/api/performance/study-time?days=84&granularity=week&tz=Asia%2FShanghai`

The study-time endpoint continues to return the current `daily` array for compatibility, but rows can represent day, week, or month buckets. Bucket rows keep `date` as the period start date and may include `label`, `period_start`, and `period_end`.

## Frontend Contract

Use a shared granularity helper so Web and Mobile request the same windows:

- `day`: 30 days.
- `week`: 84 days.
- `month`: 365 days.

`Learning Activity` keeps using the existing 365-day daily heatmap and does not follow the selected granularity.

## UI Changes

Web and Mobile both replace `7D / 30D / 90D` with `Day / Week / Month`.

Cards and rankings use the selected window. The trend card title changes from `Daily Trends` to `Learning Trends`, and chart labels display the bucket label when present.

## Testing

- Add backend unit tests for week and month bucket aggregation.
- Add frontend helper tests for granularity-to-window mapping.
- Verify Web with targeted Vitest/typecheck and backend unit tests.
- Verify Mobile with targeted Vitest/style lint/typecheck where available.
