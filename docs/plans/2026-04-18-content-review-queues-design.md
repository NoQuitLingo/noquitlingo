# Content Review Queues Design

**Date:** 2026-04-18

**Status:** Historical implementation baseline; Reading enrollment, completion, Rating, and scheduling rules were superseded on 2026-08-09

> `docs/plans/2026-08-09-mode-owned-context-review-design.md` replaces completion-based Reading enrollment, the shared `[1,3,7,14,30]` Reading ladder, and abandon-triggered Reading rescheduling. The Podcast product sections remain historical/current until a separate Podcast decision is approved.

## Goal

Add a new family of content-level review queues for completed Reading chapters and manually enrolled Podcast intensive episodes without disturbing the existing sentence-level SM-2 review queue.

## Current Context

- The current review system is sentence-scoped through `review_items` and `review_logs`.
- Reading completion is already tracked through `content_progress_cursors.is_finished` in `app/api/routers/content_interfaces/reading.py`.
- Podcast intensive listening already records unclear sentences in `study_basket_states.unclear_marks` through `apps/web/src/views/player/useStudyBasket.ts`.
- The user wants separate queues instead of mixing Reading chapters and Podcast episodes into the existing sentence review page.

## Problem Summary

The current review queue can only schedule individual sentences. It cannot express these two new review units:

- a completed Reading chapter that should be revisited as a whole
- a Podcast episode whose intensive-listening unclear sentences should drive later review timing

Trying to reuse the current sentence queue would force chapter and episode review into the wrong mental model. The product behavior the user wants is different:

- first completion should create exactly one review item
- later reviews should update that same item's interval instead of creating duplicates
- the next interval should be based on how difficult the revisit was

## Design Decision

Keep the existing sentence SM-2 queue unchanged and introduce a separate content-review system with two independent user-facing queues:

- `Reading Review Queue`
- `Podcast Review Queue`

These queues should share one backend content-review model so scheduling logic, due-date filtering, and future stats can stay consistent.

### Why this approach

- It preserves the already-working sentence review flow.
- It matches the user's request for separate queues.
- It supports content-level scheduling without pretending that a chapter or an episode is a sentence.
- It gives a stable base for future content-level review types.

## Extensibility

Yes, this design is intentionally extensible as long as we keep the shared layer truly content-generic.

### What already scales well

- `content_review_items` models one scheduled review unit regardless of whether the unit is a chapter, an episode, or a future reviewable content scope.
- `review_type` lets the product add new queue types without inventing a brand-new scheduler each time.
- `content_review_signals` lets each review type attach its own difficult subunits while still using one due-date and stage pipeline.
- Separate queue pages allow each review type to keep the right UI without forcing everything into one mixed interaction model.

### What must stay generic

- Scheduling code should dispatch by `review_type` instead of hard-coding Reading and Podcast branches inline in routers.
- Top-level review-item fields should remain generic, and type-specific display data should live in `metadata`.
- Signal storage should keep shared fields for counting and timestamps, with type-specific extras in `metadata`.
- New frontend routes should be added as new queue and review pages on top of the shared backend contract rather than as one-off standalone tables.

### What this enables later

- audiobook chapter review
- grammar-pattern review for saved structures
- scenario or dialogue review
- source-collection review units that are bigger than one sentence but smaller than a whole book

### What this does not require now

The current design does not need a fully mixed universal queue. It only needs a universal scheduling substrate so later review types can plug in without rewriting the system.

## Product Rules

### Shared rules

- A content review item is created once per user and content scope.
- If an item is later archived and the user re-enrolls that same content scope, revive the existing row instead of creating a second historical copy.
- Later revisits update the existing item instead of creating a new one.
- Launching a content review from a queue creates a dedicated content-review session and returns a `review_session_id`.
- Completion and abandon writes are keyed by `review_session_id` and must be idempotent.
- Re-sending the same completion or abandon request for the same session must return the stored result instead of applying scheduling twice.
- Content review scheduling is driven only by review sessions launched from a content-review queue.
- Ordinary reading or ordinary podcast playback outside a review queue must not reschedule content review items.

