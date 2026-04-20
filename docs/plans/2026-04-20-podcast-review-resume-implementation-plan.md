# Podcast Review Resume Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add server-backed Podcast Review resume so re-entering a due episode restores the exact in-progress sentence and difficulty state instead of restarting from sentence 1.

**Architecture:** Add explicit in-progress session fields to `content_review_sessions`, change content-review session start semantics from interrupt-and-recreate to resume-or-create, add a dedicated progress-write endpoint, and update `PodcastEpisodeReviewView` to restore and debounce-save progress by `signal_key`. Keep scheduling and complete/abandon behavior unchanged.

**Tech Stack:** FastAPI, SQLAlchemy 2.0, Alembic, Pydantic, React 19, TypeScript, Vitest, pytest, pnpm

---

### Task 1: Add resumable content-review session storage and start-session semantics

**Files:**
- Create: `alembic/versions/7f5e9d2c1a10_add_content_review_session_progress_state.py`
- Modify: `app/models/learning/content_review_orm.py`
- Modify: `app/models/learning/content_review_schemas.py`
- Modify: `app/services/learning/content_review_service.py`
- Test: `tests/test_content_review_service_unit.py`

**Step 1: Write the failing tests**

Add two unit tests in `tests/test_content_review_service_unit.py`:

```python
@pytest.mark.asyncio
async def test_start_content_review_session_returns_existing_active_session(
    monkeypatch,
):
    service = _load_service_module()
    now = datetime.now(UTC)
    item = SimpleNamespace(
        id=14,
        user_id="u1",
        review_type="podcast_episode",
        current_stage=1,
        next_due_at=now,
        status="active",
    )
    active_session = SimpleNamespace(
        id=140,
        review_item_id=14,
        user_id="u1",
        review_type="podcast_episode",
        status="active",
        progress_state={"review_type": "podcast_episode", "active_signal_key": "podcast:14:5"},
    )
    db = _FakeDb([_FakeScalarResult(active_session)])

    async def fake_get_item(*, db, user_id, item_id):
        return item

    monkeypatch.setattr(service, "get_content_review_item", fake_get_item)

    returned_item, returned_session, resumed = await service.start_content_review_session(
        db=db,
        user_id="u1",
        item_id=14,
    )

    assert returned_item is item
    assert returned_session is active_session
    assert resumed is True
    assert db.added == []


@pytest.mark.asyncio
async def test_start_content_review_session_seeds_new_session_from_interrupted_progress(
    monkeypatch,
):
    service = _load_service_module()
    now = datetime.now(UTC)
    item = SimpleNamespace(
        id=15,
        user_id="u1",
        review_type="podcast_episode",
        current_stage=1,
        next_due_at=now,
        status="active",
    )
    interrupted_session = SimpleNamespace(
        id=141,
        review_item_id=15,
        user_id="u1",
        review_type="podcast_episode",
        status="interrupted",
        progress_state={
            "review_type": "podcast_episode",
            "active_signal_key": "podcast:15:7",
            "completed_signal_keys": ["podcast:15:2"],
        },
    )
    db = _FakeDb([_FakeScalarResult(None), _FakeScalarResult(interrupted_session)])

    async def fake_get_item(*, db, user_id, item_id):
        return item

    monkeypatch.setattr(service, "get_content_review_item", fake_get_item)

    returned_item, returned_session, resumed = await service.start_content_review_session(
        db=db,
        user_id="u1",
        item_id=15,
        commit=False,
    )

    assert returned_item is item
    assert returned_session.review_item_id == 15
    assert returned_session.status == "active"
    assert returned_session.progress_state == interrupted_session.progress_state
    assert resumed is True
```

**Step 2: Run tests to verify they fail**

Run: `uv run pytest tests/test_content_review_service_unit.py -v`

Expected: FAIL because `start_content_review_session(...)` currently returns only `(item, session)`, interrupts active sessions, and `ContentReviewSession` does not have `progress_state` fields.

**Step 3: Write the minimal implementation**

In `app/models/learning/content_review_orm.py`, add the new session fields:

