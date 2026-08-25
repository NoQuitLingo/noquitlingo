---
name: Analytics Tracking
description: Use when modifying user action event ingestion, analytics query APIs, web event tracking, or factual timeline data used by agent features.
---

# Analytics Tracking

This system persists key learning behavior as structured events for factual timeline queries and future recommendation systems.

## Storage

- Table: `user_action_events`
- ORM: `app/models/learning/learning_orm.py::UserActionEvent`
- Migration: `alembic/versions/f2a7b3c1d9e8_add_user_action_events_table.py`

## API

- `POST /api/analytics/events/batch`
- `GET /api/analytics/events`
- `GET /api/analytics/stats/basic`

Router:

- `app/api/routers/learning/analytics.py`

## Service Boundary

- Ingestion and query logic live in `app/services/learning/user_activity_service.py`.
- Voice-agent factual timeline queries live in `app/services/learning/user_activity_query_service.py`.
- Agent exposure is through `get_user_activity_timeline` in `app/services/ai_tools/agent_functions.py`.

## Client SDKs

- Web: `apps/web/src/utils/analyticsTracker.ts`
- Mobile: `apps/mobile/src/utils/analyticsTracker.ts`
- Shared persistence-boundary sanitizer: `packages/shared/src/utils/analyticsPrivacy.ts`
- Web uses batched flush and page-hide flush behavior; Mobile also sanitizes restored offline queue entries before sending them.
- Key reading, sentence-study, podcast, lookup, and review flows emit structured events.

## Privacy Boundary

- Persistent Analytics stores identifiers, counters, timings, bounded enums, and controlled error codes—not full terms, words, sentences, questions, answers, prompts, transcripts, provider/backend messages, or secrets.
- Both client trackers run `sanitizeAnalyticsAttributes` and `sanitizeAnalyticsErrorCode` immediately before an event enters the queue. Feature-specific builders must still use explicit allowlists; the tracker sanitizer is defense in depth, not permission to spread source objects.
- Content-bearing facts may remain in bounded local Current Activity state when the product needs them, but must not be copied into `user_action_events`.
- Keep analytics separate from the debug log bridge at `/api/logs`.
- Do not mix user behavior analytics with console or debug logs.

## Current Scope

- Current implementation is factual behavior tracking only.
- No recommendation or ranking algorithm is part of this layer yet.
