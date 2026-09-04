# Podcast Study Time V2 Rollout Checklist

> Historical rollout checklist: `podcast_listening_deltas` was subsequently
> retired by migration `e9a4c7d2b6f1`. Use
> `docs/playbooks/podcast-system-runtime.md` for current verification steps.

Date: 2026-03-27
Owner: Web + Backend
Status: Draft for staged rollout

## 1. Pre-Deploy Gates

- [ ] Migration ready: `alembic/versions/9d5e2c7a1f33_add_podcast_session_v2_tracking.py`
- [ ] Backend tests pass:

```bash
uv run pytest tests/test_podcast_schema_v2_unit.py tests/test_podcast_session_routes_unit.py tests/test_podcast_session_v2_routes_unit.py tests/test_podcast_session_v2_service_unit.py tests/test_podcast_session_v2_security_unit.py tests/test_database_performance_unit.py tests/test_performance_podcast_v2_aggregation_unit.py -v
```

- [ ] Web tests pass:

```bash
pnpm --filter @lumoralingo/web exec vitest run src/context/podcast/PodcastSessionTracker.test.ts src/views/player/UnifiedPlayerPodcastSession.test.tsx
```

- [ ] Web lint has no new errors for touched files:

```bash
pnpm --filter @lumoralingo/web exec eslint "src/context/PodcastContext.tsx" "src/views/player/UnifiedPlayerView.tsx" "src/context/podcast/PodcastSessionTracker.ts"
```

## 2. Deploy Sequence

- [ ] Deploy backend migration first.
- [ ] Deploy backend application with v1+v2 dual stack support.
- [ ] Deploy web application with `PodcastSessionTracker` wired in normal and intensive modes.
- [ ] Keep v1 endpoints enabled during transition window.

## 3. Production Verification

### API-level

- [ ] `POST /api/podcast/session/start-v2` returns `session_id`, `session_token`, `tracking_version=2`.
- [ ] `POST /api/podcast/session/ingest-v2` accepts in-order snapshots and increments `last_seq`.
- [ ] duplicate/out-of-order `seq` responses are no-op (`accepted=false`) and total does not drop.
- [ ] invalid token path is rejected for beacon-style ingest.

### Data-level

- [ ] `podcast_listening_deltas` rows are created for v2 sessions.
- [ ] `podcast_listening_sessions.total_active_seconds` is monotonic for active v2 sessions.
- [ ] `tracking_version=2` sessions are visible in `podcast_listening_sessions`.

### UX-level (mobile web critical)

- [ ] Lock screen/background playback for 30+ minutes does not cause rollback in reported study time.
- [ ] Normal mode and intensive mode both contribute to committed totals.
- [ ] Refresh/cross-tab view remains consistent within cache window.
- [ ] Performance page shows committed values only (no optimistic local merge).

## 4. Monitoring During Rollout

- [ ] Track ingest result counters: accepted, duplicate, out_of_order, token_invalid.
- [ ] Watch for spikes in `/api/podcast/session/ingest-v2` 4xx/5xx.
- [ ] Verify `/api/performance/study-time` podcast totals trend matches v2 delta accumulation.

## 5. Rollback Plan

- [ ] If v2 ingest fails at scale, keep backend up and switch web callers back to v1 session endpoints.
- [ ] Do not drop v2 schema during immediate rollback; preserve data for forensics.
- [ ] Re-verify v1 study-time path before ending incident.

## 6. Exit Criteria

- [ ] No monotonicity regressions observed in production window.
- [ ] No major token/ownership false-positive blocks.
- [ ] Daily aggregation aligns with occurrence day for v2 sessions.
- [ ] Team signs off to keep v2 as default and schedule v1 deprecation separately.
