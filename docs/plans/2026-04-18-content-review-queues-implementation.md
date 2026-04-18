# Content Review Queues Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Build extensible content-level review queues for Reading chapters and Podcast intensive episodes while keeping the existing sentence-level review queue unchanged.

**Architecture:** Add a shared `content_review` backend substrate with generic review items, generic difficulty signals, explicit review sessions, and type-dispatched scheduling rules. Expose Reading and Podcast through a segmented `/review` landing page while keeping sentence SM-2 as its own dedicated review-session route. Reading review mode should reuse the existing Reading experience with token-level review signals, while Podcast review should use a dedicated sequential difficult-sentence flow.

**Tech Stack:** FastAPI, SQLAlchemy async ORM, Alembic, pytest, React, Vite, Vitest, OpenAPI type generation.

---

### Task 1: Shared backend content-review substrate

**Files:**
- Create: `app/models/learning/content_review_orm.py`
- Create: `app/models/learning/content_review_schemas.py`
- Create: `app/services/learning/content_review_service.py`
- Modify: `app/models/orm/__init__.py`
- Create: `alembic/versions/<new_revision>_add_content_review_tables.py`
- Test: `tests/test_content_review_service_unit.py`

**Step 1: Write the failing test**

Add pure-service tests for stage transitions before writing ORM-backed code.

```python
from app.services.learning.content_review_service import compute_next_stage


def test_compute_next_stage_for_reading():
    assert compute_next_stage("reading_chapter", current_stage=0, outcome="completed", signal_count=0) == 1
    assert compute_next_stage("reading_chapter", current_stage=2, outcome="completed", signal_count=1) == 2
    assert compute_next_stage("reading_chapter", current_stage=2, outcome="completed", signal_count=3) == 1


def test_compute_next_stage_for_interrupted_session():
    assert compute_next_stage("reading_chapter", current_stage=4, outcome="interrupted", signal_count=0) == 4


def test_compute_next_stage_for_abandoned_session():
    assert compute_next_stage("reading_chapter", current_stage=4, outcome="abandoned", signal_count=0) == 0


def test_compute_next_stage_for_podcast():
    assert compute_next_stage("podcast_episode", current_stage=1, outcome="completed", signal_count=0) == 2
    assert compute_next_stage("podcast_episode", current_stage=1, outcome="completed", signal_count=2) == 1
    assert compute_next_stage("podcast_episode", current_stage=1, outcome="completed", signal_count=4) == 0
```

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_content_review_service_unit.py -v`

Expected: FAIL because `content_review_service.py` and `compute_next_stage` do not exist yet.

**Step 3: Write minimal implementation**

Implement:

- `ContentReviewItem` ORM in `app/models/learning/content_review_orm.py`
- `ContentReviewSignal` ORM in `app/models/learning/content_review_orm.py`
- `ContentReviewSession` ORM in `app/models/learning/content_review_orm.py`
- Pydantic request and response models in `app/models/learning/content_review_schemas.py`
- `compute_next_stage`, `stage_to_interval_days`, `upsert_content_review_item`, `upsert_content_review_signal`, and review-session helpers in `app/services/learning/content_review_service.py`
- generic signal fields that support both Reading token-level signals (`signal_text` plus sentence context) and Podcast sentence-level signals
- a session model that stores per-attempt status and the final result so repeated `complete` or `abandon` calls for the same `review_session_id` can return the stored answer without double-applying scheduling
- ORM exports in `app/models/orm/__init__.py`
- Alembic migration for all content-review tables, the unique constraint on `user_id + review_type + content_scope_id`, and an `at most one active session per item per user` constraint

Minimal stage helpers should look like:

```python
STAGE_INTERVAL_DAYS = [1, 3, 7, 14, 30]


def compute_next_stage(review_type: str, *, current_stage: int, outcome: str, signal_count: int) -> int:
    stage = max(0, min(current_stage, len(STAGE_INTERVAL_DAYS) - 1))
    if outcome == "interrupted":
        return stage
    if outcome == "abandoned":
        return 0
    if signal_count == 0:
        return min(stage + 1, len(STAGE_INTERVAL_DAYS) - 1)
    if signal_count <= 2:
        return stage
    return max(stage - 1, 0)
