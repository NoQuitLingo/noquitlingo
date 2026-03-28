# User Action Tracking Design

## Scope

This design introduces structured tracking for key learning behavior only.

In scope:

- event collection from web learning flows
- authenticated ingestion API
- durable event storage and basic factual queries
- voice/tutor readiness through factual timeline query

Out of scope:

- recommendation algorithms
- ranking and strategy generation
- recommendation text generation

## Architecture

- Web sends structured events through `trackEvent()` (`apps/web/src/utils/analyticsTracker.ts`)
- Batch endpoint receives events at `POST /api/analytics/events/batch`
- Backend validates, deduplicates, and stores into `user_action_events`
- Query endpoints expose factual timeline and basic stats
- Voice agent function can fetch factual timeline through `get_user_activity_timeline`

`/api/logs` remains debug logging only and is intentionally not reused for analytics.

## Data Model

Table: `user_action_events`

Primary dimensions:

- actor: `user_id`
- behavior: `event_name`, `module`, `action`, `source`
- context: `source_type`, `content_id`, `session_id`
- metrics: `duration_ms`, `position_seconds`, `count`, `success`, `error_code`
- governance: `event_version`, `client_event_id`, `dedupe_key`, `attributes`
- time: `occurred_at`, `received_at`

Indexes:

- `idx_user_action_events_user_time`
- `idx_user_action_events_user_module_time`
- `idx_user_action_events_name_time`
- `idx_user_action_events_content_time`

Idempotency constraint:

- `uq_user_action_events_user_dedupe` on (`user_id`, `dedupe_key`)

## Event Dictionary (v1)

- Reading:
  - `reading_session_start`
  - `reading_session_end`
  - `reading_sentence_jump`
  - `reading_word_click`
- Sentence Study:
  - `sentence_study_word_click`
  - `sentence_study_response` (`clear` / `unclear`)
  - `sentence_study_undo`
- Podcast:
  - `podcast_play_pause` (`play` / `pause`)
  - `podcast_seek`
  - `podcast_speed_change`
- Intensive basket:
  - `study_lookup_add`
  - `study_bookmark_toggle`
  - `study_add_to_review`
- Review:
  - `review_submit`
  - `review_undo`

## API Contract

- `POST /api/analytics/events/batch`
  - auth required
  - max 50 events/request
  - response: `accepted`, `deduped`, `rejected`, `errors`
- `GET /api/analytics/events`
  - auth required
  - supports limit/offset/module/time filters
- `GET /api/analytics/stats/basic`
  - auth required
  - returns `total_events`, `module_counts`, `active_days`

## Privacy and Safety

- Do not store full free-form user transcripts by default.
- Keep payload structured and task-focused via typed fields.
- Enforce `attributes` size cap (`<= 4096` bytes) to avoid oversized unbounded payloads.

## Verification

Backend:

- `uv run pytest tests/test_user_action_events_model_unit.py -v`
- `uv run pytest tests/test_user_activity_service_unit.py -v`
- `uv run pytest tests/test_analytics_router_unit.py -v`
- `uv run pytest tests/test_agent_functions_activity_query_unit.py -v`

Web:

- `pnpm --filter @lumoralingo/web typecheck`
- `pnpm --filter @lumoralingo/web test -- src/utils/analyticsTracker.test.ts src/utils/ReadingTracker.test.ts`
