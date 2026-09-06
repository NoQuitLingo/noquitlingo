---
name: Content Review Queues
description: Use when modifying Reading or Podcast review enrollment, queues, sessions, progress, or scheduling.
---

# Content Review Queues

> **When to use**: 调整 Reading/Podcast 复习的 enrollment、queue、session、resume 或 scheduling 逻辑时。

## Overview

Sentence and Reading own separate domain data but share one FSRS scheduling boundary. Podcast remains on the older Content Review substrate until its product semantics receive a separate design. Do not add a mixed cross-mode queue or move Podcast into FSRS merely for structural symmetry.

- Shared scheduling: `review_schedules`, `review_transitions`, and `app/services/learning/review_scheduling_service.py`
- Reading: `app/models/learning/reading_review_orm.py`, `app/services/learning/reading_review_service.py`, and `/api/reading-review/*`
- Podcast: `content_review_items`, `content_review_signals`, `content_review_sessions`, and `app/services/learning/content_review_service.py`

## Entry Points

- `/review` is the segmented landing page for `Sentence`, `Reading`, and `Podcast`.
- Sentence Review remains the dedicated in-session route at `/review/sentences`.
- Keep the numbered Sentence/Reading/Podcast mode navigator on the Review landing page only. In-session Sentence and Podcast views retain their back controls and session progress, but must not mount a second mode navigator or load cross-mode queues just for that header. Desktop shares the Web views; Mobile sessions follow the same compact boundary.
- The workspace reads each mode's queue independently; it does not own identity, Rating mapping, or scheduling writes.

## Sentence Assistance Presentation

- Web/Desktop and Mobile use a neutral four-segment assistance dock, not per-stage accent palettes. Keep the sentence/context and streamed explanation in one flexible scroll region with the assistance actions outside it; long help must not push actions offscreen. The outer assistance layout fills the available session height: source/tools stay at the top, short sentence/help content centers vertically as one compact group, and actions stay anchored at the bottom for every stage, including loading/streaming. Long content must grow from the scroll origin, not clip above it. Distribute spare height around the sentence/help group, never between the sentence and help dock. On Mobile, use a flexing ScrollView with a growing (not fixed-height) content container and a growing, centered sentence/help group. The analysis label is secondary caption text, and the sentence toolbar uses borderless, transparent icon-only buttons with 44px hit targets in both ordinary and assistance modes. Preserve accessible names, context activation feedback, and keyboard focus indicators without adding permanent button outlines. Card position and pending count belong beside Back in the session header, never duplicated in the sentence body.
- Keep `Still Unclear`, `I Understand Now`, and `Skip for now` wired to the shared review hook. Stage 4's unclear action advances rather than becoming a disabled maximum-level button. Showing help must not change Rating or correction semantics.
- Web Review owns `components/review/SentenceReviewAssistance.tsx`; the ordinary Sentence Study `ExplanationCard` is a different surface. Preserve highlighted-only lookup, separate support-language direction, and the Desktop titlebar-safe viewport.

## Reading Enrollment And Queue

- The first qualifying ordinary Reading query atomically creates long-lived Evidence, one Reading Item, and one Schedule. First due is the server event time plus 24 hours.
- Later ordinary queries add or update Evidence but do not move an active due date. Completion, scrolling, or merely opening a Unit never enrolls it.
- Each Reading Item owns its Schedule independently, even when another mode references the same source Unit.
- `GET /api/reading-review/queue` projects active, due, source-eligible Items. Missing sources are filtered without deleting Review state.
- EPUB reparsing migrates the existing `unit_source_id` fail-closed; it must not create a replacement Item or Schedule.
- Mark Known pauses a Schedule only when at least one Evidence row exists and all retained Evidence is mastered. A later effective ordinary query reactivates it at query time plus 24 hours while retaining FSRS history.

## Reading Session Lifecycle

- `POST /api/reading-review/items/{item_id}/sessions` creates or resumes the Item's single unfinished Session.
- Progress and qualifying Session Signals persist immediately. Back, refresh, or app termination leaves the Session resumable and does not change the Schedule.
- Session start returns the unmastered Evidence as `review_targets`. Web and Mobile present these targets as the review agenda and let each row jump to its evidence sentence. Session Signals remain durable Rating evidence but do not become extra agenda rows; a matching target may show the factual `Looked up again` status and the panel may show the total saved lookup count.
- Reading Review lookup is reinforcement-scoped: stored study/review highlights and collocations that survive the current display-level filter are queryable, while ordinary sentence text is not. Targets render independently of collocation detection. Ordinary Reading remains free-query.
- Mobile Article Review may render a sentence with no visible lookup highlight through the inline plain-text path to avoid a word/space/punctuation host tree. A target or filtered collocation hydrates that sentence to the stable per-token renderer; highlighted phrases retain word boundaries and ordinary Reading is unchanged.
- `POST /api/reading-review/sessions/{session_id}/complete` is the only Rating boundary. The server counts distinct persisted Signals and maps `0 -> Good`, `1-2 -> Hard`, and `3+ -> Again` using `reading-rating-v1`.
- Repeating Complete returns the Session's stored response and cannot create a second Transition. Reading has no server-side abandon, clear-signals, or undo command.

## Podcast Review

- Manual enrollment remains `POST /api/content-review/podcast/{episode_id}/enqueue`.
- The generic `POST /api/content-review/items/{item_id}/sessions` path is Podcast-only and resume-first.
- `content_review_sessions.progress_state` and `progress_updated_at` own in-progress Podcast resume state; `result_summary` is final-outcome data only.
- Podcast resume is keyed by `signal_key` and autosaves through `PUT /api/content-review/items/{item_id}/sessions/{session_id}/progress`.
- Podcast completion and abandon remain idempotent under the legacy stage scheduler. Interrupted sessions do not change schedule; explicit abandon resets the legacy stage.
