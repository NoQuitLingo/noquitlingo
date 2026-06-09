# Visual Reading OCR Jobs Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add persistent whole-comic OCR jobs that can be started from Visual Reading cover-card actions and displayed as real-time cover progress.

**Architecture:** Add a dedicated OCR job table, service, schemas, and API endpoints under the existing content OCR boundary. Reuse existing single-page OCR scan logic inside a sequential background worker, then expose job status through Visual Reading card action slots and polling.

**Tech Stack:** FastAPI, SQLAlchemy async ORM, Alembic, Pydantic, React, Vite, Vitest/Testing Library, existing `apiGet`/`apiPost` auth helpers.

---

## Constraints

- Do not use git worktrees in this repo unless the user explicitly asks.
- Do not commit unless the user explicitly asks.
- Do not use subagents to implement code unless the user explicitly asks.
- Keep OCR result persistence out of scope. Jobs are persistent; page OCR results continue to use the existing OCR cache store.

## Task 1: Add OCR Job Schemas

**Files:**

- Modify: `app/models/content/content_schemas.py`
- Test: `tests/test_content_ocr_jobs.py`

**Step 1: Write the failing schema test**

Create `tests/test_content_ocr_jobs.py` if it does not exist. Add tests for the public response/request shape:

```python
from app.models.content.content_schemas import (
    ContentOcrJobCreateRequest,
    ContentOcrJobResponse,
)


def test_content_ocr_job_create_request_accepts_item_batch():
    request = ContentOcrJobCreateRequest(
        source_id="comic:book-one:0",
        scope="item",
        trigger="manual_item_batch",
    )
    assert request.source_id == "comic:book-one:0"
    assert request.scope == "item"
    assert request.trigger == "manual_item_batch"


def test_content_ocr_job_response_reports_progress_percent():
    response = ContentOcrJobResponse(
        job_id=7,
        source_id="comic:book-one:0",
        source_type="comic",
        scope="item",
        trigger="manual_item_batch",
        status="processing",
        total_targets=10,
        processed_targets=4,
        ready_targets=3,
        no_text_targets=1,
        failed_targets=0,
    )
    assert response.progress_percent == 40.0
```

**Step 2: Run the failing test**

Run: `uv run pytest tests/test_content_ocr_jobs.py -v`

Expected: FAIL because `ContentOcrJobCreateRequest` and `ContentOcrJobResponse` do not exist.

**Step 3: Add minimal schemas**

In `content_schemas.py`, add:

```python
class ContentOcrJobCreateRequest(BaseModel):
    source_id: str
    scope: Literal["item"] = "item"
    trigger: Literal["manual_item_batch"] = "manual_item_batch"


class ContentOcrJobResponse(BaseModel):
    schema_version: str = "1.0"
    job_id: int
    source_id: str
    source_type: Literal["comic"] = "comic"
    scope: Literal["item"] = "item"
    trigger: Literal["manual_item_batch"] = "manual_item_batch"
    status: Literal["queued", "processing", "completed", "failed", "cancelled"]
    total_targets: int = Field(default=0, ge=0)
    processed_targets: int = Field(default=0, ge=0)
    ready_targets: int = Field(default=0, ge=0)
    no_text_targets: int = Field(default=0, ge=0)
    failed_targets: int = Field(default=0, ge=0)
    progress_percent: float = 0.0
    last_error: Optional[str] = None
    started_at: Optional[datetime] = None
    completed_at: Optional[datetime] = None
    created_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None

    @model_validator(mode="after")
    def _derive_progress_percent(self) -> "ContentOcrJobResponse":
        if self.total_targets > 0:
            percent = (self.processed_targets / self.total_targets) * 100
            self.progress_percent = max(0.0, min(100.0, round(percent, 1)))
        return self


class ContentOcrJobStatusResponse(BaseModel):
    schema_version: str = "1.0"
    job: Optional[ContentOcrJobResponse] = None
```

**Step 4: Run the schema test**

Run: `uv run pytest tests/test_content_ocr_jobs.py -v`

Expected: PASS.

## Task 2: Add ORM Model And Migration

**Files:**

- Modify: `app/models/content/content_orm.py`
- Modify: `app/models/orm/__init__.py`
- Create: `alembic/versions/<revision>_add_content_ocr_jobs.py`
- Test: `tests/test_content_ocr_jobs.py`

**Step 1: Add a failing ORM test**

Extend `tests/test_content_ocr_jobs.py` with a SQLite-backed model smoke test if existing fixtures support async DB. If not, keep this as a migration/import test:

