# User Action Tracking Fixes Design

## Scope

This design fixes correctness gaps in the first analytics rollout without expanding the product scope.

In scope:

- make analytics ingestion concurrency-safe for duplicate submissions
- improve web tracker unload flushing reliability
- correct sentence study content identity in emitted events
- record podcast initial play events in addition to toggle play/pause events
- add focused regression tests for the fixes above

Out of scope:

- recommendation features
- full end-to-end browser automation for analytics
- changing the analytics event dictionary beyond what is needed for correctness

## Approach

- Backend ingestion remains batch-oriented, but duplicate protection must rely on the database unique constraint instead of a read-then-write check alone.
- Web tracker should keep its batched API path for normal operation, while using a best-effort unload-safe path when the page is hidden or closed.
- Existing event names stay stable. We only fix missing or misleading context fields so existing downstream queries remain compatible.

## Fix Areas

### 1. Concurrency-safe dedupe

- Keep request-local duplicate filtering for efficiency.
- Add database-level conflict handling for `user_id + dedupe_key` so concurrent duplicate requests are counted as deduped instead of failing the request.

### 2. Web unload flush reliability

- Drain queued events in batches during explicit flush calls instead of only sending one slice.
- On `visibilitychange` / `pagehide`, use a best-effort transport that is more suitable for unload, while preserving the regular async API path for normal timed flushes.
- Ensure tracker listeners are removable so repeated init/dispose cycles do not leak handlers.

### 3. Sentence study content identity

- Replace `currentIndex` as analytics `content_id` with a stable source-backed identifier from sentence study context.
- Keep `source_type` aligned with the real content source when available.

### 4. Podcast initial play coverage

- Emit the same `podcast_play_pause` event with `action=play` when playback starts from `playEpisode()`.
- Keep toggle-based play/pause tracking for subsequent interactions.

## Verification

Backend:

- extend `tests/test_user_activity_service_unit.py` with duplicate-write regression coverage

Web:

- extend `apps/web/src/utils/analyticsTracker.test.ts`
- add focused tests for sentence-study and podcast analytics emission where practical
