# Algorithmic Performance Optimization Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Reduce high-confidence algorithmic and boundedness risks on active LumoraLingo user paths without broad refactors.

**Architecture:** Keep each optimization inside the current owning module and preserve existing behavior first. Prefer bounded queries, local memoization, guarded fast paths, and targeted batching over new infrastructure, generic caches, or renderer rewrites.

**Tech Stack:** FastAPI, SQLAlchemy async, React/Vite, React Native/Expo, Electron, Vitest/Jest/Pytest.

---

## Review Loop Summary

This plan was produced after two SubAgent review loops.

First pass used three reviewers:

- Product Manager: reviewed user journeys for reading, listening, Continue, weak points, and desktop import.
- TL: reviewed feasibility, testability, behavior preservation, and maintenance cost.
- Architect: reviewed source-of-truth boundaries, ownership, async/DB boundaries, and over-design risk.

Changes made after the first review:

- `TextContentRenderer` was downgraded from a P0 virtualization target to a measurement-gated fallback optimization. Main reading content already tends to use `ReadingVirtualizedRenderer`, so adding new virtualization would risk duplicate architecture.
- `/api/vocabulary/difficult-words` was changed from an independent optimization to a compatibility wrapper over canonical `fetch_unfamiliar_items` semantics. The product should not expose two weak-point definitions.
- `useAudioPlayer` optimization was constrained to a guarded fast path. The existing selector handles unsorted, overlapping, tolerance, tie-breaking, and past-end behavior that must not regress.
- Desktop IPC large-file and large-directory handling was promoted from offline tooling to P1 because it protects app stability, not just batch performance.
- Collocation loading was scoped to the non-virtual fallback observer. The virtual renderer visible-range path should remain unchanged.

Second pass approved the revised plan with acceptance criteria:

- Keep `difficult-words` response shape first; do not remove the endpoint until callers are verified.
- Confirm whether `/api/voice-practice/difficult-words` should migrate under the same source-of-truth decision.
- Podcast Continue must preserve scanning past invalid candidates, replay semantics, subscription filtering, and route construction.
- The collocation observer must handle added nodes that are sentence nodes and added subtrees that contain sentence nodes.
- `TextContentRenderer` work requires route tracing or measurement before anything beyond local memoization.

No further plan-review loop is required before implementation. Each P0 patch should still receive normal implementation review.

---

## Guiding Principles

- Optimize from first principles: reduce unbounded scans, repeated full-container work, repeated DB round trips, and main-thread/event-loop blocking.
- Do not add broad abstractions unless a measured hot path requires them.
- Preserve current behavior before improving complexity.
- Prefer compatibility wrappers over endpoint removal.
- Add regression tests for behavior-sensitive code before implementation.
- Keep P1 and P2 profile-gated where user impact is uncertain.

## Non-Goals

- No renderer event bus for collocation discovery.
- No new generic cache layer for unfamiliar items, comics, source JSON, or content indexing.
- No rewrite of content index coordinator or podcast continue assembly.
- No broad shared-hook platform branching.
- No new text virtualization system unless route tracing proves the fallback renderer is a real user-facing bottleneck.

---

## P0: Active User Session Protection

### Task 1: Guarded Audio Subtitle Segment Lookup

**Files:**

- Modify: `packages/shared/src/hooks/useAudioPlayer.ts`
- Test: existing nearby tests for shared hooks, or create a focused test file under the package's existing test pattern.

**Problem:** `findActiveSegmentIndex` currently scans every subtitle segment on every `timeupdate`. That is O(n) per playback tick for long transcripts.

**Implementation Direction:** Extract or expose a pure selector/index builder for tests. Build a guarded indexed path only when segment data is monotonic and non-overlapping, or when a normalized index can preserve the existing tie-breaking exactly. Fall back to the existing linear selector for unsorted or overlapping data.

**Acceptance Criteria:**

- Ordered segments use the fast path.
- Unsorted segments preserve current behavior.
- Overlapping segments preserve latest-start, later-end, and original-index tie-breaking.
- Gaps and tolerance boundaries match current behavior.
- Invalid or non-positive end times match current behavior.
- Past-end behavior keeps the farthest-ending segment active as today.

**Verification:**

- Run the focused shared-hook tests.
- Run `pnpm test:ci` if the touched package participates in the frontend/mobile gate.

### Task 2: ReaderView Collocation Fallback Observer

**Files:**

- Modify: `apps/web/src/components/reading/ReaderView.tsx`
- Test: existing web component test pattern for Reading, or a focused DOM/RTL test if available.

**Problem:** The non-virtual fallback `MutationObserver` rescans the whole reading container with `querySelectorAll` after each mutation. Progressive rendering can trend toward O(n^2) selector work.

**Implementation Direction:** Keep initial attach behavior. In the mutation callback, process only `mutation.addedNodes`; for each added node, attach if it is a `[data-sentence-text]` node and also scan descendants inside that added subtree. Keep existing retry behavior and leave the virtual renderer visible-range path unchanged.

**Acceptance Criteria:**