```python
from app.models.orm import ContentOcrJob


def test_content_ocr_job_model_table_name():
    assert ContentOcrJob.__tablename__ == "content_ocr_jobs"
```

**Step 2: Run the test**

Run: `uv run pytest tests/test_content_ocr_jobs.py -v`

Expected: FAIL because `ContentOcrJob` does not exist.

**Step 3: Add the ORM model**

In `content_orm.py`, add `ContentOcrJob` near `ContentIndexState`/content operational records:

```python
class ContentOcrJob(Base):
    __tablename__ = "content_ocr_jobs"
    __table_args__ = (
        Index("idx_content_ocr_jobs_user_source", "user_id", "source_id"),
        Index("idx_content_ocr_jobs_user_status", "user_id", "status"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[str] = mapped_column(Text, nullable=False, index=True)
    source_type: Mapped[str] = mapped_column(Text, nullable=False, default="comic")
    source_id: Mapped[str] = mapped_column(Text, nullable=False)
    target_scope: Mapped[str] = mapped_column(Text, nullable=False, default="item")
    trigger: Mapped[str] = mapped_column(Text, nullable=False, default="manual_item_batch")
    status: Mapped[str] = mapped_column(Text, nullable=False, default="queued")
    total_targets: Mapped[int] = mapped_column(Integer, default=0)
    processed_targets: Mapped[int] = mapped_column(Integer, default=0)
    ready_targets: Mapped[int] = mapped_column(Integer, default=0)
    no_text_targets: Mapped[int] = mapped_column(Integer, default=0)
    failed_targets: Mapped[int] = mapped_column(Integer, default=0)
    last_error: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    started_at: Mapped[Optional[datetime]] = mapped_column(TIMESTAMP(timezone=True), nullable=True)
    completed_at: Mapped[Optional[datetime]] = mapped_column(TIMESTAMP(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(TIMESTAMP(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(TIMESTAMP(timezone=True), server_default=func.now(), onupdate=func.now())
```

Export it from `app/models/orm/__init__.py`.

**Step 4: Add Alembic migration**

Create a migration that creates `content_ocr_jobs` with the same columns and indexes. Use `TIMESTAMP(timezone=True)` for instant columns.

**Step 5: Run tests**

Run: `uv run pytest tests/test_content_ocr_jobs.py -v`

Expected: PASS.

## Task 3: Extract Reusable Single-Page OCR Scan Internals

**Files:**

- Modify: `app/services/content/ocr/content_ocr_service.py`
- Test: `tests/test_content_ocr_jobs.py`

**Step 1: Write a failing service-level test**

Add a focused unit test using a fake provider/cache if existing OCR tests have helpers. The behavior to assert: a batch worker can call a new internal method without being blocked by the public `manual_current_target` guard.

Pseudo-test:

```python
async def test_content_ocr_service_scans_resolved_page_for_batch(fake_db, fake_comic_provider, fake_ocr_provider):
    service = ContentOcrService(
        comic_provider_factory=lambda: fake_comic_provider,
        ocr_provider=fake_ocr_provider,
    )
    response = await service.scan_resolved_page_for_job(
        source_id="comic:book-one:0",
        page_index=0,
        user_id="user-1",
        db=fake_db,
    )
    assert response.status in {"ready", "no_text"}
```

**Step 2: Run the test**

Run: `uv run pytest tests/test_content_ocr_jobs.py -v`

Expected: FAIL because the helper does not exist.

**Step 3: Refactor minimally**

In `ContentOcrService`, keep public `scan` behavior unchanged. Extract the body after target resolution into a private helper like `_scan_resolved_target(resolved, trigger_policy_default)`. Add a public/internal async method for the job service:

```python
async def scan_page_for_job(self, *, source_id: str, page_index: int, user_id: str, db) -> ContentOcrResponse:
    target = ContentOcrTarget(kind="page", id=str(page_index), index=page_index)
    resolved = await self._resolve_comic_target(source_id, target, db)
    return await self._scan_resolved_target(
        resolved,
        trigger_policy=ContentOcrTriggerPolicy(
            default="manual_item_batch",
            allowed=["manual_current_target"],
            phase2_allowed=["manual_item_batch"],
        ),
    )
```

Avoid changing current `scan` API semantics.

**Step 4: Run tests**

Run: `uv run pytest tests/test_content_ocr_jobs.py -v`

Expected: PASS.

## Task 4: Implement OCR Job Service

**Files:**

- Create: `app/services/content/ocr/content_ocr_job_service.py`
- Modify: `app/api/routers/content_interfaces/content_ocr.py`
- Test: `tests/test_content_ocr_jobs.py`

**Step 1: Write failing job service tests**

Add tests for:

