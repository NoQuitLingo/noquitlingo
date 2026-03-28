# User Action Tracking Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Build a key-learning-action tracking foundation (collection, storage, and query) without implementing recommendation algorithms.

**Architecture:** Add a unified frontend `trackEvent()` SDK that batches events to a dedicated backend analytics endpoint. The backend performs auth, validation, idempotent writes into `user_action_events`, and provides basic timeline/stat endpoints for future voice agent or tutor usage.

**Tech Stack:** FastAPI, SQLAlchemy, Alembic, React/TypeScript, `@lumoralingo/api`, PostgreSQL (JSON/JSONB)

---

### Task 1: Database Model and Migration

**Files:**

- Modify: `app/models/learning/learning_orm.py`
- Modify: `app/models/orm/__init__.py`
- Create: `alembic/versions/<new_revision>_add_user_action_events_table.py`
- Test: `tests/test_user_action_events_model_unit.py`

**Step 1: Write the failing test**

Create `tests/test_user_action_events_model_unit.py` asserting:

- table `user_action_events` exists in metadata
- required columns exist (`user_id`, `event_name`, `module`, `action`, `source`, `occurred_at`, `dedupe_key`, `attributes`)
- unique constraint exists for `(user_id, dedupe_key)`

```python
def test_user_action_events_model_has_required_columns():
    from app.models.learning.learning_orm import UserActionEvent

    cols = UserActionEvent.__table__.columns.keys()
    assert "user_id" in cols
    assert "event_name" in cols
    assert "dedupe_key" in cols
```

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_user_action_events_model_unit.py -v`
Expected: FAIL (model not defined yet)

**Step 3: Write minimal implementation**

Add `UserActionEvent` model in `app/models/learning/learning_orm.py` with:

- core fields: `user_id`, `event_name`, `module`, `action`, `source`
- context fields: `source_type`, `content_id`, `session_id`
- metrics fields: `duration_ms`, `position_seconds`, `count`, `success`, `error_code`
- timestamps: `occurred_at`, `received_at`
- idempotency/version fields: `event_version`, `client_event_id`, `dedupe_key`
- extension field: `attributes` JSON
- indexes:
  - `idx_user_action_events_user_time (user_id, occurred_at)`
  - `idx_user_action_events_user_module_time (user_id, module, occurred_at)`
  - `idx_user_action_events_name_time (event_name, occurred_at)`
  - `idx_user_action_events_content_time (content_id, occurred_at)`
- unique constraint:
  - `uq_user_action_events_user_dedupe (user_id, dedupe_key)`

Export model in `app/models/orm/__init__.py`.

**Step 4: Add migration**

Create Alembic revision file adding table, indexes, and unique constraint.

Run: `uv run alembic upgrade head`
Expected: migration applies successfully.

**Step 5: Run tests to verify pass**

Run: `uv run pytest tests/test_user_action_events_model_unit.py -v`
Expected: PASS

**Step 6: Commit**

```bash
git add app/models/learning/learning_orm.py app/models/orm/__init__.py alembic/versions/<new_revision>_add_user_action_events_table.py tests/test_user_action_events_model_unit.py
git commit -m "feat: add user action events persistence model"
```

### Task 2: Analytics Schemas and Ingestion Service

**Files:**

- Create: `app/models/learning/analytics_schemas.py`
- Create: `app/services/learning/user_activity_service.py`
- Test: `tests/test_user_activity_service_unit.py`

**Step 1: Write the failing test**

Create service tests for:

- valid batch accepted
- duplicate event deduped by `(user_id, dedupe_key)`
- invalid events rejected

```python
async def test_ingest_events_dedupes_same_dedupe_key(service):
    result = await service.ingest_events("u1", [event_a, event_a])
    assert result.accepted == 1
    assert result.deduped == 1
```

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_user_activity_service_unit.py -v`
Expected: FAIL (service/schemas missing)

**Step 3: Write minimal implementation**

In `analytics_schemas.py` define:

- `AnalyticsEventInput`
- `AnalyticsBatchRequest`
- `AnalyticsBatchResponse`
- `AnalyticsEventQuery`

In `user_activity_service.py` implement:

- `ingest_events(user_id, events)`
- `list_events(user_id, query)`
- `get_basic_stats(user_id, days)`

Rules:

- max 50 events/request (enforced at router layer)
- `attributes` payload size cap (for example 4096 bytes)
- reject empty `event_name/module/action/source`

**Step 4: Run test to verify it passes**

Run: `uv run pytest tests/test_user_activity_service_unit.py -v`
Expected: PASS

**Step 5: Commit**

```bash
git add app/models/learning/analytics_schemas.py app/services/learning/user_activity_service.py tests/test_user_activity_service_unit.py
git commit -m "feat: add analytics schemas and ingestion service"
```

### Task 3: Analytics Router

**Files:**

- Create: `app/api/routers/learning/analytics.py`
- Modify: `app/api/routers/learning/__init__.py`
- Test: `tests/test_analytics_router_unit.py`

**Step 1: Write the failing test**

Create router tests for:

- auth required
- batch write success
- over-limit event count rejected (HTTP 400)
- list and basic stats endpoints return scoped data

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_analytics_router_unit.py -v`
Expected: FAIL (router missing)

**Step 3: Write minimal implementation**

Add router endpoints:

- `POST /api/analytics/events/batch`
- `GET /api/analytics/events`
- `GET /api/analytics/stats/basic`

Use `get_current_user_id` for all endpoints.

Wire router in `app/api/routers/learning/__init__.py`.

**Step 4: Run test to verify pass**

Run: `uv run pytest tests/test_analytics_router_unit.py -v`
Expected: PASS

**Step 5: Commit**

```bash
git add app/api/routers/learning/analytics.py app/api/routers/learning/__init__.py tests/test_analytics_router_unit.py
git commit -m "feat: add analytics API endpoints"
```

### Task 4: Shared API Client Endpoints

**Files:**

- Create: `packages/api/src/endpoints/analytics.ts`
- Modify: `packages/api/src/endpoints/index.ts`
- Test: `packages/api/src/endpoints/analytics.test.ts`

**Step 1: Write the failing test**

Add endpoint tests (mocking `apiPost/apiGet`) for:

- `batchEvents`
- `getEvents`
- `getBasicStats`

**Step 2: Run test to verify it fails**

Run: `<repo frontend test command> packages/api/src/endpoints/analytics.test.ts`
Expected: FAIL (endpoint missing)

**Step 3: Write minimal implementation**

Implement `analyticsApi`:

```ts
export const analyticsApi = {
  batchEvents: (payload) => apiPost("/api/analytics/events/batch", payload),
  getEvents: (query) => apiGet(`/api/analytics/events?${toQuery(query)}`),
  getBasicStats: (days = 14) =>
    apiGet(`/api/analytics/stats/basic?days=${days}`),
};
```

Export in `endpoints/index.ts`.

**Step 4: Run test to verify pass**

Run: `<repo frontend test command> packages/api/src/endpoints/analytics.test.ts`
Expected: PASS

**Step 5: Commit**

```bash
git add packages/api/src/endpoints/analytics.ts packages/api/src/endpoints/index.ts packages/api/src/endpoints/analytics.test.ts
git commit -m "feat: add shared analytics API client"
```

### Task 5: Web Tracking SDK and Flush Pipeline

**Files:**

- Create: `apps/web/src/utils/analyticsTracker.ts`
- Modify: `apps/web/src/main.tsx`
- Test: `apps/web/src/utils/analyticsTracker.test.ts`

**Step 1: Write the failing test**

Cover:

- enqueue + auto flush by size
- interval flush
- `visibilitychange/pagehide` flush
- failed request retains queue for retry

**Step 2: Run test to verify it fails**

Run: `<repo web test command> apps/web/src/utils/analyticsTracker.test.ts`
Expected: FAIL (tracker missing)

**Step 3: Write minimal implementation**

Implement tracker with:

- `trackEvent(event)`
- in-memory queue + optional localStorage fallback
- flush rules: every 10 events or 5 seconds
- beacon flush on page hide
- auto fields: `source="web"`, `event_version=1`, `occurred_at`, `client_event_id`, `dedupe_key`

Initialize once in `main.tsx`.

**Step 4: Run test to verify pass**

Run: `<repo web test command> apps/web/src/utils/analyticsTracker.test.ts`
Expected: PASS

**Step 5: Commit**

```bash
git add apps/web/src/utils/analyticsTracker.ts apps/web/src/main.tsx apps/web/src/utils/analyticsTracker.test.ts
git commit -m "feat: add web analytics tracker with batched flush"
```

### Task 6: Instrument Key Learning Behaviors (Web)

**Files:**

- Modify: `apps/web/src/utils/ReadingTracker.ts`
- Modify: `apps/web/src/views/player/useStudyBasket.ts`
- Modify: `apps/web/src/context/PodcastContext.tsx`
- Modify: `apps/web/src/components/sentence-study/views/StudyingView.tsx`
- Modify: `apps/web/src/views/ReviewQueue.tsx`
- Test: existing tests near each module + optional integration test

**Step 1: Write failing/updated tests for at least one event per module**

Examples:

- reading emits `reading_session_start`
- podcast seek emits `podcast_seek`
- review submit emits `review_submit`

**Step 2: Run tests to verify failures**

Run targeted module tests.

**Step 3: Write minimal implementation**

Add `trackEvent()` calls for first-batch events:

- Reading:
  - `reading_session_start`
  - `reading_session_end`
  - `reading_sentence_jump`
  - `reading_word_click`
- Study basket / intensive:
  - `study_lookup_add`
  - `study_bookmark_toggle`
  - `study_add_to_review`
- Podcast:
  - `podcast_play_pause`
  - `podcast_seek`
  - `podcast_speed_change`
- Review:
  - `review_submit`
  - `review_undo`

**Step 4: Run tests to verify pass**

Run relevant frontend tests and ensure no regression.

**Step 5: Commit**

```bash
git add apps/web/src/utils/ReadingTracker.ts apps/web/src/views/player/useStudyBasket.ts apps/web/src/context/PodcastContext.tsx apps/web/src/components/sentence-study/views/StudyingView.tsx apps/web/src/views/ReviewQueue.tsx
git commit -m "feat: instrument key learning events on web"
```

### Task 7: Timeline Query for Voice/Tutor Readiness (No Recommendation Logic)

**Files:**

- Create: `app/services/learning/user_activity_query_service.py` (or extend service in Task 2)
- Modify: `app/services/ai_tools/agent_functions.py`
- Test: `tests/test_agent_functions_activity_query_unit.py`

**Step 1: Write failing test**

Assert new function returns factual timeline only, no recommendation text.

**Step 2: Run test to verify failure**

Run: `uv run pytest tests/test_agent_functions_activity_query_unit.py -v`
Expected: FAIL (function missing)

**Step 3: Write minimal implementation**

Add function (example):

- `get_user_activity_timeline(days: int, module: str | None)`

Return facts only:

- recent events
- module distribution
- active days/time windows

Do not generate actions or recommendations.

**Step 4: Run test to verify pass**

Run: `uv run pytest tests/test_agent_functions_activity_query_unit.py -v`
Expected: PASS

**Step 5: Commit**

```bash
git add app/services/learning/user_activity_query_service.py app/services/ai_tools/agent_functions.py tests/test_agent_functions_activity_query_unit.py
git commit -m "feat: expose user activity timeline for agent consumption"
```

### Task 8: Documentation and Verification Checklist

**Files:**

- Create: `docs/plans/2026-03-09-user-action-tracking-design.md`
- Modify: `AGENTS.md`

**Step 1: Write docs updates**

Document:

- event dictionary (`event_name`, required fields, module)
- privacy boundaries (no full raw transcript/text by default)
- retention baseline (for example 90 days hot data)

Add long-term memory note in `AGENTS.md` about analytics architecture and boundaries.

**Step 2: Run verification commands**

Run:

- `uv run pytest tests/test_user_action_events_model_unit.py -v`
- `uv run pytest tests/test_user_activity_service_unit.py -v`
- `uv run pytest tests/test_analytics_router_unit.py -v`
- frontend targeted tests for tracker + instrumentation

Expected: all PASS.

**Step 3: Commit**

```bash
git add docs/plans/2026-03-09-user-action-tracking-design.md AGENTS.md
git commit -m "docs: add user action tracking design and constraints"
```

## Notes

- Scope boundary for this plan: data collection and factual query only.
- Explicitly out of scope: recommendation algorithms, ranking strategies, and recommendation copy generation.
- Keep `logBridge` (`/api/logs`) for debug logging only; do not mix with analytics events.