- Existing initial sentence nodes are observed.
- A newly added sentence node is observed.
- A newly added subtree containing sentence nodes is observed.
- Previously observed nodes are not reprocessed by a full-container scan on every mutation.
- No renderer event bus or broad renderer lifecycle abstraction is introduced.

**Verification:**

- Run focused web tests for `ReaderView` or the collocation observer behavior.
- Run `pnpm --filter @lumoralingo/web test` or the closest existing web test command.

### Task 3: Podcast Continue Fallback Query

**Files:**

- Modify: `app/services/content/core/continue_items_service.py`
- Reference: `app/services/content/podcast/podcast_playback_state_service.py`
- Test: backend tests covering content continue or podcast resume behavior.

**Problem:** Podcast Continue fallback performs episode/feed/subscription lookups per candidate progress row, causing N+1 DB round trips on cold or invalidated continue surfaces.

**Implementation Direction:** Replace only the fallback candidate loop with one joined and bounded query over progress, episode, feed, and subscription. Do not fold the active-context fast path into this rewrite. Preserve continue item assembly and route construction.

**Acceptance Criteria:**

- Current-context fast path remains behaviorally unchanged.
- Fallback preserves candidate ordering.
- Unsubscribed feeds are filtered as today.
- `position > 1` and near-end skipping semantics remain unchanged.
- The fallback scans past invalid or near-complete candidates to find the next valid one.
- Duration fallback from episode duration remains unchanged.
- Single, playlist, and channel route construction remain unchanged.
- Completed replay sessions behave as today.

**Verification:**

- Run focused backend tests for continue items and podcast playback state.
- Run `uv run pytest tests --ignore=tests/e2e -m "not external and not manual"` if the focused tests pass.

### Task 4: Bounded Difficult Words Compatibility Wrapper

**Files:**

- Modify: `app/api/routers/learning/vocabulary.py`
- Reference: `app/services/learning/unfamiliar_items_service.py`
- Reference: `docs/playbooks/unified-unfamiliar-highlights.md`
- Check callers: `apps/web/src/api/client.ts`, `apps/mobile`, `packages/api`, and `/api/voice-practice/difficult-words`.

**Problem:** `/api/vocabulary/difficult-words` maintains an independent partly unbounded aggregation over historical review, proficiency, and mastered data. This duplicates the canonical unfamiliar-items source of truth.

**Implementation Direction:** Keep the existing endpoint and response shape first. Implement it as a thin bounded projection over `fetch_unfamiliar_items` semantics, for example mapping canonical unfamiliar items to `{ words: string[] }`. Do not remove the endpoint until active callers are verified. Separately decide whether the voice-practice difficult-words endpoint should migrate to the same source of truth.

**Acceptance Criteria:**

- Response shape remains compatible with generated clients.
- Mastered exclusion is inherited from canonical unfamiliar-items behavior.
- Result size is bounded.
- The old independent unbounded aggregation path is no longer used.
- Active web/mobile callers either continue to work or are migrated in the same change.

**Verification:**

- Add or update endpoint contract tests for `{ words: string[] }`.
- Run focused vocabulary/unfamiliar-items tests.
- Run `pnpm turbo gen:types` if backend schemas change.

### Task 5: TextContentRenderer Route Trace And Fallback Memoization

**Files:**

- Inspect: `apps/web/src/components/reading/ReaderView.tsx`
- Modify only if justified: `apps/web/src/components/content/renderers/TextContentRenderer.tsx`
- Reference: `apps/web/src/components/reading/ReadingVirtualizedRenderer.tsx`

**Problem:** `TextContentRenderer` progressively remaps visible text and can retain all revealed DOM. However, main large reading content may already route through `ReadingVirtualizedRenderer`.

**Implementation Direction:** First trace which large user-facing content routes actually use `TextContentRenderer` instead of the virtualized reader. If no hot path is confirmed, do not implement more than local memoization. If confirmed, memoize visible slice/render work and avoid unrelated rerender recomputation. Do not introduce new virtualization in this task.

**Acceptance Criteria:**

- Route tracing identifies whether large bundles bypass `ReadingVirtualizedRenderer`.
- If no hot route is found, record that and leave code unchanged.
- If a hot route is found, only local fallback memoization is added.
- No shared virtual text renderer is introduced.

**Verification:**

- Run focused web tests if code changes.
- Manually verify a representative long reading item still renders and scrolls correctly.

---

## P1: Localized Stability And Efficiency Fixes

### Task 6: Desktop IPC File And Directory Bounds

**Files:**

- Modify: `apps/desktop/src/main/fileSystemIpc.ts`
- Test: existing desktop IPC tests or smoke tests.

**Problem:** `pickFileFromDialog` synchronously reads and base64-encodes selected files without the same size guard used elsewhere. Directory listing fires unbounded `Promise.all(stat)` across every entry.

**Implementation Direction:** Reuse existing file-size guard patterns for selected files and prefer async reads. For directory listing, add bounded pagination or avoid unbounded `Promise.all(stat)` by using `readdir({ withFileTypes: true })` and only statting what is needed.

