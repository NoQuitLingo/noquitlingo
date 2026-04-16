# Podcast Desktop Transcription Fixes Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Make podcast transcript generation explicitly desktop-only, switch desktop generation to local file path submission, keep retranscription UI loading states consistent, and regenerate API schemas.

**Architecture:** The web renderer remains responsible for locating the downloaded desktop audio file. Instead of copying that file through Electron into renderer memory, it submits the validated file path to the local loopback transcription runtime. The backend transcription router accepts that path only for trusted local-runtime requests and reuses the existing job execution path.

**Tech Stack:** React, TypeScript, Vitest, FastAPI, pytest, OpenAPI export, openapi-typescript

---

### Task 1: Backend local file path job input

**Files:**

- Modify: `app/api/routers/content_interfaces/transcription.py`
- Test: `tests/test_transcription_router.py`

**Step 1: Write the failing test**

Add tests that submit `local_file_path` to `submit_transcription_job` and expect success for a loopback local runtime request, plus rejection for a non-local request.

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_transcription_router.py -k local_file_path -v`

Expected: FAIL because the router does not yet accept `local_file_path`.

**Step 3: Write minimal implementation**

Add an optional form field for `local_file_path`, allow exactly one of `file`, `audio_url`, or `local_file_path`, and only accept the path when `verify_api_key` resolved the local runtime sentinel. Create `AudioInput` directly from the local path.

**Step 4: Run test to verify it passes**

Run: `uv run pytest tests/test_transcription_router.py -k local_file_path -v`

Expected: PASS.

### Task 2: Web desktop submission path

**Files:**

- Modify: `apps/web/src/views/podcast/runPodcastLocalTranscriptionFlow.ts`
- Test: `apps/web/src/views/podcast/runPodcastLocalTranscriptionFlow.test.ts`

**Step 1: Write the failing test**

Add a test that expects desktop transcription submission to post `local_file_path` and not depend on binary file reads.

**Step 2: Run test to verify it fails**

Run: `pnpm --filter @lumoralingo/web test -- runPodcastLocalTranscriptionFlow`

Expected: FAIL because the flow currently reads the binary file and uploads multipart data.

**Step 3: Write minimal implementation**

Remove binary-file decoding helpers from the transcription flow and submit JSON-free `FormData` with `local_file_path` to the local runtime job endpoint.

**Step 4: Run test to verify it passes**

Run: `pnpm --filter @lumoralingo/web test -- runPodcastLocalTranscriptionFlow`

Expected: PASS.

### Task 3: Desktop-only UI gating and retranscribing loading state

**Files:**

- Modify: `apps/web/src/views/podcast/PodcastFeedDetailView.tsx`
- Modify: `apps/web/src/views/podcast/PodcastFavoritesView.tsx`
- Modify: `apps/web/src/views/podcast/PodcastDownloadsView.tsx`
- Modify: `apps/web/src/components/podcast/transcriptStatus.ts`
- Test: `apps/web/src/components/podcast/transcriptStatus.test.ts`

**Step 1: Write the failing test**

Add tests that require `retranscribing` to map to the loader action icon and update button-loading checks accordingly.

**Step 2: Run test to verify it fails**

Run: `pnpm --filter @lumoralingo/web test -- transcriptStatus`

Expected: FAIL because the current button rendering only checks `pending` and `processing` explicitly.

**Step 3: Write minimal implementation**

Reuse `isTranscriptActiveStatus` in button rendering, and gate transcript generation entry points with a desktop-only toast/message before invoking the local transcription flow.

**Step 4: Run test to verify it passes**

Run: `pnpm --filter @lumoralingo/web test -- transcriptStatus`

Expected: PASS.

### Task 4: Regenerate API types and run focused verification

**Files:**

- Modify: `apps/web/src/types/schema.d.ts`
- Modify: `packages/api/src/schema.d.ts`

**Step 1: Regenerate types**

Run: `pnpm turbo gen:types`

**Step 2: Verify focused backend tests**

Run: `uv run pytest tests/test_transcription_router.py tests/test_podcast_transcription_routes_unit.py -v`

**Step 3: Verify focused web tests**

Run: `pnpm --filter @lumoralingo/web test -- runPodcastLocalTranscriptionFlow transcriptStatus`

**Step 4: Verify no obvious type drift remains**

Run: `git diff -- apps/web/src/types/schema.d.ts packages/api/src/schema.d.ts`

Expected: only the intended contract updates remain.