```python
class ContentReviewSession(Base):
    # ...existing fields...
    progress_state: Mapped[Optional[Dict[str, Any]]] = mapped_column(JSON, nullable=True)
    progress_updated_at: Mapped[Optional[datetime]] = mapped_column(
        TIMESTAMP(timezone=True), nullable=True
    )
```

Create `alembic/versions/7f5e9d2c1a10_add_content_review_session_progress_state.py` with an upgrade that adds both columns and a downgrade that removes them.

In `app/models/learning/content_review_schemas.py`, add explicit progress-state models and expand the start-session response:

```python
class PodcastReviewProgressState(BaseModel):
    review_type: Literal["podcast_episode"]
    active_signal_key: Optional[str] = None
    completed_signal_keys: List[str] = Field(default_factory=list)
    session_fail_counts: Dict[str, int] = Field(default_factory=dict)
    revealed_signal_keys: List[str] = Field(default_factory=list)
    context_visible_signal_keys: List[str] = Field(default_factory=list)
    review_complete: bool = False


class StartContentReviewSessionResponse(BaseModel):
    review_session_id: int
    item: ContentReviewItemResponse
    resumed: bool = False
    progress_state: Optional[PodcastReviewProgressState] = None
```

In `app/services/learning/content_review_service.py`, refactor `start_content_review_session(...)` to return `(item, session, resumed)` and use `resume-or-create` semantics:

```python
active_session = active_result.scalar_one_or_none()
if active_session is not None:
    return item, active_session, True

interrupted_result = await db.execute(interrupted_session_stmt)
interrupted_session = interrupted_result.scalar_one_or_none()

session = ContentReviewSession(
    review_item_id=item.id,
    user_id=user_id,
    review_type=item.review_type,
    status="active",
    progress_state=dict(interrupted_session.progress_state or {}) or None,
    progress_updated_at=utc_now() if interrupted_session and interrupted_session.progress_state else None,
)
db.add(session)
await _finalize_write(db, session, commit=commit)
return item, session, bool(interrupted_session and interrupted_session.progress_state)
```

Do not interrupt an existing `active` session during normal re-entry.

**Step 4: Run tests to verify they pass**

Run: `uv run pytest tests/test_content_review_service_unit.py -v`

Expected: PASS

**Step 5: Commit**

Only if the user explicitly asks for commits:

```bash
git add alembic/versions/7f5e9d2c1a10_add_content_review_session_progress_state.py app/models/learning/content_review_orm.py app/models/learning/content_review_schemas.py app/services/learning/content_review_service.py tests/test_content_review_service_unit.py
git commit -m "feat: add resumable content review sessions"
```

### Task 2: Add progress-write backend contract for active content-review sessions

**Files:**
- Modify: `app/models/learning/content_review_schemas.py`
- Modify: `app/services/learning/content_review_service.py`
- Modify: `app/api/routers/learning/content_review.py`
- Test: `tests/test_content_review_service_unit.py`
- Test: `tests/test_content_review_router_unit.py`

**Step 1: Write the failing tests**

Add one service test and one router test:

```python
@pytest.mark.asyncio
async def test_update_content_review_session_progress_persists_snapshot(monkeypatch):
    service = _load_service_module()
    session = SimpleNamespace(
        id=160,
        review_item_id=16,
        user_id="u1",
        review_type="podcast_episode",
        status="active",
        progress_state=None,
        progress_updated_at=None,
    )
    db = _FakeDb([_FakeScalarResult(session)])

    payload = await service.update_content_review_session_progress(
        db=db,
        user_id="u1",
        item_id=16,
        review_session_id=160,
        progress_state={
            "review_type": "podcast_episode",
            "active_signal_key": "podcast:16:8",
            "completed_signal_keys": ["podcast:16:2"],
            "session_fail_counts": {"podcast:16:8": 1},
            "revealed_signal_keys": ["podcast:16:8"],
            "context_visible_signal_keys": ["podcast:16:8"],
            "review_complete": False,
        },
        commit=False,
    )

    assert payload["progress_state"]["active_signal_key"] == "podcast:16:8"
    assert session.progress_updated_at is not None


@pytest.mark.asyncio
async def test_update_content_review_session_progress_route_returns_snapshot(monkeypatch):
    router = _load_router_module()

    async def fake_update(**kwargs):
        assert kwargs["item_id"] == 16
        assert kwargs["review_session_id"] == 160
        return {
            "review_session_id": 160,
            "progress_state": {"review_type": "podcast_episode", "active_signal_key": "podcast:16:8"},
        }

    monkeypatch.setattr(
        router.content_review_service,
        "update_content_review_session_progress",
        fake_update,
    )

    payload = await router.update_content_review_session_progress(
        item_id=16,
        session_id=160,
        req=UpdateContentReviewProgressRequest(
            progress_state={"review_type": "podcast_episode", "active_signal_key": "podcast:16:8"}
        ),
        user_id="u1",
        db=object(),
    )

    assert payload.review_session_id == 160
    assert payload.progress_state["active_signal_key"] == "podcast:16:8"
```

