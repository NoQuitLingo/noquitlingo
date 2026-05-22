# Podcast Auto Refresh Design

## Goal

Refresh subscribed podcast RSS feeds periodically from the backend so new episodes appear without requiring the user to open each podcast detail page.

## Approach

Add a backend background task that scans globally stored `PodcastFeed` rows with at least one `PodcastFeedSubscription`. It refreshes only feeds whose `last_fetched_at` is missing or older than the configured interval, so multiple users subscribed to the same RSS URL do not cause duplicate work.

## Configuration

- `PODCAST_AUTO_REFRESH_ENABLED=true`
- `PODCAST_AUTO_REFRESH_INTERVAL_SECONDS=43200`
- `PODCAST_AUTO_REFRESH_STARTUP_DELAY_SECONDS=300`

## Runtime Behavior

- The task starts during FastAPI lifespan startup when enabled.
- Every interval, it queries subscribed feeds that are due for refresh.
- Each feed refresh reuses the existing feed parsing/upsert path.
- A single feed failure is logged and does not stop the remaining feeds or future cycles.
- Existing manual refresh and detail-page silent refresh behavior remain unchanged.

## Testing

Unit tests should cover due feed selection, skipping fresh feeds, skipping unsubscribed feeds, and failure isolation. Startup wiring should remain simple and config-gated.