### Reading rules

- The first time a chapter reaches finished state, create one content review item for that chapter.
- If that chapter is later finished again during ordinary reading, do not create a second item and do not reschedule the existing one.
- Clicking a Reading queue item opens the chapter from the beginning in a dedicated review mode.
- In Reading review mode, normal word and collocation lookup remains available through the existing learning popup instead of switching to a review-only modal.
- Reading review difficulty is tracked at the clicked word or collocation level rather than at the whole-sentence level.
- Within one Reading review session, repeated clicks on the same word or the same collocation in the same sentence count once.
- Completing a Reading review session updates the chapter's next due date using the newly clicked difficult words or collocations from that session.
- Interrupting a Reading review session without explicit completion or explicit abandon leaves the chapter's schedule unchanged.
- Explicitly abandoning a Reading review session resets the chapter to stage 0.

### Podcast rules

- Podcast intensive listening does not auto-enqueue in v1.
- When the user finishes an intensive episode, the page offers a manual `Add to Podcast Review Queue` action.
- Each episode has at most one content review item.
- Re-enqueueing the same episode merges newly added unclear sentences into the existing item and preserves prior review-failure history on already-known signals.
- The old Podcast sentence-level `Add All to Review` flow is removed from the intensive player so Podcast review has one clear enrollment path.
- Clicking a Podcast queue item opens a dedicated episode review page built around the episode's unclear sentences instead of replaying the whole episode linearly.
- Completing a Podcast review session updates the episode's next due date using repeated difficulty signals captured during the review.
- Interrupting a Podcast review session without explicit completion or explicit abandon leaves the episode's schedule unchanged.
- Explicitly abandoning a Podcast review session resets the episode to stage 0.

## Queue Topology

### Existing queue

- Keep the current `review_items`-based sentence queue behavior, but move the top-level review entry to a segmented `/review` landing page.
- Keep the existing sentence review experience as a dedicated review-session route rather than embedding the whole reviewer directly into the segmented landing page.

### New queues

- Add one top-level `/review` page with a summary strip and tabs for `Sentence`, `Reading`, and `Podcast`.
- The `Sentence` tab acts as a launch surface into the existing sentence reviewer rather than replacing it.
- The `Reading` tab shows due chapter items.
- The `Podcast` tab shows due episode items.

## Data Model

### 1. `content_review_items`

One row per user and content scope.

Recommended fields:

- `id`
- `user_id`
- `review_type` with values `reading_chapter` or `podcast_episode`
- `source_type` with values `epub` or `podcast`
- `content_scope_id`
  - Reading: canonical chapter `source_id`
  - Podcast: episode id string
- `title`
- `subtitle`
- `status`
  - `active` for normal scheduling
  - `archived` for retired items if needed later
- `current_stage`
- `next_due_at`
- `last_reviewed_at`
- `created_at`
- `updated_at`
- `metadata` JSON for lightweight display context
  - Reading example: `book_id`, `book_title`, `chapter_title`, `total_sentences`
  - Podcast example: `episode_id`, `episode_title`, `feed_title`, `unclear_sentence_count`

Constraints:

- unique on `user_id + review_type + content_scope_id`

Archival behavior:

- `archived` items are reactivated by reviving the same row; v1 does not create a brand-new row for the same content scope after archival.

### 2. `content_review_signals`

Stores difficult subunits that explain why a content item remains hard.

Recommended fields:

- `id`
- `review_item_id`
- `user_id`
- `signal_type`
  - `reading_review_token`
  - `podcast_unclear_sentence`
- `signal_key`
  - unique within one item
  - Reading example: `epub:<chapter_source_id>:<sentence_index>:<normalized_token_or_collocation>`
  - Podcast example: `podcast:<episode_id>:<sentence_index>`
- `sentence_index`
- `sentence_text`
- `signal_text` nullable
  - Reading: clicked word or collocation text
  - Podcast: can remain null because the signal is sentence-scoped
