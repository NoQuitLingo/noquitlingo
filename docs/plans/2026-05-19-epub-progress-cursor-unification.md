# EPUB Progress Cursor Unification Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Make EPUB reading progress use one current-position cursor consistently across resume, Continue Learning, chapter status, and mobile scroll saving.

**Architecture:** `content_progress_cursors` becomes the practical source of truth for EPUB reading progress. `PUT /api/content/progress` remains the public client API, but the backend writes EPUB cursor data as canonical and mirrors to `content_progress` only as a temporary compatibility/write-audit record. Mobile renderers emit the user's current intended resume anchor through the existing tracker callbacks.

**Tech Stack:** FastAPI, SQLAlchemy async ORM, local normalization script, React Native/Expo, React, Vitest, pytest.

---

## Product Semantics

- If a user reads to 80%, scrolls back to 20%, exits, the next open resumes at 20%.
- Continue Learning shows the same current-position progress as resume, not the furthest point reached.
- `GET /api/content/progress`, bundle resume, Continue, and catalog/unit status all project the same EPUB cursor.
- If a user reaches the bottom and exits while still at the bottom, progress is 100% and the resume anchor is the final sentence/page.
- If a user reaches the bottom, then scrolls back up before exiting, the later upward anchor overwrites the bottom anchor.
- If a chapter fits in one screen with no scrollable range, the visible complete chapter can report the final sentence/page once layout is stable.
- Do not introduce `furthest_anchor`, `read_progress`, or any second progress semantic in this phase.
- Review enrollment may remain a historical “user reached the end” side effect for prose/sentence EPUB units only; it must not drive resume, Continue, catalog status, or cursor position.

## Current State

- Clients save progress through `PUT /api/content/progress` with `{ source_type, source_id, anchor }`.
- EPUB writes persist `content_progress` and mirror sentence anchors into `content_progress_cursors`.
- EPUB cursor sync currently uses `keep_max_position=True`, which preserves a furthest position and conflicts with current-position resume semantics.
- Continue Learning prefers `content_progress_cursors` but falls back to `content_progress`.
- Bundle resume and catalog/unit status still read `content_progress`.
- `GET /api/content/progress` still reads `content_progress`.
- Web/Mobile clients do not read cursor locator directly; they consume `metadata.resume_anchor` from `/api/content/bundle`.

## Non-Goals

- Do not add new database tables.
- Do not add a public cursor API for clients.
- Do not add Alembic schema/data migration ceremony for an unlaunched product.
- Do not preserve old hybrid EPUB behavior after local/dev normalization. Prefer a clean contract over permanent compatibility branches.
- Do not redesign catalog services beyond the minimum cursor projection needed to preserve existing response shapes.
- Do not change podcast, audiobook, or comic progress authority except where shared helpers need safe guards.

## Cutover Rules

- Change the write path before changing read paths.
- Normalize existing local/dev EPUB progress before relying on cursor-only read paths in an existing database.
- Remove EPUB `content_progress` read fallbacks after normalization. Keep mirror writes only if response compatibility needs them.
- If preservation is not needed in a dev database, use the normalization script's reset mode instead of adding fallback code.
- Cache must be bumped or cleared after normalization for affected users.

## Implementation Tasks

### Task 1: Lock Backend Semantics With Failing Tests

**Files:**
- Modify: `tests/test_content_progress_service_unit.py`
- Modify: `tests/test_content_continue_progress_unit.py`
- Modify: `tests/test_content_bundle_router_unit.py`
- Modify: `tests/test_content_catalog_router_unit.py`
- Add or modify: a focused router/service integration test if an existing file is suitable

**Step 1: Add current-position cursor tests**

Add or adjust tests proving EPUB cursor can move backward:

```python
async def test_epub_cursor_tracks_current_position_when_user_scrolls_back(...):
    await save_content_progress(..., anchor=ContentAnchor(kind="sentence", index=80))
    await save_content_progress(..., anchor=ContentAnchor(kind="sentence", index=20))

    cursor = await fetch_cursor(...)
    assert cursor.position_seconds == 21
    assert cursor.locator["sentence_index"] == 20
    assert cursor.is_finished is False
```