```

**Step 4: Run test to verify it passes**

Run: `uv run pytest tests/test_content_review_service_unit.py -v`

Expected: PASS

**Step 5: Commit**

Only if the user explicitly asks for commits:

```bash
git add app/models/learning/content_review_orm.py app/models/learning/content_review_schemas.py app/services/learning/content_review_service.py app/models/orm/__init__.py alembic/versions/<new_revision>_add_content_review_tables.py tests/test_content_review_service_unit.py
git commit -m "feat: add content review scheduling substrate"
```

### Task 2: Content-review API router and queue endpoints

**Files:**
- Create: `app/api/routers/learning/content_review.py`
- Modify: `app/api/routers/learning/__init__.py`
- Modify: `app/services/learning/content_review_service.py`
- Test: `tests/test_content_review_router_unit.py`

**Step 1: Write the failing test**

Cover queue listing, queue summary counts, and session-launch endpoints first.

```python
import pytest
from types import SimpleNamespace

from app.api.routers.learning import content_review as router


@pytest.mark.asyncio
async def test_get_reading_queue_returns_due_items(monkeypatch):
    async def fake_get_queue(*, user_id, review_type, limit, db):
        assert user_id == "u1"
        assert review_type == "reading_chapter"
        return [SimpleNamespace(id=1, review_type="reading_chapter", title="Chapter 1")], 1, 4

    monkeypatch.setattr(router.content_review_service, "get_due_queue", fake_get_queue)
    payload = await router.get_reading_content_review_queue(user_id="u1", limit=20, db=object())
    assert payload.due_count == 1
    assert payload.total_count == 4
    assert payload.items[0].title == "Chapter 1"
```

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_content_review_router_unit.py -v`

Expected: FAIL because the router file and endpoints do not exist yet.

**Step 3: Write minimal implementation**

Add router endpoints for:

- `GET /api/content-review/reading/queue`
- `GET /api/content-review/podcast/queue`
- `POST /api/content-review/items/{item_id}/sessions`
- `GET /api/content-review/items/{item_id}`
- `GET /api/content-review/items/{item_id}/signals`
- `POST /api/content-review/items/{item_id}/complete`
- `POST /api/content-review/items/{item_id}/abandon`

Keep the router thin. Push queue lookup, item lookup, signal lookup, session launch, completion updates, and abandon writes into `content_review_service.py`.
Make the queue responses rich enough for the segmented `/review` landing page summary strip, including both `due_count` and `total_count` plus enough metadata to derive empty states and next actions without extra ad-hoc calls.

**Step 4: Run test to verify it passes**

Run: `uv run pytest tests/test_content_review_router_unit.py -v`

Expected: PASS

**Step 5: Commit**

Only if the user explicitly asks for commits:

```bash
git add app/api/routers/learning/content_review.py app/api/routers/learning/__init__.py app/services/learning/content_review_service.py tests/test_content_review_router_unit.py
git commit -m "feat: add content review queue endpoints"
```

### Task 3: Reading first-complete auto-enqueue

**Files:**
- Modify: `app/api/routers/content_interfaces/reading.py`
- Modify: `app/services/learning/content_review_service.py`
- Test: `tests/test_reading_router_unit.py`

**Step 1: Write the failing test**

Extend `tests/test_reading_router_unit.py` with a first-complete enqueue assertion.

