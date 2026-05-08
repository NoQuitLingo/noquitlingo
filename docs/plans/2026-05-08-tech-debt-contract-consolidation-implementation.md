# Tech Debt Contract Consolidation Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. In this session, implementation is direct in the current workspace per user instruction: no Sub-Agent implementation and no git worktree.

**Goal:** Consolidate duplicated transcript/source-id/podcast helper contracts across web, mobile, backend, and shared packages without changing runtime behavior.

**Architecture:** Add shared pure helpers first, then keep platform wrapper APIs stable while replacing local duplicates. Backend changes stay inside the `source_id` boundary and obvious learning pipeline call sites.

**Tech Stack:** TypeScript, React, React Native/Expo, Vitest, Python, pytest.

---

### Task 1: Shared Transcript Status Core

**Files:**

- Create: `packages/shared/src/utils/podcastTranscriptStatus.ts`
- Create: `packages/shared/src/utils/podcastTranscriptStatus.test.ts`
- Modify: `packages/shared/src/index.ts`
- Modify: `apps/web/src/components/podcast/transcriptStatus.ts`
- Modify: `apps/mobile/src/components/podcast/transcriptStatus.ts`

**Steps:**

- Write tests for canonical parsing, invalid status fallback, local-over-remote visual state, retranscribing overlay, and active-state predicate.
- Run the shared test and verify it fails because the module does not exist.
- Implement the shared utility and export it from `packages/shared`.
- Update web/mobile transcript wrapper modules to import/re-export shared core while preserving current public names.
- Run shared test plus existing web/mobile transcript-focused tests.

### Task 2: Web Podcast Helper And Context-Type Cleanup

**Files:**

- Modify: `apps/web/src/views/podcast/PodcastDownloadsView.tsx`
- Modify: `apps/web/src/views/podcast/PodcastFavoritesView.tsx`
- Modify: `apps/web/src/views/podcast/PodcastLibraryView.tsx`
- Modify: `apps/web/src/views/podcast/PodcastPlaylistDetailView.tsx`
- Modify: `apps/web/src/views/podcast/PodcastPlaylistsView.tsx`
- Modify: `apps/web/src/views/podcast/PodcastFeedDetailView.tsx`

**Steps:**

- Replace duplicated `getErrorMessage` and `formatDuration` implementations with imports from `podcastFeedFormat.ts`.
- Remove local `PodcastContextValue` definitions and `usePodcast() as PodcastContextValue` casts from the three large podcast views.
- Keep API response interfaces local where they include fields not required by playback context.
- Run web typecheck and podcast/transcript tests.

### Task 3: Backend Source-ID Helper

**Files:**

- Modify: `app/services/core/source_id.py`
- Modify: `tests/test_source_id.py`
- Modify: `app/services/learning/vocabulary_usage_pipeline.py`
- Modify: `app/services/learning/unfamiliar_items_pipeline.py`
- Modify: `app/services/content/source_title_service.py` only if behavior stays identical.

**Steps:**

- Write tests for `get_source_type`, including valid source IDs, missing delimiters, blank values, and default fallback.
- Run the source-id test and verify it fails because the helper does not exist.
- Implement `get_source_type` in the source-id boundary module.
- Replace obvious source-type extraction in learning aggregation pipelines.
- Use `parse_source_id` in source title derivation for EPUB/audiobook only if output stays unchanged.
- Run source-id and architecture boundary tests.

### Task 4: Verification And Commit

**Files:**

- All modified files above.

**Steps:**

- Run targeted shared/web/mobile/backend checks.
- Inspect `git diff` for accidental behavior or formatting churn.
- Commit the final changes with one maintainability-focused message.

## Non-Goals

- No media URL/content asset token fallback changes.
- No auth/base URL changes.
- No playback/download/session/cache behavior changes.
- No realtime caption websocket loop changes.
- No mobile reading timing changes.
- No migrations or API schema changes.
- No large UI extraction in this pass.
