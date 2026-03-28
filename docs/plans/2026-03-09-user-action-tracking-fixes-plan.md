# User Action Tracking Fixes Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Fix the known correctness gaps in analytics ingestion and web event emission without expanding product scope.

**Architecture:** Keep the existing analytics pipeline, but harden the backend around database-enforced idempotency and tighten frontend event emission and unload flush behavior. Preserve current API contracts and event names so the fix remains low-risk and backwards-compatible.

**Tech Stack:** FastAPI, SQLAlchemy, React, TypeScript, Vitest, pytest

---

### Task 1: Harden Backend Dedupe Semantics

**Files:**

- Modify: `app/services/learning/user_activity_service.py`
- Test: `tests/test_user_activity_service_unit.py`

**Step 1: Write the failing test**

Add a regression test covering duplicate persistence conflict handling so the service does not fail the batch when a duplicate dedupe key is already persisted during write.

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_user_activity_service_unit.py -v`
Expected: FAIL on the new duplicate-write regression.

**Step 3: Write minimal implementation**

- Keep request-local dedupe checks.
- Change persistence to rely on the database unique constraint for final dedupe safety.
- Convert duplicate-write conflicts into `deduped` counts instead of request failure.

**Step 4: Run test to verify it passes**

Run: `uv run pytest tests/test_user_activity_service_unit.py -v`
Expected: PASS

### Task 2: Improve Tracker Flush Reliability

**Files:**

- Modify: `apps/web/src/utils/analyticsTracker.ts`
- Test: `apps/web/src/utils/analyticsTracker.test.ts`

**Step 1: Write the failing test**

Add tests for:

- flush drains multiple batches
- unload/page-hide path uses best-effort send behavior
- dispose removes all listeners cleanly

**Step 2: Run test to verify it fails**

Run: `pnpm --filter @lumoralingo/web test -- src/utils/analyticsTracker.test.ts`
Expected: FAIL on the new tracker regression tests.

**Step 3: Write minimal implementation**

- Make explicit flush drain the full queue in batches.
- Add unload-safe best-effort sending.
- Store listener references so `dispose()` removes both `pagehide` and `visibilitychange` handlers.

**Step 4: Run test to verify it passes**

Run: `pnpm --filter @lumoralingo/web test -- src/utils/analyticsTracker.test.ts`
Expected: PASS

### Task 3: Fix Sentence Study Analytics Identity

**Files:**

- Modify: `apps/web/src/components/sentence-study/views/StudyingView.tsx`
- Test: `apps/web/src/components/sentence-study/views/StudyingView.test.tsx` or existing nearest sentence-study test file if one already covers the component

**Step 1: Write the failing test**

Add a regression test proving emitted sentence-study events use stable content identity from the current sentence-study source context rather than the numeric UI index.

**Step 2: Run test to verify it fails**

Run the narrowest existing web test command for the updated test file.
Expected: FAIL because analytics currently uses `currentIndex`.

**Step 3: Write minimal implementation**

- Derive analytics `content_id` and `source_type` from real study content context.
- Reuse the same derived analytics context for word click, clear, unclear, and undo events.

**Step 4: Run test to verify it passes**

Run the same narrow web test command.
Expected: PASS

### Task 4: Capture Podcast Initial Play Events

**Files:**

- Modify: `apps/web/src/context/PodcastContext.tsx`
- Test: nearest existing podcast context test file, or add a focused test if no narrow test exists

**Step 1: Write the failing test**

Add a regression test proving playback started through `playEpisode()` emits `podcast_play_pause` with `action=play`.

**Step 2: Run test to verify it fails**

Run the narrowest web test command for the updated test file.
Expected: FAIL because initial play is currently untracked.

**Step 3: Write minimal implementation**

- Emit initial play analytics after successful `audio.play()` inside `playEpisode()`.
- Avoid double-emitting on the same start path.

**Step 4: Run test to verify it passes**

Run the same narrow web test command.
Expected: PASS

### Task 5: Final Verification

**Files:**

- Verify only

**Step 1: Run backend verification**

Run: `uv run pytest tests/test_user_activity_service_unit.py tests/test_analytics_router_unit.py tests/test_agent_functions_activity_query_unit.py tests/test_user_action_events_model_unit.py -v`
Expected: PASS

**Step 2: Run web verification**

Run: `pnpm --filter @lumoralingo/web test -- src/utils/analyticsTracker.test.ts src/utils/ReadingTracker.test.ts`
Run: `pnpm --filter @lumoralingo/web typecheck`
Expected: PASS

**Step 3: Commit**

```bash
git add app/services/learning/user_activity_service.py tests/test_user_activity_service_unit.py apps/web/src/utils/analyticsTracker.ts apps/web/src/utils/analyticsTracker.test.ts apps/web/src/components/sentence-study/views/StudyingView.tsx apps/web/src/context/PodcastContext.tsx docs/plans/2026-03-09-user-action-tracking-fixes-design.md docs/plans/2026-03-09-user-action-tracking-fixes-plan.md
git commit -m "fix: harden analytics tracking correctness"
```