```python
@pytest.mark.asyncio
async def test_api_end_reading_enqueues_content_review_on_first_finish(monkeypatch):
    captured = []

    async def fake_enqueue(*, db, user_id, source_id, title, total_sentences):
        captured.append({
            "user_id": user_id,
            "source_id": source_id,
            "title": title,
            "total_sentences": total_sentences,
        })

    monkeypatch.setattr(router.content_review_service, "upsert_reading_chapter_item", fake_enqueue)
    # keep the rest of the existing `_end` and cursor stubs from this test file
    ...
    assert captured[-1]["source_id"] == "epub:book:0"
```

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_reading_router_unit.py -v`

Expected: FAIL because `reading.py` does not call the content-review service yet.

**Step 3: Write minimal implementation**

In both `api_heartbeat` and `api_end_reading`:

- detect when the effective reading cursor has reached chapter completion
- call `content_review_service.upsert_reading_chapter_item(...)`
- rely on the unique constraint and upsert logic so later ordinary rereads do not create duplicates or reschedule

Do not change ordinary reading progress semantics.

**Step 4: Run test to verify it passes**

Run: `uv run pytest tests/test_reading_router_unit.py -v`

Expected: PASS

**Step 5: Commit**

Only if the user explicitly asks for commits:

```bash
git add app/api/routers/content_interfaces/reading.py app/services/learning/content_review_service.py tests/test_reading_router_unit.py
git commit -m "feat: enqueue finished reading chapters for content review"
```

### Task 4: Podcast manual enqueue and signal seeding

**Files:**
- Modify: `app/api/routers/learning/content_review.py`
- Modify: `app/services/learning/content_review_service.py`
- Test: `tests/test_content_review_router_unit.py`
- Test: `tests/test_content_review_service_unit.py`

**Step 1: Write the failing test**

Add coverage for manual episode enqueue from stored unclear marks and make sure re-enqueue preserves review history on existing signals.

```python
@pytest.mark.asyncio
async def test_enqueue_podcast_item_seeds_signals_from_unclear_marks(monkeypatch):
    unclear_marks = [
        {"sentence": "A", "sentence_index": 2, "source_id": "podcast:9:2", "start_time": 10.0, "end_time": 12.0, "mark_count": 2},
        {"sentence": "A", "sentence_index": 2, "source_id": "podcast:9:2", "start_time": 10.0, "end_time": 12.0, "mark_count": 1},
    ]
    seeded = build_podcast_signal_seed(unclear_marks)
    assert seeded[0]["sentence_index"] == 2
    assert seeded[0]["mark_count"] == 3
```

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_content_review_service_unit.py tests/test_content_review_router_unit.py -v`

Expected: FAIL because Podcast seed helpers and enqueue route behavior are incomplete.

**Step 3: Write minimal implementation**

Implement in `content_review_service.py`:

- `build_podcast_signal_seed(unclear_marks)` to dedupe by sentence index and merge `mark_count`
- `enqueue_podcast_episode_item(...)` to upsert the item and merge in only new signals from unclear marks while preserving existing `review_fail_count` and related review-history fields on matching signals

Expose a router endpoint:

- `POST /api/content-review/podcast/{episode_id}/enqueue`

Return a stable response containing the item id and whether the item was newly created.

**Step 4: Run test to verify it passes**

Run: `uv run pytest tests/test_content_review_service_unit.py tests/test_content_review_router_unit.py -v`

Expected: PASS

**Step 5: Commit**

Only if the user explicitly asks for commits:

```bash
git add app/api/routers/learning/content_review.py app/services/learning/content_review_service.py tests/test_content_review_service_unit.py tests/test_content_review_router_unit.py
git commit -m "feat: add podcast content review enrollment"
```

### Task 5: Segmented `/review` landing page and Reading review mode

**Files:**
- Create: `apps/web/src/views/ReviewHub.tsx`
- Create: `apps/web/src/views/ReviewHub.test.tsx`
- Modify: `apps/web/src/components/reading/bootstrap.ts`
- Modify: `apps/web/src/components/reading/bootstrap.test.ts`
- Modify: `apps/web/src/App.tsx`
- Modify: `apps/web/src/components/layout/appTopNavConfig.ts`
- Modify: `apps/web/src/views/ReviewQueue.tsx`
- Modify: `apps/web/src/components/reading/ReadingMode.tsx`

**Step 1: Write the failing test**

Start with the two smallest seams:

```ts
import { describe, expect, it } from "vitest";
import { resolveReadingBootstrapTarget } from "./bootstrap";

describe("resolveReadingBootstrapTarget", () => {
  it("recognizes queue-launched reading review mode", () => {
    expect(
      resolveReadingBootstrapTarget(
        "?source_id=epub%3Abook%3A0&review_item_id=12&review_mode=content_review",
      ),
    ).toMatchObject({ sourceId: "epub:book:0", reviewMode: "content_review", reviewItemId: 12 });
  });
});
```