- `start_time_seconds` nullable
- `end_time_seconds` nullable
- `mark_count`
- `review_fail_count`
- `last_marked_at`
- `last_review_failed_at`
- `metadata` JSON for future evolution

Rules:

- Reading signals are created only from Reading review-mode sessions, not from ordinary reading.
- Reading signals are anchored to the clicked word or collocation within a sentence and should preserve the sentence context for later display.
- Podcast signals are seeded from existing unclear marks when the episode is added to the Podcast queue.
- Re-enqueueing a Podcast item only adds newly discovered unclear-sentence signals or refreshes lightweight display metadata; it must not erase existing `review_fail_count`, `last_review_failed_at`, or other review-history fields.
- Repeated failures during Podcast review update the existing signal rather than creating duplicates.

### 3. `content_review_sessions`

One row per launched review attempt. These rows are retained as the v1 audit trail, so a separate content-review log table is not required yet.

Recommended fields:

- `id`
- `review_item_id`
- `user_id`
- `review_type`
- `status`
  - `active`
  - `completed`
  - `abandoned`
  - `interrupted`
- `started_at`
- `ended_at` nullable
- `signal_count` nullable
- `result_stage` nullable
- `result_next_due_at` nullable
- `result_summary` JSON nullable

Rules:

- Queue launch creates a new `active` session and returns `review_session_id`.
- At most one `active` session may exist per review item and user at a time.
- If a new session starts while an older one is still `active`, mark the older one `interrupted` without changing the parent item's schedule.
- Completing or abandoning a session stores the result on that session row so duplicate retries can return the same answer without double-applying scheduling.

## Scheduling Model

Use a simple content-level ladder instead of SM-2 for v1:

- stage 0 -> `1 day`
- stage 1 -> `3 days`
- stage 2 -> `7 days`
- stage 3 -> `14 days`
- stage 4 -> `30 days`

The system stores the current stage and computes the next due date from the resulting stage.

### Session outcomes

Each review session ends in exactly one of these states:

- `completed`: apply the normal stage-transition rules below.
- `abandoned`: reset to stage 0 and schedule the next review from stage 0.
- `interrupted`: leave `current_stage` and `next_due_at` unchanged.

### Reading stage transitions

For a `completed` Reading review session, evaluate two signals:

- whether the user finished the chapter review session
- how many new difficult words or collocations were clicked during that review session

Recommended rule:

- interrupted -> keep the current stage and due date unchanged
- abandoned -> reset to stage 0
- completed and `0` new difficult words or collocations -> advance by `+1`, capped at stage 4
- completed and `1-2` new difficult words or collocations -> keep the current stage
- completed and `>= 3` new difficult words or collocations -> drop by `-1`, floored at stage 0

### Podcast stage transitions

For a `completed` Podcast review session, evaluate two signals:

- whether the user completed the episode's difficult-sentence review session
- how many sentences crossed the repeated-failure threshold during this review session

Recommended rule:

- interrupted -> keep the current stage and due date unchanged
- abandoned -> reset to stage 0
- completed and `0` high-difficulty sentences -> advance by `+1`, capped at stage 4
- completed and `1-2` high-difficulty sentences -> keep the current stage
- completed and `>= 3` high-difficulty sentences -> drop by `-1`, floored at stage 0

This is intentionally simple and explainable. If the product later needs finer adaptation, the stage policy can evolve without changing queue topology.

## Reading Design

### Enqueue trigger

- Hook into the existing Reading completion path where `content_progress_cursors.is_finished` becomes `true`.
- On the first transition to finished for a chapter, upsert a `reading_chapter` content review item.
- If the item already exists, do nothing.

This must be idempotent because reading end and heartbeat updates can race or repeat.

### Review entry

Clicking a Reading queue item should navigate to the normal Reading route with explicit review context, for example:

`/reading?source_id=<chapter_source_id>&review_item_id=<id>&review_mode=content_review`

Review mode behavior:

- create a review session on entry and keep the returned `review_session_id` for later writes
- open at the top of the chapter
- show review-specific chrome while preserving the existing Reading visual language
- keep the normal `WordInspector` lookup flow for clicked words and collocations
- in review mode, treat each clicked word or collocation as a content-review difficulty signal
- dedupe repeated clicks on the same word or collocation in the same sentence within one review session
- track whether the user reached the end during this review session

### Review completion

When the user exits or finishes the review-mode chapter session, submit:

- `review_item_id`
- `review_session_id`
- `outcome` with values `completed` or `abandoned`
- `new_signal_count`
- list of newly clicked difficult words or collocations for signal upsert

The backend then updates:

- `content_review_signals`
- `current_stage`
- `next_due_at`
- `last_reviewed_at`

If the browser closes or the user leaves without an explicit completion or explicit abandon action, treat the session as `interrupted` on the next launch or cleanup pass and leave scheduling unchanged.

### Important boundary

Ordinary reading lookups and ordinary re-reads can continue to feed the existing sentence-level review system, but they must not reschedule the Reading content-review item.

## Podcast Design

### Manual enqueue trigger

In the intensive-player completion state, add `Add to Podcast Review Queue`.

Button behavior:

- if the episode has no unclear marks, disable the button or show a clear empty-state explanation
- otherwise upsert one `podcast_episode` content review item
- seed or merge only new `content_review_signals` from the episode's existing `unclear_marks`
- preserve any existing review-failure history already attached to matching signals

### Review page

Clicking a Podcast queue item should open a dedicated episode review page rather than plain playback.

Required behavior:

- create a review session on entry and keep the returned `review_session_id` for later writes
- show the episode title and review summary
- run as a one-by-one difficult-sentence flow rather than a full transcript workspace
- show current progress such as `4 / 12`
- do not support direct sentence jumping in v1
- on each sentence, offer immediate actions like `Got it, next`, replay, slower replay, and `Still unclear`
- keep transcript hidden by default for the current sentence
- when the user chooses `Still unclear`, reveal the current sentence plus previous and next sentence as lightweight context
- after `Still unclear`, automatically replay the current sentence once
- after `Got it, next`, play a cue sound, advance to the next sentence, and automatically replay that next sentence once by default
- keep the replay count configurable in settings later without changing the page topology

The review page should treat a sentence as a `high-difficulty` signal once the review session pushes its repeated-failure count to `>= 2`.

### Review completion

When the user finishes the difficult-sentence review page, submit:

- `review_item_id`
- `review_session_id`
- `outcome` with values `completed` or `abandoned`
- `high_difficulty_count`
- sentence-level repeated-failure updates

The backend then updates:

- the episode's signals
- `current_stage`
- `next_due_at`
- `last_reviewed_at`

## API Surface

Add a dedicated router family instead of overloading `/api/review/*`.

Recommended shape:

- `GET /api/content-review/reading/queue`
- `GET /api/content-review/podcast/queue`
- `POST /api/content-review/reading/auto-enqueue`
  - internal or route-level entry used by the Reading completion path
- `POST /api/content-review/podcast/{episode_id}/enqueue`
- `POST /api/content-review/items/{item_id}/sessions`
- `GET /api/content-review/items/{item_id}`
- `GET /api/content-review/items/{item_id}/signals`
- `POST /api/content-review/items/{item_id}/complete`
- `POST /api/content-review/items/{item_id}/abandon`

These routes should stay separate from sentence SM-2 endpoints so that the current review contract remains stable.
Queue responses should include enough summary metadata for the segmented `/review` page, including both `due_count` and `total_count`, so the frontend can distinguish `nothing enrolled` from `enrolled but nothing due` without ad-hoc follow-up calls.

## Frontend Changes

### Shared review entry

