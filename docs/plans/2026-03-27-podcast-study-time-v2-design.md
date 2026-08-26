# Podcast Study Time V2 Design (Committed-Only)

> Historical design note: the per-heartbeat `podcast_listening_deltas` ledger
> described below was retired by migration `e9a4c7d2b6f1`. Current sessions
> keep ordered snapshot/idempotency state, while committed seconds are written
> transactionally to `content_activity_daily`. See
> `docs/playbooks/podcast-system-runtime.md` for the current contract.

Date: 2026-03-27
Status: Approved for implementation
Owner: Web + Backend

## 1. Problem Statement

Current podcast study-time tracking is unstable under mobile web background/lock-screen behavior.

Observed failures:

- Time can jump up and then drop (out-of-order updates overwrite newer state).
- Normal mode and intensive mode use different tracking logic and different assumptions.
- Background lock-screen updates are not consistently committed in near real-time.
- Daily attribution uses session `started_at`, so long sessions can be assigned to the wrong day.

## 2. Goals

- Provide monotonic, committed-only podcast study time.
- Eliminate regressions from out-of-order and duplicate updates.
- Unify tracking semantics between normal and intensive podcast playback.
- Preserve correctness across lock-screen/background on mobile web.
- Keep compatibility with historical v1 data.

## 3. Non-Goals

- No live estimated UI counters (this design is committed-only only).
- No immediate removal of legacy v1 endpoints.
- No redesign of resume-position product behavior beyond compatibility.

## 4. Root Cause Review (Current System)

### 4.1 Two client pipelines

- Normal mode: `apps/web/src/context/PodcastContext.tsx`
- Intensive mode: `apps/web/src/views/player/UnifiedPlayerView.tsx`

They maintain separate activity timers and flush rules.

### 4.2 Update contract is absolute total

Client sends `total_active_seconds` repeatedly to:

- `POST /api/podcast/session/update`
- `POST /api/podcast/session/end`
- `POST /api/podcast/session/update-beacon`

Absolute totals are fragile with duplicate/late packets unless strict ordering is enforced.

### 4.3 Performance aggregation source

`/api/performance/study-time` aggregates podcast time from
`podcast_listening_sessions.total_active_seconds` grouped by `started_at`.

This causes day-boundary attribution drift for long sessions.

### 4.4 Security and ownership gaps

- Session update routes currently do not enforce session ownership at service query level.
- Beacon route has no auth dependency and relies on raw payload/session id.

## 5. Proposed Architecture (Option B)

Use ordered snapshot ingest (sequence-based), server-side delta commit, and committed ledger.

### 5.1 Data model changes

#### A) Extend `podcast_listening_sessions`

Add fields:

- `tracking_version` (int, default 1)
- `session_token_hash` (text, nullable) for beacon authentication
- `last_seq` (int, default 0)
- `last_client_ts_ms` (bigint, nullable)
- `last_server_ts` (timestamp, nullable)
- `last_position_seconds` (float, default 0)
- `last_is_playing` (bool, default false)
- `last_playback_rate` (float, default 1.0)

Existing `total_active_seconds` remains canonical session total.

#### B) Add committed delta ledger

Create `podcast_listening_deltas`:

- `id` PK
- `session_id` FK
- `user_id` (indexed)
- `episode_id`
- `seq` (int)
- `delta_seconds` (int, >=0)
- `occurred_at` (timestamp, indexed)
- `ingest_source` (`heartbeat|pause|hidden|pagehide|end|beacon`)
- `created_at`

Unique constraint: `(session_id, seq)` for idempotency.

### 5.2 API contract v2

#### Start

`POST /api/podcast/session/start-v2`

Response:

- `session_id`
- `session_token` (opaque random secret for beacon/pagehide)
- `tracking_version=2`

#### Update ingest

`POST /api/podcast/session/ingest-v2`

Payload:

- `session_id`
- `session_token` (required for beacon-style transports)
- `seq` (strictly increasing per client session)
- `client_ts_ms`
- `position_seconds`
- `playback_rate`
- `is_playing`
- `reason` (`heartbeat|pause|hidden|pagehide|end|manual`)
- `is_finished` (optional)

Response:

- `accepted` (bool)
- `applied_delta_seconds`
- `server_total_active_seconds`
- `last_seq`

#### End

`POST /api/podcast/session/end-v2`

Same payload + `is_finished` final flag.

### 5.3 Server merge algorithm

Inside one DB transaction (`SELECT ... FOR UPDATE` on session row):

