# Podcast Review Resume Design

**Date:** 2026-04-20

## Goal

Let a user leave a due Podcast Review episode midway and later resume that same review from the exact sentence they were on, with the same in-session difficulty state, instead of restarting from the first sentence.

## Current Context

- Podcast Review uses the shared content-review substrate added in `content_review_items`, `content_review_signals`, and `content_review_sessions`.
- The web review UI lives in `apps/web/src/views/podcast/PodcastEpisodeReviewView.tsx`.
- Entering a Podcast Review item currently loads the item and its signals, then calls `POST /api/content-review/items/{item_id}/sessions`.
- The current backend `start_content_review_session(...)` implementation interrupts any existing active session and creates a new one.
- The current frontend keeps review progress only in component state:
  - `currentIndex`
  - `sessionFailCounts`
  - `revealedKeys`
  - `contextVisibleKeys`
  - `reviewComplete`
- `content_review_sessions` currently stores final outcome data only through `signal_count`, `result_stage`, `result_next_due_at`, and `result_summary`.

## Problem Summary

Podcast Review works only as a single uninterrupted happy path. If a user has many unclear sentences and leaves the page before finishing:

- the current sentence position is lost
- the repeated-failure counts from the current review attempt are lost
- reveal/context state is lost
- re-entering the item starts again from the first sentence

This makes long Podcast Review episodes impractical. The product intent is not to force one sitting per episode. The user should be able to stop and continue later without losing the active review attempt.

## Design Decision

Keep `content_review_items` as the scheduling unit and make `content_review_sessions` the canonical source of in-progress Podcast Review state.

This design intentionally does not preserve backward compatibility. The product is still pre-release, so the session model can be cleaned up directly instead of layering compatibility paths on top of the old behavior.

### Why this approach

- It matches the user's desired behavior: exact resume, not approximate recovery.
- It keeps the source of truth on the server instead of in browser-only storage.
- It preserves content-review scheduling semantics while filling the missing interrupted-to-resume workflow.
- It uses the existing session substrate instead of inventing a second persistence system.

## Product Rules

### Shared content-review session rules

- `POST /api/content-review/items/{item_id}/sessions` becomes `resume-or-create`.
- If the item already has an `active` session for that user, return it instead of interrupting it and creating a new one.
- If the item has no `active` session but the latest recoverable `interrupted` session has progress, create a new `active` session and seed its progress from that interrupted snapshot.
- If neither exists, create a fresh `active` session.
- `completed` and `abandoned` semantics remain unchanged.
- `interrupted` remains a valid state, but it is no longer the normal result of simply re-entering the same review page.

### Podcast-specific rules

- Podcast Review should restore the exact in-session state when a review resumes.
- The active sentence should be restored by `signal_key`, not only by array index.
- If the signal list changes while a review is in progress, progress should survive and continue on the best matching remaining signal.
- The user should not need to press any extra `Resume` button; opening the item should continue automatically.
- `Abandon` still means resetting the parent item back to stage 0.

## Data Model

Add dedicated in-progress fields to `content_review_sessions`.

### `content_review_sessions`

Add:

- `progress_state` JSON nullable
- `progress_updated_at` TIMESTAMPTZ nullable

Keep existing final-result fields:

- `signal_count`
- `result_stage`
- `result_next_due_at`
- `result_summary`

### Session field ownership

- `progress_state` stores in-progress UI and review-attempt state.
- `progress_updated_at` records when the progress snapshot last changed.
- `result_summary` stores final outcome metadata only after `completed` or `abandoned`.

This cleanly separates current progress from final results.

### `progress_state` shape

For `podcast_episode` sessions, store:

- `review_type: "podcast_episode"`
- `active_signal_key: string | null`
- `completed_signal_keys: string[]`
- `session_fail_counts: Record<string, number>`
- `revealed_signal_keys: string[]`
- `context_visible_signal_keys: string[]`
- `review_complete: boolean`

This design intentionally treats `signal_key` as the stable identity and avoids making `current_index` the canonical saved field.

## API Design

### Start or resume a session

Keep the route:

- `POST /api/content-review/items/{item_id}/sessions`

Change the response contract to include resume information:

- `review_session_id`
- `item`
- `resumed: boolean`
- `progress_state: object | null`

Recommended behavior:

- return the existing `active` session if present
- otherwise create a new `active` session, optionally inheriting progress from the latest recoverable `interrupted` session
- return the effective progress snapshot used for the page

### Persist progress

Add:

- `PUT /api/content-review/items/{item_id}/sessions/{session_id}/progress`

Request body:

- `progress_state`

Rules:

- only the current user can write
- only the matching item/session pair can write
- only `active` sessions accept progress writes
- `complete` and `abandon` close the session and prevent later progress writes

### Existing completion routes

Keep:

- `POST /api/content-review/items/{item_id}/complete`
- `POST /api/content-review/items/{item_id}/abandon`

Behavior remains the same except these routes should clear or ignore further `progress_state` updates because the session is no longer active.

## Backend Service Design

### Start-session service

Refactor `start_content_review_session(...)` so it no longer defaults to interrupting active sessions for normal re-entry.

Recommended flow:

