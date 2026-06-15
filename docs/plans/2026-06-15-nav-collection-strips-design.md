# Nav Collection Strips Design

## Context

The `/nav` home page currently renders `Explore Collections` as a responsive grid of collection cards in `apps/web/src/views/NavDashboard.tsx`. Each card includes title text, a short description, source count, and three stacked mini covers. Collection entry already flows through `openCollection`, with podcast using the existing `openPodcastHub` route to `/podcast?from=nav&collection=podcast`.

Collection preview data already comes from `/api/content/source-summary` and is converted to `SourceCard` items by `buildSourceSummaryPreviewSources`, so this change should stay frontend-only.

## Goals

- Change `Explore Collections` into a vertical list where each collection occupies one row.
- In each row, keep collection text minimal: title and a lightweight source count.
- Show the collection's internal items mainly as horizontally scrollable covers.
- On mobile, when the user scrolls a row to the far right and keeps pulling right, show a small overscroll animation and enter that collection after release if the pull crosses a threshold.
- Preserve existing routing behavior, including the podcast hub special case.

## Non-Goals

- No backend API changes.
- No new source-summary shape.
- No replacement of collection detail panels.
- No heavy explanatory copy or dedicated landing-style collection cards.

## Proposed UI

`Explore Collections` remains below `Continue Learning`. The collection grid is replaced by stacked collection strips. Each strip has a compact header with the collection title and source count. The strip body is a horizontal cover rail using existing `SourceCard` preview items and `CoverArtwork`/fallback cover styling.

Desktop behavior uses normal horizontal scrolling plus title/header click to enter the collection. Mobile behavior adds end-pull entry: after the rail reaches its right edge, continued rightward drag applies a bounded translate animation. If the pull passes the threshold, release calls `openCollection(collection.id)`; otherwise the rail springs back.

## Interaction Details

- Trigger mode: release after crossing threshold.
- Threshold: fixed pixel distance, tuned around one third to one half of a small cover width.
- Gesture scope: horizontal touch gestures on each collection rail only.
- Guardrails: do not trigger while there is remaining horizontal scroll distance; do not trigger for short accidental pulls; reset state on cancel/leave.
- Podcast: the same trigger calls `openCollection("podcast")`, preserving the existing podcast route preload and hub entry behavior.

## Implementation Shape

- Update `NavDashboard.tsx` to render collection strips instead of card grid.
- Add small local gesture state for active strip pull distance and ready-to-enter state.
- Reuse `homePreviewSources` and increase the selected preview count beyond the current three items where source-summary data allows it.
- Keep cover URL handling through existing resolved `SourceCard.coverImage` values.
- Update `NavCollectionsLoadingSkeleton` to match stacked strip rows.
- Add focused behavior coverage for title/header entry and mobile end-pull release entry.

## Verification

- Run the focused web dashboard behavior tests.
- Run the web asset URL lint if new image URL handling is touched; the expected implementation should not need new URL construction.
- Manually verify desktop and mobile layout if a dev server is available.