**Step 2: Add cross-surface acceptance test**

Add one test that writes 80, then 20, then verifies all EPUB read surfaces project 20/current-position:

- `GET /api/content/progress` returns `anchor.index == 20`.
- Bundle metadata returns `resume_anchor.index == 20`.
- Continue item progress is around 20%, not 80%.
- Catalog/unit `content_progress.current_index == 21` and status is `in_progress`.

**Step 3: Add page-anchor backend tests**

Add tests proving an EPUB page unit can save `{ kind: "page", index }` and project cursor locator/status from page indexes.

**Step 4: Run backend target tests and confirm failures**

Run:

```powershell
uv run pytest tests/test_content_progress_service_unit.py tests/test_content_continue_progress_unit.py tests/test_content_bundle_router_unit.py tests/test_content_catalog_router_unit.py -q
```

Expected: failures showing the current code still preserves max cursor or still reads `content_progress`.

### Task 2: Add Cursor Locator And Projection Helpers

**Files:**
- Modify: `app/services/learning/progress_cursor_service.py`
- Modify or create helper in `app/services/content/content_progress_service.py` or a small content progress utility module
- Modify: `tests/test_progress_cursor_service_unit.py`

**Step 1: Add locator tests**

Cover both shapes:

```python
assert build_sentence_progress_locator("epub:book:1", 4, 10) == {
    "kind": "sentence",
    "source_id": "epub:book:1",
    "sentence_index": 4,
    "total_sentences": 10,
}

assert build_page_progress_locator("epub:book:1", 2, 6) == {
    "kind": "page",
    "source_id": "epub:book:1",
    "page_index": 2,
    "total_pages": 6,
}
```

**Step 2: Implement page locator helper**

Add `build_page_progress_locator(source_id, page_index, total_pages=None)` beside `build_sentence_progress_locator`.

**Step 3: Add cursor-to-anchor projection helper**

Use valid Python, not JS optional chaining:

```python
def _non_negative_int(value: Any) -> int | None:
    try:
        index = int(value)
    except (TypeError, ValueError):
        return None
    return index if index >= 0 else None


def anchor_from_cursor_locator(locator: dict[str, Any] | None) -> ContentAnchor | None:
    if not isinstance(locator, dict):
        return None
    kind = locator.get("kind")
    if kind == "sentence":
        index = _non_negative_int(locator.get("sentence_index"))
        return ContentAnchor(kind="sentence", index=index) if index is not None else None
    if kind == "page":
        index = _non_negative_int(locator.get("page_index"))
        return ContentAnchor(kind="page", index=index) if index is not None else None
    return None
```

**Step 4: Add cursor-to-progress-payload helper**

Create a helper that returns the existing unit payload shape from a cursor:

```python
{
    "anchor": {"kind": "sentence", "index": 20},
    "current_index": 21,
    "total": 100,
    "updated_at": cursor.updated_at.isoformat(),
}
```

Validation rules:

- Missing or invalid locator means no progress.
- If locator `source_id` exists and does not match the unit source id, treat it as no progress.
- Clamp negative or out-of-range indexes to the valid range only after tests document the behavior.
- Do not fall back to `content_progress` inside this helper.

**Step 5: Run helper tests**

Run:

```powershell
uv run pytest tests/test_progress_cursor_service_unit.py -q
```

Expected: pass.

### Task 3: Make `PUT /api/content/progress` Cursor-Primary For EPUB

**Files:**
- Modify: `app/services/content/content_progress_service.py`
- Modify: `tests/test_content_progress_service_unit.py`

**Step 1: Change EPUB cursor sync**

Update `_sync_epub_progress_cursor` to:

