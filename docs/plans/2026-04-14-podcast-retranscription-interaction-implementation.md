# Podcast Retranscription Interaction Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add a no-extra-button retranscription flow for completed podcast transcripts by teaching and wiring a shared click-vs-long-press interaction across web podcast surfaces.

**Architecture:** The backend contract already supports retranscription, so implementation should stay frontend-first. The safest approach is to centralize transcript-button press semantics and discoverability copy in shared web podcast helpers, then thread that shared behavior through the three existing podcast list surfaces while reusing current polling and confirmation dialog patterns.

**Tech Stack:** React, TypeScript, React Router, existing podcast API clients, existing podcast confirmation dialogs, Vitest, FastAPI backend contract reuse.

---

## Task 1: Lock The Existing Backend Contract In Tests

**Files:**

- Modify: `tests/test_podcast_transcription_service_unit.py`
- Reference: `app/services/content/podcast_transcription_service.py:36-77`

**Step 1: Write the failing test**

Add a focused unit test covering a completed episode being re-queued with `force=True` and asserting:

- the service returns `pending`
- `episode.transcript_status` becomes `pending`
- one background task is scheduled

**Step 2: Run test to verify current behavior**

Run: `uv run pytest tests/test_podcast_transcription_service_unit.py -v`

Expected: PASS or reveal any missing expectation that needs tightening before frontend work depends on this contract.

**Step 3: Adjust test coverage only if needed**

If the new test fails because the current service contract differs, update the test to match the real desired backend behavior before touching frontend code. Do not change backend code unless the test exposes a real contract gap.

**Step 4: Re-run the focused test file**

Run: `uv run pytest tests/test_podcast_transcription_service_unit.py -v`

Expected: PASS with explicit coverage for completed-state retranscription queueing.

**Step 5: Commit**

Do not create a commit unless the user explicitly requests one.

---

## Task 2: Add Shared Transcript Press-Semantics Helpers

**Files:**

- Create: `apps/web/src/components/podcast/useTranscriptLongPress.ts`
- Modify: `apps/web/src/components/podcast/transcriptStatus.ts`
- Test: `apps/web/src/components/podcast/useTranscriptLongPress.test.tsx`

**Step 1: Write the failing test**

Add focused tests for a shared helper / hook that distinguishes:

- quick click -> primary action
- sustained press -> alternate action
- cancelled press -> no alternate fire

Also add metadata tests for transcript button titles covering:

- completed: click to enter, hold to retranscribe
- pending/processing: click shows progress, hold to force restart

**Step 2: Run test to verify it fails**

Run: `pnpm --filter @lumoralingo/web test -- useTranscriptLongPress`

Expected: FAIL because the helper or metadata behavior does not exist yet.

**Step 3: Write minimal implementation**

Implement a small shared helper that:

- accepts `onClick`, `onLongPress`, and threshold config
- exposes pointer / touch event bindings usable from existing buttons
- avoids firing both actions for the same gesture
- keeps keyboard activation mapped to the primary click path

Update transcript metadata helpers so button titles can describe the new dual-action behavior.

**Step 4: Run tests to verify they pass**

Run: `pnpm --filter @lumoralingo/web test -- useTranscriptLongPress`

Expected: PASS.

**Step 5: Commit**

Do not create a commit unless the user explicitly requests one.

---

## Task 3: Add Discoverability Copy And One-Time Hint

**Files:**

- Create: `apps/web/src/components/podcast/transcriptActionHint.ts`
- Modify: `apps/web/src/views/podcast/PodcastFeedDetailView.tsx`
- Modify: `apps/web/src/views/podcast/PodcastFavoritesView.tsx`
- Modify: `apps/web/src/views/podcast/PodcastDownloadsView.tsx`
- Reference: `apps/web/src/components/podcast/episodeSwipeShared.ts:1-16`
- Test: `apps/web/src/components/podcast/transcriptActionHint.test.ts`

**Step 1: Write the failing test**

Add tests for one-time hint persistence logic that assert:

- hint is eligible before dismissal
- dismissal persists in `localStorage`
- repeated renders do not reshow the hint once dismissed

**Step 2: Run test to verify it fails**

Run: `pnpm --filter @lumoralingo/web test -- transcriptActionHint`

Expected: FAIL because the helper does not exist yet.

**Step 3: Write minimal implementation**