1. Validate ownership (`session.user_id == current_user`).
2. Validate token for beacon/untrusted transport.
3. Reject duplicates/out-of-order (`seq <= last_seq` => no-op).
4. Compute elapsed:
   - `dt_client = clamp(client_ts_ms - last_client_ts_ms, 0..MAX_STEP_SEC)`
   - `dt_server = clamp(now - last_server_ts, 0..MAX_STEP_SEC)`
   - choose reliable clock (prefer client if sane skew else server fallback)
5. If `last_is_playing == true`, `delta_seconds = round(chosen_dt)` else `0`.
6. Insert ledger row `(session_id, seq, delta_seconds, occurred_at)`.
7. Increment `session.total_active_seconds += delta_seconds`.
8. Update last snapshot fields (`last_seq`, `last_*`).
9. Update `user_episode_states` resume position using current position.

Important:

- Never derive study time from absolute client total.
- Never decrease `total_active_seconds`.
- Duplicate/out-of-order packets are safe no-ops.

### 5.4 Performance aggregation v2

For v2 sessions (`tracking_version=2`):

- Aggregate podcast study time from `podcast_listening_deltas.delta_seconds`
  grouped by `occurred_at` in user timezone.

For v1 sessions (`tracking_version=1` legacy):

- Keep current fallback (`podcast_listening_sessions.total_active_seconds` by started_at)
  to preserve history before full migration.

This avoids double counting while supporting smooth rollout.

## 6. Frontend Design (Web)

### 6.1 Unified tracker module

Create one shared tracker used by both:

- `PodcastContext` (normal mode)
- `UnifiedPlayerView` (intensive mode)

Responsibilities:

- Hold v2 state (`sessionId`, `sessionToken`, `seq`, `lastSnapshot`).
- Build and send snapshots to ingest endpoint.
- Flush triggers:
  - every 5s while playing
  - pause
  - `visibilitychange(hidden)`
  - `pagehide`
  - `beforeunload`
  - end/track change/unmount

### 6.2 Committed-only UI semantics

- UI performance pages display server committed values only.
- No client-local estimated merge in performance widgets.

## 7. Security and Integrity

- Enforce session ownership checks in all update/end paths.
- Beacon writes require valid `session_token` tied to session/user.
- Optional replay TTL: reject updates with stale `client_ts_ms` beyond threshold.

## 8. Migration Plan

### Phase 0: Schema

- Add v2 columns and delta table.

### Phase 1: Backend dual stack

- Add `/start-v2`, `/ingest-v2`, `/end-v2`.
- Keep v1 endpoints unchanged.

### Phase 2: Frontend switch (web)

- Implement shared tracker.
- Route normal and intensive podcast flows to v2.

### Phase 3: Stats query upgrade

- Read v2 from deltas + legacy fallback for v1 sessions.

### Phase 4: Hardening

- Add monitoring counters: accepted, duplicate, out_of_order, token_invalid.
- Tighten cache behavior for `/api/performance/study-time` if needed.

## 9. Testing Strategy

### Backend unit tests

- In-order updates accumulate correctly.
- Duplicate seq is no-op.
- Out-of-order seq is no-op.
- Seek forward/backward does not inflate study seconds.
- Ownership violation is rejected.
- Invalid token is rejected.

### Backend integration tests

- Mixed ingest sources (`heartbeat`, `hidden`, `pagehide`, `end`) stay monotonic.
- Daily aggregation by `occurred_at` handles cross-midnight correctly.

### Frontend tests

- Tracker sequence monotonicity.
- Flush on hidden/pagehide/pause/end.
- Both normal and intensive paths invoke same tracker.

### Manual verification

- Mobile web lock-screen 30+ min playback:
  - no regressions (no 140 -> 89 rollback)
  - committed totals increase only after accepted ingest
  - cross-tab refresh consistency within cache window

## 10. Risks and Mitigations

- **Risk:** time skew between client/server.
  - **Mitigation:** dual-clock fallback + skew clamp.
- **Risk:** high write volume from deltas.
  - **Mitigation:** 5s cadence and integer delta rows.
- **Risk:** historical continuity during cutover.
  - **Mitigation:** v1 fallback path in stats.

## 11. Acceptance Criteria

- Podcast study time is monotonic (never decreases) per session and per day rollups.
- No duplicate/out-of-order packet can reduce committed total.
- Normal and intensive modes use one tracker implementation.
- Lock-screen/background playback is correctly committed after flush.
- `/api/performance/study-time` daily attribution is based on occurrence time for v2 sessions.