**Acceptance Criteria:**

- Oversized selected files fail safely instead of blocking the main process.
- Directory listing is bounded or paginated.
- Existing approved-root and origin/frame checks remain strict.
- IPC response contract remains compatible unless call sites are updated together.

**Verification:**

- Run `pnpm test:desktop:smoke`.
- Run `pnpm test:desktop:e2e` if IPC behavior has broad call-site impact.

### Task 7: Mobile NativeSentence Lookup Marker Profiling

**Files:**

- Inspect/possibly modify: `apps/mobile/src/features/reading/native/NativeSentence.tsx`
- Reference: `docs/playbooks/mobile-architecture.md`

**Problem:** Lookup marker broadcasts can cause each mounted sentence to tokenize/check marker presence. The mounted window is bounded, so this should be measured before optimization.

**Implementation Direction:** Profile marker tap/scroll responsiveness on representative content. If visible jank is attributable to marker matching, memoize normalized sentence tokens or marker checks inside the mounted window.

**Acceptance Criteria:**

- Measurement or reproduction justifies the change.
- Memoization does not break lookup clickability or decoration timing.

**Verification:**

- Run relevant mobile tests.
- Smoke test native reading marker lookup on device/emulator if code changes.

### Task 8: Podcast File Store Event-Loop Safety

**Files:**

- Modify only if justified: `app/services/content/podcast/podcast_file_store.py`

**Problem:** Download startup eviction scans cache files, and download writes/flushes happen synchronously inside an async stream loop.

**Implementation Direction:** First verify realistic impact and durability expectations. Then remove per-chunk `flush()` or move stat-heavy eviction/file writes to `asyncio.to_thread` as a local change.

**Acceptance Criteria:**

- No event-loop blocking on large downloads beyond existing unavoidable network IO.
- Crash/corruption behavior is understood and not worsened.
- Cache eviction semantics remain unchanged.

**Verification:**

- Run focused podcast download/cache tests if present.
- Run backend fast gate if production code changes.

### Task 9: Backend Batch Query Fixes

**Files:**

- Modify: `app/services/ai_tools/context_service.py`
- Modify: `app/services/learning/sentence_study_diagnosis.py`

**Problem:** Context saving performs duplicate checks and flushes per item. Sentence Study diagnosis queries `WordProficiency` per clicked word.

**Implementation Direction:** Prefetch existing context keys for the batch and flush once. Bulk-fetch word proficiencies with `word.in_(...)`, update via a map, and add missing rows.

**Acceptance Criteria:**

- Duplicate prevention behavior remains unchanged.
- One batch does not share an `AsyncSession` across concurrent tasks.
- Sentence Study proficiency updates produce the same persisted result.

**Verification:**

- Run focused tests for context extraction and sentence-study diagnosis.
- Run backend fast gate if production code changes.

---

## P2: Offline And Tooling Improvements

Implement these only with a concrete repro, profiling data, or when working directly on the related tooling.

### Task 10: Stream MDX Conversion Writes

**Files:**

- Modify: `scripts/convert_mdx_to_sqlite.py`

**Direction:** Stream `INSERT OR REPLACE` in fixed-size batches directly from MDX iteration where possible. If exact last-wins dedupe is required, use SQLite rather than an all-entry Python dict plus copied batch list.

### Task 11: Cache Comic Book IDs For Unchanged Files

**Files:**

- Modify cautiously: `app/services/content_providers/comic/library_repository.py`
- Reference: `app/services/content_providers/comic/manifest.py`

**Direction:** Cache book IDs by `(resolved_path, size, mtime_ns)` and avoid full archive SHA1 for unchanged files. Do not add a generic cache layer.

### Task 12: Reduce Content Index Per-Unit DB Work

**Files:**

- Modify cautiously: `app/services/content/index/content_index_repository.py`
- Reference: `app/services/content/reading/reading_content_indexer.py`
- Reference: `app/services/content/audiobook/audiobook_content_indexer.py`

**Direction:** Prefetch existing units inside repository boundaries and reduce flush frequency. Do not rewrite the coordinator or provider boundaries.

### Task 13: Stream Source JSON EPUB Downloads And Resize Covers

**Files:**

- Modify: `scripts/generate_source_json.py`

**Direction:** Stream EPUB downloads to disk or bounded buffers. Resize PNG/GIF/WEBP covers consistently before base64 embedding, matching the JPEG fallback intent.

---

## Suggested Execution Order

1. Task 1: audio selector tests and guarded fast path.
2. Task 2: ReaderView collocation fallback observer.
3. Task 3: Podcast Continue fallback joined query.
4. Task 4: difficult-words compatibility wrapper.
5. Task 6: desktop IPC bounds.
6. Task 5 and P1/P2 measurement-gated items as evidence warrants.

This order prioritizes active-session user impact while keeping each patch reviewable.

## Global Verification Gates

Use focused tests first. For broader confidence, use the repository gates from `AGENTS.md`:

```powershell

Run only the gates relevant to the files changed, then record any skipped gate with the reason.