For the segmented landing page, verify that `/review` renders `Sentence`, `Reading`, and `Podcast` tabs and that a Reading due row links into `/reading?...review_mode=content_review`.

**Step 2: Run test to verify it fails**

Run: `pnpm --filter @lumoralingo/web test -- src/components/reading/bootstrap.test.ts src/views/ReviewHub.test.tsx`

Expected: FAIL because the helper and review landing page do not exist yet.

**Step 3: Write minimal implementation**

Implement:

- `ReviewHub.tsx` at route `/review` with a summary strip and tabs for `Sentence`, `Reading`, and `Podcast`
- top-nav update in `appTopNavConfig.ts` so `Review` points to `/review`
- `ReviewQueue.tsx` route move or alias so the existing sentence reviewer becomes a dedicated session route such as `/review/sentences`
- extend `bootstrap.ts` so Reading bootstrap can parse `review_mode` and `review_item_id` without introducing a second query-string parser
- `ReadingMode.tsx` review-mode branch that:
  - launches `POST /api/content-review/items/{id}/sessions` on queue entry and keeps the returned `review_session_id`
  - starts from the top of the chapter
  - preserves the existing `WordInspector` lookup behavior
  - records token-level or collocation-level review signals when the user clicks words or collocations
  - dedupes repeated clicks on the same word or collocation in the same sentence within one review session
  - submits `POST /api/content-review/items/{id}/complete` with `review_session_id` when the user explicitly completes the chapter review
  - offers an explicit abandon action that calls `POST /api/content-review/items/{id}/abandon`

Keep ordinary Reading behavior unchanged when `review_mode` is absent.

**Step 4: Run test to verify it passes**

Run: `pnpm --filter @lumoralingo/web test -- src/components/reading/bootstrap.test.ts src/views/ReviewHub.test.tsx`

Expected: PASS

**Step 5: Commit**

Only if the user explicitly asks for commits:

```bash
  git add apps/web/src/views/ReviewHub.tsx apps/web/src/views/ReviewHub.test.tsx apps/web/src/components/reading/bootstrap.ts apps/web/src/components/reading/bootstrap.test.ts apps/web/src/App.tsx apps/web/src/components/layout/appTopNavConfig.ts apps/web/src/views/ReviewQueue.tsx apps/web/src/components/reading/ReadingMode.tsx
  git commit -m "feat: add review hub and reading content review mode"
```

### Task 6: Podcast queue section, manual enqueue button, and sequential difficult-sentence review page

**Files:**
- Create: `apps/web/src/views/podcast/PodcastEpisodeReviewView.tsx`
- Create: `apps/web/src/views/podcast/PodcastEpisodeReviewView.test.tsx`
- Modify: `apps/web/src/views/ReviewHub.tsx`
- Modify: `apps/web/src/App.tsx`
- Modify: `apps/web/src/views/player/UnifiedPlayerView.tsx`
- Modify: `apps/web/src/views/player/PlayerPanels.tsx`
- Modify: `apps/web/src/views/player/PlayerPanels.test.tsx`
- Modify: `apps/web/src/views/player/useStudyBasket.ts`

**Step 1: Write the failing test**

Cover the two smallest seams first:

- the enqueue action becomes available when there are unclear marks
- the episode review page renders sequential progress and the current difficult sentence

```ts
import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import PodcastEpisodeReviewView from "./PodcastEpisodeReviewView";

describe("PodcastEpisodeReviewView", () => {
  it("renders current progress and the active difficult sentence", () => {
    const html = renderToString(
      <PodcastEpisodeReviewView
        item={{ id: 1, title: "Episode" }}
        signals={[{ id: 1, sentence_text: "Hard line", sentence_index: 2, review_fail_count: 0 }]}
        currentIndex={0}
      />,
    );
    expect(html).toContain("1 / 1");
    expect(html).toContain("Hard line");
  });
});
```

**Step 2: Run test to verify it fails**

Run: `pnpm --filter @lumoralingo/web test -- src/views/ReviewHub.test.tsx src/views/podcast/PodcastEpisodeReviewView.test.tsx`

Expected: FAIL because the new review page behavior and podcast queue section do not exist yet.

**Step 3: Write minimal implementation**

Implement:

- enqueue button in `UnifiedPlayerView.tsx` completion UI that calls `POST /api/content-review/podcast/{episode_id}/enqueue`
- remove the old Podcast sentence-level `Add All to Review` flow from `useStudyBasket.ts`, `PlayerPanels.tsx`, and related intensive-player surfaces so Podcast review has one enrollment path
- Podcast queue rows inside the `Podcast` tab of `ReviewHub.tsx`
- episode review page at a dedicated route such as `/review/podcast/:itemId`
- sequential one-by-one sentence flow with:
  - progress display like `4 / 12`
  - `Got it, next`, replay, slower replay, and `Still unclear` actions
  - transcript hidden by default and revealed as current sentence plus previous and next sentence when the user chooses `Still unclear`
  - automatic replay once after `Still unclear`
  - cue + automatic advance + automatic next-sentence replay after `Got it, next`
- launch `POST /api/content-review/items/{id}/sessions` on review entry and keep the returned `review_session_id`
- explicit completion action that submits `review_session_id`, `high_difficulty_count`, and per-signal updates to `POST /api/content-review/items/{id}/complete`
- explicit abandon action that calls `POST /api/content-review/items/{id}/abandon`
- a simple completion state that summarizes the session before returning to `/review?tab=podcast`

Do not rewrite the existing podcast player route; layer the review page on top of the current episode and unclear-mark data contracts.

**Step 4: Run test to verify it passes**

Run: `pnpm --filter @lumoralingo/web test -- src/views/ReviewHub.test.tsx src/views/podcast/PodcastEpisodeReviewView.test.tsx`

Expected: PASS

**Step 5: Commit**

Only if the user explicitly asks for commits:

```bash
  git add apps/web/src/views/podcast/PodcastEpisodeReviewView.tsx apps/web/src/views/podcast/PodcastEpisodeReviewView.test.tsx apps/web/src/views/ReviewHub.tsx apps/web/src/App.tsx apps/web/src/views/player/UnifiedPlayerView.tsx apps/web/src/views/player/PlayerPanels.tsx apps/web/src/views/player/PlayerPanels.test.tsx apps/web/src/views/player/useStudyBasket.ts
  git commit -m "feat: add podcast content review flow"
```

### Task 7: Types, regression verification, and memory updates

**Files:**
- Modify: `apps/web/src/types/schema.d.ts`
- Modify: `AGENTS.md`
- Verify: `docs/plans/2026-04-18-content-review-queues-design.md`

**Step 1: Generate fresh API types**

Run: `pnpm turbo gen:types`

Expected: `apps/web/src/types/schema.d.ts` updates with the new content-review routes and schemas.

**Step 2: Run focused backend tests**

Run: `uv run pytest tests/test_content_review_service_unit.py tests/test_content_review_router_unit.py tests/test_reading_router_unit.py -v`

Expected: PASS

**Step 3: Run focused web tests and typecheck**

Run: `pnpm --filter @lumoralingo/web test -- src/components/reading/bootstrap.test.ts src/views/ReviewHub.test.tsx src/views/podcast/PodcastEpisodeReviewView.test.tsx src/views/player/PlayerPanels.test.tsx`

Run: `pnpm --filter @lumoralingo/web typecheck`

Expected: PASS

**Step 4: Update repo memory**

Add the stable contract to `AGENTS.md`:

- content-level review queues are separate from sentence SM-2
- `content_review_items`, `content_review_signals`, and `content_review_sessions` are the extensible substrate
- Reading auto-enrolls once on first chapter completion
- Reading review-mode difficulty signals are token-level or collocation-level while preserving sentence context
- Podcast enrolls manually from intensive completion
- content-review completion and abandon writes are keyed by `review_session_id` and must be idempotent
- interrupted review sessions do not change schedule; only explicit abandon resets stage 0
- the old Podcast sentence-level `Add All to Review` path is removed in favor of content-review enrollment
- `/review` is the segmented review landing page, while sentence SM-2 remains a dedicated session route

**Step 5: Commit**

Only if the user explicitly asks for commits:

```bash
git add apps/web/src/types/schema.d.ts AGENTS.md docs/plans/2026-04-18-content-review-queues-design.md
git commit -m "docs: record content review queue contracts"
```