**Step 2: Run tests to verify they fail**

Run: `uv run pytest tests/test_content_review_service_unit.py tests/test_content_review_router_unit.py -v`

Expected: FAIL because there is no progress update service function, request model, response model, or router endpoint.

**Step 3: Write the minimal implementation**

In `app/models/learning/content_review_schemas.py`, add request/response models:

```python
class UpdateContentReviewProgressRequest(BaseModel):
    progress_state: PodcastReviewProgressState


class UpdateContentReviewProgressResponse(BaseModel):
    review_session_id: int
    progress_state: PodcastReviewProgressState
```

In `app/services/learning/content_review_service.py`, add progress normalization and persistence:

```python
def normalize_podcast_review_progress_state(payload: Mapping[str, Any] | None) -> Dict[str, Any]:
    raw = dict(payload or {})
    return {
        "review_type": "podcast_episode",
        "active_signal_key": raw.get("active_signal_key") or None,
        "completed_signal_keys": list(dict.fromkeys(raw.get("completed_signal_keys") or [])),
        "session_fail_counts": {
            str(key): max(int(value), 0)
            for key, value in dict(raw.get("session_fail_counts") or {}).items()
        },
        "revealed_signal_keys": list(dict.fromkeys(raw.get("revealed_signal_keys") or [])),
        "context_visible_signal_keys": list(dict.fromkeys(raw.get("context_visible_signal_keys") or [])),
        "review_complete": bool(raw.get("review_complete", False)),
    }


async def update_content_review_session_progress(...):
    session = session_result.scalar_one_or_none()
    if session is None:
        raise ContentReviewSessionNotFoundError("Content review session not found")
    if session.status != "active":
        raise ContentReviewItemUnavailableError("Content review session is not active")
    session.progress_state = normalize_podcast_review_progress_state(progress_state)
    session.progress_updated_at = utc_now()
    ...
```

In `app/api/routers/learning/content_review.py`, add:

```python
@router.put(
    "/items/{item_id}/sessions/{session_id}/progress",
    response_model=UpdateContentReviewProgressResponse,
)
async def update_content_review_session_progress(...):
    payload = await content_review_service.update_content_review_session_progress(...)
    return UpdateContentReviewProgressResponse(**payload)
```

Also update the existing start-session route to include `resumed` and `progress_state` from the service result.

**Step 4: Run tests to verify they pass**

Run: `uv run pytest tests/test_content_review_service_unit.py tests/test_content_review_router_unit.py -v`

Expected: PASS

**Step 5: Commit**

Only if the user explicitly asks for commits:

```bash
git add app/models/learning/content_review_schemas.py app/services/learning/content_review_service.py app/api/routers/learning/content_review.py tests/test_content_review_service_unit.py tests/test_content_review_router_unit.py
git commit -m "feat: persist content review session progress"
```

### Task 3: Restore Podcast Review from saved session progress on page load

**Files:**
- Modify: `apps/web/src/views/podcast/PodcastEpisodeReviewView.tsx`
- Test: `apps/web/src/views/podcast/PodcastEpisodeReviewView.test.tsx`

**Step 1: Write the failing tests**

Add a component test that mocks item, signals, and resumed session data:

```tsx
it("resumes from the saved active signal instead of restarting at the first sentence", async () => {
  vi.mock("../../api/auth", () => ({
    apiGet: vi
      .fn()
      .mockResolvedValueOnce({ id: 7, title: "Episode" })
      .mockResolvedValueOnce([
        { id: 1, signal_key: "podcast:7:2", sentence_text: "First", sentence_index: 2, review_fail_count: 0 },
        { id: 2, signal_key: "podcast:7:5", sentence_text: "Second", sentence_index: 5, review_fail_count: 0 },
      ]),
    apiPost: vi.fn().mockResolvedValue({
      review_session_id: 77,
      resumed: true,
      progress_state: {
        review_type: "podcast_episode",
        active_signal_key: "podcast:7:5",
        completed_signal_keys: ["podcast:7:2"],
        session_fail_counts: { "podcast:7:5": 1 },
        revealed_signal_keys: ["podcast:7:5"],
        context_visible_signal_keys: ["podcast:7:5"],
        review_complete: false,
      },
    }),
  }))

  render(
    <ToastProvider>
      <MemoryRouter initialEntries={["/review/podcast/7"]}>
        <Routes>
          <Route path="/review/podcast/:itemId" element={<PodcastEpisodeReviewView />} />
        </Routes>
      </MemoryRouter>
    </ToastProvider>,
  )

  expect(await screen.findByText("2 / 2")).toBeInTheDocument()
  expect(screen.getByText("Second")).toBeInTheDocument()
})
```

**Step 2: Run the test to verify it fails**

Run: `pnpm --filter @lumoralingo/web test -- src/views/podcast/PodcastEpisodeReviewView.test.tsx`

Expected: FAIL because the page always initializes from index 0 and ignores any returned `progress_state`.

**Step 3: Write the minimal implementation**

In `PodcastEpisodeReviewView.tsx`:

- load item and signals first
- then call `POST /api/content-review/items/${itemId}/sessions`
- restore state from `progress_state`
- derive `currentIndex` from `active_signal_key`

Keep the mapping logic local to the component with a small helper:

```tsx
function resolveCurrentIndexFromProgress(
  signals: PodcastReviewSignal[],
  progressState: PodcastReviewProgressState | null,
): number {
  const activeSignalKey = progressState?.active_signal_key
  if (activeSignalKey) {
    const activeIndex = signals.findIndex(
      (signal) => getSignalKey(signal) === activeSignalKey,
    )
    if (activeIndex >= 0) {
      return activeIndex
    }
  }

  const completed = new Set(progressState?.completed_signal_keys || [])
  const firstIncomplete = signals.findIndex(
    (signal) => !completed.has(getSignalKey(signal)),
  )
  return firstIncomplete >= 0 ? firstIncomplete : 0
}
```

Restore these state slices from the snapshot:

- `sessionId`
- `currentIndex`
- `sessionFailCounts`
- `revealedKeys`
- `contextVisibleKeys`
- `reviewComplete`

**Step 4: Run the test to verify it passes**

Run: `pnpm --filter @lumoralingo/web test -- src/views/podcast/PodcastEpisodeReviewView.test.tsx`

Expected: PASS

**Step 5: Commit**

Only if the user explicitly asks for commits:

```bash
git add apps/web/src/views/podcast/PodcastEpisodeReviewView.tsx apps/web/src/views/podcast/PodcastEpisodeReviewView.test.tsx
git commit -m "feat: restore podcast review progress on resume"
```

### Task 4: Debounce-save Podcast Review progress and handle signal drift safely

**Files:**
- Modify: `apps/web/src/views/podcast/PodcastEpisodeReviewView.tsx`
- Test: `apps/web/src/views/podcast/PodcastEpisodeReviewView.test.tsx`

**Step 1: Write the failing tests**

Add two tests:

```tsx
it("persists progress after advancing to the next signal", async () => {
  const apiPost = vi.fn()
    .mockResolvedValueOnce({ review_session_id: 88, resumed: false, progress_state: null })
    .mockResolvedValueOnce({ review_session_id: 88, progress_state: { review_type: "podcast_episode", active_signal_key: "podcast:8:5" } })

  vi.mock("../../api/auth", () => ({
    apiGet: vi
      .fn()
      .mockResolvedValueOnce({ id: 8, title: "Episode" })
      .mockResolvedValueOnce([
        { id: 1, signal_key: "podcast:8:2", sentence_text: "First", sentence_index: 2, review_fail_count: 0 },
        { id: 2, signal_key: "podcast:8:5", sentence_text: "Second", sentence_index: 5, review_fail_count: 0 },
      ]),
    apiPost,
  }))

  vi.useFakeTimers()
  render(...)
  await screen.findByText("1 / 2")
  fireEvent.click(screen.getByText("Got it, next"))
  await vi.runAllTimersAsync()

  expect(apiPost).toHaveBeenLastCalledWith(
    "/api/content-review/items/8/sessions/88/progress",
    expect.objectContaining({
      progress_state: expect.objectContaining({
        active_signal_key: "podcast:8:5",
        completed_signal_keys: ["podcast:8:2"],
      }),
    }),
  )
})


it("falls back to the first incomplete signal when the saved active signal no longer exists", async () => {
  // saved active signal is missing, but one later signal is still incomplete
})
```

**Step 2: Run the tests to verify they fail**

Run: `pnpm --filter @lumoralingo/web test -- src/views/podcast/PodcastEpisodeReviewView.test.tsx`

Expected: FAIL because the page does not persist progress and does not reconcile missing saved signals.

**Step 3: Write the minimal implementation**

In `PodcastEpisodeReviewView.tsx`:

- build a memoized request payload from the current review state
- debounce `apiPut`/`apiPost` progress writes with `window.setTimeout`
- save after state changes, not only on unmount
- when reconciling a saved snapshot, fall back from missing `active_signal_key` to the first signal not in `completed_signal_keys`

Keep the saved payload shape aligned with the backend contract:

```tsx
const progressPayload = {
  progress_state: {
    review_type: "podcast_episode",
    active_signal_key: activeSignalKey,
    completed_signal_keys: completedSignalKeys,
    session_fail_counts: sessionFailCounts,
    revealed_signal_keys: Array.from(revealedKeys),
    context_visible_signal_keys: Array.from(contextVisibleKeys),
    review_complete: reviewComplete,
  },
}
```

Do not save progress when:

- `sessionId` is null
- the page is still loading
- the current review is a preview-only render
- the session has already transitioned to complete/abandon flow

**Step 4: Run the tests to verify they pass**

Run: `pnpm --filter @lumoralingo/web test -- src/views/podcast/PodcastEpisodeReviewView.test.tsx`

Expected: PASS

**Step 5: Commit**

Only if the user explicitly asks for commits:

```bash
git add apps/web/src/views/podcast/PodcastEpisodeReviewView.tsx apps/web/src/views/podcast/PodcastEpisodeReviewView.test.tsx
git commit -m "feat: autosave podcast review progress"
```

### Task 5: Regenerate types, update repo memory, and verify end-to-end slices

**Files:**
- Modify: `apps/web/src/types/schema.d.ts`
- Modify: `AGENTS.md`
- Modify: `docs/plans/2026-04-20-podcast-review-resume-design.md`
- Modify: `docs/plans/2026-04-20-podcast-review-resume-implementation-plan.md`

**Step 1: Regenerate API types**

Run: `pnpm turbo gen:types`

Expected: PASS and `apps/web/src/types/schema.d.ts` reflects the new start-session and progress-update contracts.

**Step 2: Update long-term repo memory**

Add the stable contract to `AGENTS.md` under the content-review area:

- content-review session start is now resume-first
- `content_review_sessions.progress_state` owns in-progress Podcast Review resume state
- re-entering a Podcast Review item should continue the active attempt instead of restarting

**Step 3: Run backend verification**

Run: `uv run pytest tests/test_content_review_service_unit.py tests/test_content_review_router_unit.py -v`

Expected: PASS

**Step 4: Run frontend verification**

Run: `pnpm --filter @lumoralingo/web test -- src/views/podcast/PodcastEpisodeReviewView.test.tsx`

Expected: PASS

**Step 5: Run typecheck**

Run: `pnpm --filter @lumoralingo/web typecheck`

Expected: PASS

**Step 6: Commit**

Only if the user explicitly asks for commits:

```bash
git add apps/web/src/types/schema.d.ts AGENTS.md docs/plans/2026-04-20-podcast-review-resume-design.md docs/plans/2026-04-20-podcast-review-resume-implementation-plan.md
git commit -m "docs: capture podcast review resume contract"
```