- Accept enough metadata to know `progress_unit` and total.
- Support both `anchor_kind == "sentence"` and `anchor_kind == "page"`.
- Use current-position semantics by passing `keep_max_position=False`.
- Set `position_seconds = anchor_index + 1`.
- Set `duration_seconds = metadata.total`.
- Set `is_finished = anchor_index + 1 >= metadata.total`, and allow `is_finished` to become false after a later lower anchor.
- Build a sentence locator for sentence units and a page locator for page units.

**Step 2: Keep `content_progress` as a mirror**

Keep the existing `ContentProgress` upsert so current clients and response schemas still work. After later tasks, no EPUB read path should depend on this mirror.

**Step 3: Preserve review enrollment only where supported**

Keep the existing review enrollment trigger for final sentence/prose EPUB anchors. For page/fixed-layout/image-page EPUB units, skip enrollment unless tests prove `content_review_service.upsert_reading_chapter_item` supports page-count metadata correctly.

Add a test that scrolling back after final enrollment does not move cursor/Continue/catalog back to completed unless the latest anchor is still final.

**Step 4: Run service tests**

Run:

```powershell
uv run pytest tests/test_content_progress_service_unit.py tests/test_progress_cursor_service_unit.py -q
```

Expected: pass after updating tests that previously expected `keep_max_position=True` for EPUB.

### Task 4: Normalize Existing Local/Dev EPUB Progress Into Canonical Cursors

**Files:**
- Create: `scripts/normalize_epub_progress_cursors.py`
- Create or modify tests only if a lightweight script test harness already exists

**Step 1: Implement a small idempotent normalization script**

The script is not a production migration ceremony. It exists because local/dev DBs can already contain divergent `content_progress` and max-preserved `content_progress_cursors` rows.

The script should:

- Read EPUB `ContentProgress` rows.
- Resolve each row's canonical `SourceItemUnit.progress_total` and `progress_unit` from indexed units.
- Overwrite existing EPUB `ContentProgressCursor` rows from the `ContentProgress` anchor using current-position semantics.
- Build sentence or page locator based on `anchor_kind`.
- Set `position_seconds = anchor_index + 1`.
- Set `duration_seconds = progress_total`.
- Set `is_finished = position_seconds >= duration_seconds`.
- Not use `keep_max_position=True`.
- Bump `content` cache version for affected users, or clearly print that backend cache/restart is required if cache bumping is not available in the script context.

**Step 2: Add reset mode**

Support a reset option for dev databases where preserving old progress is not needed:

```powershell
uv run python scripts/normalize_epub_progress_cursors.py --reset --yes
```

Reset mode should remove EPUB progress from both `content_progress` and `content_progress_cursors`, scoped to EPUB only.

**Step 3: Add dry-run and apply modes**

Support:

```powershell
uv run python scripts/normalize_epub_progress_cursors.py --dry-run
uv run python scripts/normalize_epub_progress_cursors.py --yes
```

Dry-run output should include counts for rows scanned, cursors created/updated, invalid rows skipped, and users whose content cache would be bumped.

**Step 4: Document cutover requirement**

Add a script docstring explaining this must run before cursor-only EPUB read paths are relied on in an existing local/dev database. Do not add permanent `content_progress` fallback code for EPUB.

### Task 5: Project `GET /api/content/progress` From Cursor For EPUB

**Files:**
- Modify: `app/api/routers/content_interfaces/content_progress.py`
- Modify: `app/services/content/content_progress_service.py`
- Modify or add relevant router/service tests

**Step 1: Keep response schema unchanged**

`GET /api/content/progress` still returns `ContentProgressResponse`.

**Step 2: Project EPUB from cursor**

For `source_type == "epub"`, resolve canonical unit metadata, read `ContentProgressCursor` by `content_id == canonical_source_id`, project locator to `ContentAnchor`, and return it.

**Step 3: Keep comic unchanged**

Comic progress remains backed by `content_progress`.

**Step 4: Run tests**

Run:

```powershell
uv run pytest tests/test_content_progress_service_unit.py -q
```

Expected: pass.

### Task 6: Project Bundle Resume From Cursor

**Files:**
- Modify: `app/services/content/content_bundle_overlay_service.py`
- Modify: `app/api/routers/content_interfaces/content_bundle.py` only if route wiring needs naming cleanup
- Modify: `tests/test_content_bundle_router_unit.py`

