# Podcast Study Time V2 Implementation Plan

> Historical implementation plan: migration `e9a4c7d2b6f1` later retired the
> per-heartbeat delta ledger in favor of transactional Podcast rows in
> `content_activity_daily`. The current runtime contract is documented in
> `docs/playbooks/podcast-system-runtime.md`.

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Deliver a committed-only, monotonic, sequence-safe podcast study-time pipeline for web normal + intensive playback.

**Architecture:** Introduce v2 ingest endpoints with ordered snapshots (`seq`) and server-side delta commits. Persist deltas in a dedicated ledger table and aggregate performance metrics from deltas for v2 sessions, while keeping legacy v1 fallback for historical data. Unify web normal/intensive tracking into one shared tracker module.

**Tech Stack:** FastAPI, SQLAlchemy async ORM, Alembic, React + TypeScript, pytest, pnpm, uv.

---

### Task 1: Add v2 session schema and migration

**Files:**

- Create: `alembic/versions/<new_rev>_podcast_session_v2_tracking.py`
- Modify: `app/models/content/podcast_orm.py`

**Step 1: Write failing migration-level test (schema expectations)**

Add assertions in a new migration smoke test file:

```python
def test_podcast_v2_columns_exist(...):
    assert has_column("podcast_listening_sessions", "tracking_version")
    assert has_table("podcast_listening_deltas")
```

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_podcast_schema_v2_unit.py -v`
Expected: FAIL (missing table/columns)

**Step 3: Implement migration + ORM fields**

- Add session columns: `tracking_version`, `session_token_hash`, `last_seq`, `last_client_ts_ms`, `last_server_ts`, `last_is_playing`, `last_playback_rate`.
- Add table `podcast_listening_deltas` with unique `(session_id, seq)` and indexes for `(user_id, occurred_at)`.

**Step 4: Run test to verify it passes**

Run: `uv run pytest tests/test_podcast_schema_v2_unit.py -v`
Expected: PASS

**Step 5: Commit**

```bash
git add alembic/versions/<new_rev>_podcast_session_v2_tracking.py app/models/content/podcast_orm.py tests/test_podcast_schema_v2_unit.py
git commit -m "feat: add podcast v2 session tracking schema"
```

### Task 2: Add v2 API schemas and endpoints

**Files:**

- Modify: `app/models/content/podcast_schemas.py`
- Modify: `app/api/routers/content_interfaces/podcast_session_routes.py`

**Step 1: Write failing router tests for v2 endpoints**

Create tests for:

- `POST /api/podcast/session/start-v2`
- `POST /api/podcast/session/ingest-v2`
- `POST /api/podcast/session/end-v2`

Include required fields: `session_id`, `session_token`, `seq`, `client_ts_ms`, `position_seconds`, `playback_rate`, `is_playing`, `reason`.

**Step 2: Run tests to verify they fail**

Run: `uv run pytest tests/test_podcast_session_v2_routes_unit.py -v`
Expected: FAIL (routes/schemas missing)

**Step 3: Implement minimal routes + schema validation**

- Add request/response models for v2.
- Add new route handlers that call service methods.

**Step 4: Run tests to verify pass**

Run: `uv run pytest tests/test_podcast_session_v2_routes_unit.py -v`
Expected: PASS

**Step 5: Commit**

```bash
git add app/models/content/podcast_schemas.py app/api/routers/content_interfaces/podcast_session_routes.py tests/test_podcast_session_v2_routes_unit.py
git commit -m "feat: add podcast v2 session API endpoints"
```

### Task 3: Implement ordered ingest + idempotent merge in service

**Files:**

- Modify: `app/services/content/podcast_service.py`
- Create: `tests/test_podcast_session_v2_service_unit.py`

**Step 1: Write failing service tests**

Cover cases:

- In-order updates accumulate.
- Duplicate `seq` is no-op.
- Out-of-order `seq` is no-op.
- `last_is_playing=False` yields zero delta.
- Ownership mismatch rejected.

**Step 2: Run tests to verify fail**

Run: `uv run pytest tests/test_podcast_session_v2_service_unit.py -v`
Expected: FAIL

**Step 3: Implement merge core**

Add methods:

- `start_listening_session_v2(...)`
- `ingest_listening_snapshot_v2(...)`
- `end_listening_session_v2(...)`

Rules:

- Row lock with `FOR UPDATE`
- `seq` monotonic
- delta from elapsed clock only when prior snapshot was playing
- insert delta row + bump session total
- never decrement totals

**Step 4: Run tests to verify pass**

Run: `uv run pytest tests/test_podcast_session_v2_service_unit.py -v`
Expected: PASS

**Step 5: Commit**

```bash
git add app/services/content/podcast_service.py tests/test_podcast_session_v2_service_unit.py
git commit -m "feat: implement ordered podcast v2 snapshot ingest"
```

### Task 4: Add token and ownership validation hardening

**Files:**

- Modify: `app/services/content/podcast_service.py`
- Modify: `app/api/routers/content_interfaces/podcast_session_routes.py`
- Create: `tests/test_podcast_session_v2_security_unit.py`

**Step 1: Write failing security tests**

- Invalid token rejected.
- Session belonging to another user rejected.
- Beacon-style ingest requires token.

**Step 2: Run test to verify fail**

Run: `uv run pytest tests/test_podcast_session_v2_security_unit.py -v`
Expected: FAIL

**Step 3: Implement security checks**

- Hash/store token on start.
- Verify token on ingest/end.
- Enforce `user_id` ownership in queries.

**Step 4: Run tests to verify pass**

Run: `uv run pytest tests/test_podcast_session_v2_security_unit.py -v`
Expected: PASS

**Step 5: Commit**

```bash
git add app/services/content/podcast_service.py app/api/routers/content_interfaces/podcast_session_routes.py tests/test_podcast_session_v2_security_unit.py
git commit -m "fix: enforce token and ownership in podcast session ingest"
```

### Task 5: Upgrade performance aggregation for v2 deltas

**Files:**

- Modify: `app/database/performance.py`
- Create: `tests/test_performance_podcast_v2_aggregation_unit.py`

**Step 1: Write failing aggregation tests**

Cover:

- v2 deltas grouped by `occurred_at` day (timezone-aware)
- legacy v1 fallback still included
- no double count between v1 and v2

**Step 2: Run test to verify fail**

Run: `uv run pytest tests/test_performance_podcast_v2_aggregation_unit.py -v`
Expected: FAIL

**Step 3: Implement minimal query changes**

- For `tracking_version=2`, aggregate from `podcast_listening_deltas`.
- For `tracking_version=1`, keep existing session total fallback.

**Step 4: Run tests to verify pass**

Run: `uv run pytest tests/test_performance_podcast_v2_aggregation_unit.py -v`
Expected: PASS

**Step 5: Commit**

```bash
git add app/database/performance.py tests/test_performance_podcast_v2_aggregation_unit.py
git commit -m "feat: aggregate podcast study time from v2 deltas"
```

### Task 6: Create shared web tracker and migrate normal mode

**Files:**

- Create: `apps/web/src/context/podcast/PodcastSessionTracker.ts`
- Modify: `apps/web/src/context/PodcastContext.tsx`
- Modify: `apps/web/src/api/podcast.ts`
- Create: `apps/web/src/context/podcast/PodcastSessionTracker.test.ts`

**Step 1: Write failing tracker tests**

Test:

- seq increments
- flush on pause/hidden/pagehide
- payload contains v2 required fields

**Step 2: Run test to verify fail**

Run: `pnpm --filter @lumoralingo/web exec vitest run src/context/podcast/PodcastSessionTracker.test.ts`
Expected: FAIL

**Step 3: Implement tracker + normal mode wiring**

- Add `startSessionV2`, `ingestSessionV2`, `endSessionV2` API wrappers.
- Replace direct v1 session calls in `PodcastContext.tsx` with tracker calls.

**Step 4: Run tests and lint**

Run:

- `pnpm --filter @lumoralingo/web exec vitest run src/context/podcast/PodcastSessionTracker.test.ts`
- `pnpm --filter @lumoralingo/web exec eslint "src/context/PodcastContext.tsx" "src/context/podcast/PodcastSessionTracker.ts"`

Expected: PASS

**Step 5: Commit**

```bash
git add apps/web/src/context/podcast/PodcastSessionTracker.ts apps/web/src/context/PodcastContext.tsx apps/web/src/api/podcast.ts apps/web/src/context/podcast/PodcastSessionTracker.test.ts
git commit -m "refactor: migrate normal podcast playback to v2 tracker"
```

### Task 7: Migrate intensive mode to shared tracker

**Files:**

- Modify: `apps/web/src/views/player/UnifiedPlayerView.tsx`
- Modify: `apps/web/src/context/podcast/PodcastSessionTracker.ts`
- Create: `apps/web/src/views/player/UnifiedPlayerPodcastSession.test.tsx`

**Step 1: Write failing integration test**

Validate intensive mode:

- starts v2 session
- ingests periodic snapshots
- ends with final snapshot

**Step 2: Run test to verify fail**

Run: `pnpm --filter @lumoralingo/web exec vitest run src/views/player/UnifiedPlayerPodcastSession.test.tsx`
Expected: FAIL

**Step 3: Implement migration**

- Remove duplicated intensive active-seconds logic.
- Use shared tracker API.

**Step 4: Run tests and lint**

Run:

- `pnpm --filter @lumoralingo/web exec vitest run src/views/player/UnifiedPlayerPodcastSession.test.tsx`
- `pnpm --filter @lumoralingo/web exec eslint "src/views/player/UnifiedPlayerView.tsx"`

Expected: PASS

**Step 5: Commit**

```bash
git add apps/web/src/views/player/UnifiedPlayerView.tsx apps/web/src/context/podcast/PodcastSessionTracker.ts apps/web/src/views/player/UnifiedPlayerPodcastSession.test.tsx
git commit -m "refactor: migrate intensive podcast playback to v2 tracker"
```

### Task 8: End-to-end verification and docs updates

**Files:**

- Modify: `docs/playbooks/podcast-system-runtime.md`
- Modify: `AGENTS.md`
- Create: `docs/plans/2026-03-27-podcast-study-time-v2-rollout-checklist.md`

**Step 1: Add/update tests for regressions**

- Extend route/service tests to include both v1 and v2 coexistence.

**Step 2: Run full verification suite**

Run:

- `uv run pytest tests/test_podcast_session_routes_unit.py tests/test_podcast_session_v2_routes_unit.py tests/test_podcast_session_v2_service_unit.py tests/test_performance_podcast_v2_aggregation_unit.py -v`
- `pnpm --filter @lumoralingo/web exec vitest run src/context/podcast/PodcastSessionTracker.test.ts src/views/player/UnifiedPlayerPodcastSession.test.tsx`
- `pnpm --filter @lumoralingo/web exec eslint "src/context/PodcastContext.tsx" "src/views/player/UnifiedPlayerView.tsx" "src/context/podcast/PodcastSessionTracker.ts"`

Expected: PASS

**Step 3: Update runbooks**

- Document committed-only semantics.
- Document v2 endpoint contract.
- Document legacy fallback and deprecation timeline.

**Step 4: Commit**

```bash
git add docs/playbooks/podcast-system-runtime.md AGENTS.md docs/plans/2026-03-27-podcast-study-time-v2-rollout-checklist.md
git commit -m "docs: add podcast study time v2 runtime and rollout notes"
```