1. load the review item and validate it is active and due
2. look for the latest `active` session for that item and user
3. if found, return it unchanged
4. otherwise look for the latest recoverable `interrupted` session
5. create a new `active` session
6. if an interrupted session with progress exists, copy its `progress_state` into the new session and mark the response as resumed
7. return the new session

### Progress-update service

Add a dedicated service function to validate and persist Podcast Review progress.

Responsibilities:

- normalize the incoming `progress_state`
- dedupe arrays by signal key
- reject or ignore unknown/malformed values
- update `progress_updated_at`
- keep the function generic enough to support future content-review progress types later

### Completion and abandon

The current stage-transition logic remains the same.

At outcome time:

- compute result stage and next due date exactly as today
- persist the final result on the session
- leave `progress_state` as historical snapshot data or clear it explicitly, depending on implementation preference

Either choice is acceptable, but the route contract should treat the session as closed and non-resumable once the status is not `active`.

## Frontend Design

### Page load flow

`PodcastEpisodeReviewView.tsx` should load in this order:

1. fetch the review item
2. fetch the review signals
3. call `POST /sessions`
4. restore local UI state from the returned `progress_state`

### Local render state

The component can still keep render-friendly local state such as `currentIndex`, but it should derive that state from the canonical saved identity:

- `active_signal_key` is the saved truth
- `currentIndex` is derived from the current `signals` array

This avoids brittle recovery when signals are inserted, removed, or reordered.

### Progress persistence

Persist progress whenever these change:

- active signal
- completed signal set
- session fail counts
- revealed signal set
- context-visible signal set
- review-complete flag

Use a debounced save effect instead of depending on page-unload behavior.

The page may still do one best-effort flush on unmount, but that is a safety net, not the primary mechanism.

### Resume mapping rules

When restoring:

- if `active_signal_key` still exists in the current signal list, restore that exact sentence
- otherwise restore the first signal that is not yet in `completed_signal_keys`
- if `review_complete=true` but new signals were added later, leave the summary state and continue with the first newly incomplete signal

## Review Progress Semantics

### `Got it, next`

- mark the current `active_signal_key` as completed
- advance to the next incomplete signal
- if none remain, set `review_complete=true`

### `Still unclear`

- keep the current signal active
- increment the in-session fail count for that signal
- reveal context and replay as today

### `Replay` and `Slower replay`

- do not modify progress state

### `Complete Review`

- use the current fail counts to submit final signal updates
- close the session as `completed`

### `Abandon`

- close the session as `abandoned`
- reset the parent content-review item to stage 0 exactly as today

## Signal Change Handling

Podcast Review items can gain new unclear-sentence signals if the same episode is re-enqueued later.

The resume logic must therefore tolerate signal drift.

Rules:

- use `signal_key` as the primary resume anchor
- keep the current canonical ordering from the latest signal list, normally by `sentence_index`
- when resuming, honor the saved active signal first if it still exists
- after that, continue through the remaining incomplete signals
- do not reset the whole review just because new signals were appended or inserted

This preserves exact resume semantics while still allowing the queue to evolve.

## Scope Decision For Reading

The improved `resume-or-create` session semantics should be shared across the content-review backend.

However, this design only applies stored progress to Podcast Review in v1.

Reading should benefit from the cleaner start-session behavior, but it should not grow its own persisted UI progress model in this change. That keeps the implementation focused and avoids scope creep.

## Error Handling

- If the session exists but is no longer `active`, progress writes should fail cleanly or return a stable no-op response.
- If the saved `active_signal_key` is missing, the UI should fall back to the first incomplete signal instead of crashing.
- If `progress_state` is malformed, ignore the bad snapshot and start from a safe default rather than blocking review entry.
- If multiple tabs write progress concurrently, last-write-wins is acceptable for v1.
- If the signal list is empty, keep the current unavailable/empty-state behavior.

## Testing Strategy

### Backend

- unit test: starting a session returns the existing `active` session instead of interrupting it
- unit test: starting a session with no active session but a recoverable interrupted snapshot creates a new session seeded with inherited progress
- unit test: progress updates only apply to the correct active session
- unit test: completed or abandoned sessions reject or ignore later progress writes
- unit test: malformed progress payloads normalize safely

### Frontend

- component test: Podcast Review resumes from the saved active signal instead of sentence 1
- component test: resumed fail counts keep `highDifficultyCount` correct
- component test: resumed `review_complete=true` shows the summary state
- component test: when the saved active signal disappears, the page falls back to the first incomplete signal
- component test: a debounced progress save fires after `Got it, next` and `Still unclear`

### Regression safety

- no regression in Podcast Review completion and abandon behavior
- no regression in Podcast enqueue signal seeding
- no regression in Reading content-review start behavior

## Non-Goals

- adding a browser-only localStorage resume path as the main source of truth
- introducing a second standalone Podcast Review persistence table
- redesigning the Podcast Review UI itself
- adding Reading UI-level resume progress in this change
- changing the current content-review scheduling ladder

## Rollout Notes

- Because the product is pre-release, ship the cleaner schema and API directly instead of adding compatibility shims.
- Update OpenAPI-generated frontend types after backend schema changes.
- Keep route naming explicit so content-review session progress and content-review final results remain distinct concepts in future maintenance.