**Step 1: Read `ContentProgressCursor` instead of `ContentProgress`**

Change `fetch_resume_overlay_metadata(...)` to query `ContentProgressCursor` for `source_type == "epub"` and `content_id == source_id`.

**Step 2: Preserve public bundle output**

The client contract stays:

```json
{
  "metadata": {
    "resume_anchor": { "kind": "sentence", "index": 20 },
    "resume_progress_current": 21,
    "resume_progress_total": 100
  }
}
```

**Step 3: Do not add EPUB fallback**

If cursor is missing or invalid, return no resume metadata. Existing local/dev progress must be normalized with Task 4.

**Step 4: Run bundle tests**

Run:

```powershell
uv run pytest tests/test_content_bundle_router_unit.py -q
```

Expected: pass.

### Task 7: Make EPUB Continue Learning Cursor-Only

**Files:**
- Modify: `app/services/content/continue_items_service.py`
- Modify: `tests/test_content_continue_progress_unit.py`
- Modify: `tests/test_continue_items_service_unit.py`

**Step 1: Remove EPUB `ContentProgress` fallback**

For `_build_epub_continue_items`, keep the cursor query as the only EPUB progress source.

**Step 2: Keep current-position semantics**

If a cursor moves from 80 to 20, Continue should show 20. If the current cursor is finished, Continue should omit the item.

**Step 3: Preserve path shape**

Continue items should still emit:

```python
"path": f"/reading?source_id={quote(source_id, safe='')}"
```

Mobile will continue to map this to `/reading/{sourceId}?resume=1&resume_nonce=...`.

**Step 4: Run continue tests**

Run:

```powershell
uv run pytest tests/test_content_continue_progress_unit.py tests/test_continue_items_service_unit.py -q
```

Expected: pass.

### Task 8: Make EPUB Catalog And Unit Status Cursor-Driven

**Files:**
- Modify: `app/services/content/content_catalog_service.py`
- Modify: `app/services/content/content_index_query_service.py`
- Modify: `tests/test_content_catalog_router_unit.py`

**Step 1: Use cursor payload helper**

Use the helper from Task 2 to preserve the existing `content_progress` response shape while sourcing from cursor.

**Step 2: Query `ContentProgressCursor` for EPUB units**

Replace EPUB status attachment queries that currently select `ContentProgress` rows with cursor rows keyed by `content_id/source_id`.

Cover both active surfaces:

- indexed unified units in `content_index_query_service.py`
- legacy/catalog code paths in `content_catalog_service.py` that still expose status data

**Step 3: Keep status inference unchanged**

Status remains current-position-based:

- `completed` if `current_index >= progress_total`
- `in_progress` if `current_index > 0`
- `not_started` otherwise

Under this product decision, a chapter can show completed while the current cursor is at bottom and later show in-progress if the user scrolls back and exits at 20%.

**Step 4: Run catalog tests**

Run:

```powershell
uv run pytest tests/test_content_catalog_router_unit.py -q
```

Expected: pass.

### Task 9: Fix Mobile Pinned Current Anchor Reporting

**Files:**
- Modify: `apps/mobile/src/features/reading/native/NativePinnedReadingRenderer.tsx`
- Add: `apps/mobile/src/features/reading/native/NativePinnedReadingRenderer.test.tsx` or extract/test a small pure helper in the same folder

**Step 1: Extract/test anchor selection logic**

Use one helper, but treat no-scroll as complete only when the final chunk is mounted:

```ts
function resolvePinnedCurrentSentenceAnchor(input: {
  range: { sentenceStartIndex: number | null; sentenceEndIndex: number | null };
  offsetY: number;
  viewportHeight: number;
  contentHeight: number;
  isFinalChunkMounted: boolean;
  epsilon: number;
}): { anchor: number | null; shouldAppendMore: boolean } {
  const isScrollable = input.contentHeight > input.viewportHeight + input.epsilon;
  const isAtTrueBottom =
    input.isFinalChunkMounted &&
    isScrollable &&
    input.offsetY + input.viewportHeight >= input.contentHeight - input.epsilon;
  const isCompleteNoScroll = input.isFinalChunkMounted && !isScrollable;

  if (!input.isFinalChunkMounted && !isScrollable) {
    return { anchor: input.range.sentenceStartIndex, shouldAppendMore: true };
  }

  if ((isAtTrueBottom || isCompleteNoScroll) && input.range.sentenceEndIndex !== null) {
    return { anchor: input.range.sentenceEndIndex, shouldAppendMore: false };
  }

  return { anchor: input.range.sentenceStartIndex, shouldAppendMore: false };
}
```

**Step 2: Add tests for must-have cases**

- Normal scroll range `10-14` reports `10`.
- Initial mounted chunks fit viewport but final chunk is not mounted: schedules append and does not report mounted chunk end.
- Final chunk mounted plus no-scroll range `0-4` reports `4`.
- Final chunk mounted plus true bottom range `96-100` reports `100`.
- Chunk boundary bottom with final chunk not mounted reports `96` or schedules append, but does not report `100`.
- Bottom report followed by upward scroll emits the upward start anchor later.

**Step 3: Wire helper into `reportVisibleRange`**

Use mounted chunk range to compute `isFinalChunkMounted`. If the helper requests append, call existing append logic and avoid saving a false end anchor.

**Step 4: Emit through the save callback**

The resolved save anchor must be emitted through `onVisibleSentenceChange`, because the save path is:

`onVisibleSentenceChange` -> `ReadingScreen.handleVisibleSentenceChange` -> `trackSentenceView` -> `useReadingTracker.onSentenceView` -> `PUT /api/content/progress`

`onViewableSentenceAnchorChange` can still receive the same anchor if needed for collocation/window state, but it is not the save path.

**Step 5: Run mobile tests**

Run:

```powershell
pnpm --filter @lumoralingo/mobile test -- NativePinnedReadingRenderer
```

Expected: pass.

### Task 10: Fix Mobile Page Reader No-Scroll/Bottom Reporting

**Files:**
- Modify: `apps/mobile/src/features/reading/native/NativePageReadingRenderer.tsx`
- Modify: `apps/mobile/src/features/reading/native/NativePageReadingRenderer.test.tsx`

**Step 1: Add layout/content-size state**

Do not rely only on viewability or scroll events. Track:

- `contentOffset.y` from `onScroll`
- viewport height from `onLayout` and/or `layoutMeasurement.height`
- content height from `onContentSizeChange` and/or `contentSize.height`

**Step 2: Publish section-aware page anchors**

Always publish through `onVisiblePageChange(page.sectionDenseIndex, page.sectionSourceId)`, not a global flattened index. The screen already saves via:

`onVisiblePageChange(pageIndex, sectionSourceId)` -> `setTrackerContentSource(sectionSourceId, "epub")` -> `trackPageView(pageIndex)`

**Step 3: Implement strict no-scroll/bottom behavior**

- One-page/no-scroll emits `(0, currentSectionSourceId)` after layout/content-size settles.
- At true bottom, publish the final rendered page's section-local index and `sectionSourceId`.
- If next-section continuation exists but next section pages are not rendered, bottom saves the current section's final page.
- If next section pages are actually rendered and visible at bottom, save the next section source/local page.
- Prefetch-only adjacent section data must not affect progress.

**Step 4: Add tests**

Cover:

- One-page/no-scroll emits `(0, "epub:current")` without requiring a viewability event.
- True bottom emits final rendered page's section-local index and `sectionSourceId`.
- Bottom with next-section continuation but no next section rendered saves current section's final page.
- If next section pages are actually rendered, bottom saves the next section source/local page.

**Step 5: Run page renderer tests**

Run:

```powershell
pnpm --filter @lumoralingo/mobile test -- NativePageReadingRenderer
```

Expected: pass.

### Task 11: Fix Standard Mobile Prose No-Scroll Reporting If Needed