- Creating a job initializes `queued` state.
- Starting the same source while active returns the existing job.
- Worker progress increments counters.
- Invalid non-comic source rejects.

Pseudo-test shape:

```python
async def test_start_job_reuses_active_job(db_session):
    service = ContentOcrJobService()
    first = await service.start_item_job(db_session, user_id="u1", source_id="comic:book-one:0")
    second = await service.start_item_job(db_session, user_id="u1", source_id="comic:book-one:0")
    assert second.job_id == first.job_id
```

**Step 2: Run tests**

Run: `uv run pytest tests/test_content_ocr_jobs.py -v`

Expected: FAIL because `ContentOcrJobService` does not exist.

**Step 3: Implement service**

Create `ContentOcrJobService` with:

- `start_item_job(db, user_id, source_id) -> ContentOcrJobResponse`
- `get_latest_item_job(db, user_id, source_id) -> ContentOcrJobStatusResponse`
- `_run_job(job_id)` background worker
- `_to_response(job) -> ContentOcrJobResponse`

Use `AsyncSessionLocal` inside the background worker. Do not share the request-scoped DB session with `asyncio.create_task`.

Job start algorithm:

1. Normalize/validate `source_id` with existing `parse_strict_source_id`.
2. Query latest active job for `user_id + source_id + target_scope=item` where status is `queued` or `processing`.
3. Return it if found.
4. Create a `queued` job and commit.
5. Schedule `_run_job(job.id)` with `asyncio.create_task`.

Worker algorithm:

1. Open a new `AsyncSessionLocal` session.
2. Resolve comic bundle/page count through existing comic provider/bundle path or provider metadata.
3. Mark job `processing`, set `total_targets`, `started_at`.
4. For page index `0..total_targets-1`, call `ContentOcrService.scan_page_for_job`.
5. Increment `processed_targets`; increment `ready_targets`, `no_text_targets`, or `failed_targets` based on response/exception.
6. Commit after each page.
7. Mark `completed` if all pages processed and no fatal provider error; otherwise `failed` with `last_error`.

**Step 4: Run focused tests**

Run: `uv run pytest tests/test_content_ocr_jobs.py -v`

Expected: PASS.

## Task 5: Add OCR Job API Endpoints

**Files:**

- Modify: `app/api/routers/content_interfaces/content_ocr.py`
- Test: `tests/test_content_ocr_jobs.py` or route-level test file if one already exists for content interfaces

**Step 1: Write failing route tests**

Test route behavior through FastAPI test client if existing fixtures are available:

- `POST /api/content/ocr/jobs` returns a job response.
- `GET /api/content/ocr/jobs?source_id=...&scope=item` returns `{ job }`.

**Step 2: Run tests**

Run: `uv run pytest tests/test_content_ocr_jobs.py -v`

Expected: FAIL because endpoints do not exist.

**Step 3: Add endpoints**

In `content_ocr.py`, instantiate `content_ocr_job_service = ContentOcrJobService()` and add:

```python
@router.post("/api/content/ocr/jobs", response_model=ContentOcrJobResponse)
async def start_content_ocr_job(...):
    ...


@router.get("/api/content/ocr/jobs", response_model=ContentOcrJobStatusResponse)
async def get_content_ocr_job(...):
    ...
```

Map service `ValueError`/OCR errors to HTTP errors consistently with `_map_ocr_error`.

**Step 4: Run tests**

Run: `uv run pytest tests/test_content_ocr_jobs.py -v`

Expected: PASS.

## Task 6: Add Web API Client For OCR Jobs

**Files:**

- Modify: `apps/web/src/api/comic.ts`
- Test: `apps/web/src/api/comic.test.ts`

**Step 1: Write failing client tests**

Add tests for request paths:

```ts
it("starts a comic OCR item job", async () => {
  await startComicOcrItemJob("comic:book-one:0");
  expect(apiPost).toHaveBeenCalledWith("/api/content/ocr/jobs", {
    source_id: "comic:book-one:0",
    scope: "item",
    trigger: "manual_item_batch",
  });
});
```

**Step 2: Run test**

Run: `pnpm --filter @lumoralingo/web test -- apps/web/src/api/comic.test.ts`

Expected: FAIL because the client functions do not exist.

**Step 3: Add types and functions**

In `comic.ts`, add `ContentOcrJobResponse`, `ContentOcrJobStatusResponse`, `startComicOcrItemJob(sourceId)`, and `getComicOcrItemJob(sourceId, options?)`.

**Step 4: Run test**

Run: `pnpm --filter @lumoralingo/web test -- apps/web/src/api/comic.test.ts`

Expected: PASS.

