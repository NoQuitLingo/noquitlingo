# Podcast Feed Progress Filter Design

**Date:** 2026-04-20

## Goal

Add a top-level progress filter to the podcast feed detail episode list so users can switch between `All`, `Unfinished`, and `Finished` episodes without breaking pagination.

## Current Context

- The web episode list lives in `apps/web/src/views/podcast/PodcastFeedDetailView.tsx`.
- Feed data is loaded from `GET /api/podcast/feed/{feed_id}` through `apps/web/src/api/podcast.ts`.
- The backend route forwards to `app/services/content/podcast_feed_service.py::get_feed_with_episodes(...)`.
- The current API already returns per-user progress fields on each episode:
  - `current_position`
  - `is_finished`
- The current UI already derives a richer completion state from multiple sources:
  - server snapshot `episode.is_finished`
  - real-time context `finishedEpisodes`
  - local optimistic progress `localProgress`
  - current playback position near the end
- The current pagination contract is raw feed pagination only:
  - `limit`
  - `offset`
  - `total_episodes`

## Problem Summary

The product need is straightforward: let the user quickly hide episodes they already finished, or view only finished episodes.

The current data flow makes pure frontend filtering insufficient:

- the server returns the next 50 raw episodes, not the next 50 unfinished episodes
- if 45 of those 50 are already finished, an `Unfinished` filter would show only 5 rows
- `Load more` would continue paging over the unfiltered server set, so the user would see sparse, confusing pages

This means the filter must participate in the server query, not only in client-side rendering.

## Design Decision

Add a top filter in the web feed detail page and extend the feed-detail API with a new query parameter:

- `progress_filter=all|unfinished|finished`

The backend will paginate over the filtered result set. The frontend will still keep a small optimistic layer so the visible list reacts immediately when an episode finishes during the current session.

### Why this approach

- It solves the actual pagination problem instead of hiding it.
- It reuses progress data the backend already joins into the feed response.
- It keeps `total_episodes`, `limit`, and `offset` truthful for the chosen filter.
- It preserves the existing default behavior because `all` stays the default.

## Product Rules

### Filter options

- `All`: existing behavior, no progress filtering
- `Unfinished`: show episodes with no user state yet or `is_finished = false`
- `Finished`: show episodes with `is_finished = true`

### Default behavior

- The default filter is `All`.
- Existing callers that do not send the new query parameter must behave exactly as today.

### Pagination behavior

- Pagination applies to the filtered result set, not the raw feed set.
- `total_episodes` must represent the total count after applying both search text and progress filter.
- `Load more` must keep the currently active `progress_filter`.
- Changing the filter resets list state:
  - clear current episodes
  - reset `offset` to `0`
  - fetch page 1 for the new filter

### Search behavior

- Search text `q` and `progress_filter` compose on the backend.
- Example: `q=climate&progress_filter=unfinished` means "unfinished episodes whose title matches climate".
- Search reset behavior stays as it is today, but now includes the active filter in every fetch.

### Optimistic frontend behavior

- Even with server filtering, the current page should react immediately to local progress changes.
- In `Unfinished` mode, an episode that becomes finished locally can disappear from the visible list immediately.
- In `Finished` mode, an episode that becomes finished locally can appear as matching immediately if it is already present in local state.
- This optimistic correction is limited to already loaded episodes. It does not trigger automatic backfill network requests for a one-item local transition.

This keeps the implementation small while still making the page feel correct in-session.

## API Design

### Route

Keep the route:

- `GET /api/podcast/feed/{feed_id}`

Add query parameter:

- `progress_filter: Literal["all", "unfinished", "finished"] = "all"`

### Semantics

- `all`: no extra progress predicate
- `unfinished`: include rows where the joined `UserEpisodeState` is missing or `is_finished` is false
- `finished`: include rows where the joined `UserEpisodeState` exists and `is_finished` is true

### Response

The response body shape does not change.

- `episodes` stays the same
- `total_episodes` becomes the filtered total when `progress_filter != all`

## Backend Design

### Router

`app/api/routers/content_interfaces/podcast_feed_routes.py` will accept the new query parameter and forward it to the service layer.

### Service

`app/services/content/podcast_feed_service.py::get_feed_with_episodes(...)` will:

1. keep the existing feed existence and subscription checks
2. keep the existing search-text filter
3. add a progress-filter predicate that reuses the existing `UserEpisodeState` outer join
4. apply the same combined predicate set to both the count query and the paginated rows query

Recommended filter expressions:

- `finished`: `UserEpisodeState.is_finished.is_(True)`
- `unfinished`: `or_(UserEpisodeState.id.is_(None), UserEpisodeState.is_finished.is_(False))`

No database migration is needed because the required state already exists.

## Frontend Design

### API wrappers

Update both API wrappers so the contract stays aligned across web and shared callers:

- `apps/web/src/api/podcast.ts`
- `packages/api/src/endpoints/podcast.ts`

Both should accept an optional `progressFilter` argument and add `progress_filter` to the query string when it is not `all`.

### Feed detail UI

`apps/web/src/views/podcast/PodcastFeedDetailView.tsx` will add a small pill group near the search controls:

- `All`
- `Unfinished`
- `Finished`

The component will keep local state for the selected filter and include it in:

- initial load
- search reloads
- load-more requests
- resume-episode resolution requests

### Visible episode calculation

The component already computes an effective `isFinished` value during render. That logic should be extracted into a tiny shared helper so the same derived state is used for:

- card styling
- top-filter visibility
- tests

This avoids one code path deciding "finished" for styling and another deciding it for filtering.

### Empty states

Empty-state copy should distinguish between:

- search produced no results
- filter produced no results
- the feed truly has no episodes

Examples:

- `No episodes match this keyword.`
- `No unfinished episodes in this feed.`
- `No finished episodes in this feed.`

## Type Contract

Because the backend route signature changes, generated OpenAPI TypeScript outputs should be refreshed after the backend update.

Expected regeneration command:

- `pnpm turbo gen:types`

This keeps `packages/api/src/schema.d.ts` and `apps/web/src/types/schema.d.ts` aligned with the new query parameter.

## Error Handling

- Unknown `progress_filter` values should be rejected by route validation.
- Missing user state must be treated as `unfinished`, not as an error.
- Filter changes should preserve existing load-error behavior; the page should continue to show the same toast/error UX already used for fetch failures.

## Testing Design

### Backend

- Add service tests in `tests/test_podcast_feed_service_unit.py` to verify the service applies the correct SQL predicate for `finished` and `unfinished` filters.
- Add route tests in `tests/test_podcast_feed_routes_unit.py` to verify `progress_filter` is forwarded to the service.

### Frontend

- Add a small pure helper test for progress-filter matching and optimistic finish-state derivation.
- Keep UI testing targeted. The risky logic here is filter semantics and request composition, not the full visual card tree.

## Non-Goals

- No new mobile filter UI in this change.
- No new backend endpoint.
- No server-side sorting changes.
- No automatic backfill request every time one locally visible episode changes filter bucket.

## Summary

This feature should be implemented as a server-backed progress filter with a lightweight optimistic frontend overlay.

That gives the user the expected one-tap `Unfinished` view while keeping pagination, counts, and search behavior correct.