**Files:**
- Modify if needed: `apps/mobile/src/features/reading/native/NativeReadingRenderer.tsx`
- Modify: `apps/mobile/src/features/reading/native/NativeReadingRenderer.test.tsx`

**Step 1: Add no-scroll test**

Add a test where `contentSize.height <= layoutMeasurement.height` and several sentences are visible. Expected anchor is the final visible/measured sentence, not a midpoint sentence.

**Step 2: Implement runtime branch if test fails**

Current bottom-special behavior only applies when content is scrollable. If the test fails, update `reportActiveSentence` so non-scroll content reports the last visible/measured sentence.

**Step 3: Keep existing bottom behavior**

Do not regress the existing test that reports the last visible sentence when scrolled to bottom.

**Step 4: Run tests**

Run:

```powershell
pnpm --filter @lumoralingo/mobile test -- NativeReadingRenderer
```

Expected: pass.

### Task 12: Web Verification Only

**Files:**
- Modify only if tests expose a gap: `apps/web/src/components/reading/ReadingVirtualizedRenderer.tsx`
- Modify only if tests expose a gap: `apps/web/src/components/reading/PageReadingRenderer.tsx`
- Modify existing web reading tests as needed

**Step 1: Validate existing web bottom/no-scroll behavior**

`getTopSentenceIndexFromContainer` already has bottom handling. Confirm tests cover:

- normal top-visible anchor
- true bottom returns last visible sentence
- non-scrollable content returns final visible sentence if full content fits

**Step 2: Add missing tests only**

Avoid web runtime changes unless a test proves mismatch with current-position semantics.

**Step 3: Run web reading tests**

Run:

```powershell
pnpm --filter @lumoralingo/web test -- ReadingVirtualizedRenderer
```

Expected: pass.

### Task 13: End-To-End Verification Gate

**Files:**
- No code changes unless failures identify issues

**Step 1: Run focused backend tests**

Run:

```powershell
uv run pytest tests/test_content_progress_service_unit.py tests/test_progress_cursor_service_unit.py tests/test_content_continue_progress_unit.py tests/test_content_bundle_router_unit.py tests/test_content_catalog_router_unit.py -q
```

Expected: pass.

**Step 2: Run focused mobile tests**

Run:

```powershell
pnpm --filter @lumoralingo/mobile test -- NativeReadingRenderer NativePinnedReadingRenderer NativePageReadingRenderer useReadingTracker
```

Expected: pass.

**Step 3: Run focused web tests**

Run:

```powershell
pnpm --filter @lumoralingo/web test -- ReadingVirtualizedRenderer
```

Expected: pass.

**Step 4: Run fast gates if focused tests pass**

Run:

```powershell
pnpm test:ci
uv run pytest tests --ignore=tests/e2e -m "not external and not manual"
```

Expected: pass. If runtime is too long, record exact command and failure/timeout output.

## Manual QA Checklist

- Mobile prose EPUB: open a chapter, scroll to around 80%, exit, reopen. Expected: resumes around 80%; Continue shows around 80%.
- Mobile prose EPUB: scroll back to around 20%, exit, reopen. Expected: resumes around 20%; Continue shows around 20%.
- Mobile Continue card: open via Continue, scroll to bottom, exit while still at bottom. Expected: Continue omits the item because current cursor is finished.
- Mobile Continue card: open via Continue, scroll to bottom, scroll back to 20%, exit, reopen. Expected: resumes around 20%; Continue shows around 20%.
- Mobile short one-screen prose EPUB: after layout settles, progress becomes 100%.
- Mobile image/page EPUB: page progress resumes the current page, and one-page material saves page 1/1.
- Web prose EPUB: read to around 80%, scroll back to around 20%, reopen from normal route and Continue. Expected: both restore around 20% and Continue shows around 20%.

## Git And Safety Notes

- Do not commit during implementation unless the user explicitly asks for commits.
- Do not revert unrelated worktree changes.
- Keep changes small and test-driven; each task should be independently reviewable.