## Task 7: Add Card Action Slots To CollectionSourceGrid

**Files:**

- Modify: `apps/web/src/views/navDashboard/CollectionSourceGrid.tsx`
- Test: `apps/web/src/views/navDashboard/CollectionSourceGrid.behavior.test.tsx`

**Step 1: Write failing behavior test**

Add a test that renders a source card with `renderCardActions`, clicks the action button, and verifies `onOpenSource` is not called.

**Step 2: Run test**

Run: `pnpm --filter @lumoralingo/web test:ui -- apps/web/src/views/navDashboard/CollectionSourceGrid.behavior.test.tsx`

Expected: FAIL because the prop does not exist.

**Step 3: Implement slots**

Add optional props:

```ts
renderCardActions?: (source: SourceCard) => ReactNode;
renderCardOverlay?: (source: SourceCard) => ReactNode;
```

Wrap the cover card in a `relative` div and render actions/overlay inside that wrapper. Keep title/subtitle outside unchanged.

**Step 4: Run test**

Run: `pnpm --filter @lumoralingo/web test:ui -- apps/web/src/views/navDashboard/CollectionSourceGrid.behavior.test.tsx`

Expected: PASS.

## Task 8: Add Visual Reading OCR Job UI

**Files:**

- Modify: `apps/web/src/views/navDashboard/VisualReadingCollectionPanel.tsx`
- Possibly create: `apps/web/src/views/navDashboard/VisualReadingOcrCardActions.tsx`
- Test: add or extend `apps/web/src/views/navDashboard/VisualReadingCollectionPanel.behavior.test.tsx`

**Step 1: Write failing UI tests**

Cover:

- Clicking the card action opens the menu.
- Clicking `OCR all pages` calls `startComicOcrItemJob`.
- A processing job renders `OCR 40%` and a progress bar.
- A completed job renders `OCR ready`.
- A failed job renders `OCR failed` and `Retry OCR`.

**Step 2: Run test**

Run: `pnpm --filter @lumoralingo/web test:ui -- apps/web/src/views/navDashboard/VisualReadingCollectionPanel.behavior.test.tsx`

Expected: FAIL because the UI does not exist.

**Step 3: Implement state and polling**

In `VisualReadingCollectionPanel`:

- Track `openOcrMenuSourceId`.
- Track `ocrJobsBySourceId: Record<string, ContentOcrJobResponse | null>`.
- After catalog loads, fetch latest job for each non-problem comic source.
- Poll every 1500-2500ms while any job is `queued` or `processing`.
- Start/retry calls `startComicOcrItemJob(sourceId)` then updates local job state.

Build source ID as `comic:${source.itemId}:0` for API calls.

**Step 4: Implement actions and overlays**

Pass `renderCardActions` and `renderCardOverlay` to `CollectionSourceGrid`.

Use `MoreHorizontal`, `Loader2`, `ScanText` or `FileText`, and `RefreshCw` from `lucide-react` if available.

Action buttons must call `event.preventDefault()` and `event.stopPropagation()`.

**Step 5: Run UI tests**

Run: `pnpm --filter @lumoralingo/web test:ui -- apps/web/src/views/navDashboard/VisualReadingCollectionPanel.behavior.test.tsx`

Expected: PASS.

## Task 9: Verification

**Files:**

- No code changes unless verification reveals issues.

**Step 1: Run backend focused tests**

Run: `uv run pytest tests/test_content_ocr_jobs.py -v`

Expected: PASS.

**Step 2: Run web focused tests**

Run: `pnpm --filter @lumoralingo/web test -- apps/web/src/api/comic.test.ts`

Expected: PASS.

Run: `pnpm --filter @lumoralingo/web test:ui -- apps/web/src/views/navDashboard/CollectionSourceGrid.behavior.test.tsx apps/web/src/views/navDashboard/VisualReadingCollectionPanel.behavior.test.tsx`

Expected: PASS.

**Step 3: Run broader fast checks if time allows**

Run: `pnpm --filter @lumoralingo/web typecheck`

Expected: PASS.

Run: `uv run pytest tests --ignore=tests/e2e -m "not external and not manual"`

Expected: PASS.

**Step 4: Manual smoke**

Run the app with `CONTENT_OCR_PROVIDER=fake` or another configured provider, open `/nav?collection=visual-reading`, start OCR from a comic cover, and confirm the cover progresses to terminal state.

## Completion Notes

- Do not commit unless explicitly requested.
- If generated OpenAPI TypeScript schemas are affected and the implementation uses generated types, run `pnpm turbo gen:types` and include generated outputs. If the implementation only uses local hand-written client types, skip generated schema churn.