Implement a tiny helper for:

- the `localStorage` key
- `shouldShowTranscriptLongPressHint()`
- `dismissTranscriptLongPressHint()`

Then update the three podcast views so they:

- change completion toasts to teach click + press-and-hold behavior
- render a one-time lightweight hint anchored near the completed transcript action
- dismiss the hint on first successful interaction

Keep the hint visually lightweight and avoid permanent card-height changes.

**Step 4: Run tests to verify they pass**

Run: `pnpm --filter @lumoralingo/web test -- transcriptActionHint`

Expected: PASS.

**Step 5: Commit**

Do not create a commit unless the user explicitly requests one.

---

## Task 4: Apply Shared Press Semantics To Feed, Favorites, And Downloads

**Files:**

- Modify: `apps/web/src/views/podcast/PodcastFeedDetailView.tsx:652-851`
- Modify: `apps/web/src/views/podcast/PodcastFeedDetailView.tsx:1278-1372`
- Modify: `apps/web/src/views/podcast/PodcastFavoritesView.tsx:315-446`
- Modify: `apps/web/src/views/podcast/PodcastFavoritesView.tsx:554-608`
- Modify: `apps/web/src/views/podcast/PodcastDownloadsView.tsx:527-706`
- Modify: `apps/web/src/views/podcast/PodcastDownloadsView.tsx:893-979`
- Test: `apps/web/src/views/podcast/PodcastFeedDetailView.transcript-action.test.tsx`

**Step 1: Write the failing test**

Add at least one targeted interaction test for the feed detail view that proves:

- completed quick click navigates to `/player/podcast/:id`
- completed long press opens retranscription confirmation instead of navigating
- pending quick click shows progress feedback instead of force restarting

If practical, add lighter metadata-only coverage for favorites/downloads instead of duplicating the full interaction test three times.

**Step 2: Run test to verify it fails**

Run: `pnpm --filter @lumoralingo/web test -- transcript-action`

Expected: FAIL because the current views still bind direct click handlers.

**Step 3: Write minimal implementation**

Update each view to route transcript button behavior through the shared helper:

- `completed` primary click -> navigate
- `completed` long press -> confirmation -> `transcribeEpisode(..., true, ...)`
- `pending/processing` primary click -> info toast only
- `pending/processing` long press -> confirmation -> `transcribeEpisode(..., true, ...)`
- `none/failed` primary click -> existing direct trigger path

Reuse existing confirmation dialog state where available. Do not add new always-visible buttons.

**Step 4: Run targeted tests to verify they pass**

Run: `pnpm --filter @lumoralingo/web test -- transcript-action`

Expected: PASS.

**Step 5: Commit**

Do not create a commit unless the user explicitly requests one.

---

## Task 5: Verify Cross-Layout Behavior

**Files:**

- Reference: `apps/web/src/views/podcast/PodcastFeedDetailView.tsx`
- Reference: `apps/web/src/views/podcast/PodcastFavoritesView.tsx`
- Reference: `apps/web/src/views/podcast/PodcastDownloadsView.tsx`
- Reference: `apps/web/src/utils/desktopAudioLibrary.ts`

**Step 1: Run focused automated checks**

Run:

- `uv run pytest tests/test_podcast_transcription_service_unit.py -v`
- `pnpm --filter @lumoralingo/web test -- useTranscriptLongPress`
- `pnpm --filter @lumoralingo/web test -- transcriptActionHint`
- `pnpm --filter @lumoralingo/web test -- transcript-action`

Expected: PASS.

**Step 2: Run web typecheck or relevant verification command**

Run: `pnpm --filter @lumoralingo/web test`

If the full test suite is too expensive for the current iteration, at minimum run the project's targeted web validation command already used for local changes.

**Step 3: Manual verification**

Check all of the following:

- mobile-width browser: swipe rail count unchanged and long press works
- desktop browser: click enters intensive listening, hold opens confirmation, title text teaches both actions
- Electron runtime: retranscription still includes desktop local file path when available
- after retranscription starts, player access is temporarily unavailable until completion and the copy explains this clearly

**Step 4: Record any follow-up gaps**

If discoverability still feels weak after the hint and toast copy, capture that as a follow-up note rather than adding more buttons in the same change.

**Step 5: Commit**

Do not create a commit unless the user explicitly requests one.
