---
name: Content Review Queues
description: Use when modifying content-level review enrollment, session lifecycle, progress persistence, or scheduling for Reading/Podcast content review.
---

# Content Review Queues

> **When to use**: 调整 Reading/Podcast 内容复习的 enrollment、session、resume、abandon 或 scheduling 逻辑时。

## Overview

Content-level review queues are separate from the sentence-level FSRS review queue. The content-review substrate is `content_review_items`, `content_review_signals`, and `content_review_sessions`.

- ORM: `app/models/learning/content_review_orm.py`
- Service: `app/services/learning/content_review_service.py`

## Entry Points

- `/review` is the segmented landing page for `Sentence`, `Reading`, and `Podcast`.
- Sentence Review remains the dedicated in-session route at `/review/sentences`.

## Reading Review Enrollment

- Auto-enrolls once on first chapter completion through `app/api/routers/content_interfaces/reading.py` + `content_review_service.upsert_reading_chapter_item`.
- Later ordinary rereads must not create duplicates or reschedule the content-review item.
- Content-review mode reuses `/reading` with query context (`review_mode=content_review`, `review_item_id=...`); keeps normal `WordInspector` behavior while recording token-level or collocation-level difficulty signals with sentence context.

## Podcast Review Enrollment

- Manual enrollment from intensive-player completion via `POST /api/content-review/podcast/{episode_id}/enqueue`.
- The old podcast sentence-level `Add All to Review` study-basket path is removed.

## Session Lifecycle

- `POST /api/content-review/items/{item_id}/sessions` is resume-first: returns the existing active session for ordinary re-entry instead of creating a fresh one.
- `content_review_sessions.progress_state` + `progress_updated_at` own in-progress Podcast Review resume state; `result_summary` is final-outcome data only.
- Podcast review web resume is keyed by `signal_key` (not only array index) and autosaves through `PUT /api/content-review/items/{item_id}/sessions/{session_id}/progress`.
- Completion and abandon writes are keyed by `review_session_id` and must remain idempotent; repeated completion/abandon for the same session must return stored results without double-applying scheduling.
- Interrupted content-review sessions do not change schedule; only explicit abandon resets the item back to stage 0.