- Change the top-nav `Review` entry to a segmented `/review` page instead of sending users straight into the sentence reviewer.
- The `/review` page should use a summary strip plus tabs for `Sentence`, `Reading`, and `Podcast`.
- The `Sentence` tab should act as a launch card and preview surface for the existing sentence reviewer.
- The segmented review page should stay visually calmer than the in-session review pages; it is an information and routing surface, not the main immersion surface.

### Reading

- Add a Reading section inside the segmented `/review` page.
- Add review-mode entry semantics to the existing Reading route.
- Keep Reading review mode visually aligned with the current Reading experience.
- In Reading review mode, clicking any word or collocation should still open the normal learning popup and also register a review difficulty signal.

### Podcast

- Add a completion-state `Add to Podcast Review Queue` action in intensive listening.
- Add a Podcast section inside the segmented `/review` page.
- Add a dedicated Podcast difficult-sentence review page.
- Make the Podcast review page a sequential single-sentence flow rather than a jumpable sentence list workspace.
- Remove the old Podcast sentence-level `Add All to Review` action from the intensive-player study basket so there is only one Podcast review enrollment path.

### Shared UI expectations

- Summary cards should show due-now counts for `Sentence`, `Reading`, and `Podcast` at a glance.
- Each queue row should show due time and difficulty summary.
- Empty states should explain whether there is nothing enrolled or nothing currently due.
- Queue rows should preserve source context so the user knows what they are about to review.
- New review pages should reuse existing visual language and component patterns instead of introducing a separate theme.

## Error Handling

- Auto-enqueue must be idempotent so repeated Reading completion writes do not create duplicates.
- Starting a new content-review session must safely interrupt any older still-active session for the same item without changing schedule.
- Repeating `complete` or `abandon` for the same `review_session_id` must return the stored result and must not apply stage transitions twice.
- If a Reading chapter still opens but its sentence layout changed, start from the chapter top and tolerate signal drift instead of failing the review entry.
- If a Podcast item is enqueued without valid transcript-backed unclear sentences, block enqueue or return a clear validation error.
- If a Podcast sentence loses valid timing data later, keep it visible in the review list but disable precise jump playback for that sentence.
- If a content review item references content the user can no longer access, keep the row visible with a recoverable error state instead of silently deleting it.
- If an archived item is re-enrolled, revive the existing row and keep historical session/signal data instead of creating a duplicate item.

## Testing Strategy

### Backend

- migration tests for new tables and uniqueness constraints
- unit tests for Reading first-complete auto-enqueue idempotency
- unit tests for Podcast manual enqueue dedupe and merge-only signal seeding
- unit tests for stage transition rules for Reading and Podcast, including `completed`, `abandoned`, and `interrupted` outcomes
- unit tests for content-review session idempotency and one-active-session semantics
- API tests for queue filtering, item detail, signal listing, session launch, completion updates, abandon writes, and `due_count` versus `total_count`

### Frontend

- `/review` segmented landing page rendering, summary strip, tab switching, and empty states
- Reading queue rendering inside `/review`
- Reading review-mode entry from queue, session launch, and completion payload submission with `review_session_id`
- Reading review-mode word or collocation clicks still opening the normal learning popup while registering token-level difficulty signals
- Podcast completion action enablement and enqueue feedback
- removal of the old Podcast sentence-level `Add All to Review` action from intensive-player surfaces
- Podcast difficult-sentence sequential review flow including session launch, replay, transcript reveal, cue-driven next-sentence advance, repeated-failure updates, and explicit abandon behavior

### Regression safety

- no behavioral regression in the current sentence-level review queue
- no regression in ordinary Reading completion tracking
- no regression in Podcast intensive unclear-mark capture

## Non-Goals

- replacing the current sentence SM-2 queue
- introducing one mixed queue for all review types
- auto-enrolling Podcast episodes in v1
- designing a fully adaptive content-review algorithm beyond the approved ladder policy

## Rollout Notes

- Start with web support first, since the reviewed product requirements were scoped around current web Reading and Podcast flows.
- Generate updated OpenAPI types after backend schema changes.
- Keep naming and routing explicit so sentence review and content review are not confused in analytics or maintenance.
